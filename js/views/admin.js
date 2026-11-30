// Team (user access), company settings and the activity log.
import { html, icon, fmtDateTime, $ } from '../util.js';
import { t } from '../i18n.js';
import { table, badge, wireActions, formModal, toast, field, readForm, confirmBox } from '../ui.js';
import { S, loadAll } from '../store.js';
import { ROLES, ACCESS_TABLES, can, STAFF_AREAS, STAFF_DEFAULT, staffLevel } from '../rules.js';

const LABELS = { vehicles: 'Fleet', customers: 'Customers', rentals: 'Rentals', payments: 'Payments', fines: 'Fines & Salik', maintenance: 'Garage & maintenance',
  expenses: 'Expenses', settings: 'Settings', profiles: 'Team', activity: 'Activity', branches: 'Branches', departments: 'Departments', masters: 'Masters',
  tariff_groups: 'Tariff groups', tariff_cards: 'Tariff cards', employees: 'Employees', suppliers: 'Suppliers', movements: 'Staff & custody movements',
  inspections: 'Check cards', damages: 'Damages', invoices: 'Invoices', bills: 'Supplier bills', vouchers: 'Payment & receipt vouchers',
  accounts: 'Chart of accounts', journals: 'Journal entries', gl_mappings: 'Posting accounts', currencies: 'Currencies', fiscal_periods: 'Accounting periods',
  allocations: 'Allocations', assets: 'Fixed assets', attachments: 'Documents' };

// ── Team ─────────────────────────────────────────────────────────────────────
const ROLE_INFO = {
  admin: 'Everything, including team and settings',
  manager: 'Fleet, rentals, fines, reports, expenses; approves vouchers and journal entries',
  agent: 'Customers, rentals, payments, maintenance',
  accountant: 'Full access to Money and Accounting (journal entries, ledger, statements, VAT, assets, closing months) and Reports',
  staff: 'Team member with limited access: only the areas you tick for each person. Never Reports, Accounting or Setup.',
};
const LEVEL_LABEL = { none: 'No access', view: 'View', edit: 'Add & edit' };
const accKey = (a) => `acc_${a}`;
// One select per area, shown only while the role is "staff".
const accessFields = () => STAFF_AREAS.map((a) => ({
  key: accKey(a.id), label: a.label, type: 'select', req: true, help: a.help,
  options: a.levels.map((l) => [l, t(LEVEL_LABEL[l])]), show: (v) => v.role === 'staff',
}));
const accessRow = (access) => Object.fromEntries(STAFF_AREAS.map((a) => [accKey(a.id), (access && a.levels.includes(access[a.id]) ? access[a.id] : null) ?? STAFF_DEFAULT[a.id]]));
const readAccess = (v) => Object.fromEntries(STAFF_AREAS.map((a) => [a.id, a.levels.includes(v[accKey(a.id)]) ? v[accKey(a.id)] : 'none']));
const accessSummary = (p) => {
  if (p.role !== 'staff') return html`<span class="muted small">${t('By role')}</span>`;
  const on = STAFF_AREAS.filter((a) => staffLevel(p.access, a.id) >= 1);
  return on.length ? html`<small>${on.map((a, i) => html`${i ? ', ' : ''}${t(a.label)}${staffLevel(p.access, a.id) === 2 ? html` <b class="pos">✎</b>` : ''}`)}</small>`
    : html`<small class="neg">${t('Dashboard only')}</small>`;
};
const signUpLink = () => `${location.origin}${location.pathname}#/signup`;
const ROLE_FIELD = { key: 'role', label: 'Role', type: 'select', req: true, options: ROLES };

