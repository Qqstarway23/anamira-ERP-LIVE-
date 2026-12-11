-- Fines plate matching (20261211000001). Run after 01_behaviour.sql and 02_fines_import.sql.
\set ON_ERROR_STOP 1
begin;
insert into public.vehicles (plate_code, plate_number, make, model) values
  ('CC', '91234', 'Ford', 'Mustang'), ('DD', '91235', 'Nissan', 'Sentra'), ('Q', '91235', 'Nissan', 'Sentra');
do $$
declare mustang uuid := (select id from public.vehicles where plate_number = '91234');
begin
  if private.fine_vehicle('CC', '91234') is distinct from mustang then raise exception 'FAIL exact plate'; end if;
  if private.fine_vehicle('DXB CC', '091234') is distinct from mustang then raise exception 'FAIL emirate word in code'; end if;
  if private.fine_vehicle('Dubai-CC', '91234') is distinct from mustang then raise exception 'FAIL emirate name in code'; end if;
  if private.fine_vehicle('Z', '91234') is distinct from mustang then raise exception 'FAIL unique number, wrong code'; end if;
  if private.fine_vehicle('', '91234') is distinct from mustang then raise exception 'FAIL no code'; end if;
  if private.fine_vehicle('Z', '91235') is not null then raise exception 'FAIL shared number with wrong code must stay unmatched'; end if;
  if private.fine_vehicle('Q', '91235') is null then raise exception 'FAIL shared number with right code'; end if;
  if private.fine_vehicle('A', '424242') is not null then raise exception 'FAIL unknown car'; end if;
  if private.fine_vehicle('A', '000') is not null then raise exception 'FAIL zeros only'; end if;
end $$;
-- an unmatched fine with a code spelled differently is matched by match_fines_core
insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount, status)
values ('traffic', 'PM-1', 'DXBCC', '91234', '2026-11-03T16:46:00+04:00', 390, 'unmatched');
select private.match_fines_core();
do $$ begin
  if (select status from public.fines where reference = 'PM-1') = 'unmatched' then raise exception 'FAIL re-match'; end if;
  if (select vehicle_id from public.fines where reference = 'PM-1') is distinct from (select id from public.vehicles where plate_number = '91234') then
    raise exception 'FAIL re-match car'; end if;
end $$;
rollback;
select 'PLATE MATCH TESTS PASSED';
