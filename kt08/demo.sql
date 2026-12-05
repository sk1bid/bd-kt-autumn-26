UPDATE transport.current_position SET generated_at=now(),revision=revision+1,
message_id=gen_random_uuid() WHERE vehicle_id IN (1,2);
