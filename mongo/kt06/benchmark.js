const assert = require("node:assert/strict");
const {performance} = require("node:perf_hooks");
const {Long, ObjectId} = require("mongodb");
const {inspection, report, run, step, guarantees} = require("./common");
const {partialErrors, writeBatch} = require("./bulk");

const count = 60000;
const batchSize = 2000;
const updateCount = 1000;
const rounds = 7;
const procedureId = new ObjectId("660000000000000000000001");
const symptomId = new ObjectId("660000000000000000000002");
const start = Date.UTC(2026, 8, 1);
const idFor = n => new ObjectId("67000000" + n.toString(16).padStart(16, "0"));

function fixture(n) {
  return {
    ...inspection(procedureId, {
      id: idFor(n),
      device: n % 300 + 1,
      date: new Date(start + n * 60000),
      symptomId: n % 100 === 0 ? symptomId : undefined,
    }),
    kt06Fixture: "benchmark",
  };
}

const queries = {
  recentByDevice: {
    find: "inspections", filter: {deviceId: Long.fromNumber(117)},
    sort: {observedAt: -1}, limit: 20,
  },
  symptomSinceDate: {
    find: "inspections",
    filter: {"findings.symptomIds": symptomId, observedAt: {$gte: fixture(count / 2).observedAt}},
  },
};

const indexes = [
  {name: "device_recent", key: {deviceId: 1, observedAt: -1}},
  {name: "symptom_since", key: {"findings.symptomIds": 1, observedAt: 1}},
];

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function stages(plan) {
  const {stage, indexName, inputStage, inputStages = []} = plan.queryPlan ?? plan;
  return [{stage, ...(indexName && {indexName})}, ...inputStages.flatMap(stages),
    ...(inputStage ? stages(inputStage) : [])];
}

async function measureQueries(db) {
  const plans = {};
  const metrics = {};
  const ids = {};
  for (const [name, query] of Object.entries(queries)) {
    const explain = () => db.command({explain: query, verbosity: "executionStats"});
    const sample = [];
    await explain();
    for (let i = 0; i < rounds; i++) {
      const plan = await explain();
      if (i === 0) plans[name] = {...plan, serverInfo: {version: plan.serverInfo.version}};
      const {executionTimeMillis, totalDocsExamined, totalKeysExamined, nReturned} = plan.executionStats;
      sample.push({executionTimeMillis, totalDocsExamined, totalKeysExamined, nReturned});
    }
    const millis = sample.map(run => run.executionTimeMillis);
    const {filter, sort, limit} = query;
    const result = await db.collection("inspections").find(filter, {sort, limit, projection: {_id: 1}}).toArray();
    ids[name] = result.map(({_id}) => _id.toHexString());
    if (!sort) ids[name].sort();
    assert.equal(result.length, sample[0].nReturned);
    for (const row of sample) {
      for (const field of ["totalDocsExamined", "totalKeysExamined", "nReturned"]) {
        assert.equal(row[field], sample[0][field]);
      }
    }
    metrics[name] = {
      ...sample[0],
      executionTimeMillis: median(millis),
      runsMillis: millis,
      winningPlan: stages(plans[name].queryPlanner.winningPlan),
    };
  }
  return {plans, metrics, ids};
}

async function storage(db, collection) {
  // Сбрасываем данные на диск перед замером выделенного места.
  await db.admin().command({fsync: 1});
  const [{storageStats: {count, storageSize, totalIndexSize, indexSizes, totalSize}}] =
    await collection.aggregate([{$collStats: {storageStats: {}}}]).toArray();
  return {count, storageSize, totalIndexSize, indexSizes, totalSize};
}

