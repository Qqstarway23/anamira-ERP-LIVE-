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
