-- Anamira Car Rental v3.4: number checks.
--
-- The app now points at numbers that look entered twice or do not add up (VAT, totals, payments above the total,
-- ledger entries with a different amount, an unbalanced trial balance). The checks run in the browser on data the
-- person may already see, so they need nothing from the database.
--
-- This file only lets a reviewer mark a reminder "OK" for the whole team: settings.checks_ok holds the marked
-- checks, and set_check_ok() (admin, manager or accountant) adds or removes one. Without it the app keeps the
-- marks on the reviewer's own device. Safe to run more than once; it changes no amounts.

alter table public.settings add column if not exists checks_ok jsonb not null default '{}'::jsonb;

create or replace function public.set_check_ok(p_key text, p_ok boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb; who text;
begin
  if not private.has_role('admin','manager','accountant') then
    raise exception 'Only an admin, manager or accountant can mark a number check as OK';
  end if;
  if p_key is null or length(p_key) = 0 or length(p_key) > 400 then raise exception 'Invalid check'; end if;
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();
  if p_ok then
    update public.settings
       set checks_ok = checks_ok || jsonb_build_object(p_key, jsonb_build_object('by', coalesce(who, ''), 'at', now()))
     where id returning checks_ok into v;
  else
    update public.settings set checks_ok = checks_ok - p_key where id returning checks_ok into v;
  end if;
  -- keep the list small: forget the oldest marks beyond 2,000
  if (select count(*) from jsonb_object_keys(v)) > 2000 then
    update public.settings s set checks_ok = (
      select coalesce(jsonb_object_agg(k, e), '{}'::jsonb) from (
        select k, e from jsonb_each(s.checks_ok) as x(k, e) order by e->>'at' desc limit 2000) y)
     where id returning checks_ok into v;
  end if;
  return v;
end $$;
revoke all on function public.set_check_ok(text, boolean) from public, anon;
grant execute on function public.set_check_ok(text, boolean) to authenticated;
