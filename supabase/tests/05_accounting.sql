-- v3.0 accounting: ledger integrity, automatic posting, allocations, approvals, periods, currencies, VAT, assets, access rules.
-- Run after 01..04 (reuses their users and data).
\set ON_ERROR_STOP 1
create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email=e), ''), false);
  perform set_config('request.jwt.claim.role', case when e is null then 'anon' else 'authenticated' end, false);
end $$;
grant execute on function pg_temp.as_user(text) to anon, authenticated;
-- the live posting of a document, and the whole ledger's health
create or replace function pg_temp.live(t text, i uuid) returns uuid language sql as $$
  select id from public.journals where source_type = t and source_id = i::text and status = 'posted' and reversal_of is null $$;
create or replace function pg_temp.acct_bal(p_code text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
   join public.accounts a on a.id = l.account_id where a.code = p_code and j.status in ('posted','reversed') $$;
create or replace function pg_temp.check_ledger(label text) returns void language plpgsql as $$
declare n int;
begin
  if (select coalesce(sum(debit), 0) - coalesce(sum(credit), 0) from public.journal_lines l join public.journals j on j.id = l.journal_id
       where j.status in ('posted','reversed')) <> 0 then raise exception 'FAIL % ledger out of balance', label; end if;
  select count(*) into n from (select j.id from public.journals j join public.journal_lines l on l.journal_id = j.id
     where j.status in ('posted','reversed') group by j.id having sum(l.debit) <> sum(l.credit)) x;
  if n > 0 then raise exception 'FAIL % % unbalanced journals', label, n; end if;
  select count(*) into n from (select source_type, source_id from public.journals where status = 'posted' and reversal_of is null
     and source_type <> 'manual' group by 1, 2 having count(*) > 1) x;
  if n > 0 then raise exception 'FAIL % duplicate postings', label; end if;
  if exists (select 1 from public.journals r join public.journals o on o.id = r.reversal_of where o.status <> 'reversed' or o.reversed_by <> r.id) then
    raise exception 'FAIL % reversal links', label; end if;
end $$;
grant execute on function pg_temp.live(text, uuid), pg_temp.acct_bal(text), pg_temp.check_ledger(text) to authenticated;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000f','manager2@x.test') on conflict do nothing;
update public.profiles set role='manager', active=true where email='manager2@x.test';
update public.settings set approval_limit = 10000;

-- 0. installation posted what already existed: every closed agreement, open invoice and payment, once
do $$ declare n int; before int; begin
  perform pg_temp.check_ledger('install');
  if exists (select 1 from public.rentals r where r.status = 'returned' and r.total > 0 and pg_temp.live('rental', r.id) is null) then raise exception 'FAIL returned rental not posted'; end if;
  if exists (select 1 from public.rentals r where r.status <> 'returned' and pg_temp.live('rental', r.id) is not null) then raise exception 'FAIL open rental posted'; end if;
  if exists (select 1 from public.invoices i where i.status = 'open' and i.total > 0 and pg_temp.live('invoice', i.id) is null) then raise exception 'FAIL open invoice not posted'; end if;
  if exists (select 1 from public.payments p where pg_temp.live('payment', p.id) is null) then raise exception 'FAIL payment not posted'; end if;
  if exists (select 1 from public.vouchers v where pg_temp.live('voucher', v.id) is null) then raise exception 'FAIL voucher not posted'; end if;
  -- the customer receivable in the ledger equals what the documents say
  if pg_temp.acct_bal('1100') <> (select coalesce(sum(r.total), 0) from public.rentals r where r.status = 'returned')
                               + (select coalesce(sum(total), 0) from public.invoices where status = 'open')
                               - (select coalesce(sum(case kind when 'payment' then amount_base when 'refund' then -amount_base else 0 end), 0) from public.payments) then
    raise exception 'FAIL receivable % does not match documents', pg_temp.acct_bal('1100'); end if;
  select count(*) into before from public.journals;
  perform private.gl_post_all();
  if (select count(*) from public.journals) <> before then raise exception 'FAIL posting twice created entries'; end if;
end $$;

-- 1. anon, pending and agents cannot read or write the ledger
set role anon;
do $$ begin
  begin perform * from public.journals; raise exception 'FAIL anon journals'; exception when insufficient_privilege then null; end;
  begin perform public.gl_balances(); raise exception 'FAIL anon balances'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ begin
  if exists (select 1 from public.journals) or exists (select 1 from public.journal_lines) then raise exception 'FAIL agent reads journals'; end if;
  if not exists (select 1 from public.accounts) then raise exception 'FAIL agent should see account names (cash account pick list)'; end if;
  begin perform public.gl_balances(); raise exception 'FAIL agent balances'; exception when raise_exception then if sqlerrm not like 'Your role%' then raise; end if; end;
  begin perform public.save_journal('{"entry_date":"2026-11-01","lines":[{},{}]}'); raise exception 'FAIL agent journal'; exception when raise_exception then if sqlerrm not like 'Your role%' then raise; end if; end;
  begin insert into public.accounts (code, name, type) values ('9999','Hack','asset'); raise exception 'FAIL agent account'; exception when insufficient_privilege then null; end;
  begin insert into public.journals (entry_date) values (current_date); raise exception 'FAIL agent insert journal'; exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 2. manual journal entries: draft, balance check, post, frozen once posted, reversal
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare r jsonb; jid uuid; furn uuid := (select id from public.accounts where code='1510'); cash uuid := (select id from public.accounts where code='1010');
           cap uuid := (select id from public.accounts where code='3100'); hdr uuid := (select id from public.accounts where code='1000'); rev uuid; b0 numeric;
begin
  b0 := pg_temp.acct_bal('1510');
  -- unbalanced draft can be saved but not posted
  r := public.save_journal(jsonb_build_object('entry_date','2026-11-20','reference','INV-77','description','Office furniture',
         'lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',5000), jsonb_build_object('account_id',cash,'credit',4999))));
  jid := (r->>'id')::uuid;
  if r->>'status' <> 'draft' or r->>'ref' !~ '^JV-\d+$' then raise exception 'FAIL draft %', r; end if;
  begin perform public.save_journal(jsonb_build_object('id',jid,'action','post','entry_date','2026-11-20',
         'lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',5000), jsonb_build_object('account_id',cash,'credit',4999))));
    raise exception 'FAIL unbalanced posted'; exception when raise_exception then if sqlerrm not like '%not balanced%' then raise; end if; end;
  begin perform public.save_journal(jsonb_build_object('id',jid,'action','post','entry_date','2026-11-20',
         'lines', jsonb_build_array(jsonb_build_object('account_id',hdr,'debit',5000), jsonb_build_object('account_id',cash,'credit',5000))));
    raise exception 'FAIL heading account posted'; exception when raise_exception then if sqlerrm not like '%heading%' then raise; end if; end;
  begin perform public.save_journal(jsonb_build_object('id',jid,'action','post','entry_date','2026-11-20',
         'lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',5000,'credit',5000), jsonb_build_object('account_id',cash,'credit',5000))));
    raise exception 'FAIL two-sided line'; exception when raise_exception then if sqlerrm not like '%either a debit or a credit%' then raise; end if; end;
  -- the furniture example from the request: Dr Furniture 5,000 / Cr Cash 5,000
  r := public.save_journal(jsonb_build_object('id',jid,'action','post','entry_date','2026-11-20','reference','INV-77','description','Office furniture',
         'lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',5000,'memo','Desks'), jsonb_build_object('account_id',cash,'credit',5000))));
  if r->>'status' <> 'posted' or (r->>'total')::numeric <> 5000 then raise exception 'FAIL post %', r; end if;
  if pg_temp.acct_bal('1510') - b0 <> 5000 then raise exception 'FAIL furniture balance'; end if;
  if (select posted_by from public.journals where id = jid) <> auth.uid() then raise exception 'FAIL posted_by'; end if;
  -- posted entries are frozen
  begin perform public.save_journal(jsonb_build_object('id',jid,'entry_date','2026-11-21','lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',1), jsonb_build_object('account_id',cash,'credit',1))));
    raise exception 'FAIL posted edited'; exception when raise_exception then if sqlerrm not like '%only drafts%' then raise; end if; end;
  begin perform public.delete_journal(jid); raise exception 'FAIL posted deleted'; exception when raise_exception then if sqlerrm not like '%only drafts can be deleted%' then raise; end if; end;
  begin update public.journals set description = 'x' where id = jid; raise exception 'FAIL direct update'; exception when insufficient_privilege then null; end;
  begin delete from public.journal_lines where journal_id = jid; raise exception 'FAIL direct line delete'; exception when insufficient_privilege then null; end;
  -- reversal needs a reason, then nets to zero
  begin perform public.reverse_journal(jid, null, ''); raise exception 'FAIL reversal without reason'; exception when raise_exception then if sqlerrm not like '%reason%' then raise; end if; end;
  rev := public.reverse_journal(jid, null, 'Booked twice');
  if (select status from public.journals where id = jid) <> 'reversed' or (select reversal_of from public.journals where id = rev) <> jid then raise exception 'FAIL reversal state'; end if;
  if pg_temp.acct_bal('1510') <> b0 then raise exception 'FAIL reversal did not net to zero'; end if;
  begin perform public.reverse_journal(jid, null, 'again'); raise exception 'FAIL reversed twice'; exception when raise_exception then if sqlerrm not like '%cannot be reversed%' then raise; end if; end;
  begin perform public.reverse_journal(rev, null, 'again'); raise exception 'FAIL reversal reversed'; exception when raise_exception then if sqlerrm not like '%itself a reversal%' then raise; end if; end;
  -- a draft can be deleted
  r := public.save_journal(jsonb_build_object('entry_date','2026-11-20','lines', jsonb_build_array(jsonb_build_object('account_id',furn,'debit',10), jsonb_build_object('account_id',cap,'credit',10))));
  perform public.delete_journal((r->>'id')::uuid);
  if exists (select 1 from public.journals where id = (r->>'id')::uuid) then raise exception 'FAIL draft not deleted'; end if;
  -- an entry made from a document cannot be reversed by hand
  begin perform public.reverse_journal((select id from public.journals where source_type = 'payment' and status = 'posted' limit 1), null, 'x');
    raise exception 'FAIL document entry reversed by hand'; exception when raise_exception then if sqlerrm not like '%made from a document%' then raise; end if; end;
  perform pg_temp.check_ledger('manual');
