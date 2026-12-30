-- v3.43: an admin (not the super admin) edits a posted voucher and the ledger follows; an accountant cannot.
-- Run from the supabase/ folder after 01..31.
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
create temp table t32 (k text primary key, id uuid);
grant all on t32 to authenticated;
-- net posted amount per account subtype of one voucher (an entry and its reversal add up to zero)
create or replace function pg_temp.net(v uuid, sub text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
    join public.accounts a on a.id = l.account_id
   where j.source_type = 'voucher' and j.source_id = v::text and j.status in ('posted','reversed') and a.subtype = sub $$;
grant execute on function pg_temp.net(uuid, text) to authenticated;

do $$ begin
  if not exists (select 1 from public.profiles p join auth.users u on u.id = p.id
                  where u.email = 'admin2@x.test' and p.role = 'admin' and p.active and not p.is_super_admin and not p.view_only) then
    raise exception 'FAIL setup: admin2 is not a plain active admin';
  end if;
end $$;

-- 1. the accountant posts a voucher, and still cannot change its amount
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare s uuid; b uuid; v uuid; begin
  insert into public.suppliers (name) values ('Voucher Edit Garage') returning id into s;
  insert into public.bills (supplier_id, bill_no, category, amount, vat) values (s, 'VE-1', 'maintenance', 300, 0) returning id into b;
  insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount) values ('payment','supplier',s,'bill','bank',500) returning id into v;
  insert into public.allocations (voucher_id, bill_id, amount) values (v, b, 300);
  insert into t32 values ('sup', s), ('bill', b), ('v', v);
  begin update public.vouchers set amount = 400 where id = v; raise exception 'FAIL accountant edits a posted voucher';
  exception when raise_exception then if sqlerrm not like '%only its note%' then raise; end if; end;
  update public.vouchers set note = 'note is fine' where id = v;
end $$;
reset role;

-- 2. a plain admin corrects amount, date and method: same number, still posted, ledger follows
select pg_temp.as_user('admin2@x.test'); set role authenticated;
do $$ declare id0 uuid := (select id from t32 where k='v'); o public.vouchers; n public.vouchers; begin
  select * into o from public.vouchers where id = id0;
  if pg_temp.net(id0, 'payable') <> o.amount or pg_temp.net(id0, 'bank') <> -o.amount then raise exception 'FAIL setup ledger'; end if;
  update public.vouchers set amount = 450, method = 'cash', paid_on = paid_on - 1 where id = id0;
  select * into n from public.vouchers where id = id0;
  if (n.ref, n.status, n.amount_base, n.created_by) is distinct from (o.ref, 'posted'::text, 450::numeric, o.created_by) then raise exception 'FAIL voucher after edit'; end if;
  if pg_temp.net(id0, 'payable') <> 450 or pg_temp.net(id0, 'bank') <> 0 or pg_temp.net(id0, 'cash') <> -450 then
    raise exception 'FAIL ledger after edit % % %', pg_temp.net(id0, 'payable'), pg_temp.net(id0, 'bank'), pg_temp.net(id0, 'cash'); end if;
  -- rules that stay
  begin update public.vouchers set amount = 200 where id = id0; raise exception 'FAIL below allocated';
  exception when raise_exception then if sqlerrm not like '%allocated to bills for more%' then raise; end if; end;
  begin update public.vouchers set supplier_id = (select id from public.suppliers where id <> o.supplier_id limit 1) where id = id0; raise exception 'FAIL supplier change';
  exception when raise_exception then if sqlerrm not like '%remove the allocations first%' then raise; end if; end;
  perform public.voucher_action(id0, 'cancel', 'test');
  begin update public.vouchers set amount = 460 where id = id0; raise exception 'FAIL cancelled voucher edited';
  exception when raise_exception then if sqlerrm not like '%cancelled and cannot be changed%' then raise; end if; end;
  -- delete works for an admin too
  delete from public.vouchers where id = id0;
  if exists (select 1 from public.vouchers where id = id0) then raise exception 'FAIL admin delete voucher'; end if;
  delete from public.bills where id = (select id from t32 where k='bill');
  if exists (select 1 from public.bills where id = (select id from t32 where k='bill')) then raise exception 'FAIL admin delete bill'; end if;
end $$;
reset role;
select pg_temp.as_user(null);
\echo 32_admin_edit_vouchers: all passed
