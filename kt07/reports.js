const source=db.getSiblingDB("transport_inspections")
const faults=[{$unwind:"$findings"},{$match:{"findings.outcome":"fault"}}]
const counts=[...faults,{$unwind:"$findings.symptomIds"},
 {$group:{_id:"$findings.symptomIds",count:{$sum:1}}},
 {$lookup:{from:"symptoms",localField:"_id",foreignField:"_id",as:"s"}},
 {$unwind:"$s"},{$project:{label:"$s.label",count:1}},{$sort:{count:-1,_id:1}}]
function runReport(p){return source.inspections.aggregate(p).toArray()}
const labels=runReport(counts)
const summary=runReport([{$facet:{
 total:[{$count:"n"}],faulty:[{$match:{"findings.outcome":"fault"}},{$count:"n"}]
}}])[0]
const repeated=runReport([{$match:{"findings.outcome":"fault"}},
 {$group:{_id:{p:"$procedureId",d:"$deviceId"},n:{$sum:1}}},
 {$match:{n:{$gte:2}}},{$group:{_id:"$_id.p",devices:{$sum:1}}},
 {$lookup:{from:"procedures",localField:"_id",foreignField:"_id",as:"p"}},
 {$unwind:"$p"},{$project:{title:"$p.title",devices:1}}])
function rebuild(){
 const started=new Date(), tmp="build_"+new ObjectId().toHexString()
 source.createCollection(tmp)
 runReport([...counts,{$set:{started}},{$merge:tmp}])
 source.getCollection(tmp).renameCollection("symptomTotals",true)
}
rebuild()
source.symptomTotals.insertOne({_id:"obsolete"})
rebuild()
const saved=source.symptomTotals.find().toArray()
print(EJSON.stringify({labels,summary,repeated,saved}))
if(labels.length!==2||saved.length!==2||!saved.every(x=>x.count===10000)||
 summary.total[0].n!==100000||summary.faulty[0].n!==20000||repeated[0].devices!==10000)
 throw Error("Неверный результат")