end $$;
reset role;
-- even the database owner cannot change a posted line
do $$ begin
  begin update public.journal_lines set debit = debit + 1 where journal_id = (select id from public.journals where status = 'posted' limit 1);
    raise exception 'FAIL owner changed posted line'; exception when raise_exception then if sqlerrm not like '%cannot be changed%' then raise; end if; end;
  begin delete from public.journals where status = 'posted'; raise exception 'FAIL owner deleted posted'; exception when raise_exception then if sqlerrm not like '%only drafts%' then raise; end if; end;
end $$;

-- 3. approvals: above the limit an accountant's entry waits; a different manager approves; nobody approves their own
select pg_temp.as_user('acct@x.test'); set role authenticated;
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
do $$ declare r jsonb; cash uuid := (select id from public.accounts where code='1020'); cap uuid := (select id from public.accounts where code='3100'); begin
  r := public.save_journal(jsonb_build_object('action','post','entry_date','2026-11-20','description','Capital injection',
         'lines', jsonb_build_array(jsonb_build_object('account_id',cash,'debit',50000), jsonb_build_object('account_id',cap,'credit',50000))));
  if r->>'status' <> 'pending' then raise exception 'FAIL large entry not pending: %', r; end if;
  insert into t_ids values ('big', (r->>'id')::uuid);
  begin perform public.approve_journal((r->>'id')::uuid, true); raise exception 'FAIL accountant approved'; exception when raise_exception then if sqlerrm not like 'Only an admin or manager%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare r jsonb; cash uuid := (select id from public.accounts where code='1020'); cap uuid := (select id from public.accounts where code='3100'); begin
  if public.approve_journal((select id from t_ids where k='big'), true) <> 'posted' then raise exception 'FAIL approve'; end if;
  if (select approved_by from public.journals where id = (select id from t_ids where k='big')) <> auth.uid() then raise exception 'FAIL approved_by'; end if;
  -- a manager can draft and submit but not post, and cannot approve their own
  begin perform public.save_journal(jsonb_build_object('action','post','entry_date','2026-11-20','lines', jsonb_build_array(jsonb_build_object('account_id',cash,'debit',1), jsonb_build_object('account_id',cap,'credit',1))));
    raise exception 'FAIL manager posted'; exception when raise_exception then if sqlerrm not like 'Only an admin or accountant can post%' then raise; end if; end;
  r := public.save_journal(jsonb_build_object('action','submit','entry_date','2026-11-20','lines', jsonb_build_array(jsonb_build_object('account_id',cash,'debit',1), jsonb_build_object('account_id',cap,'credit',1))));
  if r->>'status' <> 'pending' then raise exception 'FAIL submit'; end if;
  begin perform public.approve_journal((r->>'id')::uuid, true); raise exception 'FAIL self approval'; exception when raise_exception then if sqlerrm not like 'Someone other than%' then raise; end if; end;
  insert into t_ids values ('mine', (r->>'id')::uuid);
