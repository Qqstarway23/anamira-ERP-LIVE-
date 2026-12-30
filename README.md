# Anamira Car Rental · ERP v3.48

A simple, systematic ERP for a car rental business in the UAE. It runs as a static site on GitHub Pages, and the data lives in Supabase (Postgres, Auth and Realtime).

**Live:** https://qqstarway23.github.io/anamira-ERP-LIVE-/
Press **Try the demo** on the login page to look around with sample data. The demo runs entirely in your browser.

## What's inside

| Area | What it does |
|---|---|
| Dashboard | Cars out, pick-ups and returns due today, overdue rentals, this month's revenue and cash, the top alerts, and a 14-day fleet timeline |
| Alerts | One list of everything that needs attention: overdue cars, expiring insurance, registration, licences, passports and IDs, service due, staff cars overdue, garage jobs late, unmatched fines, bills due, customers over their credit limit, open damages |
| Rentals | Book, hand over, return, take payments, print a bilingual contract. Tariff cards are picked automatically (the customer's own card first), km allowance with extra-km charge, additional driver, pick-up and return branch, extend or cut short, replace the vehicle mid-agreement, replace the driver, cancel with a reason. Every change is kept in the agreement history |
| Check-out / check-in | A phone-friendly vehicle check card: scan the car's QR label, check-list, damage diagram (exterior and interior) with photos, odometer and fuel, customer and staff signatures, printable card. It moves the rental or staff movement in the same step |
| Fleet | Board or list, SIPP/ACRISS codes, branch, tariff group, service interval, filters for insurance/registration/service due and open damages, vehicle history (movement log, damages, check cards, revenue vs garage cost), QR labels, de-fleet |
| Staff & custody | Non-revenue movements (NRM) and custody cars handed to employees. Fines during these go to the employee |
| Customers | Walk-in (cash) and corporate (credit) accounts with credit limit, codes, passport, ID and licence, statement of account. **Read passport or ID** fills the form from the machine-readable lines |
| Garage & maintenance | Jobs per car with supplier, job type and expected date. Closing a job can mark the car's damages repaired |
| Payments, Invoices | Receipts against agreements, customer advances allocated to invoices, cancellation with a reason, official printed receipts, foreign currency with an exchange rate; invoices for fines, damage, fuel and other charges with the amount still outstanding. Charged fines and tolls are invoiced automatically when a car comes back and every night (switch in Settings) |
| Fines & Salik | Import Salik, Darb, mall parking, Police or RTA statements. Each row is linked to the agreement that had the car at that time, also after a vehicle replacement; tolls are reconciled per period |
| Supplier bills, Vouchers | Bills from garages, tyre shops, insurers… with paid / part-paid / outstanding; **Pay** makes the voucher and links it to the bill. Payment and receipt vouchers for suppliers, employees and others: draft, approval above a limit (by someone other than the author), cancel with a reason, allocation to bills, printed with the amount in words |
| Accounting | Double-entry general ledger. Every rental (on return), invoice, payment, advance, bill, expense, voucher, staff fine, depreciation and asset sale posts its own balanced journal entry, once (the database refuses a second one). Manual journal entries with approval, reversal and print. Chart of accounts (UAE starter chart, English and Arabic), general ledger by account or by customer / supplier / employee, trial balance, profit & loss, balance sheet, cash flow, VAT return (FTA boxes), fixed assets with monthly depreciation and disposal, month closing, posting accounts and currencies. Supporting documents (PDF or image) on journals, payments, vouchers, bills, expenses, invoices and assets |
| Accounts | Balances and 0-30 / 31-60 / 61-90 / 90+ day age analysis for customers (receivable), suppliers (payable) and employees, with printable statements of account |
| Reports | 6-month summary and revenue per car |
| Operational reports | Day summary, daily business report, fleet utilisation, monthly daily-status grid, vehicle movement log, missing mileage, estimated revenue by car and by agreement, agreements incl. cancelled, receivables and payables aging, tolls and mall parking with reconciliation. All print and export to CSV |
| Setup | Branches, departments, master lists (makes, models, engines, colours, service and defect types, check-list items) with a SIPP guide, tariff groups and tariff cards, employees and suppliers |
| Team, Activity | Approve users, set role, branch and department, see the access matrix; a log of every change with the before → after values |

English and Arabic (RTL), light and dark themes, and it works on phones.

## A supplier can have its own payable account (v3.48)

* **Suppliers → Edit → Payable account**, for example *2101 · Etisalat*. The supplier's bills and payments are then booked there instead of the usual supplier payables account (2100), so the General ledger of that account shows them. Empty = as before.
* Setting or changing it also moves the bills and payments already entered: each entry is reversed and posted again on its own date with the same amounts (hidden as a correction pair). Refused as a whole when one is in a closed month.
* Admin, manager and accountant only; it must be an active liability account.
* SQL: `migrations/20261230000005_supplier_payable_account.sql` (one column; changes no entry by itself). Test: `tests/34_supplier_payable_account.sql`.

## Expenses paid from an owner's current account, or from a new account (v3.47)

* Money → Expenses → **Paid from** also lists owner's equity accounts, for example 3020 Current Account Okto. The expense is debited and the owner's account credited: the company owes the owner more, and no cash or bank balance moves. Payments and vouchers still need a cash or bank account.
* Admins and accountants can also pick **New account (type the name)**: bank, cash or owner's current account. It is added to the chart of accounts under 1020, 1010 or 3000 with the next free code. A name already used, also with its words in another order, is refused. Managers pick from the list.
* SQL first: `migrations/20261230000004_expense_paid_by_owner.sql` (changes no row). Test: `tests/33_expense_paid_by_owner.sql`.

## Admins edit posted vouchers (v3.46)

* Money → Vouchers → **Edit**: an admin can now change the party, purpose, amount, date, method and accounts of a voucher that is already posted. It keeps its number, and its journal entry is reversed and posted again with the new values. Before, only the note and cheque number could change, even for the super admin.
* Accounting → Journal entries and General ledger: every entry has **Documents** next to Open, Edit, Duplicate and Delete. For an entry made from a bill, voucher, expense, payment or invoice it shows the files attached to that document.
* Managers and accountants still change only the note and cheque number. A cancelled voucher stays as it is. The amount cannot go below what is allocated to bills.
* SQL: `migrations/20261230000003_admin_edit_vouchers.sql` (changes no row). Test: `tests/32_admin_edit_vouchers.sql`.

## Supplier bills, payments and expenses are easy to find in the ledger (v3.44)

* **Money → Accounts → Suppliers** also lists suppliers whose bills are all paid ("All paid"). Before, a bill entered together with its payment left a balance of 0 and the supplier disappeared from the list.
* A supplier's **statement of account** also shows what was paid to them through **Expenses** (for example Etisalat). It stands on both sides, because it was paid at once, so the balance owed does not change.
* **Accounting → General ledger**: picking a main account shows its sub-accounts' entries too (untick **With sub-accounts** for its own entries only), and headings that only hold sub-accounts can be picked. The list says when entries are dated outside the chosen dates, and when a voucher is still a draft or waiting for approval and therefore not in the ledger.
* No SQL and no change to any entry. Read-only check of where each supplier bill, voucher and expense landed: `supabase/checks/supplier-ledger-check.sql`.

## Admins get every super admin tool in Operations, Money, Accounting and Reports (v3.39)

* Every admin (not only the super admin) can now: **Edit days**, **Correct return time** and **Edit price** on agreements; **Delete Salik or fines** of an agreement; **Edit / Revoke / Delete payment** (rental window and Money → Payments); **Delete invoice**; **Delete customer account** (Money → Accounts → Customers). Accounting and Reports had nothing left that was super admin only (v3.33).
* Still super admin only: the activity log, who the super admin is (SQL Editor), and removing VAT from every agreement at once.
* Buttons now say "(admin)" instead of "(super admin)". Same rules, same reasons asked, same history lines as before.
* SQL: `migrations/20261221000006_admin_super_tools.sql` (adds `private.is_admin_tools()`, re-creates the functions with it, and the payments edit/delete policies; changes no row). Tests: `tests/30_admin_super_tools.sql`; tests 11, 12, 17, 23, 25, 26, 28 now expect a second admin to be allowed.

## View-only admins (v3.38)

* **Setup → Team → Edit** (or **Add person**): with role *Admin*, tick **View only**. That person sees every page, list, report, statement and printout an admin sees, but cannot add, change, delete, approve, post, import or upload anything. Their name shows a *View only* badge.
* Enforced by the database: every table refuses inserts, updates and deletes while a view-only person is signed in, also when the change comes from a database function (Return & settle, Clear balance, posting, deleting an invoice…). Storage refuses their uploads. The app hides every add / edit / delete button for them and refuses any change before it is sent.
* A view-only admin is never the super admin, never counts as "the last active admin", and cannot switch the flag off.
* The demo has **View as → Admin (view only)**.
* SQL: `migrations/20261221000005_view_only.sql` (adds two columns and the guards, changes no row). Run it again after adding a new table, so the new table is guarded too. Test: `tests/31_view_only.sql`.

## Salik and Darb made simple, for every user (v3.35)

* Rentals → open an agreement → **Fines & Salik**. **Add Salik or Darb** asks only three things: **Kind** (Salik or Darb), **Location** and **Total** (what the customer pays). No number of crossings, date, toll or reference any more.
* The list on the agreement shows only Kind, Location and Total (with the invoice number when it is invoiced), and the total of all rows below.
* Every user (admin, manager, accountant, agent, team member) can add, **Edit** (pencil) and **Delete** (bin) Salik and Darb rows on an agreement. Traffic and parking fines stay super admin only to delete.
* The typed total is the price: no admin fee or VAT is added on top, and Salik/Darb price changes leave it alone. When the row is already on an invoice, the invoice changes by exactly the difference; if it was paid and the total goes down, the payment stays and the difference is the customer's credit. The journal entries follow, and the agreement history says who changed what.
* SQL to run first: `supabase/migrations/20261221000003_simple_tolls.sql`.

## Every dropdown can be searched by typing (v3.34)

* Every picker in the app (car, customer, account, supplier, employee, branch, status, report filters, the journal entry lines…) is now a box you can type in. Click it to see the whole list, or type part of the name, plate or number: every word you type must match, in any order. Use ↑ ↓ and Enter, or Tab, to pick.
* Filters keep their "All" choice at the top of the list; clear the box to go back to it.
* Works the same in forms, pop-ups, tables and toolbars, also for pickers that appear later. A developer can keep a plain dropdown with `data-nocombo` on the `<select>`.
* No SQL.

## Admins get Clear balance and the Accounting tools (v3.33)

* Every admin (not only the super admin) now has **Rentals → Clear balance** (v3.29) and the Accounting tools from v3.30: **Open** and **Duplicate** on the chart of accounts, fixed assets, currencies and posting accounts, **Duplicate** on every journal entry, **Delete** of a Reverse-button reversal, **Edit / Delete** of system entries through their document, entry actions on general ledger lines, and editing the name and details of a disposed asset.
* Still super admin only: the activity log, Edit days, Edit price, edit / cancel / delete payments, delete invoices, Salik and fines, delete a customer account.
* SQL: `migrations/20261221000002_admin_tools.sql` (replaces two functions, changes no row). Tests: `tests/27_clear_balance.sql` (now cleared by a plain admin) and `tests/28_admin_tools.sql` (an admin still cannot re-price or change days).

## Rental history: find any rental by name, car or dates (v3.28)

* **Operations → Rental history** (new): one list of every rental, the ERP's agreements and the past rentals imported from the old rental sheet, newest first.
* **Search** by customer name, phone, ID number, rental number, plate or car model. Words can be in any order (`maryam sonata`).
* **Car** and **Customer** pickers, and **From / To** dates. One date shows who had a car on that day (handy for a fine); two dates show every rental that touches the period. Quick buttons: *Today*, *This month*, *Last month*.
* Each row shows the fines charged to that rental. Print and CSV give the list as filtered.
* Shortcuts: a history button on each customer row, on the Rentals page, on Rental numbers, and in a car's History (which now lists the old-sheet rentals too). No database change.

## Reports: revenue split into paid, unpaid and overdue (v3.27)

* **Reports → Monthly summary** now shows **Revenue = Paid + Unpaid + Overdue** for each month. *Paid* is what customers paid towards those rentals, *Overdue* is still owed on a car that is out past its return time, *Unpaid* is any other amount still owed. *Collected* (money received in the month) is unchanged.
* A booking whose car has not been handed over yet is no longer counted as revenue (Reports and the dashboard's *Revenue · This month*).
* **Revenue by car** gets *Paid* and *Unpaid* columns. Print and CSV include the new columns. No database change.

## Delete an invoice made by mistake (v3.26)

* **Rentals → open an agreement → Invoices:** the super admin has a bin on each invoice row (**Delete invoice (super admin)**). On **Money → Invoices** the super admin's *Delete* opens the same form (other roles keep the plain delete they had).
* The form shows the invoice, what was paid on it and the agreement's balance before → after. For a fines invoice the super admin chooses what happens to its Salik / fines rows: **keep them** (they become "charged, not invoiced yet" and go on the next fines invoice) or **delete them too** (entered by mistake). A reason is required.
* One step, all or nothing (`public.delete_invoice`): the allocations of payments to the invoice go, the payments themselves are not touched (on an agreement the money becomes the customer's credit, to refund or use the usual way); the invoice's journal entry is reversed, so the books stay balanced; the agreement history and the activity log keep the reason. An invoice dated in a closed accounting month is refused (reopen the month first). Void invoices can be deleted too.
* SQL: `migrations/20261218000002_super_admin_delete_invoice.sql` (only adds functions, changes no row). Test: `tests/26_delete_invoice.sql`.

## Delete Salik or fines entered by mistake (v3.25)

* **Rentals → open an agreement → Fines & Salik:** the super admin has **Delete Salik or fines (super admin)** next to *Add Salik or Darb*, and a bin on each row. Tick the rows (for example the same crossing added several times), give a reason, **Delete for good**.
* Before deleting, the form shows what will happen: each invoice that has those rows with its total before → after (or *void* when none of its rows are left), what the customer already paid, and how much of that becomes the customer's credit.
* One step, all or nothing (`public.delete_fines`): the rows go; an invoice comes down by exactly what those rows added (same VAT rule as the fines invoice, VAT on the fee only); a paid invoice keeps its payment, the allocation is reduced and the difference stays on the agreement as the customer's credit (refund it or use it the usual way). Payments, the agreement's price, other invoices, expenses, bills and vouchers are not touched. The invoice entry is reversed and posted again, so the books stay balanced; the agreement history and the activity log keep the reason. An invoice in a closed accounting month is refused (reopen the month first).
* SQL: `migrations/20261218000001_super_admin_delete_fines.sql` (only adds functions, changes no row). Test: `tests/25_delete_fines.sql`.

## Edit price of a returned agreement (v3.23)

* **Rentals → Returned – unpaid** (and any returned agreement): the super admin has an **Edit** button after *Settle up*, *Print* and *Open* (in the agreement: **Edit price (super admin)**).
* It changes the price: days charged (empty = from the dates), daily rate, extras and discount. The return time, car and customer stay.
* **End the earlier settlement:** tick the payments to revoke (payments, refunds, deposit returns; the ones made at or after the return are ticked first, and a "taken from the deposit" payment and its deposit return go together). They stay struck through with the reason, stop counting, and their journal entries are reversed; a revoked deposit return means the deposit is held again. The deposit itself and payments allocated to invoices cannot be revoked here.
* One step, all or nothing (`public.super_reprice_rental`): the income entry is reversed and posted again with the new total, the agreement history keeps old and new figures and the revoked payment numbers. Then **Settle up** takes the payment at the new price.
* SQL: `migrations/20261215000005_reprice_returned.sql`. Test: `tests/23_reprice_returned.sql`.
* **Rentals → Edit** on a booked agreement: an admin or the super admin also sees **Status** (Booked / Active) to set it active by hand when the car is already with the customer. The days count from the Start in the form; the car must not be in maintenance or out on another rental. Others keep using *Hand over car*.

## Needs a look: Done, mark OK (v3.22)

* **Rentals → Needs a look:** an admin or the super admin can clear the glowing red reminder on an agreement once they have checked it. Each flagged row has a **Done, mark OK** button (✓), the agreement's own red box has the same button, and **Done, mark all OK** clears every agreement in the list at once (after a confirm).
* Nothing on the agreement changes. The reminder comes back by itself if the agreement's numbers change later, and *Accounting → Number checks → Include marked OK* lists what was marked, by whom, with **Undo**.
* No SQL needed: it uses the shared "marked OK" list from v3.4 (`set_check_ok`).

## VAT-inclusive prices (v3.2)

Most car prices are quoted with VAT inside: a Hyundai Sonata at AED 170 a day is AED 161.90 + AED 8.10 VAT.

* Each car and tariff card has **Price includes VAT** (Settings sets the default for new ones). A new agreement takes it from its tariff card, else the car, and it can be changed on the agreement while it is booked or running. The agreement then shows the amount before VAT, the VAT and the total the customer pays, and the ledger and VAT return use those figures.
* Invoices, supplier bills and expenses have a **VAT** choice: price includes VAT, VAT added on top, no VAT, or amount and VAT typed separately. The database splits the amount.
* Fines invoices: VAT is on the admin fee only, and only the fee counts as a standard-rated sale in the VAT return.
* **Accounting → VAT check** lists every agreement, open invoice, open bill and expense with its VAT treatment, marks VAT that is wrong (for example 5% added on top of a price that already includes it) or worth a look (no VAT at all), and fixes one with a click. The ledger entry is reversed and posted again.

## Expenses, journal edit, statement of account (v3.16)

* **Expenses → New:** *Supplier* (an existing one, or **New supplier** typed in the same form, like supplier bills), *Invoice no.*, and *Expense account* instead of *Category*. The category is filled in from the account (5200 Fuel → fuel, …; any other account → other), so the filters and reports keep working. Every picker can be typed in (type part of the name, plate, make or code and pick from the list), and the date is typed and shown as **DD-MM-YYYY** (or picked with the calendar button).
* **Car not in the list (typed by hand):** an admin or the super admin can type a car that is not in the fleet (for example a borrowed car). It is text only (no car in the ledger); picking a car from the list clears it. Others pick from the list.
* Expenses saved before v3.16 keep their category and post exactly as before; when one is edited the account may stay empty (it then posts to its category's account). The expense and VAT lines of an expense with a supplier carry the supplier, so *General ledger → supplier* lists them (the money was paid, so the supplier's payable balance does not change).
* **Accounting → Journal entries → Edit** (admin and super admin): a posted manual entry is reversed (reason *Edited: …*) and the changed entry is posted with a new number, linked to the old one with the reason. Debits still equal credits and both stay in the ledger and the activity log. Entries made from documents still follow their document.
* **Duplicate** on any journal entry opens a new entry with the same lines (date today), to check and save.
* **Chart of accounts:** *Type* is now called **Main Account**.
* **Financial statements → Statement of account:** every account with entries in the period, grouped under its main account, with opening, debits, credits and closing, a total per main account and a grand total. Pick one main account to see only the accounts under it.
* SQL: `supabase/migrations/20261214000001_expenses_journal_edit.sql` (safe to run more than once; it changes no existing row). Tests: `supabase/tests/18_expenses_journal_edit.sql`.
* `supabase/checks/expenses-before-after-check.sql` (read-only): run it before and after the SQL; the fingerprints of the expenses, journal entries and lines, the balances and Saed's entries (all of them, including today's) and Saed's activity-log changes must be the same. Run the two checks back to back.

## Fines at Take payment (v3.14)

* **Rentals → Take payment → Kind: Fines · salik-darb-parking** takes the customer's payment for fines, Salik, Darb and parking on the agreement in one step. The description is *salik-darb-parking* (it can be changed).
* The fines of the agreement already recorded in **Fines & Salik** (charged, not invoiced yet) are listed and ticked: they are invoiced with their own prices and VAT, exactly like the invoice made on return, and are **not invoiced again** when the car comes back. **Fines amount** is for charges not recorded there; it has no VAT unless *This amount includes VAT* is ticked.
* The fines are invoiced on the agreement (kind *fines*: "Invoices · fines & tolls" income, VAT output on the VAT part, customer receivable) and the payment is recorded and allocated to those invoices, all or nothing. The balance does not change: the fines are added and paid at the same time.
* **Hand over car**, **Return & settle**, the agreement and the printed contract show **Fines · salik-darb-parking** under the rental total and the **Total with fines**.
* Who: everyone who can take payments (team members need *edit* on Payments).
* SQL: `supabase/migrations/20261211000004_fines_payment.sql` (safe to run more than once). Tests: `supabase/tests/16_fines_payment.sql`.

## Salik and Darb price per crossing (v3.13)

* A **Salik price** and a **Darb price per crossing** can be set on the company (**Settings**), each car (**Fleet**), a customer (**Customers**, for a special price on every car) and an agreement (**New rental / Edit**, for a deal on that agreement). The first one set wins: agreement, then customer, then car, then company. With none set, Salik and Darb are charged as before: the real toll + the admin fee from Settings, VAT on the fee.
* The price is what the customer pays for one crossing, on the VAT basis of the agreement's price (else the car's): a Sonata at AED 5 incl. VAT is the AED 4 toll + AED 0.95 fee + AED 0.05 VAT. A crossing is never charged below the real toll (a AED 6 peak toll is charged AED 6), and a free crossing (night, Darb daily cap) is not charged. Mall parking and traffic fines are unchanged.
* Fines invoices work out the VAT once for the whole invoice, so ten crossings at AED 5 come to exactly AED 50.00 (AED 0.48 VAT). Charged Salik and Darb that are not invoiced yet follow a price change; invoiced ones never change. An admin fee typed by hand on a fine stays as typed.
* **Operations:** the price shows on the New rental quote, the agreement, the printed contract and the Fleet list; **Add Salik or Darb** on an agreement adds crossings by hand (one row each) and prices them; **Return & settle** shows Salik, Darb and the other fines apart in the amount invoiced on return.
* **Money:** Invoices and Payments show *Salik & Darb not invoiced*; the fines invoice printout shows the price per crossing; **Fines & Salik → Update Salik & Darb prices** re-prices the charged ones not invoiced yet.
* **Reports:** *Operational reports → Salik & Darb by customer and car* (crossings, price, tolls, fee, VAT, total, also past rentals). The fines reports and the Fines and Tolls page now show the total the customer pays **including VAT** on the fee.
* SQL: `supabase/migrations/20261211000003_toll_prices.sql` (safe to run more than once). Tests: `supabase/tests/15_toll_prices.sql`.

## Fines and Tolls page (v3.11)

* **Money → Fines and Tolls**: type a car name or plate in the search bar (for example *Sonata*, *Jetour* or part of the plate) and pick the car. The page shows every fine and toll (Salik, Darb, parking) of that car with the customer who had it each time: the customer the fine is charged to, or, for a fine not charged yet, the agreement whose rental period covers the fine's date and time (marked *by date, not charged yet*).
* **Customers who had this car** lists past and current renters (newest first, *On rent now* for the current one) with their agreements, dates, fines, tolls and totals.
* Filter by **All / Fines / Tolls**, a date range and a customer. **Print** puts the car's statement on the letterhead, grouped by customer; the **Print** button on a customer's row prints only that customer's fines on that car, with signature lines. **Export CSV** too. No SQL changes.

## Fines portal exports and fines statements (v3.10)

* **Fines & Salik → Import statement** also reads the fines portal's per-car export: the `.csv` that is not a table, one block of lines per fine (issuer, amount, source, location, speed, ticket number, date & time, Arabic / English details). The file names no plate, so the form asks for the **Car** and picks it from the file name when it can (for example *nissan sentra 2024 fines_dec.csv*). Every ticket is imported, matched to the agreement that had the car at that time, and skipped if it is already in the system.
* Kinds are read better: Abu Dhabi Transportation toll fines are **Darb**, municipality parking fines (no valid ticket, over-staying, pavement) are **Parking**.
* **Operational reports → Fines by customer**: totals per customer for the period; pick a customer for their **fines statement** (customer details, agreements, each fine with amount, admin fee and total, signature lines). **Fines by vehicle**: totals per car with how many are charged and how many are still unmatched; pick a car for its statement with the customer who had it at each fine. Both print on the letterhead (the print dialog saves as PDF) and export to CSV. The Fines & Salik page has a **Fines reports** button.
* No SQL for this release.
* **v3.11.1:** the **Fines & Salik** page has a chip per state with its count: red **Not charged**, **Charged, not invoiced**, **Invoiced**, **Company**, **Charged to employees**; one click lists those fines. **Operational reports → Fines & Salik: who is charged** lays fines out like *Tolls & mall parking*: one row per kind and status, with count, amount, admin fee and total. Each fine has one plain status: red **Not charged** (no rental found yet), amber **Charged, not invoiced**, violet **Company** / **Employee**, blue **Invoiced**, green **Paid**. The same status badges replace the counts on *Fines by customer* and *Fines by vehicle*, and their statements show each fine's status. The **Fines reports** button opens this report.

## Past rentals and rental numbers check (v3.12)

* **Fines & Salik → Import past rentals** brings in rentals from before the ERP, such as the old Google Sheet (download it as CSV or Excel, or paste the rows). Each row needs the customer's name, the car's plate and the start and return dates; rental number, phone, ID number and note are optional. A date without a time covers the whole day (Dubai time).
* The preview marks every row **New**, **Already in the ERP** (same rental number, or an ERP rental had that car on those dates), **Already imported**, or **Car not found** (add the car in Fleet first). Only new rows are added, so importing the same file twice changes nothing.
* A customer is found by ID number, then phone, then exact name; otherwise the customer is added with a note. Past rentals are used only to charge fines and Salik: no invoice, payment, accounting entry or car status is created. Fines from those dates that went to the company are matched again and charged to the customer, with the admin fee from Settings. On the fines list and the fines reports they show the sheet's rental number with *(before the ERP)*.
* **Rental numbers** (next to Fleet, also a button on the Fleet page) lists every rental number on every car, ERP and past, and flags plates entered twice in Fleet (also when the code is written differently), rental numbers used twice, and two rentals on the same car at the same time. It prints on the letterhead.
* **v3.12.1:** a rentals file dropped on **Import statement** by mistake (it has customer names and start / return dates, no amounts) now opens **Import past rentals** with that file, instead of showing every row as *No amount*. No SQL.
* SQL: `supabase/migrations/20261211000002_past_rentals.sql` (tests: `supabase/tests/14_past_rentals.sql`).

## Fines plate matching (v3.11.2)

* A fine used to stay red **Unmatched** unless its plate code and number were written exactly as in Fleet. Now **Match to rentals** (and every import) also finds the car when the code carries an emirate word (*DXB CC*, *Dubai-CC*) or is missing or different, as long as only one car in the fleet has that plate number. A number shared by several cars still needs the right code, so nothing is charged to the wrong car.
* Fines that are unmatched now are matched again when the SQL is applied. A fine stays unmatched only when its car is not in **Fleet**: add the car, then press **Match to rentals**.
* SQL: `supabase/migrations/20261211000001_fines_plate_match.sql` (tests: `supabase/tests/13_fines_plate_match.sql`).

## Super admin corrections of payments and days (v3.9)

Only the **super admin** (see the activity log section) can change money that was already taken. The database checks it; the buttons only show for the super admin.

* **Rental → Payments**: each payment has **Edit** (kind, method, amount, date, reference, note), **Revoke** (the payment stays on the agreement, struck through with the reason, and no longer counts) and **Delete** (for a payment entered twice). A reason is always required.
* **Rental → Days**: **Edit days** corrects the start, end and return dates, the **days charged** (empty = counted from the dates) and the daily rate, also on a returned agreement. Typed days stay until someone changes the dates again (extend, cut short, return).
* The books stay correct: each change reverses the old journal entry and posts a new one (VAT included); a change dated in a closed month is refused. The agreement history and the activity log keep the old and new figures and the reason.
* On the **Payments** page, Edit, Cancel and Delete are now for the super admin only too; taking a payment is unchanged.
* **The rental clock starts at the handover.** **Hand over car** asks **Handed over at** (now) and **Return due** (now + the booked length); the agreement's start and end move to them, so days (24-hour periods, as before) count from the moment the customer gets the car. A **New rental** saved as *active* starts now too. No SQL for this part.
* SQL: `supabase/migrations/20261205000001_super_admin_edits.sql` (tests: `supabase/tests/12_super_admin_edits.sql`).

## Kilometers start and end (v3.7.3)

* **New rental** and **Edit** have **Kilometers start** (filled in from the car's odometer, and again when another car is picked, unless typed by hand) and **Kilometers end** (left empty until the car comes back).
* The form shows **Km driven**, refuses an end lower than the start, and warns when the start is lower than the car's current odometer.
* **Hand over car** never offers a start lower than the car's current odometer; **Return & settle** asks for Kilometers end (filled in when it was typed earlier) and shows the km driven.
* The rental detail and the printed agreement show start, end and km driven. Stored in the existing `odometer_out` / `odometer_in` columns, so no SQL is needed.

## Rental prices (v3.7.2)

A new agreement takes its daily rate from the price list: the customer's own tariff card for the car's group, else the group's standard tariff card, else the car's own daily price (weekly or monthly price when the rental is long enough and that is cheaper).

* The car list in the New rental form shows the tariff card price next to the car's own price when a card will be used instead.
* Picking another car always takes that car's price list again, also when editing a booking.
* A rate typed by hand is allowed (a deal with the customer), but the form shows it in red next to the list price, with **Use list price** to go back.
* Booked and running agreements whose rate is not the list price get a **Not the list price** number check. Mark it OK when the price was agreed.
* `supabase/checks/price-check.sql` (read-only) lists every agreement whose rate differs from today's price list.

## The rental flow

```
booked ──hand over──▶ active ──return──▶ returned
   └──cancel──▶ cancelled
```

The database enforces every step:
* A car can't be double-booked (an exclusion constraint on overlapping dates).
* A blacklisted customer can't rent, and a car in maintenance can't be handed over.
* Days, subtotal, VAT and total are computed by a database trigger, so the browser can't change them. A late return is billed per started day after a 1-hour grace period.
* Car status (`available` / `rented` / `nrm` / `custody` / `maintenance`) and odometer update automatically from rentals, staff movements and maintenance jobs.
* Extra km over the agreement's allowance is charged on return, counting the km on every car used in that agreement.
* Returned and cancelled rentals are frozen.

## Roles

|  | Admin | Manager | Agent | Accountant | Team member |
|---|:-:|:-:|:-:|:-:|:-:|
| Rentals, customers, maintenance | ✓ | ✓ | ✓ | read | per person |
| Fleet (add/edit cars) | ✓ | ✓ | read | read | read* |
| Take payments | ✓ | ✓ | ✓ | ✓ | per person |
| Edit/delete payments | ✓ | | | ✓ |  |
| Fines & Salik | ✓ | ✓ | read | ✓ | read* |
| Expenses | ✓ | ✓ | | ✓ |  |
| Check-out / check-in, staff movements | ✓ | ✓ | ✓ | read | per person |
| Invoices | ✓ | ✓ | read | ✓ | read* |
| Supplier bills, vouchers | ✓ | ✓ | | ✓ |  |
| Approve vouchers and journal entries above the limit | ✓ | ✓ | | |  |
| Accounting: post, reverse, close months, depreciation | ✓ | read | | ✓ |  |
| Chart of accounts, posting accounts, currencies | ✓ | read | | ✓ |  |
| Reopen a closed month | ✓ | | | |  |
| Suppliers | ✓ | ✓ | read | ✓ |  |
| Setup (branches, masters, tariffs, employees) | ✓ | ✓ | read | read |  |
| Team, settings | ✓ | read | | |  |
| Reports, operational reports, revenue on the dashboard | ✓ | ✓ | ✓ | ✓ | |

**Team member** (role `staff`) is for people with limited access. For each person the admin picks *no access*, *view* or *add & edit* per area (rentals, check-out / check-in, fleet, staff & custody, customers, garage, payments; invoices, fines and fleet are view only). They never see Reports, Accounting or Setup, and the database enforces every level. *read\** = only when the admin gives that area. Rentals access includes the payments, invoices and fines of each agreement.

An admin can **add a person in advance** (Team → Add person): when that person signs up with the same email and confirms it, they get the chosen role and access straight away. Keep **Confirm email** switched on in Supabase (Authentication → Sign In / Providers → Email), otherwise anyone could claim an invited address.

New sign-ups get **no access** until an admin activates them on the Team page.

## Project layout

```
index.html                 app shell with a strict Content-Security-Policy
assets/app.css             design system (light/dark, RTL, print)
assets/vendor/             supabase-js and qrcode-generator (MIT), vendored so no third-party script CDN is needed
js/app.js                  boot, shell, router
js/importer.js             reads fines/Salik statements (CSV, .xlsx, pasted rows) and detects the columns
js/schema.js               one definition per business object (fields + columns)
js/rules.js                pricing, tariff, SIPP and permission rules (mirrors the database)
js/ledger.js               statements of account and age analysis
js/gl.js                   the accounting engine for demo mode (mirrors the accounting migration)
js/backend-live.js         Supabase backend
js/backend-demo.js         in-browser demo backend with sample data
js/views/*.js              pages
supabase/migrations/*.sql  the whole database: schema, rules, security
supabase/tests/*.sql       behaviour and security tests (run against local Postgres)
```

## Setup (one time)

1. The database is Supabase project `yloxwfmgaiyednlepvvv`. Run the files in `supabase/migrations` in order in its SQL editor (or link the project with the Supabase GitHub integration so pushes to `main` apply them). Every migration is safe to run again.
   For the daily automatic fines invoices, turn on **pg_cron** in Database → Extensions before running the last migration (or run it again afterwards).
2. In Supabase **Authentication → URL Configuration**, set the Site URL to the live link above.
3. Create your account with **Create account** on the live site, confirm the email, then make yourself the first admin in the SQL editor:
   ```sql
   update public.profiles set role = 'admin', active = true where email = 'you@example.com';
   ```
   From then on you can approve everyone else from the **Team** page.

## Running tests

```bash
psql -d <empty local db> -f supabase/tests/00_supabase_shim.sql
for f in supabase/migrations/*.sql; do psql -d <db> -v ON_ERROR_STOP=1 -f $f; done
psql -d <db> -f supabase/tests/01_behaviour.sql   # prints ALL TESTS PASSED
psql -d <db> -f supabase/tests/02_fines_import.sql   # prints IMPORT TESTS PASSED
psql -d <db> -f supabase/tests/03_crs_modules.sql    # prints CRS TESTS PASSED
psql -d <db> -f supabase/tests/04_staff_accountant.sql  # prints STAFF / ACCOUNTANT TESTS PASSED
psql -d <db> -f supabase/tests/05_accounting.sql     # prints ACCOUNTING TESTS PASSED
psql -d <db> -f supabase/tests/06_team_access.sql    # prints TEAM ACCESS TESTS PASSED
(cd supabase && psql -d <db> -f tests/10_balance_check.sql)   # prints balance check ok
psql -d <db> -f supabase/tests/13_fines_plate_match.sql   # prints PLATE MATCH TESTS PASSED
psql -d <db> -f supabase/tests/14_past_rentals.sql        # prints PAST RENTALS TESTS PASSED
psql -d <db> -f supabase/tests/15_toll_prices.sql         # prints TOLL PRICE TESTS PASSED
psql -d <db> -f supabase/tests/16_fines_payment.sql       # prints FINES PAYMENT TESTS PASSED
(cd supabase && psql -d <db> -f tests/18_expenses_journal_edit.sql)   # prints expenses and journal edit ok
(cd supabase && psql -d <db> -f tests/25_delete_fines.sql)   # prints delete fines ok
```

## Checking the books (v3.6)

`supabase/checks/accounting-balance-check.sql` is a read-only query for the Supabase SQL Editor. It lists, problems first:
unbalanced entries, a trial balance that does not balance, broken reversals, documents posted twice or whose entry no
longer matches the document, totals that do not add up, supplier and customer balances that differ from the payables /
receivables accounts, and posting accounts of the wrong kind. Each check that finds nothing shows one "OK" row.

## v1

The previous single-file version is kept on the `legacy-v1` branch. Its database tables were moved into the `legacy` schema in Supabase, not deleted.
