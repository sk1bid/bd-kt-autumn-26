const admin = db.getSiblingDB("admin");
const members = ["mongo1", "mongo2", "mongo3"];
const hello = admin.runCommand({hello: 1});
if (!hello.setName) {
  admin.runCommand({
    replSetInitiate: {
      _id: "kt06",
      members: members.map((name, id) => ({_id: id, host: name + ":27017"})),
    },
  });
}

const replica = new Mongo("mongodb://mongo1,mongo2,mongo3/?replicaSet=kt06");
db = replica.getDB("admin");
const deadline = Date.now() + 60000;
while (true) {
  const {members: status} = db.runCommand({replSetGetStatus: 1});
  const roles = status.map(member => member.stateStr).sort();
  if (roles.join(",") === "PRIMARY,SECONDARY,SECONDARY") break;
  if (Date.now() >= deadline) throw new Error("Не все три участника готовы");
  sleep(500);
}
load("/kt05/model.js");