end $$;
reset role;
select pg_temp.as_user('manager2@x.test'); set role authenticated;
do $$ begin
  if public.approve_journal((select id from t_ids where k='mine'), false, 'Wrong account') <> 'draft' then raise exception 'FAIL reject'; end if;
  if (select description from public.journals where id = (select id from t_ids where k='mine')) not like '%Rejected: Wrong account%' then raise exception 'FAIL reject note'; end if;
end $$;
reset role;

-- 4. customer payments: posted at once, follow edits, cancel reverses
select pg_temp.as_user('agent@x.test'); set role authenticated;
do $$ declare cid uuid; pid uuid; v uuid; rid uuid; begin
  insert into public.customers (full_name) values ('Ledger Customer') returning id into cid;
  insert into t_ids values ('cust', cid);
  select id into v from public.vehicles where status = 'available' order by plate_number limit 1;
  insert into public.rentals (customer_id, vehicle_id, start_at, end_at, daily_rate, status, odometer_out)
    values (cid, v, now() - interval '2 days', now() - interval '1 hour', 200, 'active', 1000) returning id into rid;
  insert into t_ids values ('rental', rid);
  if pg_temp.live('rental', rid) is not null then raise exception 'FAIL active rental posted'; end if;
  update public.rentals set status = 'returned', odometer_in = 1200, fuel_in = 'full' where id = rid;
  insert into public.payments (rental_id, customer_id, kind, method, amount) values (rid, cid, 'payment', 'card', 300) returning id into pid;
  insert into t_ids values ('pay', pid);
  begin insert into public.payments (customer_id, amount, status) values (cid, 1, 'cancelled'); raise exception 'FAIL agent set status'; exception when insufficient_privilege then null; end;
  begin insert into public.payments (customer_id, amount, amount_base) values (cid, 1, 999); raise exception 'FAIL agent set base'; exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ declare rid uuid := (select id from t_ids where k='rental'); pid uuid := (select id from t_ids where k='pay'); r public.rentals; j uuid; begin
  select * into r from public.rentals where id = rid;
  j := pg_temp.live('rental', rid);
  if j is null then raise exception 'FAIL returned rental not posted'; end if;
  if (select sum(debit) from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and a.code = '1100' and l.customer_id = r.customer_id) <> r.total
  or (select sum(credit) from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and a.code = '4100') <> r.subtotal
  or (select sum(credit) from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and a.code = '2200') <> r.vat then
    raise exception 'FAIL rental posting lines'; end if;
  if (select tax_base from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and a.code = '2200') <> r.subtotal then raise exception 'FAIL VAT base'; end if;
  if r.vehicle_id is distinct from (select vehicle_id from public.journal_lines where journal_id = j limit 1) then raise exception 'FAIL car on rental lines'; end if;
  -- card payment → card clearing / receivable
  j := pg_temp.live('payment', pid);
  if (select a.code from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and l.debit > 0) <> '1030'
  or (select a.code from public.journal_lines l join public.accounts a on a.id = l.account_id where l.journal_id = j and l.credit > 0) <> '1100' then raise exception 'FAIL payment posting'; end if;
