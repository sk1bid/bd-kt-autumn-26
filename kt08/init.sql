\i /m/001_schema.sql
\i /m/002_operations.sql
\i /m/003_reporting.sql
\i /m/004_integrity.sql
\i /m/005_batch_validation.sql
\i /seed.sql
CREATE TABLE transport.report_version(id boolean PRIMARY KEY CHECK(id), version uuid NOT NULL);
INSERT INTO transport.report_version VALUES(true,gen_random_uuid());
INSERT INTO transport.current_position(vehicle_id,installation_id,message_id,generated_at,latitude,longitude)
SELECT vehicle_id,id,gen_random_uuid(),now()-CASE WHEN vehicle_id=3 THEN interval '1 hour' ELSE interval '0' END,
55.03,82.92+0.001*vehicle_id FROM transport.device_installation;