export function mountTeam(root) {
  let profiles = []; let invites = [];
  const admin = () => S.can('profiles', 'write');
  const load = async () => {
    profiles = await S.backend.list('profiles');
    invites = S.can('team_invites', 'read') ? (await S.backend.list('team_invites').catch(() => [])).filter((i) => !i.used_at) : [];
    render();
  };
  const fullAccess = Object.fromEntries(STAFF_AREAS.map((a) => [a.id, a.levels[a.levels.length - 1]]));
  const cell = (r, tb) => {
    if (r === 'staff') {
      if (can(r, tb, 'write', fullAccess) || (can(r, tb, 'read', fullAccess) && !can(r, tb, 'read', {}))) return html`<span class="muted">${t('Per person')}</span>`;
      return can(r, tb, 'read', {}) ? html`<span class="muted">${t('View')}</span>` : html`<span class="neg">—</span>`;
    }
    return can(r, tb, 'remove') ? html`<b class="pos">${t('Full')}</b>` : can(r, tb, 'write') ? t('Add & edit') : can(r, tb, 'read') ? html`<span class="muted">${t('View')}</span>` : html`<span class="neg">—</span>`;
  };
  const render = () => {
    const pending = profiles.filter((p) => !p.active);
    root.innerHTML = html`
      <div class="page-head"><div><h1>${icon('user-cog')} ${t('Team')}</h1><p class="muted">${profiles.length} · ${pending.length} ${t('Waiting for approval')}${invites.length ? ` · ${invites.length} ${t('invited')}` : ''}</p></div>
        ${admin() ? html`<div class="head-actions"><button class="btn primary" data-act="invite">${icon('plus')} ${t('Add person')}</button></div>` : ''}</div>
      <div class="callout">${icon('info')}<div><b>How access works</b><p>Click <b>Add person</b>, enter their email and pick what they may use, then send them the sign-up link. When they create their account with that email and confirm it, they get exactly that access. People who sign up without an invite see nothing until an admin activates them here. Every rule is enforced by the database, not just this screen.</p></div></div>
      <div class="roles">${ROLES.map((r) => html`<div>${badge(r)}<small class="muted">${t(ROLE_INFO[r])}</small></div>`)}</div>
      <details class="card guide"><summary>${icon('lock')} ${t('Access matrix: what each role can do')}</summary>
        <div class="table-wrap"><table class="tbl matrix"><thead><tr><th>${t('Area')}</th>${ROLES.map((r) => html`<th>${t(r)}</th>`)}</tr></thead>
        <tbody>${ACCESS_TABLES.map((tb) => html`<tr><td>${t(LABELS[tb] || tb)}</td>${ROLES.map((r) => html`<td>${cell(r, tb)}</td>`)}</tr>`)}
          <tr><td>${t('Reports')}</td>${ROLES.map((r) => html`<td>${can(r, 'reports', 'read') ? html`<span class="muted">${t('View')}</span>` : html`<span class="neg">—</span>`}</td>`)}</tr></tbody></table></div>
        <p class="muted small">${t('These rules are enforced by the database for every request, not only by this screen.')} ${t('"Per person": a team member gets only the level an admin picks for that area (no access, view, or add & edit).')}</p></details>
      ${invites.length ? html`<section class="card"><header><h2>${icon('mail')} ${t('Invited, not signed up yet')}</h2>
          <button class="btn sm ghost" data-act="copylink">${icon('link-2')} ${t('Copy sign-up link')}</button></header>
        ${table(invites.map((i) => ({ ...i, id: i.email })), [
          { label: 'Email', cell: (i) => html`<b>${i.email}</b>${i.full_name ? html`<small class="muted block">${i.full_name}</small>` : ''}` },
          { label: 'Role', cell: (i) => badge(i.role) },
          { label: 'Access', cell: (i) => accessSummary(i) },
          { label: 'Date', cell: (i) => fmtDateTime(i.created_at) },
        ], { actions: admin() ? (i) => html`<button class="btn sm ghost" data-act="invedit" data-id="${i.email}">${icon('pencil')} ${t('Edit')}</button>
            <button class="btn sm ghost danger" data-act="invdel" data-id="${i.email}">${icon('trash-2')} ${t('Cancel invite')}</button>` : null })}</section>` : ''}
      ${table(profiles, [
        { label: 'Full name', cell: (p) => html`<b>${p.full_name}</b>${p.id === S.me?.id ? html` <small class="muted">(you)</small>` : ''}<small class="muted block">${p.email}</small>` },
        { label: 'Role', cell: (p) => badge(p.role) },
        { label: 'Access', cell: (p) => accessSummary(p) },
        { label: 'Branch', cell: (p) => html`${S.data.branches.find((b) => b.id === p.branch_id)?.name || '—'}<small class="muted block">${S.data.departments.find((d) => d.id === p.department_id)?.name || ''}</small>` },
        { label: 'Status', cell: (p) => (p.active ? badge('available', t('Active')) : badge('new', t('Waiting for approval'))) },
        { label: 'Date', cell: (p) => fmtDateTime(p.created_at) },
      ], { actions: admin() ? (p) => html`<button class="btn sm ghost" data-act="edit" data-id="${p.id}">${icon('pencil')} ${t('Edit')}</button>
          ${!p.active ? html`<button class="btn sm primary" data-act="activate" data-id="${p.id}">${icon('check')} ${t('Activate')}</button>` : ''}` : null })}`.toString();
  };
  const placeFields = [
    { key: 'branch_id', label: 'Branch', type: 'ref', ref: 'branches', refLabel: (b) => b.name },
    { key: 'department_id', label: 'Department', type: 'ref', ref: 'departments', refLabel: (d) => d.name },
  ];
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(signUpLink()); toast(t('Sign-up link copied')); }
    catch { toast(signUpLink()); }
  };
  const inviteForm = (inv) => formModal({
    title: inv ? `${t('Edit')} · ${inv.email}` : t('Add person'), wide: true, data: S.data,
    row: inv ? { ...inv, ...accessRow(inv.access) } : { role: 'staff', ...accessRow(null) },
    fields: [
      ...(inv ? [] : [{ key: 'email', label: 'Email', type: 'email', req: true, max: 254, help: 'They must sign up with exactly this email and confirm it.' }]),
      { key: 'full_name', label: 'Full name', max: 80 }, ROLE_FIELD, ...placeFields, ...accessFields(),
    ],
    extra: html`<p class="muted small">${icon('info')} ${t('After saving, send them the sign-up link:')} <code>${signUpLink()}</code></p>`,
    submitText: inv ? t('Save') : t('Add person'),
    onSubmit: async (v) => {
      const row = { full_name: (v.full_name || '').trim(), role: v.role, branch_id: v.branch_id || null, department_id: v.department_id || null,
        access: v.role === 'staff' ? readAccess(v) : {} };
      if (inv) await S.backend.update('team_invites', inv.email, row);
      else await S.backend.insert('team_invites', { ...row, email: String(v.email || '').trim().toLowerCase() });
      toast(t('Saved')); await load();
      if (!inv) copyLink();
    },
  });
  wireActions(root, {
    activate: async (id) => {
      const p = profiles.find((x) => x.id === id);
      // A team member activated straight away gets the usual starting areas unless the admin set some.
      const patch = p?.role === 'staff' && !Object.keys(p.access || {}).length ? { active: true, access: { ...STAFF_DEFAULT } } : { active: true };
      try { await S.backend.update('profiles', id, patch); toast(t('Saved')); await load(); } catch (e) { toast(e.message, 'err'); }
    },
    invite: () => inviteForm(null),
    invedit: (email) => inviteForm(invites.find((i) => i.email === email)),
    invdel: async (email) => {
      if (!await confirmBox(`${t('Cancel the invite for')} ${email}?`, { danger: true, okText: t('Cancel invite') })) return;
      try { await S.backend.remove('team_invites', email); toast(t('Deleted')); await load(); } catch (e) { toast(e.message, 'err'); }
    },
    copylink: copyLink,
    edit: (id) => {
      const p = profiles.find((x) => x.id === id);
      formModal({
        title: `${t('Edit')} · ${p.email}`, wide: true, row: { ...p, ...accessRow(p.role === 'staff' ? p.access : null) },
        data: S.data,
        fields: [{ key: 'full_name', label: 'Full name', req: true, max: 80 }, ROLE_FIELD, ...placeFields,
          { key: 'active', label: 'Active', type: 'checkbox' }, ...accessFields()],
        onSubmit: async (v) => {
          const patch = { full_name: v.full_name, role: v.role, branch_id: v.branch_id || null, department_id: v.department_id || null, active: !!v.active };
          if (v.role === 'staff') patch.access = readAccess(v);
          await S.backend.update('profiles', id, patch); toast(t('Saved'));
          if (id === S.me?.id) { location.reload(); return; }
          await load();
        },
      });
    },
  });
  load().catch((e) => toast(e.message, 'err'));
  return () => {};
}