end $$;
-- v3.9: changing or cancelling a payment is for the super admin only (12_super_admin_edits.sql tests the refusals).
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ declare pid uuid := (select id from t_ids where k='pay'); j1 uuid; j2 uuid; begin
  j1 := pg_temp.live('payment', pid);
  update public.payments set note = 'just a note' where id = pid;
  if pg_temp.live('payment', pid) <> j1 then raise exception 'FAIL note change re-posted'; end if;
  update public.payments set amount = 350 where id = pid;
  j2 := pg_temp.live('payment', pid);
  if j2 = j1 or (select status from public.journals where id = j1) <> 'reversed' or (select total from public.journals where id = j2) <> 350 then raise exception 'FAIL edit re-post'; end if;
  begin update public.payments set status = 'cancelled' where id = pid; raise exception 'FAIL direct cancel'; exception when insufficient_privilege then null; end;
  begin perform public.cancel_payment(pid, ' '); raise exception 'FAIL cancel without reason'; exception when raise_exception then if sqlerrm not like '%reason%' then raise; end if; end;
  perform public.cancel_payment(pid, 'Card declined');
  if pg_temp.live('payment', pid) is not null then raise exception 'FAIL cancelled payment still posted'; end if;
  if (select paid from public.rental_balances where rental_id = (select id from t_ids where k='rental')) <> 0 then raise exception 'FAIL cancelled payment still counted'; end if;
  begin update public.payments set amount = 1 where id = pid; raise exception 'FAIL cancelled edited'; exception when raise_exception then if sqlerrm not like '%cancelled%' then raise; end if; end;
  perform pg_temp.check_ledger('payments');
end $$;
reset role;

