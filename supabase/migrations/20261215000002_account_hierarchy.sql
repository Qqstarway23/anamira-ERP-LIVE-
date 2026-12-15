-- v3.18: user-defined Main Accounts and Sub-Accounts in the chart of accounts.
--
-- The accountant creates any account as a Main Account (Prepaid expenses, Accrued expenses, Customer accounts, ...) and
-- puts as many Sub-Accounts under it as needed, at any depth. Each account keeps an accounting classification
-- (asset, liability, equity, income, expense = accounts.type), separate from its name and its place in the tree.
--
--  * A sub-account takes the classification of its main account by itself (no more "must have the same type" error).
--  * Any account can be a main account, also one that can be posted to. Its balance in the statements is its own
--    entries plus everything posted to the sub-accounts under it.
--  * Changing a main account's classification carries down to its sub-accounts (refused when any of them has entries).
--  * accounts.is_category marks the five starter headings (1000 Assets ... 5000 Expenses) as classification headings:
--    the statements already show those groups, so they list the main accounts under them directly.
--
-- Adds one column, replaces the accounts trigger and adds one more. Moves no account and changes no entry.
-- Safe to run more than once.

alter table public.accounts add column if not exists is_category boolean not null default false;

-- The starter headings 1000/2000/3000/4000/5000: top level, cannot be posted to.
update public.accounts set is_category = true
 where not is_category and parent_id is null and not postable and code in ('1000','2000','3000','4000','5000');

-- Fits a sub-type to a classification: keep it when it fits, else 'other' (fits every classification).
create or replace function private.fit_subtype(p_type text, p_subtype text) returns text
language sql immutable set search_path = '' as $$
  select case when (p_type = 'asset'     and p_subtype in ('cash','bank','receivable','current_asset','vat_input','fixed_asset','accumulated_depreciation','other'))
                or (p_type = 'liability' and p_subtype in ('payable','current_liability','vat_output','long_term_liability','other'))
                or (p_type = 'equity'    and p_subtype in ('equity','retained_earnings','other'))
                or (p_type = 'income'    and p_subtype in ('income','other_income','other'))
                or (p_type = 'expense'   and p_subtype in ('expense','other'))
              then p_subtype else 'other' end $$;

create or replace function private.accounts_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p uuid; depth int := 0; par public.accounts;
begin
  new.code := upper(trim(new.code));
  if tg_op = 'UPDATE' then new.created_at := old.created_at; end if;
  -- v3.18: a sub-account takes the classification of its main account
  if new.parent_id is not null then
    select * into par from public.accounts a where a.id = new.parent_id;
    if not found then raise exception 'The main account was not found'; end if;
    if tg_op = 'INSERT' and not par.active then raise exception 'Main account % is inactive: make it active first', par.code; end if;
    if new.type is distinct from par.type then
      new.type := par.type;
      new.subtype := private.fit_subtype(par.type, coalesce(new.subtype, ''));
      if new.subtype = 'other' then new.subtype := private.fit_subtype(par.type, par.subtype); end if;
    end if;
  end if;
  if tg_op = 'UPDATE' then
    if exists (select 1 from public.journal_lines l where l.account_id = old.id) then
      if new.type <> old.type then raise exception 'Account % already has entries: its classification cannot change', old.code; end if;
      if not new.postable then raise exception 'Account % already has entries: it must stay postable', old.code; end if;
    end if;
  end if;
  -- type-consistent subtypes
  if private.fit_subtype(new.type, new.subtype) <> new.subtype then
    raise exception 'Sub-type % does not fit an % account', new.subtype, new.type;
  end if;
  -- no loops in the account tree
  p := new.parent_id;
  while p is not null loop
    if p = new.id then raise exception 'An account cannot be its own main account'; end if;
    depth := depth + 1; if depth > 20 then raise exception 'The account tree is too deep'; end if;
    select a.parent_id into p from public.accounts a where a.id = p;
  end loop;
  -- a classification heading is a top-level heading
  if new.is_category and (new.parent_id is not null or new.postable) then
    raise exception 'A classification heading must be at the top level and cannot be posted to';
  end if;
  return new;
end $$;

-- Changing a main account's classification carries down to its sub-accounts (each one's own trigger refuses it when
-- that sub-account has entries, so the whole change is refused).
create or replace function private.accounts_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type is distinct from old.type then
    update public.accounts c set type = new.type, subtype = private.fit_subtype(new.type, c.subtype), updated_at = now()
     where c.parent_id = new.id and c.type is distinct from new.type;
  end if;
  return null;
end $$;
drop trigger if exists accounts_after on public.accounts;
create trigger accounts_after after update of type on public.accounts for each row execute function private.accounts_after();

grant update (is_category) on public.accounts to authenticated;
