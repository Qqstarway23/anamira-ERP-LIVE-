-- Past rentals: rentals that happened before the ERP (for example the old Google Sheet).
-- They are kept only so traffic fines and Salik from those dates can be charged to the right
-- customer. They are NOT rentals: no invoice, no payment, no journal, no change to the car.

create table if not exists public.past_rentals (
  id          uuid primary key default gen_random_uuid(),
  ref         text not null default '',
  customer_id uuid not null references public.customers(id),
  vehicle_id  uuid not null references public.vehicles(id),
  from_at     timestamptz not null,
  to_at       timestamptz not null,
  note        text not null default '',
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  check (to_at >= from_at)
);
create unique index if not exists past_rentals_ref_uq on public.past_rentals (ref) where ref <> '';
create index if not exists past_rentals_vehicle_idx on public.past_rentals (vehicle_id, from_at);

alter table public.past_rentals enable row level security;
drop policy if exists past_rentals_read on public.past_rentals;
drop policy if exists past_rentals_delete on public.past_rentals;
create policy past_rentals_read on public.past_rentals for select to authenticated using ((select private.is_member()));
create policy past_rentals_delete on public.past_rentals for delete to authenticated using ((select private.has_role('admin')));
-- Rows are added only through public.import_past_rentals().

drop trigger if exists past_rentals_log on public.past_rentals;
create trigger past_rentals_log after insert or update or delete on public.past_rentals
  for each row execute function private.log_change();

alter table public.fines add column if not exists past_rental_id uuid references public.past_rentals(id) on delete set null;

-- Same as 20261211000001, plus: when no ERP rental covers the time, a past rental does.
create or replace function private.match_fines_core() returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; f record; v uuid; r_id uuid; c_id uuid; m_emp uuid; p_id uuid; s public.settings;
begin
  select * into s from public.settings limit 1;
  for f in select * from public.fines where status in ('new','unmatched') for update loop
    v := private.fine_vehicle(f.plate_code, f.plate_number); r_id := null; c_id := null; m_emp := null; p_id := null;
    if v is null then
      update public.fines set status = 'unmatched' where id = f.id;
    else
      select l.rental_id, l.customer_id into r_id, c_id from private.rental_legs(v) l
       where f.occurred_at >= l.from_at and f.occurred_at <= l.to_at
       order by l.from_at desc limit 1;
      if r_id is null then
        select pr.id, pr.customer_id into p_id, c_id from public.past_rentals pr
         where pr.vehicle_id = v and f.occurred_at >= pr.from_at and f.occurred_at <= pr.to_at
         order by pr.from_at desc limit 1;
      end if;
      if r_id is not null or p_id is not null then
        update public.fines set vehicle_id = v, rental_id = r_id, past_rental_id = p_id, customer_id = c_id, employee_id = null, status = 'charged',
               admin_fee = case when f.kind in ('salik','darb','mall_parking') then s.salik_fee
                                else round(f.amount * s.fine_fee_pct / 100, 2) end
         where id = f.id;
      else
        select mv.employee_id into m_emp from public.movements mv
         where mv.vehicle_id = v and f.occurred_at >= mv.out_at and f.occurred_at <= coalesce(mv.in_at, now())
         order by mv.out_at desc limit 1;
        if m_emp is not null then
          update public.fines set vehicle_id = v, employee_id = m_emp, rental_id = null, past_rental_id = null, customer_id = null,
                 status = 'employee', admin_fee = 0 where id = f.id;
        else
          update public.fines set vehicle_id = v, past_rental_id = null, status = 'company', admin_fee = 0 where id = f.id;
        end if;
      end if;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- rows: [{ref, customer_name, phone, id_number, plate_code, plate_number, start, end, note}]