-- 5. advances and invoice allocation: advance → Customer advances; used on an invoice → receivable; no over-allocation
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare cid uuid := (select id from t_ids where k='cust'); adv uuid; inv uuid; inv2 uuid; al uuid; j uuid; b numeric; begin
  b := pg_temp.acct_bal('2300');
  insert into public.payments (customer_id, kind, method, amount) values (cid, 'advance', 'bank', 5000) returning id into adv;
  if pg_temp.acct_bal('2300') - b <> -5000 then raise exception 'FAIL advance not in customer advances'; end if;
  begin insert into public.payments (rental_id, customer_id, kind, amount) values ((select id from t_ids where k='rental'), cid, 'advance', 1);
    raise exception 'FAIL advance on rental'; exception when raise_exception then if sqlerrm not like 'An advance%' then raise; end if; end;
  insert into public.invoices (customer_id, kind, amount, vat, description) values (cid, 'damage', 3000, 150, 'Bumper') returning id into inv;
  insert into public.invoices (customer_id, kind, amount, vat, description) values (cid, 'fuel', 2000, 100, 'Fuel') returning id into inv2;
  insert into public.allocations (payment_id, invoice_id, amount) values (adv, inv, 3150) returning id into al;
  if (select outstanding from public.invoice_balances where invoice_id = inv) <> 0 or (select pay_status from public.invoice_balances where invoice_id = inv) <> 'paid' then raise exception 'FAIL invoice paid'; end if;
  j := pg_temp.live('allocation', al);
  if j is null or pg_temp.acct_bal('2300') - b <> -1850 then raise exception 'FAIL advance used'; end if;
  begin insert into public.allocations (payment_id, invoice_id, amount) values (adv, inv2, 2000); raise exception 'FAIL over-allocated payment';
    exception when raise_exception then if sqlerrm not like '%left to allocate%' then raise; end if; end;
  begin insert into public.allocations (payment_id, invoice_id, amount) values (adv, inv2, 1850); exception when others then raise exception 'FAIL partial allocation: %', sqlerrm; end;
  if (select outstanding from public.invoice_balances where invoice_id = inv2) <> 250 or (select pay_status from public.invoice_balances where invoice_id = inv2) <> 'part_paid' then raise exception 'FAIL part paid'; end if;
  begin update public.invoices set status = 'void' where id = inv; raise exception 'FAIL void paid invoice'; exception when raise_exception then if sqlerrm not like '%remove the allocations%' then raise; end if; end;
  begin update public.invoices set amount = 100 where id = inv; raise exception 'FAIL lower paid invoice'; exception when raise_exception then if sqlerrm not like '%cannot be lower%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);   -- v3.9: the super admin changes payments
  begin update public.payments set amount = 10 where id = adv; raise exception 'FAIL lower allocated payment'; exception when raise_exception then if sqlerrm not like '%allocations first%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
  -- another customer's payment cannot settle this invoice
  begin insert into public.allocations (payment_id, invoice_id, amount)
          values ((select id from public.payments where customer_id <> cid and kind = 'payment' and status = 'posted' limit 1), inv2, 1);
    raise exception 'FAIL cross-customer allocation'; exception when raise_exception then if sqlerrm not like '%different customers%' then raise; end if; end;
  delete from public.allocations where id = al;
  if pg_temp.live('allocation', al) is not null or pg_temp.acct_bal('2300') - b <> -3150 then raise exception 'FAIL allocation removal'; end if;
  update public.invoices set status = 'void' where id = inv;
  if pg_temp.live('invoice', inv) is not null then raise exception 'FAIL void invoice still posted'; end if;
  perform pg_temp.check_ledger('allocations');
end $$;
reset role;

