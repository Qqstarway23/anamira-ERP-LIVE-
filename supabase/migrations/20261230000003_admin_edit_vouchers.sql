-- Anamira ERP v3.43: an admin can edit a payment or receipt voucher after it is posted (or sent for approval).
--
--   * Before: once posted, only the note and cheque number could change, for everyone, the super admin too.
--   * Now: the super admin or an active admin who is not view only (private.is_admin_tools(), v3.39) can change the
--     party, purpose, amount, date, method and accounts. The voucher keeps its number and its status. Its journal entry
--     follows by itself (vouchers_gl): the old entry is reversed and the corrected one posted.
--   * Unchanged: managers and accountants still change only the note and cheque number; a cancelled voucher stays as it
--     is; the amount cannot go below what is allocated to bills, and the supplier cannot change while bills are allocated.
--
-- How: private.vouchers_before() is re-created from its current definition with that one condition added, so nothing
-- else in it changes. Changes no row. Safe to run more than once.
do $$
declare
  def text := pg_get_functiondef('private.vouchers_before()'::regprocedure);
  was constant text := 'if old.status <> ''draft'' and (new.direction,';
  now_ constant text := 'if old.status <> ''draft'' and not private.is_admin_tools() and (new.direction,';
begin
  if to_regprocedure('private.is_admin_tools()') is null then raise exception 'Run anamira-v3.39-admin-super-tools.sql first.'; end if;
  if position(now_ in def) > 0 then return; end if;
  if position(was in def) = 0 then raise exception 'v3.43: private.vouchers_before() is not the expected version. Nothing was changed.'; end if;
  execute replace(def, was, now_);
end $$;
