const assert = require("node:assert/strict");
const {MongoServerError, ObjectId} = require("mongodb");
const {guarantees, inspection, report, run, step} = require("./common");

const transactionOptions = {...guarantees, readConcern: {level: "snapshot"}};

run(async (db, client) => {
  const procedures = db.collection("procedures");
  const inspections = db.collection("inspections");
  const procedureId = new ObjectId();
  const success = inspection(procedureId);
  const rollback = inspection(procedureId);
  const retry = inspection(procedureId);

  // Процедура хранит ссылку на последний зарегистрированный по ней акт.
  // Ссылку и сам акт публикуем вместе. Внешнее действие с конфликтом используется только в опыте.
  async function register(session, document, {beforePointer, afterPointer} = {}) {
    const procedure = await procedures.findOne({_id: procedureId}, {session});
    assert.ok(procedure?.steps.includes(document.findings[0].step));
    assert.equal((await inspections.insertOne(document, {session})).insertedId.toString(), document._id.toString());
    await beforePointer?.();
    const update = await procedures.updateOne({_id: procedure._id},
      {$set: {lastInspectionId: document._id}}, {session});
    assert.equal(update.modifiedCount, 1);
    await afterPointer?.(session);
  }

  async function state(document) {
    const procedure = await procedures.findOne({_id: procedureId});
    return {
      inspectionCount: await inspections.countDocuments({_id: document._id}),
      lastInspectionId: procedure.lastInspectionId?.toString(),
      procedureTitle: procedure.title,
    };
  }

  await procedures.insertOne({_id: procedureId, title: "Проверка GPS", steps: [step]});
  try {
    await client.withSession(session =>
      session.withTransaction(() => register(session, success), transactionOptions));
    const committed = await state(success);
    assert.deepEqual(committed, {
      inspectionCount: 1, lastInspectionId: success._id.toString(), procedureTitle: "Проверка GPS",
    });

    let rollbackCode;
    let rollbackAttempts = 0;
    await assert.rejects(client.withSession(session => session.withTransaction(() => {
      rollbackAttempts++;
      return register(session, rollback, {afterPointer: async () => {
        await inspections.updateOne({_id: rollback._id}, {$set: {findings: []}}, {session});
      }});
    }, transactionOptions)), error => {
      rollbackCode = error.code;
      return error instanceof MongoServerError && error.code === 121;
    });
    const rolledBack = await state(rollback);
    assert.equal(rollbackAttempts, 1);
    assert.deepEqual(rolledBack, {...committed, inspectionCount: 0});

    let attempts = 0;
    let conflict;
    await client.withSession(session => session.withTransaction(async () => {
      attempts++;
      try {
        await register(session, retry, {beforePointer: async () => {
          if (attempts === 1) {
            // Отдельная запись без session меняет ту же процедуру после чтения snapshot.
            const update = await procedures.updateOne({_id: procedureId}, {$set: {title: "Осмотр GNSS"}});
            assert.equal(update.modifiedCount, 1);
          }
        }});
      } catch (error) {
        if (error instanceof MongoServerError) conflict = {code: error.code, labels: error.errorLabels};
        throw error;
      }
    }, transactionOptions));
    assert.equal(attempts, 2);
    assert.deepEqual(conflict, {code: 112, labels: ["TransientTransactionError"]});
    const retried = await state(retry);
    assert.deepEqual(retried, {
      inspectionCount: 1, lastInspectionId: retry._id.toString(), procedureTitle: "Осмотр GNSS",
    });
    assert.equal(await inspections.countDocuments({procedureId}), 2);
    report({
      transactionOptions,
      committed: {inspectionId: success._id, ...committed},
      rolledBack: {inspectionId: rollback._id, errorCode: rollbackCode, attempts: rollbackAttempts, ...rolledBack},
      retried: {inspectionId: retry._id, attempts, conflict, ...retried},
    });
  } finally {
    await inspections.deleteMany({procedureId});
    await procedures.deleteOne({_id: procedureId});
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