-- 6. supplier bills, payment vouchers, approvals and bill allocation
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare s uuid; b uuid; v1 uuid; v2 uuid; v3 uuid; big uuid; ap0 numeric := pg_temp.acct_bal('2100'); vin0 numeric := pg_temp.acct_bal('1200'); begin
  insert into public.suppliers (name, category) values ('Ledger Garage', 'garage') returning id into s;
  insert into public.bills (supplier_id, bill_no, category, amount, vat, description) values (s, 'G-1', 'maintenance', 1000, 50, 'Service') returning id into b;
  if pg_temp.acct_bal('2100') - ap0 <> -1050 or pg_temp.acct_bal('1200') - vin0 <> 50 then raise exception 'FAIL bill posting'; end if;
  insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount) values ('payment','supplier', s, 'bill', 'bank', 600) returning id into v1;
  if (select status from public.vouchers where id = v1) <> 'posted' then raise exception 'FAIL small voucher should post'; end if;
  insert into public.allocations (voucher_id, bill_id, amount) values (v1, b, 600);
  if (select outstanding from public.bill_balances where bill_id = b) <> 450 or (select pay_status from public.bill_balances where bill_id = b) <> 'part_paid' then raise exception 'FAIL part paid bill'; end if;
  insert into public.vouchers (direction, party_type, supplier_id, purpose, method, amount, status) values ('payment','supplier', s, 'bill', 'cash', 500, 'draft') returning id into v2;
  if (select status from public.vouchers where id = v2) <> 'draft' or pg_temp.live('voucher', v2) is not null then raise exception 'FAIL draft voucher'; end if;
  begin insert into public.allocations (voucher_id, bill_id, amount) values (v2, b, 500); raise exception 'FAIL duplicate payment beyond outstanding';
    exception when raise_exception then if sqlerrm not like '%only 450.00 outstanding%' then raise; end if; end;
  update public.vouchers set amount = 450 where id = v2;   -- drafts can change
  insert into public.allocations (voucher_id, bill_id, amount) values (v2, b, 450);
  if public.voucher_action(v2, 'submit') <> 'posted' then raise exception 'FAIL submit'; end if;
  if (select pay_status from public.bill_balances where bill_id = b) <> 'paid' then raise exception 'FAIL bill paid'; end if;
  if pg_temp.acct_bal('2100') - ap0 <> 0 then raise exception 'FAIL payable not cleared'; end if;
  begin update public.bills set status = 'void' where id = b; raise exception 'FAIL void paid bill'; exception when raise_exception then if sqlerrm not like '%has payments%' then raise; end if; end;
  -- posted vouchers are frozen except the note
  begin update public.vouchers set amount = 1 where id = v1; raise exception 'FAIL posted voucher edited'; exception when raise_exception then if sqlerrm not like '%only its note%' then raise; end if; end;
  update public.vouchers set note = 'Paid by transfer 123' where id = v1;
  -- above the limit: waits for approval, nothing posted yet
  insert into public.vouchers (direction, party_type, party_name, purpose, method, amount) values ('payment','other','Landlord','rent','bank', 25000) returning id into big;
  if (select status from public.vouchers where id = big) <> 'pending' or pg_temp.live('voucher', big) is not null then raise exception 'FAIL big voucher not pending'; end if;
  begin perform public.voucher_action(big, 'approve'); raise exception 'FAIL accountant approved voucher'; exception when raise_exception then if sqlerrm not like 'Only an admin or manager%' then raise; end if; end;
  begin update public.vouchers set status = 'posted' where id = big; raise exception 'FAIL direct approve'; exception when insufficient_privilege then null; end;
  insert into t_ids values ('bigv', big), ('v1', v1), ('bill', b);
end $$;
reset role;
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare big uuid := (select id from t_ids where k='bigv'); rent0 numeric := pg_temp.acct_bal('5400'); begin
  if public.voucher_action(big, 'approve') <> 'posted' then raise exception 'FAIL approve voucher'; end if;
  if pg_temp.acct_bal('5400') - rent0 <> 25000 then raise exception 'FAIL rent expense'; end if;
  begin perform public.voucher_action(big, 'cancel', 'x'); raise exception 'FAIL manager cancel'; exception when raise_exception then if sqlerrm not like 'Only an admin or accountant%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare v1 uuid := (select id from t_ids where k='v1'); b uuid := (select id from t_ids where k='bill'); begin
  perform public.voucher_action(v1, 'cancel', 'Bounced transfer');
  if pg_temp.live('voucher', v1) is not null then raise exception 'FAIL cancelled voucher still posted'; end if;
  if (select outstanding from public.bill_balances where bill_id = b) <> 600 then raise exception 'FAIL cancelled voucher still pays the bill'; end if;
  -- currencies: a USD voucher is posted in dirhams at the list rate
  insert into public.vouchers (direction, party_type, party_name, purpose, method, amount, currency) values ('payment','other','Online tool','expense','card', 100, 'USD') returning id into v1;
  if (select amount_base from public.vouchers where id = v1) <> 367.25 or (select total from public.journals where id = pg_temp.live('voucher', v1)) <> 367.25 then raise exception 'FAIL currency'; end if;
  begin insert into public.vouchers (direction, party_type, party_name, purpose, amount, currency) values ('payment','other','x','other', 1, 'XYZ');
    raise exception 'FAIL unknown currency'; exception when raise_exception then if sqlerrm not like '%not in the currency list%' then raise; end if; end;
  perform pg_temp.check_ledger('vouchers');
end $$;
reset role;

