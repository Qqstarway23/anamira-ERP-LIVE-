# Database

`migrations/` holds the full v2 schema, applied in filename order. `tests/` holds local Postgres tests for the rules and security policies.

Deployed to the `anamira-car-rental` Supabase project by the Supabase GitHub integration on every push to `main`.

## Accounting (v3, `20261130000001_accounting.sql`)

- **One entry per document.** `private.gl_sync` builds the lines a document should post and compares them with its live entry: equal means nothing to do, different means the old entry is reversed and a new one posted. A unique index (`journals_one_live_posting_uq`) makes a second live entry for the same document impossible.
- **Posted means frozen.** `journals_guard` refuses any change to a posted entry (even by the owner) except being marked reversed; lines can only change while their entry is a draft.
- **Periods.** A closed month (`fiscal_periods`) refuses new or changed entries; reversals of entries in a closed month are dated today.
- **Writes go through functions.** Users can only read `journals` / `journal_lines`; `save_journal`, `approve_journal`, `reverse_journal`, `voucher_action`, `cancel_payment`, `close_period`, `reopen_period`, `run_depreciation`, `dispose_asset` check the caller's role. Status columns of payments and vouchers are not writable by users.
- **Reports** (`gl_balances`, `gl_ledger`, `gl_cash_flow`, `vat_return`) are for admin, manager and accountant only.
- **Documents** go to the private `documents` bucket (PDF / JPG / PNG / WEBP, 10 MB).
- Monthly depreciation runs on the 2nd of each month (Dubai time) when pg_cron is on.

## Team members (v3.1, `20261130000002_team_access.sql`)

- **Role `staff`** with per-person levels in `profiles.access` (`{"rentals":"edit","payments":"view",...}`), validated by `private.valid_access()` against `private.staff_areas()`.
- **Restrictive policies** (`*_staff_read/insert/update/delete`) call `private.staff_ok(need, areas...)`, which is true for every other role, so admin, manager, agent and accountant are unchanged. `replace_vehicle` and `check_out_in` were patched in place to require `rentals` / `checkcard` edit for a team member.
- Team members never read expenses, bills, vouchers, journals, assets, GL mappings, accounting periods, the activity log, other profiles or invites; of the chart of accounts they see only cash and bank accounts.
- **Invites** (`team_invites`, admin only): applied by the `on_auth_user_team_invite` trigger once the invited email is confirmed.

## VAT-inclusive prices (v3.2, `20261201000001_vat_inclusive.sql`)

- **Rentals.** `price_includes_vat` on `vehicles`, `tariff_cards` (default from `settings.prices_include_vat`) and `rentals` (filled on insert from the card, else the car). `rentals_before` computes gross = days × rate + extras + extra km − discount, then either VAT on top or VAT inside. `subtotal` is always before VAT, so postings are unchanged. Existing agreements were marked `false` (how they were calculated).
- **Documents.** `invoices`, `bills`, `expenses` get `vat_treatment` (`inclusive`/`exclusive`/`none`/`manual`), `vat_rate`, `entered_amount`; `invoices.taxable_amount` is the VAT return base (the admin fee on a fines invoice). `doc_vat_split` (trigger `*_a_vat`, runs before the other rules) splits the entered amount. A writer that changes `amount`/`vat` directly turns the document into `manual`.
- **VAT check.** `public.vat_check()` (admin, manager, accountant) lists every document with its treatment and an issue; `public.vat_fix(source, id)` (admin, accountant) applies the suggested fix and returns false when there is nothing to fix. A closed agreement can only change its VAT basis through it (`anamira.vat_fix` setting, checked in `rentals_before`, which refuses any other change). A fix in a closed month is refused by the period rule.
- `vat-fix-v3.2.sql`: preview (part 1) and bulk correction of the clear mistakes (part 2), safe to repeat.

## Activity log for the super admin (v3.4, `20261201000002_audit_log.sql`)

- **Super admin** = `profiles.is_super_admin` (check: only an active admin). The app cannot write the column; `profiles_super_guard` stops anyone signed in from changing the flag, or from demoting, deactivating or deleting the super admin. The migration appoints the oldest active admin when there is none. To pick someone else, in the SQL Editor: `update public.profiles set is_super_admin = (lower(email) = lower('their@email'));`
- **Coverage.** `private.write_log()` records actor (id, name, email, role), table, record id, action, a summary, `old_data` / `new_data` (whole record on insert / delete, changed fields only on update; signatures become `[signature]`; updates that change nothing but `updated_at` are skipped). Every public table has the trigger except `activity_log`, `rental_events` and document-made `journals`; `journal_lines` are logged for manual entries only. No signed-in user = `system`.
- **Read:** `activity_read` policy = `private.is_super_admin()` only. **Write:** nobody; `activity_log_locked` refuses update / delete / truncate even for the owner.

## Balance check (v3.6, `checks/accounting-balance-check.sql`)

