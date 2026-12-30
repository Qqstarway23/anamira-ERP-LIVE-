-- Anamira ERP v3.47: an expense can be paid from an owner's current account (for example 3020 Current Account Okto).
--
--   * Before: "Paid from" on an expense took cash and bank accounts only.
--   * Now: it also takes an active owner's equity account (sub-type equity, not retained earnings). The expense is posted
--     as Debit expense, Credit the owner's account: the owner paid it, so the company owes the owner more and no cash or
--     bank balance moves. The account stays an equity account.
--   * Unchanged: customer payments and vouchers still need a cash or bank account.
--
-- How: private.expenses_before() and private.gl_post_expense() are re-created from their current definitions with that
-- one check changed. Changes no account, expense or entry. Safe to run more than once.
create or replace function private.is_expense_paid_from(p_account uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.accounts a where a.id = p_account
                  and (a.subtype in ('cash','bank') or (a.type = 'equity' and a.subtype = 'equity' and a.postable)))
$$;
-- The account an expense is paid from: the one picked, or the posting account of its method.
create or replace function private.expense_cash_acct(p_account uuid, p_method text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_account is not null and private.is_expense_paid_from(p_account) then return p_account; end if;
  return private.gl_cash_acct(p_account, p_method);
end $$;
revoke all on function private.is_expense_paid_from(uuid), private.expense_cash_acct(uuid, text) from public, anon, authenticated;

do $$
declare def text; r record;
begin
  for r in select * from (values
    ('private.expenses_before()',
     'not exists (select 1 from public.accounts a where a.id = new.cash_account_id and a.subtype in (''cash'',''bank'')) then
    raise exception ''The paid-from account must be a cash or bank account''',
     'not private.is_expense_paid_from(new.cash_account_id) then
    raise exception ''The paid-from account must be a cash, bank or owner''''s current account'''),
    ('private.gl_post_expense(uuid)', 'private.gl_cash_acct(e.cash_account_id, e.method)', 'private.expense_cash_acct(e.cash_account_id, e.method)')
  ) x(fn, was, now_) loop
    def := pg_get_functiondef(r.fn::regprocedure);
    continue when position(r.now_ in def) > 0;
    if position(r.was in def) = 0 then raise exception 'v3.47: % is not the expected version. Nothing was changed.', r.fn; end if;
    execute replace(def, r.was, r.now_);
  end loop;
end $$;
