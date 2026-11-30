-- Anamira ERP v3.0: accounting.
--   Chart of Accounts, journal entries and the General Ledger (double entry), automatic posting from every
--   money document (rentals, invoices, customer payments, supplier bills, expenses, vouchers, allocations,
--   staff fines, fixed assets), payments / receipts allocated to bills and invoices, approvals, period
--   closing, reversals, currencies, VAT return and financial statements.
--
-- Design rules
--   * The database posts, not the browser. Journals for documents are written by triggers, so a document
--     can never be saved without its accounting entry and the browser cannot change either.
--   * One document → one live journal. (source_type, source_id) is unique among live postings, so the same
--     transaction can never be posted twice. When a document changes, its journal is reversed and re-posted;
--     when it is voided, cancelled or deleted, its journal is reversed.
--   * Posted journals are frozen. Corrections are reversal or adjusting entries.
--   * A journal can only be posted when debits = credits, every account is active and postable, and its
--     date is in an open period.
--   * All writes to journals go through functions that check the caller's role.
-- Safe to run more than once.

-- ───────────────────────── helpers ─────────────────────────
create or replace function private.dxb_date(p timestamptz) returns date
language sql stable set search_path = '' as $$ select (p at time zone 'Asia/Dubai')::date $$;
create or replace function private.today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Dubai')::date $$;

-- ───────────────────────── settings ─────────────────────────
alter table public.settings
  add column if not exists approval_limit     numeric(12,2) not null default 10000 check (approval_limit >= 0),
  add column if not exists fiscal_year_start  int not null default 1 check (fiscal_year_start between 1 and 12),
  add column if not exists company_emirate    text not null default 'Dubai';
comment on column public.settings.approval_limit is 'Payment vouchers and journal entries above this amount (base currency) need approval by an admin or manager. 0 = no approvals.';

-- ───────────────────────── currencies ─────────────────────────
create table if not exists public.currencies (
  code        text primary key check (code ~ '^[A-Z]{3}$'),
  name        text not null default '' check (length(name) <= 60),
  rate        numeric(14,6) not null default 1 check (rate > 0),   -- base currency per 1 unit
  active      boolean not null default true,
  updated_at  timestamptz not null default now()
);
insert into public.currencies (code, name, rate) values ('AED', 'UAE dirham', 1), ('USD', 'US dollar', 3.6725)
on conflict (code) do nothing;
insert into public.currencies (code, name, rate)
select s.currency, s.currency, 1 from public.settings s where s.currency ~ '^[A-Z]{3}$'
on conflict (code) do nothing;

create or replace function private.base_currency() returns text
language sql stable set search_path = '' as $$ select coalesce((select currency from public.settings limit 1), 'AED') $$;

-- Fills fx_rate (from the currency list when left at 1) and the base-currency amount.
create or replace function private.fx_base(p_currency text, p_rate numeric, p_amount numeric, out fx numeric, out base numeric)
language plpgsql stable set search_path = '' as $$
begin
  if p_currency is null or p_currency = private.base_currency() then
    fx := 1;
  elsif p_rate is null or p_rate = 1 then
    select c.rate into fx from public.currencies c where c.code = p_currency;
    if fx is null then raise exception 'Currency % is not in the currency list', p_currency; end if;
  else
    fx := p_rate;
  end if;
  base := round(p_amount * fx, 2);
end $$;

-- ───────────────────────── chart of accounts ─────────────────────────
create table if not exists public.accounts (
  id              uuid primary key default gen_random_uuid(),
  code            text not null check (code ~ '^[0-9A-Za-z.-]{1,12}$'),
  name            text not null check (length(trim(name)) between 1 and 120),
  name_ar         text not null default '' check (length(name_ar) <= 120),
  type            text not null check (type in ('asset','liability','equity','income','expense')),
  subtype         text not null default 'other' check (subtype in (
                    'cash','bank','receivable','current_asset','vat_input','fixed_asset','accumulated_depreciation',
                    'payable','current_liability','vat_output','long_term_liability',
                    'equity','retained_earnings','income','other_income','expense','other')),
  parent_id       uuid references public.accounts(id) on delete restrict,
  postable        boolean not null default true,
  active          boolean not null default true,
  bank_name       text not null default '' check (length(bank_name) <= 80),
  account_number  text not null default '' check (length(account_number) <= 40),
  description     text not null default '' check (length(description) <= 300),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists accounts_code_uq on public.accounts (upper(code));

-- Which section of the cash flow statement an account's movements belong to.
create or replace function private.cash_flow_section(p_subtype text) returns text
language sql immutable set search_path = '' as $$
  select case when p_subtype in ('cash','bank') then 'cash'
              when p_subtype in ('fixed_asset','accumulated_depreciation') then 'investing'
              when p_subtype in ('equity','retained_earnings','long_term_liability') then 'financing'
              else 'operating' end $$;

create or replace function private.accounts_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p uuid; depth int := 0;
begin
  new.code := upper(trim(new.code));
  if tg_op = 'UPDATE' then
    new.created_at := old.created_at;
    if exists (select 1 from public.journal_lines l where l.account_id = old.id) then
      if new.type <> old.type then raise exception 'Account % already has entries: its type cannot change', old.code; end if;
      if not new.postable then raise exception 'Account % already has entries: it must stay postable', old.code; end if;
    end if;
  end if;
  -- type-consistent subtypes
  if (new.type = 'asset'     and new.subtype not in ('cash','bank','receivable','current_asset','vat_input','fixed_asset','accumulated_depreciation','other'))
  or (new.type = 'liability' and new.subtype not in ('payable','current_liability','vat_output','long_term_liability','other'))
  or (new.type = 'equity'    and new.subtype not in ('equity','retained_earnings','other'))
  or (new.type = 'income'    and new.subtype not in ('income','other_income','other'))
  or (new.type = 'expense'   and new.subtype not in ('expense','other')) then
    raise exception 'Sub-type % does not fit an % account', new.subtype, new.type;
  end if;
  -- no loops in the account tree
  p := new.parent_id;
  while p is not null loop
    if p = new.id then raise exception 'An account cannot be its own parent'; end if;
    depth := depth + 1; if depth > 20 then raise exception 'The account tree is too deep'; end if;
    select a.parent_id into p from public.accounts a where a.id = p;
  end loop;
  if new.parent_id is not null and (select a.type from public.accounts a where a.id = new.parent_id) <> new.type then
    raise exception 'A sub-account must have the same type as its parent';
  end if;
  return new;
end $$;

-- Posting accounts: which account each kind of document posts to. The accountant can change them.
create table if not exists public.gl_mappings (
  key         text primary key check (key ~ '^[a-z_]{2,40}$'),
  label       text not null,
  account_id  uuid not null references public.accounts(id) on delete restrict,
  sort        int not null default 0,
  updated_at  timestamptz not null default now()
);

create or replace function private.gl_mappings_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.accounts;
begin
  if tg_op = 'UPDATE' then new.key := old.key; new.label := old.label; new.sort := old.sort; end if;
  select * into a from public.accounts where id = new.account_id;
  if not a.postable or not a.active then raise exception 'Pick an active account that is not a heading'; end if;
  if (new.key like 'cash\_%') <> (a.subtype in ('cash','bank')) then
    raise exception '%', case when new.key like 'cash\_%' then 'Payment methods post to a cash or bank account'
                              else 'Only payment methods post to a cash or bank account' end;
  end if;
  return new;
end $$;
drop trigger if exists gl_mappings_before on public.gl_mappings;
create trigger gl_mappings_before before insert or update on public.gl_mappings for each row execute function private.gl_mappings_before();

-- ───────────────────────── periods ─────────────────────────
create table if not exists public.fiscal_periods (
  month        date primary key check (extract(day from month) = 1),
  status       text not null default 'closed' check (status in ('open','closed')),
  closed_by    uuid references public.profiles(id) on delete set null,
  closed_at    timestamptz,
  reopened_by  uuid references public.profiles(id) on delete set null,
  reopened_at  timestamptz,
  note         text not null default '' check (length(note) <= 300),
  updated_at   timestamptz not null default now()
);
create or replace function private.period_open(p date) returns boolean
language sql stable set search_path = '' as $$
  select not exists (select 1 from public.fiscal_periods f where f.month = date_trunc('month', p)::date and f.status = 'closed') $$;
create or replace function private.check_period(p date) returns void
language plpgsql stable set search_path = '' as $$
begin
  if p is null then raise exception 'The entry needs a date'; end if;
  if not private.period_open(p) then
    raise exception 'The accounting period % is closed. Use a date in an open period, or ask an admin to reopen %.', to_char(p, 'Mon YYYY'), to_char(p, 'Mon YYYY');
  end if;
end $$;

-- ───────────────────────── fixed assets (register; table here because journal lines refer to it) ─────────────────────────
create sequence if not exists public.asset_code_seq start 1001;
create table if not exists public.assets (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null default ('FA-' || nextval('public.asset_code_seq')),
  name                  text not null check (length(trim(name)) between 1 and 120),
  category              text not null default 'vehicle' check (category in ('vehicle','furniture','equipment','computer','leasehold','other')),
  vehicle_id            uuid references public.vehicles(id) on delete set null,
  branch_id             uuid references public.branches(id) on delete set null,
  asset_account_id      uuid references public.accounts(id) on delete restrict,
  purchase_date         date not null,
  cost                  numeric(12,2) not null check (cost > 0),
  residual              numeric(12,2) not null default 0 check (residual >= 0),
  life_months           int not null default 60 check (life_months between 1 and 600),
  depreciation_start    date,
  accumulated_opening   numeric(12,2) not null default 0 check (accumulated_opening >= 0),
  status                text not null default 'active' check (status in ('active','disposed')),
  disposed_on           date,
  disposal_amount       numeric(12,2) not null default 0 check (disposal_amount >= 0),
  supplier_id           uuid references public.suppliers(id) on delete set null,
  bill_id               uuid references public.bills(id) on delete set null,
  notes                 text not null default '' check (length(notes) <= 500),
  created_by            uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint assets_residual_chk check (residual + accumulated_opening <= cost)
);
create unique index if not exists assets_code_uq on public.assets (upper(code));

-- ───────────────────────── journals ─────────────────────────
create sequence if not exists public.journal_ref_seq start 1001;
create table if not exists public.journals (
  id               uuid primary key default gen_random_uuid(),
  ref              text not null unique,
  entry_date       date not null,
  reference        text not null default '' check (length(reference) <= 60),
  description      text not null default '' check (length(description) <= 300),
  source_type      text not null default 'manual' check (source_type in
                     ('manual','rental','invoice','payment','bill','expense','voucher','allocation','fine','depreciation','disposal')),
  source_id        text,
  source_ref       text not null default '',
  status           text not null default 'draft' check (status in ('draft','pending','posted','reversed')),
  total            numeric(14,2) not null default 0,
  reversal_of      uuid references public.journals(id) on delete restrict,
  reversed_by      uuid references public.journals(id) on delete restrict,
  reversal_reason  text not null default '' check (length(reversal_reason) <= 300),
  created_by       uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  submitted_by     uuid references public.profiles(id) on delete set null,
  submitted_at     timestamptz,
  approved_by      uuid references public.profiles(id) on delete set null,
  approved_at      timestamptz,
  posted_by        uuid references public.profiles(id) on delete set null,
  posted_at        timestamptz,
  constraint journals_source_chk check ((source_type = 'manual') = (source_id is null) or reversal_of is not null)
);
-- No duplicate posting: one live (posted, not a reversal) journal per source document.
create unique index if not exists journals_one_live_posting_uq on public.journals (source_type, source_id)
  where status = 'posted' and reversal_of is null and source_type <> 'manual';
create index if not exists journals_date_idx on public.journals (entry_date);
create index if not exists journals_source_idx on public.journals (source_type, source_id);

create table if not exists public.journal_lines (
  id           uuid primary key default gen_random_uuid(),
  journal_id   uuid not null references public.journals(id) on delete cascade,
  line_no      int not null default 1,
  account_id   uuid not null references public.accounts(id) on delete restrict,
  debit        numeric(14,2) not null default 0 check (debit >= 0),
  credit       numeric(14,2) not null default 0 check (credit >= 0),
  memo         text not null default '' check (length(memo) <= 200),
  branch_id    uuid references public.branches(id) on delete restrict,
  vehicle_id   uuid references public.vehicles(id) on delete restrict,
  customer_id  uuid references public.customers(id) on delete restrict,
  supplier_id  uuid references public.suppliers(id) on delete restrict,
  employee_id  uuid references public.employees(id) on delete restrict,
  asset_id     uuid references public.assets(id) on delete restrict,
  tax_base     numeric(14,2) not null default 0,
  constraint journal_lines_side_chk check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0))
);
create index if not exists journal_lines_journal_idx on public.journal_lines (journal_id);
create index if not exists journal_lines_account_idx on public.journal_lines (account_id);
create index if not exists journal_lines_customer_idx on public.journal_lines (customer_id) where customer_id is not null;
create index if not exists journal_lines_supplier_idx on public.journal_lines (supplier_id) where supplier_id is not null;
create index if not exists journal_lines_employee_idx on public.journal_lines (employee_id) where employee_id is not null;
create index if not exists journal_lines_asset_idx on public.journal_lines (asset_id) where asset_id is not null;