-- start / end are timestamps (the screen turns a bare date into 00:00 / 23:59 Dubai time).
create or replace function public.import_past_rentals(rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  x jsonb; r_ref text; nm text; ph text; idn text; v uuid; c uuid; a timestamptz; b timestamptz; k int;
  n_all int := 0; n_in int := 0; n_dup int := 0; n_bad int := 0; n_car int := 0; n_erp int := 0; n_cust int := 0; n_charged int;
  before_charged int;
begin
  if not private.has_role('admin','manager','accountant') then
    raise exception 'Only admin, manager or accountant can import past rentals';
  end if;
  if jsonb_typeof(rows) <> 'array' then raise exception 'rows must be a JSON array'; end if;
  if jsonb_array_length(rows) > 2000 then raise exception 'Import at most 2000 rows at a time'; end if;
  select count(*) into before_charged from public.fines where status = 'charged';

  for x in select * from jsonb_array_elements(rows) loop
    n_all := n_all + 1;
    begin
      r_ref := left(trim(coalesce(x->>'ref', '')), 40);
      nm  := left(regexp_replace(trim(coalesce(x->>'customer_name', '')), '\s+', ' ', 'g'), 200);
      ph  := regexp_replace(coalesce(x->>'phone', ''), '\D', '', 'g');
      idn := regexp_replace(upper(coalesce(x->>'id_number', '')), '[^A-Z0-9]', '', 'g');
      a := nullif(x->>'start', '')::timestamptz;
      b := nullif(x->>'end', '')::timestamptz;
      if nm = '' or a is null or b is null or b < a then n_bad := n_bad + 1; continue; end if;
      v := private.fine_vehicle(left(private.norm_plate(x->>'plate_code'), 4), left(private.norm_plate(x->>'plate_number'), 10));
      if v is null then n_car := n_car + 1; continue; end if;
      if (r_ref <> '' and exists (select 1 from public.past_rentals p where p.ref = r_ref))
         or exists (select 1 from public.past_rentals p where p.vehicle_id = v and p.from_at = a) then
        n_dup := n_dup + 1; continue;
      end if;
      -- already entered in the ERP as a real rental of that car on those dates: nothing to add
      if exists (select 1 from private.rental_legs(v) l where l.from_at <= b and l.to_at >= a) then
        n_erp := n_erp + 1; continue;
      end if;

      -- the customer: same ID number, then same phone, then the only customer with that name
      c := null;
      if length(idn) >= 5 then
        select id into c from public.customers
         where deleted_at is null and regexp_replace(upper(id_number), '[^A-Z0-9]', '', 'g') = idn limit 1;
      end if;
      if c is null and length(ph) >= 7 then
        select id into c from public.customers
         where deleted_at is null and right(regexp_replace(phone, '\D', '', 'g'), 9) = right(ph, 9) limit 1;
      end if;
      if c is null then
        select count(*), min(id::text)::uuid into k, c from public.customers
         where deleted_at is null and lower(regexp_replace(trim(full_name), '\s+', ' ', 'g')) = lower(nm);
        if k <> 1 then c := null; end if;
      end if;
      if c is null then
        insert into public.customers (full_name, phone, id_number, notes)
        values (nm, coalesce(x->>'phone', ''), coalesce(x->>'id_number', ''),
                'Imported from the old rental sheet' || case when r_ref <> '' then ' (' || r_ref || ')' else '' end)
        returning id into c;
        n_cust := n_cust + 1;
      end if;

      insert into public.past_rentals (ref, customer_id, vehicle_id, from_at, to_at, note)
      values (r_ref, c, v, a, b, left(coalesce(x->>'note', ''), 500));
      n_in := n_in + 1;

      -- fines on that car in that period that went to the company (or were never matched) get another look
      update public.fines set status = 'new'
       where vehicle_id = v and status in ('company','unmatched') and invoice_id is null
         and occurred_at between a and b;
    exception when others then
      n_bad := n_bad + 1;
    end;
  end loop;

  perform private.match_fines_core();
  select count(*) - before_charged into n_charged from public.fines where status = 'charged';
  return jsonb_build_object('received', n_all, 'inserted', n_in, 'duplicates', n_dup, 'invalid', n_bad,
                            'no_car', n_car, 'in_erp', n_erp, 'customers_created', n_cust, 'fines_charged', n_charged);
end $$;

revoke all on function public.import_past_rentals(jsonb) from public, anon;
grant execute on function public.import_past_rentals(jsonb) to authenticated;

-- Make the new function visible to the website straight away.
notify pgrst, 'reload schema';
