for (const s of ["east","west"]) sh.addShard(s+"/"+s+":27017")
sh.stopBalancer()
const d=db.getSiblingDB("transport_inspections")
if(d.getCollectionNames().length) throw Error("Нужен пустой учебный стенд")
db.adminCommand({enableSharding:d.getName(),primaryShard:"east"})
load("/model/model.js")
const proc=d.procedures.insertOne({title:"Связь",steps:["ping"]}).insertedId
const symptoms=["Нет ответа","Задержка"].map(label=>d.symptoms.insertOne({label}).insertedId)
function check(ok){if(!ok) throw Error("Проверка не пройдена")}
function log(x){print(EJSON.stringify(x))}
for(const [name,key] of [["inspections","hashed"],["ranged",1]]){
 const c=d.getCollection(name), ns=d.getName()+"."+name
 sh.shardCollection(ns,{deviceId:key})
 if(key===1){
   sh.splitAt(ns,{deviceId:5001})
   sh.moveChunk(ns,{deviceId:6000},"west")
 }
 for(let b=0;b<100;b++){
   c.insertMany(Array.from({length:1000},(_,j)=>{
     const i=b*1000+j, fault=i%5===0
     return {_id:i,deviceId:Long(1+Math.floor(i/10)),procedureId:proc,
       observedAt:new Date(Date.UTC(2026,10,1)+60000*i),
       findings:[{step:"ping",outcome:fault?"fault":"pass",symptomIds:fault?[symptoms[i%2]]:[]}]}
   }))
   if(b===9||b===99){
     const distribution=c.aggregate([{$collStats:{count:{}}}]).toArray().map(({shard,count})=>({shard,count}))
     log({name,b,distribution})
     if(b===99) check(distribution.length===2&&distribution.every(x=>x.count>0))
   }
 }
 for(const [filter,n] of [[{deviceId:42},1],[{deviceId:{$lte:100}},key===1?1:2],[{procedureId:proc},2]]){
   const plan=c.find(filter).explain("executionStats")
   log({name,filter,plan})
   check(plan.queryPlanner.winningPlan.shards.length===n)
 }
}
load("/lab/reports.js")