-- Journal rules. Status moves are made by the functions below (the app has no write access to journals).
create or replace function private.journals_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int; dr numeric; cr numeric; bad text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'A new journal entry starts as a draft'; end if;
    new.ref := 'JV-' || nextval('public.journal_ref_seq');
    new.total := 0; new.reversed_by := null;
    new.submitted_by := null; new.submitted_at := null; new.approved_by := null; new.approved_at := null;
    new.posted_by := null; new.posted_at := null;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Journal entry % is %: only drafts can be deleted', old.ref, old.status; end if;
    return old;
  end if;
  -- UPDATE: identity and origin never change
  new.ref := old.ref; new.source_type := old.source_type; new.source_id := old.source_id; new.reversal_of := old.reversal_of;
  new.created_by := old.created_by; new.created_at := old.created_at;
  if old.status = 'reversed' then raise exception 'Journal entry % is reversed and cannot be changed', old.ref; end if;
  if old.status = 'posted' then
    if new.status = 'reversed' and new.reversed_by is not null
       and exists (select 1 from public.journals r where r.id = new.reversed_by and r.reversal_of = old.id and r.status = 'posted') then
      -- only the status and the link to the reversal change
      new.entry_date := old.entry_date; new.reference := old.reference; new.description := old.description;
      new.total := old.total; new.source_ref := old.source_ref; new.reversal_reason := old.reversal_reason;
      new.submitted_by := old.submitted_by; new.submitted_at := old.submitted_at; new.approved_by := old.approved_by;
      new.approved_at := old.approved_at; new.posted_by := old.posted_by; new.posted_at := old.posted_at;
      return new;
    end if;
    raise exception 'Journal entry % is posted and cannot be changed. Post a reversal or an adjusting entry instead.', old.ref;
  end if;
  new.reversed_by := null;
  if old.status = 'pending' and new.status = 'pending'
     and (new.entry_date, new.reference, new.description) is distinct from (old.entry_date, old.reference, old.description) then
    raise exception 'Journal entry % is waiting for approval: return it to draft to change it', old.ref;
  end if;
  if new.status <> old.status then
    if not ((old.status = 'draft' and new.status in ('pending','posted')) or (old.status = 'pending' and new.status in ('draft','posted'))) then
      raise exception 'Cannot move journal entry % from % to %', old.ref, old.status, new.status;
    end if;
    if new.status in ('pending','posted') then
      select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0) into n, dr, cr from public.journal_lines where journal_id = old.id;
      if n < 2 then raise exception 'A journal entry needs at least two lines'; end if;
      if dr <> cr then raise exception 'Journal entry % is not balanced: debits % and credits % (difference %)', old.ref, dr, cr, dr - cr; end if;
      if dr <= 0 then raise exception 'Journal entry % has no amounts', old.ref; end if;
      select string_agg(distinct a.code, ', ') into bad from public.journal_lines l join public.accounts a on a.id = l.account_id
       where l.journal_id = old.id and (not a.active or not a.postable);
      if bad is not null then raise exception 'Accounts % are inactive or are headings: they cannot be posted to', bad; end if;
      perform private.check_period(new.entry_date);
      new.total := dr;
    end if;
    if new.status = 'posted' then new.posted_at := now(); new.posted_by := auth.uid(); end if;
    if new.status = 'pending' then new.submitted_at := now(); new.submitted_by := auth.uid(); end if;
    if new.status = 'draft' then new.submitted_at := null; new.submitted_by := null; end if;
  end if;
  return new;
end $$;
drop trigger if exists journals_guard on public.journals;
create trigger journals_guard before insert or update or delete on public.journals
  for each row execute function private.journals_guard();
drop trigger if exists journals_touch on public.journals;
create trigger journals_touch before update on public.journals for each row execute function private.touch();

create or replace function private.journal_lines_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare st text; jid uuid := case when tg_op = 'DELETE' then old.journal_id else new.journal_id end;
begin
  if tg_op = 'UPDATE' and new.journal_id <> old.journal_id then raise exception 'A line cannot move to another journal entry'; end if;
  select j.status into st from public.journals j where j.id = jid;
  if st is null then return case when tg_op = 'DELETE' then old else new end; end if;   -- parent draft being deleted
  if st <> 'draft' then raise exception 'Lines of a % journal entry cannot be changed', st; end if;
  if tg_op <> 'DELETE' and not exists (select 1 from public.accounts a where a.id = new.account_id and a.active and a.postable) then
    raise exception 'Pick an active account that is not a heading';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists journal_lines_guard on public.journal_lines;
create trigger journal_lines_guard before insert or update or delete on public.journal_lines
  for each row execute function private.journal_lines_guard();

-- ───────────────────────── posting engine ─────────────────────────
create or replace function private.gl_acct(p_key text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare a uuid;
begin
  select m.account_id into a from public.gl_mappings m where m.key = p_key;
  if a is null then raise exception 'Posting account "%" is not set (Accounting setup → Posting accounts)', p_key; end if;
  return a;
end $$;

-- Money account of a document: the one picked on it, else the one for its payment method.
create or replace function private.gl_cash_acct(p_account uuid, p_method text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_account is not null then
    if not exists (select 1 from public.accounts a where a.id = p_account and a.subtype in ('cash','bank')) then
      raise exception 'The paid-from / received-into account must be a cash or bank account';
    end if;
    return p_account;
  end if;
  return private.gl_acct('cash_' || coalesce(p_method, 'cash'));
end $$;

-- One journal line as jsonb. A negative amount moves to the other side.
create or replace function private.jl(p_acct uuid, p_dr numeric, p_cr numeric, p_memo text default '',
  p_branch uuid default null, p_vehicle uuid default null, p_customer uuid default null, p_supplier uuid default null,
  p_employee uuid default null, p_asset uuid default null, p_tax_base numeric default 0) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare net numeric := round(coalesce(p_dr, 0) - coalesce(p_cr, 0), 2);
begin
  return jsonb_build_object('a', p_acct, 'd', greatest(net, 0), 'c', greatest(-net, 0), 'm', left(coalesce(p_memo, ''), 200),
    'b', p_branch, 'v', p_vehicle, 'cu', p_customer, 's', p_supplier, 'e', p_employee, 'fa', p_asset, 't', round(coalesce(p_tax_base, 0), 2));
end $$;

-- Lines in a canonical form, so a document's wanted posting can be compared with the one it has.
-- p_dims = false leaves out branch and car, for documents that only borrow them from their agreement
-- (a car replaced on the agreement later is not a reason to re-post its invoices and payments).
create or replace function private.gl_norm(p jsonb, p_dims boolean default true) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x::text), '[]'::jsonb) from (
    select jsonb_build_object('a', l->>'a', 'd', round((l->>'d')::numeric, 2)::text, 'c', round((l->>'c')::numeric, 2)::text,
      'b', case when p_dims then l->>'b' end, 'v', case when p_dims then l->>'v' end, 'cu', l->>'cu', 's', l->>'s', 'e', l->>'e', 'fa', l->>'fa', 't', round(coalesce((l->>'t')::numeric, 0), 2)::text) x
      from jsonb_array_elements(coalesce(p, '[]'::jsonb)) l
     where round((l->>'d')::numeric, 2) > 0 or round((l->>'c')::numeric, 2) > 0) q $$;

create or replace function private.gl_lines_of(p_journal uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(private.jl(l.account_id, l.debit, l.credit, l.memo, l.branch_id, l.vehicle_id, l.customer_id,
                                       l.supplier_id, l.employee_id, l.asset_id, l.tax_base)), '[]'::jsonb)
    from public.journal_lines l where l.journal_id = p_journal $$;

