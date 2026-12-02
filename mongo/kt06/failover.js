const assert = require("node:assert/strict");
const {MongoClient, ObjectId} = require("mongodb");
const {report, run} = require("./common");

const [command, arg, marker] = process.argv.slice(2);

run(async (db, client) => {
  if (command === "status") {
    const status = await client.db("admin").command({replSetGetStatus: 1});
    report({
      at: new Date(),
      term: status.term.toString(),
      members: status.members.map(({name, stateStr, health}) => ({name, state: stateStr, health})),
    });
    return;
  }

  const symptoms = db.collection("symptoms");
  const label = "Проверка записи при смене primary";
  if (command === "write") {
    const result = await symptoms.insertOne({label, kt06Fixture: "failover"});
    assert.equal(result.acknowledged, true);
    console.log(`majorityWrite=${result.insertedId}`);
  } else if (command === "verify") {
    assert.equal((await symptoms.findOne({_id: new ObjectId(arg)}))?.label, label);
    console.log(`majorityRead=${arg}`);
  } else if (command === "recovered") {
    assert.match(arg, /^mongo[1-3]$/);
    const node = new MongoClient(`mongodb://${arg}/?directConnection=true`, {
      readPreference: "secondary", readConcern: {level: "majority"}, serverSelectionTimeoutMS: 30000,
    });
    try {
      const hello = await node.db("admin").command({hello: 1});
      assert.equal(hello.secondary, true);
      assert.equal((await node.db(db.databaseName).collection("symptoms")
        .findOne({_id: new ObjectId(marker)}))?.label, label);
      console.log(`secondary=${arg} majorityRead=${marker}`);
    } finally {
      await node.close();
    }
  } else if (command === "cleanup") {
    const ids = process.argv.slice(3).map(id => new ObjectId(id));
    await symptoms.deleteMany({_id: {$in: ids}, kt06Fixture: "failover"});
  } else {
    throw new Error("Команды: status | write | verify ID | recovered NODE ID | cleanup ID...");
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
