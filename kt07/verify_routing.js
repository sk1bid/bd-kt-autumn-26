const d = db.getSiblingDB("transport_inspections");

const procDoc = d.procedures.findOne({ title: "Связь" });
if (!procDoc) {
  throw Error("Процедура 'Связь' не найдена. Сначала запустите kt07/run.sh.");
}
const proc = procDoc._id;

for (const name of ["inspections", "ranged"]) {
  const cnt = d.getCollection(name).countDocuments({});
  if (cnt < 100000) {
    throw Error(`В коллекции ${name} найдено ${cnt} документов (< 100000). Запустите kt07/run.sh на пустой базе.`);
  }
}

function runExplain(collName, filter) {
  const plan = d.getCollection(collName).find(filter).explain("executionStats");
  const wp = plan.queryPlanner.winningPlan;
  const shards = (wp.shards || []).map((s) => s.shardName).sort();
  return {
    stage: wp.stage,
    shards,
    routing: shards.length === 1 ? "targeted" : "scatter-gather",
    nReturned: plan.executionStats.nReturned,
    totalDocsExamined: plan.executionStats.totalDocsExamined,
    executionTimeMillis: plan.executionStats.executionTimeMillis,
  };
}

const baseHashed42 = runExplain("inspections", { deviceId: Long(42) });
const shard42 = baseHashed42.shards[0];
let otherDeviceId = null;
for (let id = 1; id <= 1000; id++) {
  if (id === 42) continue;
  const probe = runExplain("inspections", { deviceId: Long(id) });
  if (probe.shards.length === 1 && probe.shards[0] !== shard42) {
    otherDeviceId = id;
    break;
  }
}
if (otherDeviceId === null) {
  throw Error("Не удалось подобрать deviceId для второго шарда на коллекции inspections (hashed).");
}

const cases = [
  {
    name: "hashed_point_42",
    collection: "inspections",
    shardKey: { deviceId: "hashed" },
    filterLabel: "{deviceId: Long(42)}",
    filter: { deviceId: Long(42) },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedReturned: 10,
    maxDocsExamined: 10,
  },
  {
    name: "hashed_point_other_shard",
    collection: "inspections",
    shardKey: { deviceId: "hashed" },
    filterLabel: `{deviceId: Long(${otherDeviceId})}`,
    filter: { deviceId: Long(otherDeviceId) },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedShardNames: [shard42 === "east" ? "west" : "east"],
    expectedReturned: 10,
    maxDocsExamined: 10,
  },
  {
    name: "hashed_range_lte_100",
    collection: "inspections",
    shardKey: { deviceId: "hashed" },
    filterLabel: "{deviceId: {$lte: Long(100)}}",
    filter: { deviceId: { $lte: Long(100) } },
    expectedRouting: "scatter-gather",
    expectedShards: 2,
    expectedShardNames: ["east", "west"],
    expectedReturned: 1000,
    minDocsExamined: 100000,
  },
  {
    name: "hashed_in_both_shards",
    collection: "inspections",
    shardKey: { deviceId: "hashed" },
    filterLabel: `{deviceId: {$in: [Long(42), Long(${otherDeviceId})]}}`,
    filter: { deviceId: { $in: [Long(42), Long(otherDeviceId)] } },
    expectedRouting: "scatter-gather",
    expectedShards: 2,
    expectedShardNames: ["east", "west"],
    expectedReturned: 20,
    maxDocsExamined: 20,
  },
  {
    name: "hashed_non_shard_key_proc",
    collection: "inspections",
    shardKey: { deviceId: "hashed" },
    filterLabel: "{procedureId: proc}",
    filter: { procedureId: proc },
    expectedRouting: "scatter-gather",
    expectedShards: 2,
    expectedShardNames: ["east", "west"],
    expectedReturned: 100000,
    minDocsExamined: 100000,
  },
  {
    name: "ranged_point_east",
    collection: "ranged",
    shardKey: { deviceId: 1 },
    filterLabel: "{deviceId: Long(42)}",
    filter: { deviceId: Long(42) },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedShardNames: ["east"],
    expectedReturned: 10,
    maxDocsExamined: 10,
  },
  {
    name: "ranged_point_west",
    collection: "ranged",
    shardKey: { deviceId: 1 },
    filterLabel: "{deviceId: Long(6000)}",
    filter: { deviceId: Long(6000) },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedShardNames: ["west"],
    expectedReturned: 10,
    maxDocsExamined: 10,
  },
  {
    name: "ranged_range_east_lte_100",
    collection: "ranged",
    shardKey: { deviceId: 1 },
    filterLabel: "{deviceId: {$lte: Long(100)}}",
    filter: { deviceId: { $lte: Long(100) } },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedShardNames: ["east"],
    expectedReturned: 1000,
    maxDocsExamined: 1000,
  },
  {
    name: "ranged_range_west_gte_9901",
    collection: "ranged",
    shardKey: { deviceId: 1 },
    filterLabel: "{deviceId: {$gte: Long(9901)}}",
    filter: { deviceId: { $gte: Long(9901) } },
    expectedRouting: "targeted",
    expectedShards: 1,
    expectedShardNames: ["west"],
    expectedReturned: 1000,
    maxDocsExamined: 1000,
  },
  {
    name: "ranged_non_shard_key_proc",
    collection: "ranged",
    shardKey: { deviceId: 1 },
    filterLabel: "{procedureId: proc}",
    filter: { procedureId: proc },
    expectedRouting: "scatter-gather",
    expectedShards: 2,
    expectedShardNames: ["east", "west"],
    expectedReturned: 100000,
    minDocsExamined: 100000,
  },
];

