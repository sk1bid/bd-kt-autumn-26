const {MongoClient, Long, ObjectId} = require("mongodb");

const uri = "mongodb://mongo1,mongo2,mongo3/?replicaSet=kt06";
const guarantees = {
  readPreference: "primary",
  readConcern: {level: "majority"},
  writeConcern: {w: "majority"},
};
const step = "Получить координаты";

function inspection(procedureId, {id = new ObjectId(), device = 1, date = new Date(), symptomId} = {}) {
  return {
    _id: id,
    deviceId: Long.fromNumber(device),
    procedureId,
    observedAt: date,
    findings: [{step, outcome: symptomId ? "fault" : "pass", symptomIds: symptomId ? [symptomId] : []}],
  };
}

async function run(scenario) {
  const client = new MongoClient(uri, {serverSelectionTimeoutMS: 45000});
  try {
    const db = client.db("transport_inspections", guarantees);
    await scenario(db, client);
  } finally {
    await client.close();
  }
}

function report(value) {
  console.log(JSON.stringify(value, null, 2));
}

module.exports = {guarantees, inspection, report, run, step};