-- 7. expenses, posting accounts, staff fines
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare e uuid; f uuid; emp uuid; fa uuid := (select id from public.accounts where code='1520'); begin
  insert into public.expenses (category, description, amount, vat, method) values ('fuel', 'ADNOC', 200, 10, 'cash') returning id into e;
  if (select count(*) from public.journal_lines where journal_id = pg_temp.live('expense', e)) <> 3 then raise exception 'FAIL expense lines'; end if;
  update public.expenses set account_id = fa where id = e;    -- booked to an asset instead
  if not exists (select 1 from public.journal_lines where journal_id = pg_temp.live('expense', e) and account_id = fa and debit = 200) then raise exception 'FAIL expense re-post'; end if;
  begin update public.expenses set account_id = (select id from public.accounts where code='4100') where id = e; raise exception 'FAIL expense to income';
    exception when raise_exception then if sqlerrm not like '%expense or a fixed asset%' then raise; end if; end;
  begin update public.expenses set cash_account_id = (select id from public.accounts where code='1100') where id = e; raise exception 'FAIL paid from receivable';
    exception when raise_exception then if sqlerrm not like '%cash or bank%' then raise; end if; end;
  begin update public.gl_mappings set account_id = (select id from public.accounts where code='4100') where key = 'cash_cash'; raise exception 'FAIL cash mapping to income';
    exception when raise_exception then if sqlerrm not like '%cash or bank%' then raise; end if; end;
  begin update public.gl_mappings set key = 'hack' where key = 'ar'; raise exception 'FAIL mapping key change'; exception when insufficient_privilege then null; end;
  update public.gl_mappings set account_id = (select id from public.accounts where code='1020') where key = 'cash_card';
  select id into emp from public.employees order by created_at limit 1;
  insert into public.fines (kind, reference, plate_code, plate_number, occurred_at, amount, status, employee_id) values ('traffic','LED-1','Z','9', now(), 400, 'employee', emp) returning id into f;
  if (select sum(debit) from public.journal_lines where journal_id = pg_temp.live('fine', f) and employee_id = emp) <> 400 then raise exception 'FAIL staff fine'; end if;
  update public.fines set status = 'company' where id = f;
  if pg_temp.live('fine', f) is not null then raise exception 'FAIL fine moved to company still on employee'; end if;
  perform pg_temp.check_ledger('expenses');
end $$;
reset role;

-- 8. period closing: nothing posts into a closed month; corrections land in the open period; only an admin reopens
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare e uuid; j uuid; begin
  insert into public.expenses (category, description, amount, method, spent_on) values ('office', 'January stationery', 120, 'cash', '2026-01-15') returning id into e;
  insert into t_ids values ('janexp', e);
  begin perform public.close_period(date_trunc('month', ((now() at time zone 'Asia/Dubai')::date))::date); raise exception 'FAIL current month closed';
    exception when raise_exception then if sqlerrm not like '%has ended%' then raise; end if; end;
  perform public.close_period('2026-01-01', 'January done');
  begin insert into public.expenses (category, amount, method, spent_on) values ('office', 5, 'cash', '2026-01-20'); raise exception 'FAIL posted into closed period';
    exception when raise_exception then if sqlerrm not like '%period Jan 2026 is closed%' then raise; end if; end;
  begin update public.expenses set amount = 130 where id = e; raise exception 'FAIL edited closed period';
    exception when raise_exception then if sqlerrm not like '%is closed%' then raise; end if; end;
  update public.expenses set description = 'January stationery (A4)' where id = e;   -- no accounting change: allowed
  begin perform public.save_journal(jsonb_build_object('action','post','entry_date','2026-01-31','lines', jsonb_build_array(
      jsonb_build_object('account_id',(select id from public.accounts where code='5800'),'debit',1), jsonb_build_object('account_id',(select id from public.accounts where code='1010'),'credit',1))));
    raise exception 'FAIL journal into closed period'; exception when raise_exception then if sqlerrm not like '%is closed%' then raise; end if; end;
  j := pg_temp.live('expense', e);
  delete from public.expenses where id = e;    -- the reversal is dated in the open period
  if (select entry_date from public.journals where reversal_of = j) <> ((now() at time zone 'Asia/Dubai')::date) then raise exception 'FAIL reversal date for closed period'; end if;
  begin perform public.reopen_period('2026-01-01', 'Need to fix'); raise exception 'FAIL accountant reopened'; exception when raise_exception then if sqlerrm not like 'Only an admin%' then raise; end if; end;
end $$;
reset role;
select pg_temp.as_user('admin@x.test'); set role authenticated;
do $$ begin
  begin perform public.reopen_period('2026-01-01', ''); raise exception 'FAIL reopen without reason'; exception when raise_exception then if sqlerrm not like '%reason%' then raise; end if; end;
  perform public.reopen_period('2026-01-01', 'Late supplier bill');
  insert into public.expenses (category, amount, method, spent_on) values ('office', 5, 'cash', '2026-01-20');
end $$;
reset role;