// ── Settings ─────────────────────────────────────────────────────────────────
const SETTINGS_FIELDS = [
  { key: 'company_name', label: 'Company name', req: true, max: 120 }, { key: 'company_phone', label: 'Phone', max: 40 },
  { key: 'company_address', label: 'Address', max: 200, span: true }, { key: 'trn', label: 'TRN', max: 20 },
  { key: 'currency', label: 'Currency', type: 'select', req: true, options: ['AED', 'SAR', 'QAR', 'OMR', 'KWD', 'BHD', 'USD', 'EUR'] },
  { key: 'vat_rate', label: 'VAT %', type: 'number', req: true, max: 100 }, { key: 'salik_fee', label: 'Salik admin fee', type: 'money', req: true },
  { key: 'prices_include_vat', label: 'Car prices include VAT (default for new cars, tariff cards, invoices and expenses)', type: 'checkbox', span: true },
  { key: 'fine_fee_pct', label: 'Fine admin fee %', type: 'number', req: true, max: 100 },
  { key: 'company_email', label: 'Email', type: 'email', max: 120 }, { key: 'company_website', label: 'Website', max: 120 },
  { key: 'trade_license', label: 'Trade licence no.', max: 40 }, { key: 'default_deposit', label: 'Default deposit', type: 'money' },
  { key: 'alert_days', label: 'Warn about expiries (days before)', type: 'int', min: 1, max: 365, req: true },
  { key: 'service_interval_km', label: 'Service every (km)', type: 'int', min: 500, max: 100000, req: true },
  { key: 'invoice_fines_on_close', label: 'Invoice fines and tolls automatically when a car is returned (and every night)', type: 'checkbox', span: true },
  { key: 'fines_invoice_from', label: 'Only invoice fines from this date', type: 'date', help: 'Older fines are never invoiced automatically.' },
];
export function mountSettings(root) {
  const render = () => {
    const ro = !S.can('settings', 'write');
    root.innerHTML = html`
      <div class="page-head"><div><h1>${icon('settings')} ${t('Settings')}</h1><p class="muted">${ro ? t('Read only') : ''}</p></div></div>
      <section class="card"><form class="form" data-settings ${ro ? 'inert' : ''}>
        <fieldset ${ro ? 'disabled' : ''}><div class="grid-form">${SETTINGS_FIELDS.map((f) => field(f, S.settings?.[f.key]))}</div></fieldset>
        <div class="form-error" hidden></div>
        ${ro ? '' : html`<div class="form-actions"><button class="btn primary" type="submit">${icon('check')} ${t('Save')}</button></div>`}
      </form></section>
      <section class="card"><header><h2>${icon('lock')} Security</h2></header><ul class="checks">
        <li>${icon('circle-check')} Every table is protected by Row Level Security in the database.</li>
        <li>${icon('circle-check')} New sign-ups have no access until an admin activates them.</li>
        <li>${icon('circle-check')} Prices, VAT and totals are calculated by the database and cannot be changed from the browser.</li>
        <li>${icon('circle-check')} Double bookings are impossible: the database blocks overlapping rentals for the same car.</li>
        <li>${icon('circle-check')} Every change is written to the activity log, which nobody can edit.</li>
        <li>${icon('circle-check')} Only the public (publishable) key is in this app. No secret keys are shipped to browsers.</li></ul></section>`.toString();
    const form = $('[data-settings]', root);
    form?.addEventListener('submit', async (e) => {
      e.preventDefault(); if (!form.checkValidity()) return form.reportValidity();
      try { S.settings = await S.backend.saveSettings(readForm(form, SETTINGS_FIELDS)); await loadAll(); toast(t('Saved')); }
      catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; }
    });
  };
  render(); return () => {};
}

// ── Activity log ─────────────────────────────────────────────────────────────
export function mountActivity(root) {
  (async () => {
    let rows = [];
    try { rows = await S.backend.list('activity_log'); } catch (e) { toast(e.message, 'err'); }
    root.innerHTML = html`<div class="page-head"><div><h1>${icon('history')} ${t('Activity')}</h1><p class="muted">${rows.length}</p></div></div>
      ${table(rows, [
        { label: 'When', cell: (r) => fmtDateTime(r.at) }, { label: 'Who', cell: (r) => r.actor_name || '—' },
        { label: 'What', cell: (r) => html`${badge(r.action === 'delete' ? 'refund' : r.action === 'insert' ? 'payment' : 'booked', r.action)} <b>${t(LABELS[r.entity] || r.entity)}</b>` },
        { label: 'Description', cell: (r) => html`${r.summary}${r.changes ? html`<details class="chg"><summary>${t('Changes')}</summary><small>${r.changes}</small></details>` : ''}` },
      ])}`.toString();
  })();
  return () => {};
}