- Read-only: one `with … select` that changes nothing. Paste it into the SQL Editor; results are sorted PROBLEM, CHECK, OK, INFO.
- Supplier and customer checks rebuild each party's balance from the documents with the same rules as `private.gl_post_*` and `private.gl_voucher_counter`, and compare it with the payables / receivables lines tagged with that party. A difference where a manual journal entry touches the party is CHECK, otherwise PROBLEM.
- `tests/10_balance_check.sql` runs it on the test data (no problems), then breaks data with triggers off and expects every check to find it.

## Super admin delete and fines to invoice (v3.7, `20261203000001_super_admin_delete.sql`)

- **`delete_customer_preview(id)` / `delete_customer(id, code, reason)`**: super admin only (`private.is_super_admin()`), the customer code must be typed back and a reason given. Unlinks the customer's fines (back to `new`), then deletes allocations, payments, invoices and agreements (check cards, events and replacements cascade). `gl_doc_after` reverses each deleted document's entry, so the books stay balanced and the history stays in the ledger. Refused while a car is out on one of its agreements or a manual journal entry names the customer.
- A customer with journal lines is kept and marked `deleted_at` / `deleted_by` / `delete_reason` (the app hides it everywhere; `*_zz_deleted_customer` triggers refuse new agreements, payments and invoices for it). One that never reached the ledger is removed. `customers_delete_guard` lets only `delete_customer` touch those columns. Every change is in the activity log.
- **`delete_payment(id, reason)`**: super admin only. Removes one payment, deposit or refund entered twice (and its allocations); the reason is appended to its note so the activity log keeps it, and its entry is reversed.
- **`invoice_selected_fines(ids)`** (admin, manager, accountant): one invoice per agreement for the picked charged fines, including ones before `settings.fines_invoice_from`, which `invoice_fines()` skips.

## Super admin corrections (v3.9, `20261205000001_super_admin_edits.sql`)

- **`super_edit_payment(id, kind, method, amount, paid_at, reference, note, reason)`**, **`revoke_payment(id, reason)`**: super admin only. The usual payment rules still apply (allocations, advances); a new method clears `cash_account_id` so the method's default account is used. `gl_doc_after` reverses and re-posts the entry. The reason is appended to the note (edit) or kept in `cancel_reason` (revoke), and an agreement history line is written.
- **`super_edit_rental(id, start, end, returned, days, daily_rate, reason)`**: super admin only, also on a returned agreement (not a cancelled one). It sets `anamira.super_edit` for `rentals_before`, which then allows only the dates, `days_charged` and `daily_rate` to change and recalculates the totals. `rentals.days_charged` (1–3650, null = from the dates) wins over the counted days; no one else can write it, and any other change of the dates clears it.
- **Payments: change, cancel, delete = super admin only.** `payments_update` / `payments_delete` policies use `private.is_super_admin()`, and `cancel_payment` calls `revoke_payment`. Inserting payments is unchanged.

## Salik and Darb price per crossing (v3.13, `20261211000003_toll_prices.sql`)

- `salik_rate` / `darb_rate` on `settings`, `vehicles`, `customers`, `rentals` (null = not set). `private.toll_price(kind, amount, vehicle, rental, customer)` picks agreement > customer > car > company; none = `settings.salik_fee` (old rule). Price P, toll T: charged `greatest(P, T)`, T = 0 not charged; fee `P − T` carries the VAT, inside P (`fines.fee_vat`) when the agreement's (else car's) price includes VAT, else on top. `fines.charge_rate` keeps P.
- `private.fines_price_guard`: only the pricing (`anamira.toll_price` = on) writes `fee_vat`, `charge_rate`, `fee_typed`; a hand-typed `admin_fee` clears them and sets `fee_typed`, which repricing skips.
- `private.fines_invoice(ids)` is the one invoice builder (`invoice_pending_fines`, `invoice_selected_fines`): VAT = round(fees on top × r/100) + round(fees with VAT inside × r/(100+r)); `taxable_amount` = fees before VAT. With no prices set the figures are the same as before.
- After-update triggers on the four tables re-price charged, not invoiced, not hand-typed Salik / Darb (`private.reprice_tolls`); `public.reprice_tolls()` (admin, manager, accountant) does all of them.

## Expenses and journal edit (v3.16, `20261214000001_expenses_journal_edit.sql`)

