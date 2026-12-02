const assert = require("node:assert/strict");
const {MongoBulkWriteError} = require("mongodb");

async function writeBatch(collection, operations, ordered) {
  try {
    const result = await collection.bulkWrite(operations, {ordered});
    return {
      inserted: result.insertedCount,
      modified: result.modifiedCount,
      errors: [],
      skipped: [],
    };
  } catch (error) {
    // Ошибку подтверждения записи или соединения передаём вызывающему коду:
    // по ней нельзя определить, какие операции безопасно повторить.
    if (!(error instanceof MongoBulkWriteError) || !error.writeErrors.length ||
        error.result.getWriteConcernError()) throw error;
    const errors = error.writeErrors.map(({index, code}) => ({index, code}));
    const skipped = ordered ? operations.slice(errors[0].index + 1)
      .map((_, index) => errors[0].index + 1 + index) : [];
    return {
      inserted: error.result.insertedCount,
      modified: error.result.modifiedCount,
      errors,
      skipped,
    };
  }
}

async function partialErrors(collection, existing, first, last) {
  // Дубликат ссылается на ранее сохранённый акт. Вставки и обновление независимы.
  const operations = [
    {insertOne: {document: first}},
    {insertOne: {document: existing}},
    {updateOne: {filter: {_id: existing._id}, update: {$set: {note: "Проверена антенна"}}}},
    {insertOne: {document: last}},
  ];

  const results = [];
  for (const ordered of [true, false]) {
    const ids = [first._id, last._id];
    try {
      const result = await writeBatch(collection, operations, ordered);
      assert.deepEqual(result.errors, [{index: 1, code: 11000}]);
      assert.deepEqual(result.skipped, ordered ? [2, 3] : []);
      assert.equal(result.inserted, ordered ? 1 : 2);
      assert.equal(result.modified, ordered ? 0 : 1);
      const firstExists = Boolean(await collection.findOne({_id: first._id}));
      const lastExists = Boolean(await collection.findOne({_id: last._id}));
      const note = (await collection.findOne({_id: existing._id})).note ?? null;
      assert.equal(firstExists, true);
      assert.equal(lastExists, !ordered);
      assert.equal(note, ordered ? null : "Проверена антенна");
      results.push({ordered, ...result, firstExists, lastExists, note});
    } finally {
      await collection.deleteMany({_id: {$in: ids}});
      await collection.updateOne({_id: existing._id}, {$unset: {note: ""}});
    }
  }
  return results;
}

module.exports = {partialErrors, writeBatch};
