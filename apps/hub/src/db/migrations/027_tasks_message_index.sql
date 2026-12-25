-- Additive index only: no row changes, and older application versions remain compatible.
create index tasks_message_idx on tasks (message_id, seq);