- `expenses.supplier_id` (optional, `on delete restrict`) and `expenses.invoice_no` (≤ 60), `expenses.car_text` (≤ 80; a car typed by hand, admin / super admin only, cleared when `vehicle_id` is set; checked by `expenses_supplier_chk`). `expenses_category` fills `category` from the account (`gl_mappings` key `exp_*` → that category, else `other`) on insert when no category is given, and on update when the account changes and the category does not. `gl_post_expense` tags the expense and VAT lines with the supplier; expenses without one post the same lines as before, so `gl_sync` leaves their entries alone.
- `journals.edited_from`, `journals.edit_reason`. `edit_journal(id, entry, reason)`: admin (`has_role('admin')` or `is_super_admin()`), posted manual entries only, not reversals. `gl_reverse` with reason `Edited: …`, then `save_journal` as a draft, link, post (the guard checks balance and period). One transaction: if the new entry fails, nothing changes.
- `checks/expenses-before-after-check.sql`: read-only fingerprints of everything in the database when it runs (expenses, journals, lines, balances, Saed's documents), Saed's activity-log changes (today / 30 days) and an expense posting check.

## Rentals without VAT (v3.17, `20261215000001_rentals_no_vat.sql`)

- **`settings.rental_vat_rate`** (default 0) is the VAT % of new rental agreements (`rentals.vat_rate` defaults to it). `settings.vat_rate` stays the VAT % of invoices, bills and expenses.
- **`private.rentals_remove_vat()`** (SQL Editor or super admin) sets `vat_rate = 0` on every agreement that still has VAT, through the `anamira.vat_fix` path of `rentals_before`: each agreement keeps its own amount (days × its daily rate + extras + extra km − discount, never the price list). Price included VAT → total unchanged; VAT on top → the VAT is taken off. `price_includes_vat` is not touched (it would re-price tolls), payments are not touched. Returned agreements re-post (reverse + new entry without VAT). An agreement whose return month is closed is skipped and listed. Safe to repeat.
- The VAT check does not ask about agreements without VAT while `rental_vat_rate` is 0.
- `checks/rentals-no-vat-preview.sql`: read-only preview (A) and fingerprint of everything that must not change (B: payments, non-rental journal entries and lines, expenses, bills, vouchers, invoices, Saed's entries).

## Operational cars (v3.21, `20261215000004_operational_cars.sql`)

- **`operational_cars`**: company cars that are not rented out (seeded: Hyundai Kona, KIA K8). Kept apart from `vehicles`, so the fleet, availability, rentals, dashboards and rental reports never see them. Read: admin, manager, accountant; add / change / delete: admin (the super admin is an admin). A car used by an expense cannot be deleted (untick Active instead).
- **`expenses.operational_car_id`**: an expense has a fleet car or an operational car, never both (`expenses_opcar`); picking one clears the hand-typed `car_text`. The posting is unchanged (no car cost centre on the lines); `gl_post_expense` only adds the car to the entry description, so expenses without one are never re-posted.

## Simple Salik / Darb for every user (v3.35, `20261221000003_simple_tolls.sql`)

- **`add_toll(rental, kind, location, total)`** / **`edit_toll(id, kind, location, total)`**: any active user (`private.is_member()`), Salik or Darb on an active or returned agreement. The row is stored charged with `amount` = total, `admin_fee` 0, `fee_typed` (never repriced), dated now inside the rental period. An edit of an invoiced row moves the invoice by the difference of `private.fines_figures` before and after; allocations above a lower total are reduced newest first.
- `delete_fines` / `delete_fines_preview` now check `private.fines_delete_check(ids)`: the super admin for anything, any active user when every row is Salik / Darb of an agreement.
- Test: `tests/29_simple_tolls.sql`.

## Super admin deletes Salik / fines rows (v3.25, `20261218000001_super_admin_delete_fines.sql`)

- **`delete_fines_preview(ids)`** / **`delete_fines(ids, reason)`**: super admin only (`private.is_super_admin()`), at most 500 rows, reason required. The plan (`private.fines_delete_plan`) works out, per fines invoice, the figures of all its rows and of the rows left with `private.fines_figures` (same rule as `private.fines_invoice`) and takes the difference off the invoice's amount, VAT and taxable amount, so a figure typed on it later stays. No rows left = invoice voided. The description's "N charge(s): …" part is rebuilt.
- Allocations of posted payments above the new total are reduced, newest first (deleted when they reach zero). Payments are never changed: the unallocated part is the customer's credit on the agreement (`rental_balances.balance` goes down by the invoice reduction).
- Order: reason written on the rows (activity log), rows deleted (`gl_doc_after` reverses a staff fine's entry), allocations reduced, invoices updated or voided (`gl_doc_after` reverses and re-posts), one `rental_events` line per agreement. A closed period is refused by `check_period` and nothing is saved.


## Clear balance (v3.29, `20261221000001_clear_balance.sql`)

- `public.super_clear_balance(id, reason)`: super admin only, returned agreements only. Sets the agreement's price to exactly what was paid (balance 0) when the agent agreed a special price: customer paid more → discount down, then extras up; paid less → discount up. Payments are untouched.
- Income history follows: `gl_post_rental` reverses the income entry and posts the new total (return date, or today if that month is closed); Reports, revenue by car and the customer statement read the new total.
- Refused for agreements with VAT (use Edit price), and when money is owed while Salik / fines invoices are open. History + activity log keep old/new price and the reason. Test 27.