-- 9. fixed assets: straight-line depreciation once per month, disposal with gain or loss
select pg_temp.as_user('acct@x.test'); set role authenticated;
do $$ declare a uuid; r jsonb; m date := (date_trunc('month', ((now() at time zone 'Asia/Dubai')::date)) - interval '1 month')::date; j uuid; begin
  insert into public.assets (name, category, purchase_date, cost, residual, life_months) values ('Delivery van', 'vehicle', m - interval '3 months', 13000, 1000, 12) returning id into a;
  if (select asset_account_id from public.assets where id = a) <> (select id from public.accounts where code = '1500') then raise exception 'FAIL asset account'; end if;
  r := public.run_depreciation(m);
  if (r->>'amount')::numeric <> 1000 then raise exception 'FAIL depreciation %', r; end if;
  j := (r->>'journal_id')::uuid;
  r := public.run_depreciation(m);
  if (r->>'journal_id')::uuid <> j then raise exception 'FAIL depreciation posted twice'; end if;
  begin perform public.run_depreciation((date_trunc('month', ((now() at time zone 'Asia/Dubai')::date)) + interval '1 month')::date); raise exception 'FAIL future depreciation';
    exception when raise_exception then if sqlerrm not like '%future%' then raise; end if; end;
  begin update public.assets set status = 'disposed' where id = a; raise exception 'FAIL direct dispose'; exception when insufficient_privilege then null; end;
  perform public.dispose_asset(a, ((now() at time zone 'Asia/Dubai')::date), 11500);   -- book value 12,000 → loss 500
  if (select status from public.assets where id = a) <> 'disposed' then raise exception 'FAIL disposed'; end if;
  if (select sum(debit) from public.journal_lines l join public.accounts ac on ac.id = l.account_id where l.journal_id = pg_temp.live('disposal', a) and ac.code = '5950') <> 500 then raise exception 'FAIL loss on disposal'; end if;
  if exists (select 1 from public.journal_lines where asset_id = a and account_id = (select id from public.accounts where code='1500'))
     and (select sum(debit - credit) from public.journal_lines where asset_id = a and account_id = (select id from public.accounts where code='1590')) <> 0 then
    raise exception 'FAIL accumulated depreciation not cleared'; end if;
  begin perform public.dispose_asset(a, ((now() at time zone 'Asia/Dubai')::date), 1); raise exception 'FAIL disposed twice'; exception when raise_exception then if sqlerrm not like '%already disposed%' then raise; end if; end;
  perform pg_temp.check_ledger('assets');
end $$;
reset role;

-- 10. reports agree with the ledger
select pg_temp.as_user('manager@x.test'); set role authenticated;
do $$ declare tb record; cf numeric; op numeric; cl numeric; vr jsonb; f date := '2026-01-01'; t date := ((now() at time zone 'Asia/Dubai')::date); n int; begin
  select sum(debit) d, sum(credit) c, sum(closing) s into tb from public.gl_balances(null, null);
  if tb.d <> tb.c or tb.s <> 0 then raise exception 'FAIL trial balance % %', tb.d, tb.c; end if;
  select sum(amount) filter (where section in ('operating','investing','financing')), sum(amount) filter (where section = 'opening_cash'),
         sum(amount) filter (where section = 'closing_cash') into cf, op, cl from public.gl_cash_flow(f, t);
  if coalesce(op, 0) + coalesce(cf, 0) <> coalesce(cl, 0) then raise exception 'FAIL cash flow % + % <> %', op, cf, cl; end if;
  vr := public.vat_return('2000-01-01', '2100-12-31');
  if (vr->>'box1_vat')::numeric <> -pg_temp.acct_bal('2200') or (vr->>'box9_vat')::numeric <> pg_temp.acct_bal('1200') then raise exception 'FAIL VAT return %', vr; end if;
  select count(*) into n from public.gl_ledger((select id from public.accounts where code='1100'), f, t);
  if n < 2 then raise exception 'FAIL ledger lines'; end if;
  if (select balance from public.gl_ledger((select id from public.accounts where code='1100'), null, null) order by entry_date desc limit 1) is null then raise exception 'FAIL ledger running balance'; end if;
  if (select balance from public.gl_ledger(null, null, null, null, 'customer', (select id from t_ids where k='cust')) offset (select count(*) - 1 from public.gl_ledger(null, null, null, null, 'customer', (select id from t_ids where k='cust')))) is null then
    raise exception 'FAIL customer ledger'; end if;
end $$;
reset role;

-- 11. the migration can run again without posting anything twice
do $$ declare n int := (select count(*) from public.journals); begin
  perform private.gl_post_all();
  if (select count(*) from public.journals) <> n then raise exception 'FAIL re-run posted again'; end if;
  perform pg_temp.check_ledger('final');
end $$;
select 'ACCOUNTING TESTS PASSED' as result;