const checks = [];
let passed = 0;
let failed = 0;

for (const c of cases) {
  const res = runExplain(c.collection, c.filter);
  const errors = [];

  if (res.routing !== c.expectedRouting) {
    errors.push(`routing=${res.routing}, ожидалось ${c.expectedRouting}`);
  }
  if (res.shards.length !== c.expectedShards) {
    errors.push(`shards.length=${res.shards.length}, ожидалось ${c.expectedShards}`);
  }
  if (c.expectedRouting === "targeted" && res.stage !== "SINGLE_SHARD") {
    errors.push(`stage=${res.stage}, ожидалось SINGLE_SHARD`);
  }
  if (c.expectedShardNames) {
    const exp = [...c.expectedShardNames].sort();
    if (JSON.stringify(res.shards) !== JSON.stringify(exp)) {
      errors.push(`shards=${JSON.stringify(res.shards)}, ожидалось ${JSON.stringify(exp)}`);
    }
  }
  if (res.nReturned !== c.expectedReturned) {
    errors.push(`nReturned=${res.nReturned}, ожидалось ${c.expectedReturned}`);
  }
  if (c.maxDocsExamined !== undefined && res.totalDocsExamined > c.maxDocsExamined) {
    errors.push(`totalDocsExamined=${res.totalDocsExamined} > ${c.maxDocsExamined}`);
  }
  if (c.minDocsExamined !== undefined && res.totalDocsExamined < c.minDocsExamined) {
    errors.push(`totalDocsExamined=${res.totalDocsExamined} < ${c.minDocsExamined}`);
  }

  const ok = errors.length === 0;
  if (ok) passed += 1;
  else failed += 1;

  checks.push({
    name: c.name,
    collection: c.collection,
    shardKey: c.shardKey,
    filter: c.filterLabel,
    expectedRouting: c.expectedRouting,
    actualRouting: res.routing,
    stage: res.stage,
    shards: res.shards,
    nReturned: res.nReturned,
    totalDocsExamined: res.totalDocsExamined,
    executionTimeMillis: res.executionTimeMillis,
    ok,
    errors,
  });
}

const report = {
  status: failed === 0 ? "PASS" : "FAIL",
  total: checks.length,
  passed,
  failed,
  checks,
};

print(JSON.stringify(report, null, 2));
if (failed > 0) {
  quit(1);
}
