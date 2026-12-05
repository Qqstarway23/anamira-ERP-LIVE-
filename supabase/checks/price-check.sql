-- Anamira ERP · v3.7.2 price check (READ-ONLY: it changes nothing)
-- Lists every rental agreement whose daily rate is not the price list that applies to it TODAY:
-- the customer's own tariff card for the car's group, else the group's standard card, else the car's own
-- daily / weekly / monthly price (the cheapest that fits the number of days, like the New rental form).
-- Note: an older agreement can differ only because the car's price changed later. Judge those by date.
-- Run it in Supabase → SQL Editor. Cancelled agreements are left out.
with r as (
  select r.*, greatest(1, ((r.end_at at time zone 'Asia/Dubai')::date - (r.start_at at time zone 'Asia/Dubai')::date) + 1) as plan_days   -- v3.9: handover day = day 1
  from public.rentals r where r.status <> 'cancelled'
), priced as (
  select r.ref, r.status, c.full_name as customer, c.created_at::date as customer_since,
         v.plate_code || ' ' || v.plate_number as plate, v.make || ' ' || v.model as car,
         r.start_at::date as start_day, r.plan_days, r.daily_rate as agreed_rate, r.price_includes_vat as agreed_incl_vat,
         coalesce(tc.name, 'car price') as price_source,
         coalesce(tc.daily_rate, v.daily_rate) as list_daily,
         coalesce(tc.price_includes_vat, v.price_includes_vat) as list_incl_vat,
         (select round(min(x), 2) from unnest(array[
             nullif(coalesce(tc.daily_rate, v.daily_rate), 0),
             case when r.plan_days >= 7 then nullif(coalesce(tc.weekly_rate, v.weekly_rate), 0) / 7 end,
             case when r.plan_days >= 28 then nullif(coalesce(tc.monthly_rate, v.monthly_rate), 0) / 30 end]) x) as list_rate,
         r.total
  from r
  join public.vehicles v on v.id = r.vehicle_id
  join public.customers c on c.id = r.customer_id
  left join lateral (
    select t.* from public.tariff_cards t
    where v.tariff_group_id is not null and t.tariff_group_id = v.tariff_group_id and t.active
      and t.valid_from <= r.start_at::date and (t.valid_to is null or t.valid_to >= r.start_at::date)
      and (t.customer_id is null or t.customer_id = r.customer_id)
    order by (t.customer_id is null), t.created_at limit 1
  ) tc on true
)
select ref, status, customer, customer_since, plate, car, start_day, plan_days,
       agreed_rate, case when agreed_incl_vat then 'incl. VAT' else '+ VAT' end as agreed_vat,
       list_rate, case when list_incl_vat then 'incl. VAT' else '+ VAT' end as list_vat, price_source,
       round(agreed_rate - list_rate, 2) as difference_per_day, total
from priced
where list_rate is not null and (agreed_rate <> list_rate or agreed_incl_vat <> list_incl_vat)
order by start_day desc;
