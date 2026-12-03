-- v3.8: ai_reader can read the seven ai_reports views and nothing else.
\set ON_ERROR_STOP 1
do $$
declare v text; ok boolean;
begin
  -- the views answer as ai_reader
  set local role ai_reader;
  perform count(*) from ai_reports.fleet_status;
  perform count(*) from ai_reports.open_rentals;
  perform count(*) from ai_reports.returned_unsettled;
  perform count(*) from ai_reports.daily_cash;
  perform count(*) from ai_reports.open_fines;
  perform count(*) from ai_reports.open_invoices;
  perform count(*) from ai_reports.open_maintenance;
  reset role;

  -- everything else is refused
  foreach v in array array[
    'select 1 from public.customers limit 1',
    'select 1 from public.profiles limit 1',
    'select 1 from public.activity_log limit 1',
    'update public.vehicles set status = status',
    'delete from public.payments',
    'create table ai_reports.x (a int)',
    'select public.delete_payment(gen_random_uuid(), ''x'')'
  ] loop
    ok := false;
    begin
      set local role ai_reader;
      execute v;
    exception when insufficient_privilege then ok := true;
    end;
    reset role;
    if not ok then raise exception 'ai_reader was allowed: %', v; end if;
  end loop;

  -- app users never see the views
  foreach v in array array['anon', 'authenticated'] loop
    ok := false;
    begin
      execute format('set local role %I', v);
      perform count(*) from ai_reports.fleet_status;
    exception when insufficient_privilege then ok := true;
    end;
    reset role;
    if not ok then raise exception '% can read ai_reports', v; end if;
  end loop;

  -- balances match the app's own rental_balances
  if exists (
    select 1 from ai_reports.open_rentals o
      join public.rentals r on r.ref = o.ref
      join public.rental_balances b on b.rental_id = r.id
     where b.balance <> o.balance or b.deposit_held <> o.deposit_held
    union all
    select 1 from ai_reports.returned_unsettled o
      join public.rentals r on r.ref = o.ref
      join public.rental_balances b on b.rental_id = r.id
     where b.balance <> o.balance or b.deposit_held <> o.deposit_held) then
    raise exception 'ai_reports balances differ from rental_balances';
  end if;
  raise notice '12_ai_reports: ok';
end $$;
