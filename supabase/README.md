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

## Daily WhatsApp report (v3.8, `20261203000002_ai_reports.sql` + `functions/daily-whatsapp-report`)

- **Read-only role.** `ai_reader` (no login, no password) can only `select` the seven views in schema `ai_reports` (fleet, open rentals, returned-unsettled, daily cash, open fines, open invoices, open maintenance). The views leave out ID/passport/licence numbers, phones, emails, addresses, employees, profiles and the activity log. `anon` and `authenticated` can't read them. `tests/12_ai_reports.sql` checks the refusals and that balances match `rental_balances`.
- **Edge Function** `daily-whatsapp-report` opens a read-only transaction, switches to `ai_reader`, builds the report (`report.ts`), asks Claude (`claude-opus-5-5`, low effort) for a one-line note from the summary only, and sends a WhatsApp **template** message (Cloud API) to each number in `WHATSAPP_TO`. `?dry=1` returns the text without sending. Calls without the `x-report-secret` header are refused. Secrets are listed at the top of `index.ts`; set them under Edge Functions → Secrets, never in this repo. Turn "Enforce JWT verification" off for this function (the secret header replaces it).
- **WhatsApp template** `anamira_daily_report`, category Utility, language English, body:
  ```
  Anamira daily report {{1}}
  Needs action: {{2}}
  Fleet: {{3}}
  Cash yesterday: {{4}}
  Fines and Salik: {{5}}
  AI note: {{6}}
  ```
  Template values can't hold line breaks, so each part is one line and the whole message stays under Meta's 1,024 characters.
- **Schedule:** `ai-report-schedule.sql` (pg_cron + pg_net, secrets in Vault), 04:00 UTC = 08:00 Dubai. Run it last, after a test send works.
- Tests: `deno test` in the function folder; a local run with a mock WhatsApp server via `WHATSAPP_API_BASE`.
