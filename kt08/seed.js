const demo=db.getSiblingDB("transport_inspections")
demo.procedures.insertOne({_id:ObjectId("000000000000000000000001"),title:"Связь",steps:["ping"]})
demo.symptoms.insertOne({_id:ObjectId("000000000000000000000002"),label:"Нет ответа"})
demo.inspections.createIndex({deviceId:1,observedAt:-1})