async function measureWrites(collection) {
  const inserts = Array.from({length: batchSize}, (_, i) => fixture(count + i));
  const existing = Array.from({length: updateCount}, (_, i) => idFor(i));
  const operations = [
    ...inserts.map(document => ({insertOne: {document}})),
    ...existing.map(_id => ({updateOne: {
      filter: {_id}, update: {$set: {note: "Проверена антенна"}},
    }})),
  ];
  const results = {ordered: [], unordered: []};
  for (let i = 0; i <= rounds; i++) {
    // Меняем очерёдность режимов между раундами.
    for (const ordered of i % 2 === 0 ? [true, false] : [false, true]) {
      try {
        const started = performance.now();
        const result = await writeBatch(collection, operations, ordered);
        const duration = +(performance.now() - started).toFixed(2);
        assert.deepEqual(result, {inserted: batchSize, modified: updateCount, errors: [], skipped: []});
        if (i > 0) results[ordered ? "ordered" : "unordered"].push(duration);
      } finally {
        await collection.deleteMany({_id: {$in: inserts.map(doc => doc._id)}});
        await collection.updateMany({_id: {$in: existing}}, {$unset: {note: ""}});
      }
    }
  }
  return Object.fromEntries(Object.entries(results).map(([mode, runsMillis]) =>
    [mode, {runsMillis, medianMillis: median(runsMillis)}]));
}

run(async db => {
  const collection = db.collection("inspections");
  const {version} = await db.admin().command({buildInfo: 1});
  const fixtureFilter = {kt06Fixture: "benchmark"};
  assert.equal(await collection.countDocuments({kt06Fixture: {$ne: "benchmark"}}), 0,
    "Нужна выделенная учебная коллекция");
  for (const existing of await collection.listIndexes().toArray()) {
    if (indexes.some(index => index.name === existing.name)) await collection.dropIndex(existing.name);
  }
  assert.deepEqual((await collection.listIndexes().toArray()).map(index => index.name), ["_id_"]);
  await collection.deleteMany(fixtureFilter);
  await db.collection("procedures").updateOne({_id: procedureId},
    {$set: {title: "Проверка GPS", steps: [step]}}, {upsert: true});
  await db.collection("symptoms").updateOne({_id: symptomId},
    {$set: {label: "Нет сигнала"}}, {upsert: true});

  for (let offset = 0; offset < count; offset += batchSize) {
    await collection.insertMany(Array.from({length: batchSize}, (_, i) => fixture(offset + i)));
  }

  const before = await measureQueries(db);
  const storageBefore = await storage(db, collection);
  const writesBefore = await measureWrites(collection);
  await collection.createIndexes(indexes);
  const after = await measureQueries(db);
  const storageAfter = await storage(db, collection);
  const writesAfter = await measureWrites(collection);
  const bulkErrors = await partialErrors(collection, fixture(0), fixture(count), fixture(count + 1));
  assert.deepEqual(after.ids, before.ids);
  for (const [name, index, expected] of [["recentByDevice", "device_recent", 20],
    ["symptomSinceDate", "symptom_since", 300]]) {
    assert.equal(before.metrics[name].nReturned, expected);
    assert.ok(before.metrics[name].winningPlan.some(plan => plan.stage === "COLLSCAN"));
    assert.ok(after.metrics[name].winningPlan.some(plan => plan.indexName === index));
    assert.ok(after.metrics[name].totalDocsExamined < before.metrics[name].totalDocsExamined);
  }
  assert.equal(storageBefore.count, count);
  assert.equal(storageAfter.count, count);
  assert.equal(await collection.countDocuments({}), count);
  assert.ok(storageAfter.totalIndexSize > storageBefore.totalIndexSize);
  report({
    mongoVersion: version, fixtureCount: count, rounds, guarantees, indexes,
    queries: {
      before: before.metrics, after: after.metrics, sameResultIds: true,
      plansBefore: before.plans, plansAfter: after.plans,
    },
    bulk: {
      insertCount: batchSize, updateCount, errors: bulkErrors,
      before: writesBefore, after: writesAfter,
    },
    storage: {before: storageBefore, after: storageAfter},
  });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
