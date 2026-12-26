-- Read-only. Salik, Darb and fines that a printed contract does not count yet, with the contract they belong to.
-- Run it in the Supabase SQL Editor. It changes nothing. One line "OK" = every charge is on its contract.
with cars as (
  select f.*, coalesce(f.vehicle_id, private.fine_vehicle(f.plate_code, f.plate_number)) as car
    from public.fines f where f.rental_id is null and f.past_rental_id is null and f.employee_id is null
), unlinked as (
  select c.*, l.rental_id as belongs_to
    from cars c cross join lateral (
      select x.rental_id from private.rental_legs(c.car) x
       where c.occurred_at >= x.from_at and c.occurred_at <= x.to_at order by x.from_at desc limit 1) l
), found as (
  select 1 as sort, case when u.status in ('new','unmatched') then 'Not linked yet: press "Match to rentals" on Fines & Salik'
              else 'Not linked, status "' || u.status || '": edit it, set the status to "new", then press "Match to rentals"' end as what_to_do,
         u.belongs_to as rental_id, u.kind, u.occurred_at, u.location, u.reference, u.amount, u.status
    from unlinked u
  union all
  select 2, 'On the contract, but status "' || f.status || '", so shown outside its total', f.rental_id, f.kind, f.occurred_at, f.location, f.reference, f.amount, f.status
    from public.fines f where f.rental_id is not null and f.invoice_id is null and f.status <> 'charged'
), summary as (
  select 0 as sort, case when (select count(*) from found) = 0 then 'OK: every charge is on its contract'
                         else (select count(*) from found) || ' charge(s) to look at, listed below' end as what_to_do
)
select s.what_to_do, null::text as contract, null::text as customer, null::text as kind, null::text as occurred, null::text as location,
       null::text as reference, null::numeric as amount, null::text as status, s.sort, null::timestamptz as at from summary s
union all
select f.what_to_do, r.ref, c.full_name, f.kind, to_char(f.occurred_at at time zone 'Asia/Dubai', 'DD/MM/YYYY HH24:MI'), f.location,
       f.reference, f.amount, f.status, f.sort, f.occurred_at
  from found f left join public.rentals r on r.id = f.rental_id left join public.customers c on c.id = r.customer_id
 order by sort, contract, at;