create or replace function private.gl_reverse(p_journal uuid, p_reason text, p_date date default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare j public.journals; r uuid; d date;
begin
  select * into j from public.journals where id = p_journal for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.status <> 'posted' then raise exception 'Journal entry % is % and cannot be reversed', j.ref, j.status; end if;
  if j.reversal_of is not null then raise exception '% is itself a reversal and cannot be reversed', j.ref; end if;
  -- same date as the original while its period is open, otherwise today
  d := coalesce(p_date, case when private.period_open(j.entry_date) then j.entry_date else private.today() end);
  insert into public.journals (entry_date, reference, description, source_type, source_id, source_ref, reversal_of, reversal_reason)
  values (d, j.ref, left('Reversal of ' || j.ref || coalesce(': ' || nullif(p_reason, ''), ''), 300), j.source_type, j.source_id,
          j.source_ref, j.id, left(coalesce(p_reason, ''), 300))
  returning id into r;
  insert into public.journal_lines (journal_id, line_no, account_id, debit, credit, memo, branch_id, vehicle_id, customer_id,
                                    supplier_id, employee_id, asset_id, tax_base)
  select r, l.line_no, l.account_id, l.credit, l.debit, l.memo, l.branch_id, l.vehicle_id, l.customer_id, l.supplier_id,
         l.employee_id, l.asset_id, -l.tax_base
    from public.journal_lines l where l.journal_id = j.id;
  update public.journals set status = 'posted' where id = r;
  update public.journals set status = 'reversed', reversed_by = r where id = j.id;
  return r;
end $$;

-- Make the posting of a document match what it should be: nothing to do, post, or reverse and re-post.
create or replace function private.gl_sync(p_type text, p_id text, p_date date, p_ref text, p_desc text, p_lines jsonb,
  p_dims boolean default true) returns uuid
language plpgsql security definer set search_path = '' as $$
declare live public.journals; want jsonb := private.gl_norm(p_lines, p_dims); jid uuid;
begin
  select * into live from public.journals
   where source_type = p_type and source_id = p_id and status = 'posted' and reversal_of is null for update;
  if live.id is not null then
    if live.entry_date = p_date and private.gl_norm(private.gl_lines_of(live.id), p_dims) = want then return live.id; end if;
    perform private.gl_reverse(live.id, case when jsonb_array_length(want) = 0 then 'Document voided, cancelled or deleted' else 'Document changed' end);
  end if;
  if jsonb_array_length(want) = 0 then return null; end if;
  insert into public.journals (entry_date, reference, description, source_type, source_id, source_ref)
  values (p_date, left(coalesce(p_ref, ''), 60), left(coalesce(p_desc, ''), 300), p_type, p_id, left(coalesce(p_ref, ''), 60))
  returning id into jid;
  insert into public.journal_lines (journal_id, line_no, account_id, debit, credit, memo, branch_id, vehicle_id, customer_id,
                                    supplier_id, employee_id, asset_id, tax_base)
  select jid, o, (l->>'a')::uuid, round((l->>'d')::numeric, 2), round((l->>'c')::numeric, 2), coalesce(l->>'m', ''),
         (l->>'b')::uuid, (l->>'v')::uuid, (l->>'cu')::uuid, (l->>'s')::uuid, (l->>'e')::uuid, (l->>'fa')::uuid, coalesce((l->>'t')::numeric, 0)
    from jsonb_array_elements(p_lines) with ordinality as x(l, o)
   where round((l->>'d')::numeric, 2) > 0 or round((l->>'c')::numeric, 2) > 0;
  update public.journals set status = 'posted' where id = jid;
  return jid;
end $$;

-- ───────────────────────── existing documents: new columns ─────────────────────────
-- customer payments (receipts): money account, currency, status, advance kind
alter table public.payments
  add column if not exists cash_account_id  uuid references public.accounts(id) on delete restrict,
  add column if not exists currency         text not null default 'AED' references public.currencies(code),
  add column if not exists fx_rate          numeric(14,6) not null default 1 check (fx_rate > 0),
  add column if not exists amount_base      numeric(12,2),
  add column if not exists reference        text not null default '' check (length(reference) <= 60),
  add column if not exists status           text not null default 'posted' check (status in ('posted','cancelled')),
  add column if not exists cancel_reason    text not null default '' check (length(cancel_reason) <= 300),
  add column if not exists cancelled_at     timestamptz,
  add column if not exists cancelled_by     uuid references public.profiles(id) on delete set null;
update public.payments set amount_base = amount where amount_base is null;
alter table public.payments alter column amount_base set not null;
alter table public.payments drop constraint if exists payments_kind_check;
alter table public.payments add constraint payments_kind_check check (kind in ('payment','advance','refund','deposit','deposit_return'));

-- vouchers (payments to / receipts from suppliers, employees, others): status for approvals, accounts, currency
alter table public.vouchers
  add column if not exists status           text not null default 'posted' check (status in ('draft','pending','posted','cancelled')),
  add column if not exists cash_account_id  uuid references public.accounts(id) on delete restrict,
  add column if not exists account_id       uuid references public.accounts(id) on delete restrict,
  add column if not exists currency         text not null default 'AED' references public.currencies(code),
  add column if not exists fx_rate          numeric(14,6) not null default 1 check (fx_rate > 0),
  add column if not exists amount_base      numeric(12,2),
  add column if not exists submitted_by     uuid references public.profiles(id) on delete set null,
  add column if not exists submitted_at     timestamptz,
  add column if not exists approved_by      uuid references public.profiles(id) on delete set null,
  add column if not exists approved_at      timestamptz,
  add column if not exists cancel_reason    text not null default '' check (length(cancel_reason) <= 300),
  add column if not exists cancelled_at     timestamptz,
  add column if not exists cancelled_by     uuid references public.profiles(id) on delete set null;
update public.vouchers set amount_base = amount where amount_base is null;
alter table public.vouchers alter column amount_base set not null;
alter table public.vouchers drop constraint if exists vouchers_purpose_check;
alter table public.vouchers add constraint vouchers_purpose_check check (purpose in
  ('bill','advance','salary','recovery','reimbursement','refund','expense','rent','loan','asset','income','deposit','other'));

-- bills and expenses: optional account (e.g. a fixed asset bought on a bill) and paid-from account
alter table public.bills    add column if not exists account_id uuid references public.accounts(id) on delete restrict;
alter table public.expenses add column if not exists account_id uuid references public.accounts(id) on delete restrict,
                            add column if not exists cash_account_id uuid references public.accounts(id) on delete restrict;

-- ───────────────────────── allocations: which payment settles which bill / invoice ─────────────────────────
create table if not exists public.allocations (
  id            uuid primary key default gen_random_uuid(),
  payment_id    uuid references public.payments(id) on delete cascade,
  invoice_id    uuid references public.invoices(id) on delete cascade,
  voucher_id    uuid references public.vouchers(id) on delete cascade,
  bill_id       uuid references public.bills(id) on delete cascade,
  amount        numeric(12,2) not null check (amount > 0),
  allocated_on  date not null default ((now() at time zone 'Asia/Dubai')::date),
  note          text not null default '' check (length(note) <= 200),
  created_by    uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  constraint allocations_pair_chk check (
    (payment_id is not null and invoice_id is not null and voucher_id is null and bill_id is null) or
    (voucher_id is not null and bill_id is not null and payment_id is null and invoice_id is null))
);
create unique index if not exists allocations_payment_invoice_uq on public.allocations (payment_id, invoice_id) where payment_id is not null;
create unique index if not exists allocations_voucher_bill_uq on public.allocations (voucher_id, bill_id) where voucher_id is not null;
create index if not exists allocations_invoice_idx on public.allocations (invoice_id);
create index if not exists allocations_bill_idx on public.allocations (bill_id);

-- amounts settled, counting only payments that are not cancelled
create or replace function private.invoice_allocated(p_invoice uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(a.amount), 0) from public.allocations a join public.payments p on p.id = a.payment_id
   where a.invoice_id = p_invoice and p.status <> 'cancelled' and a.id is distinct from p_except $$;
create or replace function private.payment_allocated(p_payment uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(a.amount), 0) from public.allocations a where a.payment_id = p_payment and a.id is distinct from p_except $$;
create or replace function private.bill_allocated(p_bill uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(a.amount), 0) from public.allocations a join public.vouchers v on v.id = a.voucher_id
   where a.bill_id = p_bill and v.status <> 'cancelled' and a.id is distinct from p_except $$;
create or replace function private.voucher_allocated(p_voucher uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(a.amount), 0) from public.allocations a where a.voucher_id = p_voucher and a.id is distinct from p_except $$;

create or replace function private.allocations_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p public.payments; i public.invoices; v public.vouchers; b public.bills; left_doc numeric; left_pay numeric;
begin
  if tg_op = 'UPDATE' then
    new.payment_id := old.payment_id; new.invoice_id := old.invoice_id; new.voucher_id := old.voucher_id; new.bill_id := old.bill_id;
    new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  if new.payment_id is not null then
    select * into i from public.invoices where id = new.invoice_id for update;   -- one allocation at a time per invoice
    select * into p from public.payments where id = new.payment_id for update;
    if p.status <> 'posted' then raise exception 'Payment % is cancelled', p.ref; end if;
    if p.kind not in ('payment','advance') then raise exception 'Only a payment or an advance can settle an invoice'; end if;
    if i.status <> 'open' then raise exception 'Invoice % is void', i.ref; end if;
    if p.customer_id <> i.customer_id then raise exception 'Payment % and invoice % belong to different customers', p.ref, i.ref; end if;
    left_doc := i.total - private.invoice_allocated(i.id, new.id);
    left_pay := p.amount_base - private.payment_allocated(p.id, new.id);
    if new.amount > left_doc then raise exception 'Invoice % has only % outstanding', i.ref, left_doc; end if;
    if new.amount > left_pay then raise exception 'Payment % has only % left to allocate', p.ref, left_pay; end if;
  else
    select * into b from public.bills where id = new.bill_id for update;          -- one allocation at a time per bill
    select * into v from public.vouchers where id = new.voucher_id for update;
    if v.status = 'cancelled' then raise exception 'Voucher % is cancelled', v.ref; end if;
    if v.direction <> 'payment' or v.party_type <> 'supplier' then raise exception 'Only a payment voucher to a supplier can settle a bill'; end if;
    if b.status <> 'open' then raise exception 'Bill % is void', b.ref; end if;
    if v.supplier_id <> b.supplier_id then raise exception 'Voucher % and bill % belong to different suppliers', v.ref, b.ref; end if;
    left_doc := b.total - private.bill_allocated(b.id, new.id);
    left_pay := v.amount_base - private.voucher_allocated(v.id, new.id);
    if new.amount > left_doc then raise exception 'Bill % has only % outstanding', b.ref, left_doc; end if;
    if new.amount > left_pay then raise exception 'Voucher % has only % left to allocate', v.ref, left_pay; end if;
  end if;
  return new;
end $$;
drop trigger if exists allocations_before on public.allocations;
create trigger allocations_before before insert or update on public.allocations
  for each row execute function private.allocations_before();

-- ───────────────────────── document rules (replacing the v2 triggers) ─────────────────────────
create or replace function private.payments_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; fx record;
begin
  if new.rental_id is not null then
    select * into r from public.rentals where id = new.rental_id;
    new.customer_id := r.customer_id;   -- a payment always belongs to the rental's customer
  end if;
  if new.kind = 'advance' and new.rental_id is not null then
    raise exception 'An advance is money received before any agreement or invoice: leave the rental empty, or choose "payment"';
  end if;
  if tg_op = 'UPDATE' then
    new.ref := old.ref; new.created_by := old.created_by; new.created_at := old.created_at;
    if old.status = 'cancelled' then raise exception 'Payment % is cancelled and cannot be changed', old.ref; end if;
    -- status and cancellation columns are not writable by the app; cancel_payment() sets them
  else
    new.status := 'posted'; new.cancel_reason := ''; new.cancelled_at := null; new.cancelled_by := null;
  end if;
  select * into fx from private.fx_base(new.currency, new.fx_rate, new.amount);
  new.fx_rate := fx.fx; new.amount_base := fx.base;
  if tg_op = 'UPDATE' and new.amount_base < private.payment_allocated(new.id) then
    raise exception 'Payment % is allocated to invoices for more than the new amount: change the allocations first', old.ref;
  end if;
  if tg_op = 'UPDATE' and new.customer_id <> old.customer_id and private.payment_allocated(new.id) > 0 then
    raise exception 'Payment % is allocated to invoices of its customer: remove the allocations first', old.ref;
  end if;
  if tg_op = 'UPDATE' and new.kind not in ('payment','advance') and private.payment_allocated(new.id) > 0 then
    raise exception 'Payment % is allocated to invoices: remove the allocations first', old.ref;
  end if;
  return new;
end $$;

create or replace function private.vouchers_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare fx record; lim numeric;
begin
  if tg_op = 'UPDATE' then
    if old.status = 'cancelled' then raise exception 'Voucher % is cancelled and cannot be changed', old.ref; end if;
    -- status, approval and cancellation columns are not writable by the app; voucher_action() sets them
    if old.status <> 'draft' and (new.direction, new.party_type, new.supplier_id, new.employee_id, new.party_name, new.purpose, new.method,
             new.amount, new.paid_on, new.cash_account_id, new.account_id, new.currency, new.fx_rate)
           is distinct from (old.direction, old.party_type, old.supplier_id, old.employee_id, old.party_name, old.purpose, old.method,
             old.amount, old.paid_on, old.cash_account_id, old.account_id, old.currency, old.fx_rate) then
      raise exception 'Voucher % is %: only its note and cheque number can change. Cancel it and make a new one.', old.ref, old.status;
    end if;
    new.ref := case when new.direction = old.direction then old.ref
                    else (case new.direction when 'payment' then 'PV-' else 'RV-' end) || substr(old.ref, 4) end;
    new.created_by := old.created_by; new.created_at := old.created_at;
  else
    new.ref := (case new.direction when 'payment' then 'PV-' else 'RV-' end) || nextval('public.voucher_ref_seq');
    new.submitted_by := null; new.submitted_at := null; new.approved_by := null; new.approved_at := null;
    new.cancel_reason := ''; new.cancelled_at := null; new.cancelled_by := null;
  end if;
  if new.party_type <> 'supplier' then new.supplier_id := null; end if;
  if new.party_type <> 'employee' then new.employee_id := null; end if;
  select * into fx from private.fx_base(new.currency, new.fx_rate, new.amount);
  new.fx_rate := fx.fx; new.amount_base := fx.base;
  if new.account_id is not null and exists (select 1 from public.accounts a where a.id = new.account_id and a.subtype in ('cash','bank')) then
    raise exception 'The account on the voucher is the other side of the cash: pick it in "Paid from / received into"';
  end if;
  if tg_op = 'INSERT' then
    -- a new voucher is a draft only when asked for; otherwise it is posted, or waits for approval when it is a large payment
    if new.status is distinct from 'draft' then
      lim := coalesce((select approval_limit from public.settings limit 1), 0);
      new.status := case when new.direction = 'payment' and lim > 0 and new.amount_base > lim and not private.has_role('admin')
                         then 'pending' else 'posted' end;
      new.submitted_by := auth.uid(); new.submitted_at := now();
      if new.status = 'posted' then new.approved_by := null; end if;
    end if;
  end if;
  if tg_op = 'UPDATE' then
    if new.amount_base < private.voucher_allocated(new.id) then
      raise exception 'Voucher % is allocated to bills for more than the new amount: change the allocations first', old.ref;
    end if;
    if (new.supplier_id is distinct from old.supplier_id or new.direction <> 'payment') and private.voucher_allocated(new.id) > 0 then
      raise exception 'Voucher % is allocated to bills: remove the allocations first', old.ref;
    end if;
  end if;
  return new;
end $$;

create or replace function private.bills_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare paid numeric;
begin
  if new.account_id is not null and exists (select 1 from public.accounts a where a.id = new.account_id
       and (a.type not in ('expense','asset') or a.subtype in ('cash','bank','receivable','vat_input'))) then
    raise exception 'A bill can be booked to an expense or a fixed asset account';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'void' and new.status = 'void' and (new.amount, new.vat, new.supplier_id, new.bill_date, new.category, new.account_id)
         is distinct from (old.amount, old.vat, old.supplier_id, old.bill_date, old.category, old.account_id) then
      raise exception 'Bill % is void and cannot be changed', old.ref;
    end if;
    paid := private.bill_allocated(old.id);
    if paid > 0 and new.status = 'void' and old.status <> 'void' then
      raise exception 'Bill % has payments (%): cancel those vouchers or remove the allocations before voiding it', old.ref, paid;
    end if;
    if paid > 0 and (new.amount + new.vat) < paid then
      raise exception 'Bill % has % paid: its total cannot be lower', old.ref, paid;
    end if;
    if paid > 0 and new.supplier_id <> old.supplier_id then raise exception 'Bill % has payments: its supplier cannot change', old.ref; end if;
    new.ref := old.ref; new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists bills_before on public.bills;
create trigger bills_before before insert or update on public.bills for each row execute function private.bills_before();

create or replace function private.invoices_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare paid numeric;
begin
  if tg_op = 'UPDATE' then
    if old.status = 'void' then raise exception 'Invoice % is void and cannot be changed', old.ref; end if;
    paid := private.invoice_allocated(old.id);
    if paid > 0 and new.status = 'void' then
      raise exception 'Invoice % has payments allocated (%): remove the allocations before voiding it', old.ref, paid;
    end if;
    if paid > 0 and (new.amount + new.vat) < paid then raise exception 'Invoice % has % paid: its total cannot be lower', old.ref, paid; end if;
    new.ref := old.ref; new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  if new.rental_id is not null then
    new.customer_id := (select customer_id from public.rentals where id = new.rental_id);
  end if;
  if tg_op = 'UPDATE' and new.customer_id <> old.customer_id and private.invoice_allocated(old.id) > 0 then
    raise exception 'Invoice % has payments allocated: its customer cannot change', old.ref;
  end if;
  return new;
end $$;

create or replace function private.expenses_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.account_id is not null and exists (select 1 from public.accounts a where a.id = new.account_id
       and (a.type not in ('expense','asset') or a.subtype in ('cash','bank','receivable','vat_input'))) then
    raise exception 'An expense can be booked to an expense or a fixed asset account';
  end if;
  if new.cash_account_id is not null and not exists (select 1 from public.accounts a where a.id = new.cash_account_id and a.subtype in ('cash','bank')) then
    raise exception 'The paid-from account must be a cash or bank account';
  end if;
  if tg_op = 'UPDATE' then new.created_by := old.created_by; new.created_at := old.created_at; end if;
  return new;
end $$;
drop trigger if exists expenses_before on public.expenses;
create trigger expenses_before before insert or update on public.expenses for each row execute function private.expenses_before();

-- ───────────────────────── what each document posts ─────────────────────────
-- Rental agreement: income is booked when the car comes back and the agreement closes.
create or replace function private.gl_post_rental(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.rentals; ln jsonb := '[]';
begin
  select * into r from public.rentals where id = p_id;
  if r.id is not null and r.status = 'returned' and r.total > 0 then
    ln := jsonb_build_array(
      private.jl(private.gl_acct('ar'), r.total, 0, 'Agreement ' || r.ref, r.branch_out_id, r.vehicle_id, r.customer_id),
      private.jl(private.gl_acct('inc_rental'), 0, r.subtotal, 'Rental ' || r.days || ' d', r.branch_out_id, r.vehicle_id),
      private.jl(private.gl_acct('vat_output'), 0, r.vat, 'VAT ' || r.vat_rate || '%', r.branch_out_id, r.vehicle_id, null, null, null, null, r.subtotal));
  end if;
  perform private.gl_sync('rental', p_id::text, private.dxb_date(coalesce(r.returned_at, r.end_at, now())), r.ref,
                          'Rental agreement ' || coalesce(r.ref, ''), ln);
end $$;

create or replace function private.gl_post_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.invoices; r public.rentals; ln jsonb := '[]';
begin
  select * into i from public.invoices where id = p_id;
  if i.id is not null and i.status = 'open' and i.total > 0 then
    select * into r from public.rentals where id = i.rental_id;
    ln := jsonb_build_array(
      private.jl(private.gl_acct('ar'), i.total, 0, 'Invoice ' || i.ref, r.branch_out_id, r.vehicle_id, i.customer_id),
      private.jl(private.gl_acct('inc_invoice_' || i.kind), 0, i.amount, left(i.description, 200), r.branch_out_id, r.vehicle_id),
      private.jl(private.gl_acct('vat_output'), 0, i.vat, 'VAT', r.branch_out_id, r.vehicle_id, null, null, null, null, i.amount));
  end if;
  perform private.gl_sync('invoice', p_id::text, i.issued_on, i.ref, left('Invoice ' || coalesce(i.ref, '') || ' · ' || coalesce(i.description, ''), 300), ln, false);
end $$;

create or replace function private.gl_post_payment(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.payments; r public.rentals; cash uuid; other uuid; ln jsonb := '[]'; a record;
begin
  select * into p from public.payments where id = p_id;
  if p.id is not null and p.status = 'posted' then
    select * into r from public.rentals where id = p.rental_id;
    cash := private.gl_cash_acct(p.cash_account_id, p.method);
    other := private.gl_acct(case p.kind when 'payment' then 'ar' when 'refund' then 'ar' when 'advance' then 'cust_advances' else 'deposits_held' end);
    if p.kind in ('payment','advance','deposit') then
      ln := jsonb_build_array(private.jl(cash, p.amount_base, 0, p.ref || ' ' || p.method, r.branch_out_id, r.vehicle_id),
                              private.jl(other, 0, p.amount_base, coalesce(r.ref, p.kind), r.branch_out_id, r.vehicle_id, p.customer_id));
    else
      ln := jsonb_build_array(private.jl(other, p.amount_base, 0, coalesce(r.ref, p.kind), r.branch_out_id, r.vehicle_id, p.customer_id),
                              private.jl(cash, 0, p.amount_base, p.ref || ' ' || p.method, r.branch_out_id, r.vehicle_id));
    end if;
  end if;
  perform private.gl_sync('payment', p_id::text, private.dxb_date(coalesce(p.paid_at, now())), p.ref,
                          left('Customer ' || replace(coalesce(p.kind, ''), '_', ' ') || ' ' || coalesce(p.ref, '') || coalesce(' · ' || nullif(p.note, ''), ''), 300), ln, false);
  -- an advance used on invoices: its allocations follow the payment
  for a in select id from public.allocations where payment_id = p_id loop perform private.gl_post_allocation(a.id); end loop;
end $$;

-- An advance that settles an invoice moves from Customer advances to Accounts receivable.
create or replace function private.gl_post_allocation(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.allocations; p public.payments; i public.invoices; ln jsonb := '[]';
begin
  select * into a from public.allocations where id = p_id;
  if a.id is not null and a.payment_id is not null then
    select * into p from public.payments where id = a.payment_id;
    select * into i from public.invoices where id = a.invoice_id;
    if p.kind = 'advance' and p.status = 'posted' then
      ln := jsonb_build_array(private.jl(private.gl_acct('cust_advances'), a.amount, 0, 'Advance ' || p.ref, null, null, p.customer_id),
                              private.jl(private.gl_acct('ar'), 0, a.amount, 'Invoice ' || i.ref, null, null, p.customer_id));
    end if;
  end if;
  perform private.gl_sync('allocation', p_id::text, coalesce(a.allocated_on, private.today()),
                          coalesce(p.ref, '') || ' → ' || coalesce(i.ref, ''), 'Advance used on invoice', ln);
end $$;

create or replace function private.gl_post_bill(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.bills; s text; ln jsonb := '[]';
begin
  select * into b from public.bills where id = p_id;
  if b.id is not null and b.status = 'open' and b.total > 0 then
    select name into s from public.suppliers where id = b.supplier_id;
    ln := jsonb_build_array(
      private.jl(coalesce(b.account_id, private.gl_acct('bill_' || b.category)), b.amount, 0, left(coalesce(nullif(b.description, ''), b.category), 200),
                 (select branch_id from public.vehicles where id = b.vehicle_id), b.vehicle_id, null, b.supplier_id),
      private.jl(private.gl_acct('vat_input'), b.vat, 0, 'VAT', null, b.vehicle_id, null, b.supplier_id, null, null, b.amount),
      private.jl(private.gl_acct('ap'), 0, b.total, 'Bill ' || b.ref || coalesce(' / ' || nullif(b.bill_no, ''), ''), null, null, null, b.supplier_id));
  end if;
  perform private.gl_sync('bill', p_id::text, b.bill_date, b.ref, left('Supplier bill ' || coalesce(b.ref, '') || ' · ' || coalesce(s, ''), 300), ln);
end $$;

create or replace function private.gl_post_expense(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.expenses; ln jsonb := '[]'; br uuid;
begin
  select * into e from public.expenses where id = p_id;
  if e.id is not null and e.amount + e.vat > 0 then
    br := (select branch_id from public.vehicles where id = e.vehicle_id);
    ln := jsonb_build_array(
      private.jl(coalesce(e.account_id, private.gl_acct('exp_' || e.category)), e.amount, 0, left(coalesce(nullif(e.description, ''), e.category), 200), br, e.vehicle_id),
      private.jl(private.gl_acct('vat_input'), e.vat, 0, 'VAT', br, e.vehicle_id, null, null, null, null, e.amount),
      private.jl(private.gl_cash_acct(e.cash_account_id, e.method), 0, e.amount + e.vat, e.method, br, e.vehicle_id));
  end if;
  perform private.gl_sync('expense', p_id::text, e.spent_on, 'EXP ' || coalesce(e.category, ''), left('Expense · ' || coalesce(e.description, ''), 300), ln);
end $$;

-- The account on the other side of a voucher's cash, from its purpose and party (unless one is picked on it).
create or replace function private.gl_voucher_counter(v public.vouchers) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if v.account_id is not null then return v.account_id; end if;
  if v.direction = 'payment' then
    if v.party_type = 'supplier' and v.purpose in ('bill','advance','refund','other') then return private.gl_acct('ap'); end if;
    if v.party_type = 'employee' and v.purpose = 'advance' then return private.gl_acct('emp_receivable'); end if;
    return private.gl_acct(case v.purpose when 'salary' then 'vp_salary' when 'rent' then 'exp_rent' when 'loan' then 'loans'
      when 'asset' then 'asset_purchase' when 'reimbursement' then 'vp_reimbursement' when 'deposit' then 'deposits_held'
      when 'expense' then 'vp_expense' else 'vp_other' end);
  end if;
  if v.party_type = 'supplier' then return private.gl_acct('ap'); end if;
  if v.party_type = 'employee' and v.purpose in ('recovery','advance','refund','other') then return private.gl_acct('emp_receivable'); end if;
  return private.gl_acct(case v.purpose when 'loan' then 'loans' when 'deposit' then 'deposits_held' when 'asset' then 'asset_disposal' else 'vr_other' end);
end $$;

create or replace function private.gl_post_voucher(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.vouchers; cash uuid; other uuid; ln jsonb := '[]'; party text;
begin
  select * into v from public.vouchers where id = p_id;
  if v.id is not null and v.status = 'posted' then
    cash := private.gl_cash_acct(v.cash_account_id, v.method);
    other := private.gl_voucher_counter(v);
    party := case v.party_type when 'supplier' then (select name from public.suppliers where id = v.supplier_id)
                               when 'employee' then (select full_name from public.employees where id = v.employee_id) else v.party_name end;
    if v.direction = 'payment' then
      ln := jsonb_build_array(private.jl(other, v.amount_base, 0, left(v.purpose || ' · ' || coalesce(party, ''), 200), null, null, null, v.supplier_id, v.employee_id),
                              private.jl(cash, 0, v.amount_base, v.method || coalesce(' ' || nullif(v.cheque_no, ''), '')));
    else
      ln := jsonb_build_array(private.jl(cash, v.amount_base, 0, v.method || coalesce(' ' || nullif(v.cheque_no, ''), '')),
                              private.jl(other, 0, v.amount_base, left(v.purpose || ' · ' || coalesce(party, ''), 200), null, null, null, v.supplier_id, v.employee_id));
    end if;
  end if;
  perform private.gl_sync('voucher', p_id::text, v.paid_on, v.ref,
                          left(case v.direction when 'payment' then 'Payment voucher ' else 'Receipt voucher ' end || coalesce(v.ref, '') || ' · ' || coalesce(party, ''), 300), ln);
end $$;

-- A fine or toll incurred while an employee had the car: the employee owes it, which recovers the company's fines cost.
create or replace function private.gl_post_fine(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare f public.fines; ln jsonb := '[]';
begin
  select * into f from public.fines where id = p_id;
  if f.id is not null and f.status = 'employee' and f.employee_id is not null and f.amount > 0 then
    ln := jsonb_build_array(private.jl(private.gl_acct('emp_receivable'), f.amount, 0, f.kind || ' ' || f.reference, null, f.vehicle_id, null, null, f.employee_id),
                            private.jl(private.gl_acct('fines_staff'), 0, f.amount, f.kind || ' ' || f.reference, null, f.vehicle_id));
  end if;
  perform private.gl_sync('fine', p_id::text, private.dxb_date(coalesce(f.occurred_at, now())), coalesce(nullif(f.reference, ''), f.kind),
                          left('Fine charged to employee · ' || coalesce(f.kind, '') || ' ' || coalesce(f.reference, ''), 300), ln);
end $$;

-- After-triggers: every change to a document brings its posting up to date in the same transaction.
create or replace function private.gl_doc_after() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rid uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  case tg_table_name
    when 'rentals'     then perform private.gl_post_rental(rid);
    when 'invoices'    then perform private.gl_post_invoice(rid);
    when 'payments'    then perform private.gl_post_payment(rid);
    when 'bills'       then perform private.gl_post_bill(rid);
    when 'expenses'    then perform private.gl_post_expense(rid);
    when 'vouchers'    then perform private.gl_post_voucher(rid);
    when 'allocations' then perform private.gl_post_allocation(rid);
    when 'fines'       then perform private.gl_post_fine(rid);
  end case;
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['rentals','invoices','payments','bills','expenses','vouchers','allocations','fines'] loop
    execute format('drop trigger if exists %1$s_gl on public.%1$s', t);
    execute format('create trigger %1$s_gl after insert or update or delete on public.%1$s for each row execute function private.gl_doc_after()', t);
  end loop;
end $$;

-- ───────────────────────── fixed assets: rules, depreciation, disposal ─────────────────────────
create or replace function private.assets_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.code := upper(trim(new.code));
  if new.asset_account_id is null then new.asset_account_id := private.gl_acct('fa_' || new.category); end if;
  if not exists (select 1 from public.accounts a where a.id = new.asset_account_id and a.subtype = 'fixed_asset') then
    raise exception 'Pick a fixed asset account for the asset';
  end if;
  new.depreciation_start := coalesce(new.depreciation_start, (date_trunc('month', new.purchase_date) + interval '1 month')::date);
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by; new.created_at := old.created_at;
    if old.status = 'disposed' and (new.status <> 'disposed' or (new.cost, new.residual, new.life_months, new.asset_account_id)
         is distinct from (old.cost, old.residual, old.life_months, old.asset_account_id)) then
      raise exception 'Asset % is disposed and cannot be changed', old.code;
    end if;
    -- status and disposal columns are not writable by the app; dispose_asset() sets them
    if (new.asset_account_id <> old.asset_account_id) and exists (select 1 from public.journal_lines l where l.asset_id = old.id) then
      raise exception 'Asset % has postings: its asset account cannot change', old.code;
    end if;
  else
    new.status := 'active'; new.disposed_on := null; new.disposal_amount := 0;
  end if;
  return new;
end $$;
drop trigger if exists assets_before on public.assets;
create trigger assets_before before insert or update on public.assets for each row execute function private.assets_before();
drop trigger if exists assets_touch on public.assets;
create trigger assets_touch before update on public.assets for each row execute function private.touch();

-- Depreciation posted so far for an asset (excluding one month's own run), plus what it had before the books started.
create or replace function private.asset_depreciated(p_asset uuid, p_except_month text default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select accumulated_opening from public.assets where id = p_asset), 0)
       + coalesce((select sum(l.credit - l.debit) from public.journal_lines l join public.journals j on j.id = l.journal_id
                    where l.asset_id = p_asset and l.account_id = private.gl_acct('acc_dep')
                      and j.status in ('posted','reversed') and j.source_type = 'depreciation'
                      and j.source_id is distinct from p_except_month), 0) $$;

-- Straight-line depreciation for one month, one journal per month (re-running a month replaces its entry).
create or replace function private.depreciate(p_month date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m date := date_trunc('month', p_month)::date; eom date; key text; a record; amt numeric; ln jsonb := '[]';
        v_total numeric := 0; n int := 0; jid uuid;
begin
  eom := ((m + interval '1 month')::date - 1); key := to_char(m, 'YYYY-MM');
  for a in select * from public.assets
            where depreciation_start <= eom and purchase_date <= eom
              and (status = 'active' or disposed_on > eom) order by code loop
    amt := least(round((a.cost - a.residual) / a.life_months, 2), a.cost - a.residual - private.asset_depreciated(a.id, key));
    if amt > 0 then
      ln := ln || jsonb_build_array(
        private.jl(private.gl_acct('dep_expense'), amt, 0, a.code || ' ' || a.name, a.branch_id, a.vehicle_id, null, null, null, a.id),
        private.jl(private.gl_acct('acc_dep'), 0, amt, a.code || ' ' || a.name, a.branch_id, a.vehicle_id, null, null, null, a.id));
      v_total := v_total + amt; n := n + 1;
    end if;
  end loop;
  jid := private.gl_sync('depreciation', key, eom, 'DEP ' || key, 'Depreciation ' || to_char(m, 'Mon YYYY'), ln);
  return jsonb_build_object('assets', n, 'amount', v_total, 'journal_id', jid);
end $$;

create or replace function public.run_depreciation(p_month date) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can run depreciation'; end if;
  if p_month is null then raise exception 'Pick a month'; end if;
  if date_trunc('month', p_month) > date_trunc('month', private.today()) then raise exception 'Depreciation cannot be run for a future month'; end if;
  return private.depreciate(p_month);
end $$;

create or replace function public.dispose_asset(p_asset uuid, p_date date, p_amount numeric, p_note text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare a public.assets; acc numeric; ln jsonb; diff numeric; jid uuid;
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can dispose of an asset'; end if;
  select * into a from public.assets where id = p_asset for update;
  if a.id is null then raise exception 'Asset not found'; end if;
  if a.status = 'disposed' then raise exception 'Asset % is already disposed', a.code; end if;
  if p_date is null or p_date < a.purchase_date then raise exception 'Pick a disposal date on or after the purchase date'; end if;
  if coalesce(p_amount, 0) < 0 then raise exception 'The sale amount cannot be negative'; end if;
  acc := private.asset_depreciated(a.id);
  diff := round(coalesce(p_amount, 0) + acc - a.cost, 2);   -- > 0 gain, < 0 loss
  ln := jsonb_build_array(
    private.jl(private.gl_acct('acc_dep'), acc, 0, a.code || ' accumulated depreciation', a.branch_id, a.vehicle_id, null, null, null, a.id),
    private.jl(private.gl_acct('asset_disposal'), coalesce(p_amount, 0), 0, a.code || ' sale amount due', a.branch_id, a.vehicle_id, null, null, null, a.id),
    private.jl(a.asset_account_id, 0, a.cost, a.code || ' cost', a.branch_id, a.vehicle_id, null, null, null, a.id),
    private.jl(private.gl_acct(case when diff >= 0 then 'gain_disposal' else 'loss_disposal' end), greatest(-diff, 0), greatest(diff, 0),
               a.code || case when diff >= 0 then ' gain on disposal' else ' loss on disposal' end, a.branch_id, a.vehicle_id, null, null, null, a.id));
  update public.assets set status = 'disposed', disposed_on = p_date, disposal_amount = coalesce(p_amount, 0),
         notes = left(trim(notes || ' ' || coalesce(p_note, '')), 500) where id = a.id;
  jid := private.gl_sync('disposal', a.id::text, p_date, a.code, left('Disposal of ' || a.code || ' ' || a.name, 300), ln);
  return jid;
end $$;

-- ───────────────────────── manual journal entries ─────────────────────────
-- Save a manual journal entry (header + lines) in one step. action: save (draft) | submit | post.
-- Posting above the approval limit by someone other than an admin sends it for approval instead.
create or replace function public.save_journal(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.journals; jid uuid := nullif(p->>'id', '')::uuid; act text := coalesce(p->>'action', 'save');
        l jsonb; o int := 0; v_total numeric; lim numeric; target text;
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to do this.'; end if;
  if act not in ('save','submit','post') then raise exception 'Unknown action %', act; end if;
  if act = 'post' and not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can post journal entries'; end if;
  if nullif(p->>'entry_date', '') is null then raise exception 'Enter the journal date'; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') < 2 then
    raise exception 'A journal entry needs at least two lines';
  end if;
  if jsonb_array_length(p->'lines') > 200 then raise exception 'A journal entry can have at most 200 lines'; end if;
  if jid is null then
    insert into public.journals (entry_date, reference, description)
    values ((p->>'entry_date')::date, left(coalesce(p->>'reference', ''), 60), left(coalesce(p->>'description', ''), 300))
    returning * into j;
  else
    select * into j from public.journals where id = jid for update;
    if j.id is null then raise exception 'Journal entry not found'; end if;
    if j.source_type <> 'manual' then raise exception '% was made by the system from a document: change the document instead', j.ref; end if;
    if j.status <> 'draft' then raise exception 'Journal entry % is %: only drafts can be changed', j.ref, j.status; end if;
    update public.journals set entry_date = (p->>'entry_date')::date, reference = left(coalesce(p->>'reference', ''), 60),
           description = left(coalesce(p->>'description', ''), 300) where id = jid returning * into j;
    delete from public.journal_lines where journal_id = jid;
  end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    o := o + 1;
    if coalesce((l->>'debit')::numeric, 0) < 0 or coalesce((l->>'credit')::numeric, 0) < 0 then raise exception 'Line %: amounts cannot be negative', o; end if;
    if coalesce((l->>'debit')::numeric, 0) > 0 and coalesce((l->>'credit')::numeric, 0) > 0 then raise exception 'Line %: enter either a debit or a credit', o; end if;
    if coalesce((l->>'debit')::numeric, 0) = 0 and coalesce((l->>'credit')::numeric, 0) = 0 then raise exception 'Line %: enter an amount', o; end if;
    if nullif(l->>'account_id', '') is null then raise exception 'Line %: pick an account', o; end if;
    insert into public.journal_lines (journal_id, line_no, account_id, debit, credit, memo, branch_id, vehicle_id, customer_id,
                                      supplier_id, employee_id, tax_base)
    values (j.id, o, (l->>'account_id')::uuid, round(coalesce((l->>'debit')::numeric, 0), 2), round(coalesce((l->>'credit')::numeric, 0), 2),
            left(coalesce(l->>'memo', ''), 200), nullif(l->>'branch_id', '')::uuid, nullif(l->>'vehicle_id', '')::uuid,
            nullif(l->>'customer_id', '')::uuid, nullif(l->>'supplier_id', '')::uuid, nullif(l->>'employee_id', '')::uuid,
            round(coalesce(nullif(l->>'tax_base', '')::numeric, 0), 2));
  end loop;
  select coalesce(sum(debit), 0) into v_total from public.journal_lines where journal_id = j.id;
  update public.journals set total = v_total where id = j.id;   -- running total for drafts
  if act in ('submit','post') then
    lim := coalesce((select approval_limit from public.settings limit 1), 0);
    target := case when act = 'post' and (private.has_role('admin') or lim = 0 or v_total <= lim) then 'posted' else 'pending' end;
    update public.journals set status = target where id = j.id;
  end if;
  select * into j from public.journals where id = j.id;
  return jsonb_build_object('id', j.id, 'ref', j.ref, 'status', j.status, 'total', j.total);
end $$;

create or replace function public.delete_journal(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare j public.journals;
begin
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then raise exception '% was made by the system from a document and cannot be deleted', j.ref; end if;
  if not (private.has_role('admin','accountant') or (private.has_role('manager') and j.created_by = auth.uid())) then
    raise exception 'Your role is not allowed to do this.';
  end if;
  delete from public.journals where id = p_id;   -- the guard allows drafts only
end $$;

-- Approve (post) or reject (back to draft) a journal entry waiting for approval. The approver cannot be its author.
create or replace function public.approve_journal(p_id uuid, p_approve boolean, p_note text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare j public.journals;
begin
  if not private.has_role('admin','manager') then raise exception 'Only an admin or manager can approve'; end if;
  select * into j from public.journals where id = p_id for update;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.status <> 'pending' then raise exception 'Journal entry % is not waiting for approval', j.ref; end if;
  if auth.uid() in (j.created_by, j.submitted_by) then raise exception 'Someone other than the author must approve %', j.ref; end if;
  if p_approve then
    update public.journals set status = 'posted', approved_by = auth.uid(), approved_at = now() where id = p_id;
  else
    update public.journals set status = 'draft',
      description = left(description || coalesce(' [Rejected: ' || nullif(p_note, '') || ']', ' [Rejected]'), 300) where id = p_id;
  end if;
  return (select status from public.journals where id = p_id);
end $$;

-- Reverse a posted manual journal entry. Entries made from documents follow their document instead.
create or replace function public.reverse_journal(p_id uuid, p_date date default null, p_reason text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare j public.journals;
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can reverse journal entries'; end if;
  select * into j from public.journals where id = p_id;
  if j.id is null then raise exception 'Journal entry not found'; end if;
  if j.source_type <> 'manual' then
    raise exception '% was made from a document (%): void, cancel or correct that document and its entry is reversed for you', j.ref, j.source_ref;
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason for the reversal'; end if;
  return private.gl_reverse(p_id, p_reason, p_date);
end $$;

-- ───────────────────────── vouchers: approval workflow ─────────────────────────
-- submit (draft → posted, or pending above the approval limit) · approve (pending → posted) · reject (pending → draft) · cancel
create or replace function public.voucher_action(p_id uuid, p_action text, p_note text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare v public.vouchers; lim numeric;
begin
  select * into v from public.vouchers where id = p_id for update;
  if v.id is null then raise exception 'Voucher not found'; end if;
  if p_action = 'submit' then
    if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to do this.'; end if;
    if v.status <> 'draft' then raise exception 'Voucher % is not a draft', v.ref; end if;
    lim := coalesce((select approval_limit from public.settings limit 1), 0);
    update public.vouchers set status = case when v.direction = 'payment' and lim > 0 and v.amount_base > lim and not private.has_role('admin')
                                             then 'pending' else 'posted' end,
           submitted_by = auth.uid(), submitted_at = now() where id = p_id;
  elsif p_action in ('approve','reject') then
    if not private.has_role('admin','manager') then raise exception 'Only an admin or manager can approve'; end if;
    if v.status <> 'pending' then raise exception 'Voucher % is not waiting for approval', v.ref; end if;
    if auth.uid() in (v.created_by, v.submitted_by) then raise exception 'Someone other than the person who made % must approve it', v.ref; end if;
    if p_action = 'approve' then
      update public.vouchers set status = 'posted', approved_by = auth.uid(), approved_at = now() where id = p_id;
    else
      update public.vouchers set status = 'draft', note = left(note || coalesce(' [Rejected: ' || nullif(p_note, '') || ']', ' [Rejected]'), 2000)
       where id = p_id;
    end if;
  elsif p_action = 'cancel' then
    if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can cancel a voucher'; end if;
    if v.status = 'cancelled' then raise exception 'Voucher % is already cancelled', v.ref; end if;
    if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Give the reason for cancelling'; end if;
    update public.vouchers set status = 'cancelled', cancel_reason = left(p_note, 300), cancelled_at = now(), cancelled_by = auth.uid()
     where id = p_id;
  else
    raise exception 'Unknown action %', p_action;
  end if;
  return (select status from public.vouchers where id = p_id);
end $$;

create or replace function public.cancel_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.payments;
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can cancel a payment'; end if;
  select * into p from public.payments where id = p_id for update;
  if p.id is null then raise exception 'Payment not found'; end if;
  if p.status = 'cancelled' then raise exception 'Payment % is already cancelled', p.ref; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason for cancelling'; end if;
  update public.payments set status = 'cancelled', cancel_reason = left(p_reason, 300), cancelled_at = now(), cancelled_by = auth.uid()
   where id = p_id;
end $$;

-- ───────────────────────── period closing ─────────────────────────
create or replace function public.close_period(p_month date, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare m date := date_trunc('month', p_month)::date; n int;
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can close a period'; end if;
  if m is null then raise exception 'Pick a month'; end if;
  if m >= date_trunc('month', private.today())::date then raise exception 'Only a month that has ended can be closed'; end if;
  select count(*) into n from public.journals where status in ('draft','pending') and entry_date >= m and entry_date < m + interval '1 month';
  if n > 0 then raise exception '% journal entries in % are still draft or waiting for approval: post or delete them first', n, to_char(m, 'Mon YYYY'); end if;
  select count(*) into n from public.vouchers where status in ('draft','pending') and paid_on >= m and paid_on < m + interval '1 month';
  if n > 0 then raise exception '% vouchers in % are still draft or waiting for approval: post or cancel them first', n, to_char(m, 'Mon YYYY'); end if;
  insert into public.fiscal_periods (month, status, closed_by, closed_at, note) values (m, 'closed', auth.uid(), now(), left(coalesce(p_note, ''), 300))
  on conflict (month) do update set status = 'closed', closed_by = auth.uid(), closed_at = now(), note = left(coalesce(p_note, ''), 300), updated_at = now();
end $$;

create or replace function public.reopen_period(p_month date, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare m date := date_trunc('month', p_month)::date;
begin
  if not private.has_role('admin') then raise exception 'Only an admin can reopen a closed period'; end if;
  if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Give the reason for reopening'; end if;
  update public.fiscal_periods set status = 'open', reopened_by = auth.uid(), reopened_at = now(),
         note = left(coalesce(p_note, ''), 300), updated_at = now() where month = m and status = 'closed';
  if not found then raise exception '% is not closed', to_char(m, 'Mon YYYY'); end if;
end $$;

-- Post every document that should have an entry and has none (used at installation; safe to run again:
-- documents that already have their entry are left as they are, so nothing is posted twice and a changed
-- posting account only applies to new entries).
create or replace function private.gl_unposted(p_type text, p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.journals j where j.source_type = p_type and j.source_id = p_id::text
                        and j.status = 'posted' and j.reversal_of is null) $$;
create or replace function private.gl_post_all() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0; before int := (select count(*) from public.journals where status = 'posted' and reversal_of is null);
begin
  for r in select id from public.rentals where status = 'returned' and total > 0 and private.gl_unposted('rental', id) order by returned_at loop
    perform private.gl_post_rental(r.id); end loop;
  for r in select id from public.invoices where status = 'open' and private.gl_unposted('invoice', id) order by issued_on, created_at loop
    perform private.gl_post_invoice(r.id); end loop;
  for r in select id from public.payments where status = 'posted' and private.gl_unposted('payment', id) order by paid_at loop
    perform private.gl_post_payment(r.id); end loop;
  for r in select id from public.bills where status = 'open' and private.gl_unposted('bill', id) order by bill_date, created_at loop
    perform private.gl_post_bill(r.id); end loop;
  for r in select id from public.expenses where private.gl_unposted('expense', id) order by spent_on, created_at loop
    perform private.gl_post_expense(r.id); end loop;
  for r in select id from public.vouchers where status = 'posted' and private.gl_unposted('voucher', id) order by paid_on, created_at loop
    perform private.gl_post_voucher(r.id); end loop;
  for r in select a.id from public.allocations a join public.payments p on p.id = a.payment_id
            where p.kind = 'advance' and p.status = 'posted' and private.gl_unposted('allocation', a.id) loop
    perform private.gl_post_allocation(r.id); end loop;
  for r in select id from public.fines where status = 'employee' and private.gl_unposted('fine', id) loop
    perform private.gl_post_fine(r.id); end loop;
  select count(*) - before into n from public.journals where status = 'posted' and reversal_of is null;
  return n;
end $$;
create or replace function public.gl_post_existing() returns int
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role('admin','accountant') then raise exception 'Only an admin or accountant can do this'; end if;
  return private.gl_post_all();
end $$;

-- ───────────────────────── reports ─────────────────────────
-- Balances per account: before p_from (opening), movements from p_from to p_to, and closing. debit - credit (> 0 = debit balance).
create or replace function public.gl_balances(p_from date default null, p_to date default null, p_branch uuid default null)
returns table (account_id uuid, code text, name text, name_ar text, type text, subtype text, parent_id uuid, postable boolean, active boolean,
               opening numeric, debit numeric, credit numeric, closing numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to see the accounts'; end if;
  return query
  with mv as (
    select l.account_id,
           sum(case when p_from is not null and j.entry_date < p_from then l.debit - l.credit else 0 end) as opening,
           sum(case when (p_from is null or j.entry_date >= p_from) then l.debit else 0 end) as debit,
           sum(case when (p_from is null or j.entry_date >= p_from) then l.credit else 0 end) as credit
      from public.journal_lines l join public.journals j on j.id = l.journal_id
     where j.status in ('posted','reversed') and (p_to is null or j.entry_date <= p_to)
       and (p_branch is null or l.branch_id = p_branch)
     group by l.account_id)
  select a.id, a.code, a.name, a.name_ar, a.type, a.subtype, a.parent_id, a.postable, a.active,
         coalesce(mv.opening, 0)::numeric(14,2), coalesce(mv.debit, 0)::numeric(14,2), coalesce(mv.credit, 0)::numeric(14,2),
         (coalesce(mv.opening, 0) + coalesce(mv.debit, 0) - coalesce(mv.credit, 0))::numeric(14,2)
    from public.accounts a left join mv on mv.account_id = a.id
   order by a.code;
end $$;

-- Ledger lines with a running balance, for one account and/or one customer, supplier or employee.
create or replace function public.gl_ledger(p_account uuid default null, p_from date default null, p_to date default null,
  p_branch uuid default null, p_party_type text default null, p_party uuid default null)
returns table (entry_date date, journal_id uuid, ref text, source_type text, source_ref text, description text, memo text,
               account_id uuid, debit numeric, credit numeric, balance numeric, is_opening boolean)
language plpgsql stable security definer set search_path = '' as $$
declare op numeric := 0;
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to see the accounts'; end if;
  if p_account is null and p_party is null then raise exception 'Pick an account or a customer, supplier or employee'; end if;
  if p_party is not null and coalesce(p_party_type, '') not in ('customer','supplier','employee') then raise exception 'Unknown party type'; end if;
  if p_from is not null then
    select coalesce(sum(l.debit - l.credit), 0) into op
      from public.journal_lines l join public.journals j on j.id = l.journal_id
     where j.status in ('posted','reversed') and j.entry_date < p_from
       and (p_account is null or l.account_id = p_account) and (p_branch is null or l.branch_id = p_branch)
       and (p_party is null or (p_party_type = 'customer' and l.customer_id = p_party) or (p_party_type = 'supplier' and l.supplier_id = p_party)
            or (p_party_type = 'employee' and l.employee_id = p_party));
  end if;
  return query
  select q.entry_date, q.journal_id, q.ref, q.source_type, q.source_ref, q.description, q.memo, q.account_id, q.debit, q.credit, q.balance, q.is_opening
    from (
      select p_from as entry_date, null::uuid as journal_id, ''::text as ref, ''::text as source_type, ''::text as source_ref,
             'Opening balance'::text as description, ''::text as memo, p_account as account_id, 0::numeric(14,2) as debit, 0::numeric(14,2) as credit,
             op::numeric(14,2) as balance, true as is_opening, 0::bigint as seq
       where p_from is not null
      union all
      select x.entry_date, x.journal_id, x.ref, x.source_type, x.source_ref, x.description, x.memo, x.account_id, x.debit, x.credit,
             (op + sum(x.debit - x.credit) over w)::numeric(14,2), false, row_number() over w
        from (select j.entry_date, j.id as journal_id, j.ref, j.source_type, j.source_ref, j.description, l.memo, l.account_id, l.debit, l.credit,
                     j.posted_at, l.line_no
                from public.journal_lines l join public.journals j on j.id = l.journal_id
               where j.status in ('posted','reversed') and (p_from is null or j.entry_date >= p_from) and (p_to is null or j.entry_date <= p_to)
                 and (p_account is null or l.account_id = p_account) and (p_branch is null or l.branch_id = p_branch)
                 and (p_party is null or (p_party_type = 'customer' and l.customer_id = p_party) or (p_party_type = 'supplier' and l.supplier_id = p_party)
                      or (p_party_type = 'employee' and l.employee_id = p_party))
               order by j.entry_date, j.posted_at, j.ref, l.line_no
               limit 5000) x
      window w as (order by x.entry_date, x.posted_at, x.ref, x.line_no rows unbounded preceding)
    ) q
   order by q.seq;
end $$;

-- Cash flow (direct method): every journal that moves cash or bank is split over its other accounts.
create or replace function public.gl_cash_flow(p_from date, p_to date)
returns table (section text, account_id uuid, code text, name text, amount numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to see the accounts'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick a valid period'; end if;
  return query
  with cj as (
    select distinct j.id from public.journals j join public.journal_lines l on l.journal_id = j.id join public.accounts a on a.id = l.account_id
     where j.status in ('posted','reversed') and j.entry_date between p_from and p_to and a.subtype in ('cash','bank'))
  select private.cash_flow_section(a.subtype), a.id, a.code, a.name, sum(l.credit - l.debit)::numeric(14,2)
    from cj join public.journal_lines l on l.journal_id = cj.id join public.accounts a on a.id = l.account_id
   where a.subtype not in ('cash','bank')
   group by 1, 2, 3, 4
  having sum(l.credit - l.debit) <> 0
  union all
  select 'opening_cash', null, '', '', coalesce(sum(l.debit - l.credit), 0)::numeric(14,2)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.status in ('posted','reversed') and j.entry_date < p_from and a.subtype in ('cash','bank')
  union all
  select 'closing_cash', null, '', '', coalesce(sum(l.debit - l.credit), 0)::numeric(14,2)
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.status in ('posted','reversed') and j.entry_date <= p_to and a.subtype in ('cash','bank');
end $$;

-- VAT return figures (FTA VAT 201 layout) from the ledger. Base amounts come from the VAT lines.
create or replace function public.vat_return(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare out_base numeric; out_vat numeric; in_base numeric; in_vat numeric; zero numeric;
begin
  if not private.has_role('admin','manager','accountant') then raise exception 'Your role is not allowed to see the accounts'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick a valid period'; end if;
  select coalesce(sum(case when a.subtype = 'vat_output' then l.tax_base end), 0),
         coalesce(sum(case when a.subtype = 'vat_output' then l.credit - l.debit end), 0),
         coalesce(sum(case when a.subtype = 'vat_input' then l.tax_base end), 0),
         coalesce(sum(case when a.subtype = 'vat_input' then l.debit - l.credit end), 0)
    into out_base, out_vat, in_base, in_vat
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.status in ('posted','reversed') and j.entry_date between p_from and p_to and a.subtype in ('vat_output','vat_input');
  -- sales with no VAT line in their entry: zero-rated, exempt or out of scope (e.g. fines passed on at cost)
  select coalesce(sum(l.credit - l.debit), 0) into zero
    from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts a on a.id = l.account_id
   where j.status in ('posted','reversed') and j.entry_date between p_from and p_to and a.type = 'income'
     and j.source_type not in ('disposal')
     and not exists (select 1 from public.journal_lines v join public.accounts va on va.id = v.account_id
                      where v.journal_id = j.id and va.subtype = 'vat_output');
  return jsonb_build_object(
    'from', p_from, 'to', p_to, 'emirate', coalesce((select company_emirate from public.settings limit 1), 'Dubai'),
    'box1_base', round(out_base, 2), 'box1_vat', round(out_vat, 2),
    'box4_5_base', round(zero, 2),
    'box9_base', round(in_base, 2), 'box9_vat', round(in_vat, 2),
    'box12_due', round(out_vat, 2), 'box13_recoverable', round(in_vat, 2), 'box14_net', round(out_vat - in_vat, 2));
end $$;

-- ───────────────────────── balances of bills and invoices ─────────────────────────
create or replace view public.rental_balances with (security_invoker = true) as
select r.id as rental_id,
       r.total,
       coalesce(p.paid, 0)::numeric(12,2) as paid,
       coalesce(p.deposit_held, 0)::numeric(12,2) as deposit_held,
       (r.total + coalesce(i.invoiced, 0) - coalesce(p.paid, 0))::numeric(12,2) as balance,
       coalesce(i.invoiced, 0)::numeric(12,2) as invoiced
  from public.rentals r
  left join (select rental_id,
                    sum(case kind when 'payment' then amount_base when 'refund' then -amount_base else 0 end) as paid,
                    sum(case kind when 'deposit' then amount_base when 'deposit_return' then -amount_base else 0 end) as deposit_held
               from public.payments where rental_id is not null and status = 'posted' group by rental_id) p on p.rental_id = r.id
  left join (select rental_id, sum(total) as invoiced
               from public.invoices where status = 'open' and rental_id is not null group by rental_id) i on i.rental_id = r.id;

create or replace view public.bill_balances with (security_invoker = true) as
select b.id as bill_id, b.total,
       coalesce(sum(a.amount) filter (where v.status = 'posted'), 0)::numeric(12,2) as paid,
       coalesce(sum(a.amount) filter (where v.status in ('draft','pending')), 0)::numeric(12,2) as in_progress,
       (case when b.status = 'void' then 0 else b.total - coalesce(sum(a.amount) filter (where v.status <> 'cancelled'), 0) end)::numeric(12,2) as outstanding,
       case when b.status = 'void' then 'void'
            when coalesce(sum(a.amount) filter (where v.status = 'posted'), 0) >= b.total then 'paid'
            when coalesce(sum(a.amount) filter (where v.status <> 'cancelled'), 0) > 0 then 'part_paid'
            else 'unpaid' end as pay_status
  from public.bills b
  left join public.allocations a on a.bill_id = b.id
  left join public.vouchers v on v.id = a.voucher_id
 group by b.id;

-- An invoice on an agreement is also settled by payments on that agreement (the agreement's balance).
create or replace view public.invoice_balances with (security_invoker = true) as
select i.id as invoice_id, i.total,
       coalesce(al.allocated, 0)::numeric(12,2) as allocated,
       (case when i.status = 'void' then 0
             when i.rental_id is not null then least(i.total - coalesce(al.allocated, 0), greatest(coalesce(rb.balance, 0), 0))
             else i.total - coalesce(al.allocated, 0) end)::numeric(12,2) as outstanding,
       case when i.status = 'void' then 'void'
            when (case when i.rental_id is not null then least(i.total - coalesce(al.allocated, 0), greatest(coalesce(rb.balance, 0), 0))
                       else i.total - coalesce(al.allocated, 0) end) <= 0 then 'paid'
            when coalesce(al.allocated, 0) > 0 or (i.rental_id is not null and coalesce(rb.balance, 0) < i.total) then 'part_paid'
            else 'unpaid' end as pay_status
  from public.invoices i
  left join (select a.invoice_id, sum(a.amount) as allocated from public.allocations a join public.payments p on p.id = a.payment_id
              where p.status = 'posted' group by a.invoice_id) al on al.invoice_id = i.id
  left join public.rental_balances rb on rb.rental_id = i.rental_id;

-- Depreciation to date and book value of each fixed asset.
create or replace view public.asset_balances with (security_invoker = true) as
select a.id as asset_id, a.cost,
       (a.accumulated_opening + coalesce(d.dep, 0))::numeric(12,2) as depreciated,
       (case when a.status = 'disposed' then 0 else a.cost - a.accumulated_opening - coalesce(d.dep, 0) end)::numeric(12,2) as book_value
  from public.assets a
  left join (select l.asset_id, sum(l.credit - l.debit) as dep
               from public.journal_lines l join public.journals j on j.id = l.journal_id join public.accounts ac on ac.id = l.account_id
              where ac.subtype = 'accumulated_depreciation' and j.status in ('posted','reversed') and j.source_type = 'depreciation'
                and l.asset_id is not null
              group by l.asset_id) d on d.asset_id = a.id;

-- ───────────────────────── attachments (supporting documents) ─────────────────────────
create table if not exists public.attachments (
  id          uuid primary key default gen_random_uuid(),
  entity      text not null check (entity in ('journals','payments','vouchers','bills','expenses','invoices','assets')),
  entity_id   uuid not null,
  path        text not null unique check (length(path) <= 300),
  file_name   text not null default '' check (length(file_name) <= 160),
  mime        text not null default '' check (mime in ('', 'application/pdf','image/jpeg','image/png','image/webp')),
  size        int not null default 0 check (size between 0 and 10485760),
  created_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint attachments_path_chk check (path like entity || '/' || entity_id::text || '/%' and path !~ '\.\.')
);
create index if not exists attachments_entity_idx on public.attachments (entity, entity_id);
-- created_by / created_at are not writable by the app, so they always record the uploader.

do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Supabase Storage not found: skipping the documents bucket';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('documents', 'documents', false, 10485760, array['application/pdf','image/jpeg','image/png','image/webp'])
  on conflict (id) do nothing;
  execute 'drop policy if exists documents_read on storage.objects';
  execute 'drop policy if exists documents_insert on storage.objects';
  execute 'drop policy if exists documents_delete on storage.objects';
  execute $p$create policy documents_read on storage.objects for select to authenticated
             using (bucket_id = 'documents' and ((select private.has_role('admin','manager','accountant')) or (owner_id = (select auth.uid()::text) and (select private.is_member()))))$p$;
  execute $p$create policy documents_insert on storage.objects for insert to authenticated
             with check (bucket_id = 'documents' and (select private.is_member())
                         and (storage.foldername(name))[1] in ('journals','payments','vouchers','bills','expenses','invoices','assets'))$p$;
  execute $p$create policy documents_delete on storage.objects for delete to authenticated
             using (bucket_id = 'documents' and (select private.has_role('admin','accountant')))$p$;
end $$;

-- ───────────────────────── chart of accounts: starter chart for a UAE car rental company ─────────────────────────
insert into public.accounts (code, name, name_ar, type, subtype, postable) values
  ('1000','Assets','الأصول','asset','other',false),
  ('2000','Liabilities','الخصوم','liability','other',false),
  ('3000','Equity','حقوق الملكية','equity','other',false),
  ('4000','Income','الإيرادات','income','other',false),
  ('5000','Expenses','المصروفات','expense','other',false)
on conflict do nothing;
insert into public.accounts (code, name, name_ar, type, subtype, parent_id)
select v.code, v.name, v.name_ar, v.type, v.subtype, (select id from public.accounts p where p.code = v.parent)
  from (values
  ('1010','Cash on hand','النقد في الصندوق','asset','cash','1000'),
  ('1020','Bank account','الحساب البنكي','asset','bank','1000'),
  ('1030','Card settlements (clearing)','تسويات البطاقات','asset','bank','1000'),
  ('1100','Accounts receivable · customers','ذمم العملاء المدينة','asset','receivable','1000'),
  ('1150','Employee receivables','ذمم الموظفين','asset','current_asset','1000'),
  ('1160','Other receivables','ذمم مدينة أخرى','asset','current_asset','1000'),
  ('1200','VAT recoverable (input)','ضريبة المدخلات القابلة للاسترداد','asset','vat_input','1000'),
  ('1300','Prepaid expenses','مصروفات مدفوعة مقدمًا','asset','current_asset','1000'),
  ('1500','Vehicles','المركبات','asset','fixed_asset','1000'),
  ('1510','Furniture & equipment','الأثاث والمعدات','asset','fixed_asset','1000'),
  ('1520','Computers & IT','أجهزة الحاسوب','asset','fixed_asset','1000'),
  ('1530','Leasehold improvements','تحسينات المباني المستأجرة','asset','fixed_asset','1000'),
  ('1590','Accumulated depreciation','مجمع الإهلاك','asset','accumulated_depreciation','1000'),
  ('2100','Accounts payable · suppliers','ذمم الموردين الدائنة','liability','payable','2000'),
  ('2150','Accrued expenses','مصروفات مستحقة','liability','current_liability','2000'),
  ('2200','VAT payable (output)','ضريبة المخرجات المستحقة','liability','vat_output','2000'),
  ('2300','Customer advances','دفعات مقدمة من العملاء','liability','current_liability','2000'),
  ('2310','Security deposits held','تأمينات مستلمة','liability','current_liability','2000'),
  ('2400','Loans','القروض','liability','long_term_liability','2000'),
  ('2500','Salaries payable','رواتب مستحقة','liability','current_liability','2000'),
  ('3100','Owner''s capital','رأس المال','equity','equity','3000'),
  ('3200','Owner''s drawings','مسحوبات المالك','equity','equity','3000'),
  ('3800','Opening balance equity','أرصدة افتتاحية','equity','equity','3000'),
  ('3900','Retained earnings','الأرباح المحتجزة','equity','retained_earnings','3000'),
  ('4100','Rental income','إيرادات التأجير','income','income','4000'),
  ('4200','Fines & tolls recharged','مخالفات ورسوم معاد تحميلها','income','income','4000'),
  ('4300','Damage recovery','تعويضات الأضرار','income','income','4000'),
  ('4400','Fuel & other charges','رسوم الوقود وغيرها','income','income','4000'),
  ('4900','Other income','إيرادات أخرى','income','other_income','4000'),
  ('4950','Gain on asset disposal','أرباح بيع الأصول','income','other_income','4000'),
  ('5100','Repairs & maintenance','الإصلاح والصيانة','expense','expense','5000'),
  ('5200','Fuel','الوقود','expense','expense','5000'),
  ('5300','Salaries & wages','الرواتب والأجور','expense','expense','5000'),
  ('5400','Rent','الإيجار','expense','expense','5000'),
  ('5450','Utilities','المرافق','expense','expense','5000'),
  ('5500','Insurance','التأمين','expense','expense','5000'),
  ('5600','Registration & licensing','التسجيل والتراخيص','expense','expense','5000'),
  ('5650','Vehicle leasing','استئجار المركبات','expense','expense','5000'),
  ('5700','Fines & tolls','المخالفات والرسوم','expense','expense','5000'),
  ('5750','Marketing','التسويق','expense','expense','5000'),
  ('5800','Office & administration','مصروفات إدارية','expense','expense','5000'),
  ('5850','Depreciation','الإهلاك','expense','expense','5000'),
  ('5900','Other expenses','مصروفات أخرى','expense','expense','5000'),
  ('5950','Loss on asset disposal','خسائر بيع الأصول','expense','expense','5000')
  ) as v(code, name, name_ar, type, subtype, parent)
 where not exists (select 1 from public.accounts a where upper(a.code) = v.code);

insert into public.gl_mappings (key, label, account_id, sort)
select v.key, v.label, (select id from public.accounts a where a.code = v.code), v.sort
  from (values
  ('cash_cash','Cash payments and receipts','1010',1), ('cash_bank','Bank transfers','1020',2), ('cash_cheque','Cheques','1020',3),
  ('cash_card','Card payments','1030',4),
  ('ar','Customer receivables','1100',10), ('cust_advances','Customer advances','2300',11), ('deposits_held','Security deposits','2310',12),
  ('ap','Supplier payables','2100',13), ('emp_receivable','Employee receivables','1150',14),
  ('vat_output','VAT on sales (output)','2200',15), ('vat_input','VAT on purchases (input)','1200',16), ('loans','Loans','2400',17),
  ('inc_rental','Rental agreements','4100',20), ('inc_invoice_rental','Invoices · rental','4100',21), ('inc_invoice_fines','Invoices · fines & tolls','4200',22),
  ('inc_invoice_damage','Invoices · damage','4300',23), ('inc_invoice_fuel','Invoices · fuel','4400',24), ('inc_invoice_other','Invoices · other','4900',25),
  ('vr_other','Receipt vouchers · other income','4900',26),
  ('bill_maintenance','Bills · maintenance','5100',30), ('bill_parts','Bills · parts','5100',31), ('bill_tyres','Bills · tyres','5100',32),
  ('bill_insurance','Bills · insurance','5500',33), ('bill_registration','Bills · registration','5600',34), ('bill_leasing','Bills · leasing','5650',35),
  ('bill_fuel','Bills · fuel','5200',36), ('bill_rent','Bills · rent','5400',37), ('bill_utilities','Bills · utilities','5450',38),
  ('bill_marketing','Bills · marketing','5750',39), ('bill_office','Bills · office','5800',40), ('bill_other','Bills · other','5900',41),
  ('exp_fuel','Expenses · fuel','5200',50), ('exp_salary','Expenses · salary','5300',51), ('exp_rent','Expenses · rent','5400',52),
  ('exp_utilities','Expenses · utilities','5450',53), ('exp_insurance','Expenses · insurance','5500',54), ('exp_registration','Expenses · registration','5600',55),
  ('exp_marketing','Expenses · marketing','5750',56), ('exp_office','Expenses · office','5800',57), ('exp_other','Expenses · other','5900',58),
  ('vp_salary','Payment vouchers · salary','5300',60), ('vp_reimbursement','Payment vouchers · reimbursement','5900',61),
  ('vp_expense','Payment vouchers · expense','5900',62), ('vp_other','Payment vouchers · other','5900',63),
  ('asset_purchase','Payment vouchers · asset purchase','1510',64),
  ('fines_staff','Fines charged to employees (recovers fines cost)','5700',70),
  ('fa_vehicle','Fixed assets · vehicles','1500',80), ('fa_furniture','Fixed assets · furniture','1510',81), ('fa_equipment','Fixed assets · equipment','1510',82),
  ('fa_computer','Fixed assets · computers','1520',83), ('fa_leasehold','Fixed assets · leasehold','1530',84), ('fa_other','Fixed assets · other','1510',85),
  ('acc_dep','Accumulated depreciation','1590',86), ('dep_expense','Depreciation expense','5850',87),
  ('asset_disposal','Asset sale amounts due','1160',88), ('gain_disposal','Gain on disposal','4950',89), ('loss_disposal','Loss on disposal','5950',90)
  ) as v(key, label, code, sort)
on conflict (key) do nothing;

drop trigger if exists accounts_before on public.accounts;
create trigger accounts_before before insert or update on public.accounts for each row execute function private.accounts_before();
do $$
declare t text;
begin
  foreach t in array array['accounts','gl_mappings','currencies'] loop
    execute format('drop trigger if exists %1$s_touch on public.%1$s', t);
    execute format('create trigger %1$s_touch before update on public.%1$s for each row execute function private.touch()', t);
  end loop;
end $$;

-- Bills paid with the old "Pay" button: link the voucher to the bill named at the start of its note
-- (up to what is still outstanding on the bill and left on the voucher).
do $$
declare r record; amt numeric;
begin
  for r in select v.id as voucher_id, b.id as bill_id, v.amount_base, b.total, v.paid_on
             from public.vouchers v
             join public.bills b on b.supplier_id = v.supplier_id and b.status = 'open' and v.note ~ ('^' || b.ref || '\M')
            where v.direction = 'payment' and v.party_type = 'supplier' and v.status <> 'cancelled'
              and not exists (select 1 from public.allocations a where a.voucher_id = v.id)
            order by v.paid_on, v.created_at loop
    amt := least(r.amount_base - private.voucher_allocated(r.voucher_id), r.total - private.bill_allocated(r.bill_id));
    if amt > 0 then
      insert into public.allocations (voucher_id, bill_id, amount, allocated_on, note) values (r.voucher_id, r.bill_id, amt, r.paid_on, 'Linked from voucher note');
    end if;
  end loop;
end $$;

-- ───────────────────────── audit trail ─────────────────────────
-- The log now also covers tables keyed by something other than an id (posting accounts, currencies, periods).
create or replace function private.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rec jsonb; prev jsonb; label text; diff text[] := '{}'; k text;
begin
  rec := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  label := coalesce(rec->>'ref', rec->>'code' || ' ' || coalesce(rec->>'full_name', rec->>'name', ''), rec->>'full_name', rec->>'name',
                    nullif(trim(coalesce(rec->>'plate_code','') || ' ' || coalesce(rec->>'plate_number','')), ''),
                    rec->>'value', rec->>'description', rec->>'label', rec->>'file_name', rec->>'month', '');
  if tg_op = 'UPDATE' then
    prev := to_jsonb(old);
    if rec ? 'status' and (prev->>'status') is distinct from (rec->>'status') then
      label := label || ' → ' || (rec->>'status');
    end if;
    for k in select jsonb_object_keys(rec) loop
      if k not in ('updated_at','customer_signature','staff_signature','photos') and (prev->k) is distinct from (rec->k) then
        diff := diff || format('%s: %s → %s', k, coalesce(left(prev->>k, 40), '—'), coalesce(left(rec->>k, 40), '—'));
      end if;
    end loop;
  end if;
  insert into public.activity_log (actor, actor_name, entity, entity_id, action, summary, changes)
  values (auth.uid(),
          coalesce((select full_name from public.profiles where id = auth.uid()), 'system'),
          tg_table_name, coalesce(rec->>'id', rec->>'key', rec->>'code', rec->>'month', ''), lower(tg_op), left(label, 200),
          left(array_to_string(diff, '; '), 1500));
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['accounts','gl_mappings','currencies','fiscal_periods','allocations','assets','attachments'] loop
    execute format('drop trigger if exists %1$s_log on public.%1$s', t);
    execute format('create trigger %1$s_log after insert or update or delete on public.%1$s for each row execute function private.log_change()', t);
  end loop;
end $$;
-- Manual journal entries are logged; the ones made from documents are already logged through their document.
drop trigger if exists journals_log on public.journals;
drop trigger if exists journals_log_iu on public.journals;
drop trigger if exists journals_log_d on public.journals;
create trigger journals_log_iu after insert or update on public.journals for each row
  when (new.source_type = 'manual' and new.reversal_of is null) execute function private.log_change();
create trigger journals_log_d after delete on public.journals for each row
  when (old.source_type = 'manual') execute function private.log_change();

-- ───────────────────────── access control ─────────────────────────
--                     read                         write                               delete
--   accounts          everyone                     admin, accountant                   admin
--   gl_mappings       admin, manager, accountant   admin, accountant (account only)    -
--   currencies        everyone                     admin, accountant                   admin
--   fiscal_periods    everyone                     close_period / reopen_period()      -
--   journals, lines   admin, manager, accountant   save_journal() and friends only     delete_journal()
--   allocations       payments: everyone; bills: admin, manager, accountant
--                                                  admin, manager, accountant          admin, manager, accountant
--   assets            admin, manager, accountant   admin, accountant                   admin
--   attachments       admin, manager, accountant, or who uploaded it
--                                                  everyone (own uploads)              admin, accountant
do $$
declare t text; spec record;
begin
  for spec in select * from (values
      ('accounts',       'member',                   'admin,accountant', 'admin'),
      ('gl_mappings',    'admin,manager,accountant', '',                 ''),
      ('currencies',     'member',                   'admin,accountant', 'admin'),
      ('fiscal_periods', 'member',                   '',                 ''),
      ('journals',       'admin,manager,accountant', '',                 ''),
      ('journal_lines',  'admin,manager,accountant', '',                 ''),
      ('assets',         'admin,manager,accountant', 'admin,accountant', 'admin')
    ) as s(tbl, rd, wr, del) loop
    t := spec.tbl;
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read on public.%1$I', t);
    execute format('drop policy if exists %1$s_insert on public.%1$I', t);
    execute format('drop policy if exists %1$s_update on public.%1$I', t);
    execute format('drop policy if exists %1$s_delete on public.%1$I', t);
    execute format('create policy %1$s_read on public.%1$I for select to authenticated using (%2$s)', t,
                   case when spec.rd = 'member' then '(select private.is_member())'
                        else format('(select private.has_role(%s))', (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.rd, ',')) x)) end);
    if spec.wr <> '' then
      execute format('create policy %1$s_insert on public.%1$I for insert to authenticated with check ((select private.has_role(%2$s)))', t,
                     (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.wr, ',')) x));
      execute format('create policy %1$s_update on public.%1$I for update to authenticated using ((select private.has_role(%2$s))) with check ((select private.has_role(%2$s)))', t,
                     (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.wr, ',')) x));
    end if;
    if spec.del <> '' then
      execute format('create policy %1$s_delete on public.%1$I for delete to authenticated using ((select private.has_role(%2$s)))', t,
                     (select string_agg(quote_literal(x), ',') from unnest(string_to_array(spec.del, ',')) x));
    end if;
  end loop;
end $$;

drop policy if exists gl_mappings_update on public.gl_mappings;
create policy gl_mappings_update on public.gl_mappings for update to authenticated
  using ((select private.has_role('admin','accountant'))) with check ((select private.has_role('admin','accountant')));

alter table public.allocations enable row level security;
drop policy if exists allocations_read on public.allocations;
drop policy if exists allocations_insert on public.allocations;
drop policy if exists allocations_update on public.allocations;
drop policy if exists allocations_delete on public.allocations;
create policy allocations_read on public.allocations for select to authenticated
  using ((select private.has_role('admin','manager','accountant')) or (payment_id is not null and (select private.is_member())));
create policy allocations_insert on public.allocations for insert to authenticated with check ((select private.has_role('admin','manager','accountant')));
create policy allocations_update on public.allocations for update to authenticated
  using ((select private.has_role('admin','manager','accountant'))) with check ((select private.has_role('admin','manager','accountant')));
create policy allocations_delete on public.allocations for delete to authenticated using ((select private.has_role('admin','manager','accountant')));

alter table public.attachments enable row level security;
drop policy if exists attachments_read on public.attachments;
drop policy if exists attachments_insert on public.attachments;
drop policy if exists attachments_delete on public.attachments;
create policy attachments_read on public.attachments for select to authenticated
  using ((select private.has_role('admin','manager','accountant')) or (created_by = (select auth.uid()) and (select private.is_member())));
create policy attachments_insert on public.attachments for insert to authenticated with check ((select private.is_member()));
create policy attachments_delete on public.attachments for delete to authenticated using ((select private.has_role('admin','accountant')));

revoke all on public.accounts, public.gl_mappings, public.currencies, public.fiscal_periods, public.journals, public.journal_lines,
              public.allocations, public.assets, public.attachments, public.bill_balances, public.invoice_balances, public.asset_balances from anon, authenticated;
grant select, insert, delete on public.accounts to authenticated;
grant update (code, name, name_ar, type, subtype, parent_id, postable, active, bank_name, account_number, description) on public.accounts to authenticated;
grant select on public.gl_mappings to authenticated;
grant update (account_id) on public.gl_mappings to authenticated;
grant select, insert, delete on public.currencies to authenticated;
grant update (name, rate, active) on public.currencies to authenticated;
grant select on public.fiscal_periods, public.journals, public.journal_lines to authenticated;
grant select, delete on public.allocations to authenticated;
grant insert (payment_id, invoice_id, voucher_id, bill_id, amount, allocated_on, note) on public.allocations to authenticated;
grant update (amount, note) on public.allocations to authenticated;
grant select, delete on public.assets to authenticated;
grant insert (code, name, category, vehicle_id, branch_id, asset_account_id, purchase_date, cost, residual, life_months, depreciation_start,
              accumulated_opening, supplier_id, bill_id, notes) on public.assets to authenticated;
grant update (code, name, category, vehicle_id, branch_id, asset_account_id, purchase_date, cost, residual, life_months, depreciation_start,
              accumulated_opening, supplier_id, bill_id, notes) on public.assets to authenticated;
grant select, delete on public.attachments to authenticated;
grant insert (entity, entity_id, path, file_name, mime, size) on public.attachments to authenticated;
grant select on public.bill_balances, public.invoice_balances, public.asset_balances, public.rental_balances to authenticated;
grant usage on sequence public.asset_code_seq to authenticated;

-- Existing tables: the new columns the app may write. Status, amounts in base currency and audit columns stay database-only.
revoke insert, update on public.payments from authenticated;
grant insert (rental_id, customer_id, kind, method, amount, paid_at, note, cash_account_id, currency, fx_rate, reference) on public.payments to authenticated;
grant update (rental_id, customer_id, kind, method, amount, paid_at, note, cash_account_id, currency, fx_rate, reference) on public.payments to authenticated;
revoke insert, update on public.vouchers from authenticated;
grant insert (direction, party_type, supplier_id, employee_id, party_name, purpose, method, amount, paid_on, cheque_no, note,
              status, cash_account_id, account_id, currency, fx_rate) on public.vouchers to authenticated;
grant update (direction, party_type, supplier_id, employee_id, party_name, purpose, method, amount, paid_on, cheque_no, note,
              cash_account_id, account_id, currency, fx_rate) on public.vouchers to authenticated;
grant update (account_id) on public.bills to authenticated;

revoke all on function public.save_journal(jsonb), public.delete_journal(uuid), public.approve_journal(uuid, boolean, text),
  public.reverse_journal(uuid, date, text), public.voucher_action(uuid, text, text), public.cancel_payment(uuid, text),
  public.close_period(date, text), public.reopen_period(date, text), public.gl_post_existing(), public.run_depreciation(date),
  public.dispose_asset(uuid, date, numeric, text), public.gl_balances(date, date, uuid), public.gl_ledger(uuid, date, date, uuid, text, uuid),
  public.gl_cash_flow(date, date), public.vat_return(date, date) from public, anon;
grant execute on function public.save_journal(jsonb), public.delete_journal(uuid), public.approve_journal(uuid, boolean, text),
  public.reverse_journal(uuid, date, text), public.voucher_action(uuid, text, text), public.cancel_payment(uuid, text),
  public.close_period(date, text), public.reopen_period(date, text), public.gl_post_existing(), public.run_depreciation(date),
  public.dispose_asset(uuid, date, numeric, text), public.gl_balances(date, date, uuid), public.gl_ledger(uuid, date, date, uuid, text, uuid),
  public.gl_cash_flow(date, date), public.vat_return(date, date) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_role(), private.has_role(text[]), private.is_member() to authenticated;

-- ───────────────────────── live updates ─────────────────────────
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if;
  foreach t in array array['accounts','gl_mappings','currencies','fiscal_periods','journals','allocations','assets','attachments'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ───────────────────────── monthly depreciation (pg_cron, when available) ─────────────────────────
create or replace function private.monthly_depreciation_job() returns void
language plpgsql security definer set search_path = '' as $$
declare m date := (date_trunc('month', private.today()) - interval '1 month')::date;
begin
  if private.period_open(m) and exists (select 1 from public.assets) then perform private.depreciate(m); end if;
end $$;
revoke all on function private.monthly_depreciation_job() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('anamira-monthly-depreciation', '30 22 1 * *', 'select private.monthly_depreciation_job()'); -- 2nd of the month, 02:30 Dubai
  end if;
exception when others then raise notice 'Monthly depreciation job not scheduled (%)', sqlerrm;
end $$;

-- ───────────────────────── post everything that already exists ─────────────────────────
select private.gl_post_all();
