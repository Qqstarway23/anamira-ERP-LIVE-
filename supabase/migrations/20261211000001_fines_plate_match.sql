-- Fines matching: find the car even when the statement writes the plate a little differently from Fleet.
-- Before, a fine was "unmatched" unless plate code and number were both exactly as in Fleet, so a statement
-- (or an import file) with another code spelling ("DXB CC", "Dubai-CC", a missing or wrong letter) left the fine red
-- although the car is in the fleet. Now, in order:
--   1. same number and same code (as before);
--   2. same number, and the fine's code equals the car's code once emirate words are removed ("DXBCC" → "CC");
--   3. same number, and only one car in the fleet has that number (the code is then ignored).
-- A number shared by several cars with no code match stays unmatched, so nothing is charged to the wrong car.
-- Fines already "unmatched" are matched again at the end of this migration.

create or replace function private.plate_code_core(p text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(private.norm_plate(p),
    '^(DUBAI|DXB|DU|ABUDHABI|AUH|AD|SHARJAH|SHJ|SH|AJMAN|AJM|AJ|UMMALQUWAIN|UAQ|RASALKHAIMAH|RAK|FUJAIRAH|FUJ|FJ|PRIVATE|PVT)', '')
$$;

create or replace function private.fine_vehicle(p_code text, p_number text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid; n int;
begin
  if coalesce(ltrim(p_number, '0'), '') = '' then return null; end if;
  select id into v from public.vehicles
   where ltrim(plate_number, '0') = ltrim(p_number, '0')
     and (coalesce(p_code, '') = '' or private.norm_plate(plate_code) = private.norm_plate(p_code))
   order by created_at limit 1;
  if v is not null then return v; end if;
  select id into v from public.vehicles
   where ltrim(plate_number, '0') = ltrim(p_number, '0')
     and private.plate_code_core(plate_code) = private.plate_code_core(p_code) and private.plate_code_core(p_code) <> ''
   order by created_at limit 1;
  if v is not null then return v; end if;
  select count(*), min(id::text)::uuid into n, v from public.vehicles where ltrim(plate_number, '0') = ltrim(p_number, '0');
  return case when n = 1 then v end;
end $$;

-- Same as 20261126000001, with the car found by private.fine_vehicle().
create or replace function private.match_fines_core() returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; f record; v uuid; r_id uuid; c_id uuid; m_emp uuid; s public.settings;
begin
  select * into s from public.settings limit 1;
  for f in select * from public.fines where status in ('new','unmatched') for update loop
    v := private.fine_vehicle(f.plate_code, f.plate_number); r_id := null; c_id := null; m_emp := null;
    if v is null then
      update public.fines set status = 'unmatched' where id = f.id;
    else
      select l.rental_id, l.customer_id into r_id, c_id from private.rental_legs(v) l
       where f.occurred_at >= l.from_at and f.occurred_at <= l.to_at
       order by l.from_at desc limit 1;
      if r_id is not null then
        update public.fines set vehicle_id = v, rental_id = r_id, customer_id = c_id, employee_id = null, status = 'charged',
               admin_fee = case when f.kind in ('salik','darb','mall_parking') then s.salik_fee
                                else round(f.amount * s.fine_fee_pct / 100, 2) end
         where id = f.id;
      else
        select mv.employee_id into m_emp from public.movements mv
         where mv.vehicle_id = v and f.occurred_at >= mv.out_at and f.occurred_at <= coalesce(mv.in_at, now())
         order by mv.out_at desc limit 1;
        if m_emp is not null then
          update public.fines set vehicle_id = v, employee_id = m_emp, rental_id = null, customer_id = null,
                 status = 'employee', admin_fee = 0 where id = f.id;
        else
          update public.fines set vehicle_id = v, status = 'company', admin_fee = 0 where id = f.id;
        end if;
      end if;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function private.plate_code_core(text), private.fine_vehicle(text, text) from public, anon, authenticated;

-- Match the fines that are red now.
select private.match_fines_core();

-- Make the change visible to the website straight away.
notify pgrst, 'reload schema';
