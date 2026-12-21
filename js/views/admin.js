// Team (user access), company settings and the activity log.
import { html, icon, fmtDateTime, dayOf, $ } from '../util.js';
import { t } from '../i18n.js';
import { table, badge, wireActions, formModal, toast, field, readForm, confirmBox } from '../ui.js';
import { S, loadAll } from '../store.js';
import { ROLES, ACCESS_TABLES, can, STAFF_AREAS, STAFF_DEFAULT, staffLevel } from '../rules.js';
import { exportCsv } from './doc.js';

const LABELS = { vehicles: 'Fleet', customers: 'Customers', rentals: 'Rentals', payments: 'Payments', fines: 'Fines & Salik', maintenance: 'Garage & maintenance',
  expenses: 'Expenses', settings: 'Settings', profiles: 'Team', activity: 'Activity log (super admin only)', branches: 'Branches', departments: 'Departments', masters: 'Masters',
  tariff_groups: 'Tariff groups', tariff_cards: 'Tariff cards', employees: 'Employees', suppliers: 'Suppliers', movements: 'Staff & custody movements',
  inspections: 'Check cards', damages: 'Damages', invoices: 'Invoices', bills: 'Supplier bills', vouchers: 'Payment & receipt vouchers',
  accounts: 'Chart of accounts', journals: 'Journal entries', gl_mappings: 'Posting accounts', currencies: 'Currencies', fiscal_periods: 'Accounting periods',
  allocations: 'Allocations', assets: 'Fixed assets', attachments: 'Documents', team_invites: 'Team invites', journal_lines: 'Journal entry lines' };

// ── Team ─────────────────────────────────────────────────────────────────────
const ROLE_INFO = {
  admin: 'Everything, including team and settings. The activity log is for the super admin only. Tick "View only" for an admin who may look at everything but change nothing.',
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
// v3.38: an admin who can look at everything but change nothing (enforced by the database).
const VIEW_ONLY_FIELD = { key: 'view_only', label: 'View only (sees everything an admin sees, cannot add, change or delete anything)',
  type: 'checkbox', span: true, show: (v) => v.role === 'admin' };
const viewOnlyBadge = (p) => (p.view_only && p.role === 'admin' ? html` <span class="badge amber" title="${t('Sees everything an admin sees, cannot add, change or delete anything')}">${icon('eye')} ${t('View only')}</span>` : '');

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
          { label: 'Role', cell: (i) => html`${badge(i.role)}${viewOnlyBadge(i)}` },
          { label: 'Access', cell: (i) => accessSummary(i) },
          { label: 'Date', cell: (i) => fmtDateTime(i.created_at) },
        ], { actions: admin() ? (i) => html`<button class="btn sm ghost" data-act="invedit" data-id="${i.email}">${icon('pencil')} ${t('Edit')}</button>
            <button class="btn sm ghost danger" data-act="invdel" data-id="${i.email}">${icon('trash-2')} ${t('Cancel invite')}</button>` : null })}</section>` : ''}
      ${table(profiles, [
        { label: 'Full name', cell: (p) => html`<b>${p.full_name}</b>${p.id === S.me?.id ? html` <small class="muted">(you)</small>` : ''}<small class="muted block">${p.email}</small>` },
        { label: 'Role', cell: (p) => html`${badge(p.role)}${viewOnlyBadge(p)}${p.is_super_admin ? html` <span class="badge violet" title="${t('Only the super admin can read the activity log. Set in the Supabase SQL Editor.')}">${icon('shield-check')} ${t('Super admin')}</span>` : ''}` },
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
      { key: 'full_name', label: 'Full name', max: 80 }, ROLE_FIELD, VIEW_ONLY_FIELD, ...placeFields, ...accessFields(),
    ],
    extra: html`<p class="muted small">${icon('info')} ${t('After saving, send them the sign-up link:')} <code>${signUpLink()}</code></p>`,
    submitText: inv ? t('Save') : t('Add person'),
    onSubmit: async (v) => {
      const row = { full_name: (v.full_name || '').trim(), role: v.role, branch_id: v.branch_id || null, department_id: v.department_id || null,
        access: v.role === 'staff' ? readAccess(v) : {}, view_only: v.role === 'admin' && !!v.view_only };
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
        fields: p.is_super_admin ? [{ key: 'full_name', label: 'Full name', req: true, max: 80 }, ...placeFields]
          : [{ key: 'full_name', label: 'Full name', req: true, max: 80 }, ROLE_FIELD, VIEW_ONLY_FIELD, ...placeFields,
            { key: 'active', label: 'Active', type: 'checkbox' }, ...accessFields()],
        extra: p.is_super_admin ? html`<p class="muted small">${icon('shield-check')} ${t('This is the super admin: always an active admin, and the only person who can read the activity log. It can only be changed in the Supabase SQL Editor.')}</p>` : '',
        onSubmit: async (v) => {
          const patch = p.is_super_admin ? { full_name: v.full_name, branch_id: v.branch_id || null, department_id: v.department_id || null }
            : { full_name: v.full_name, role: v.role, branch_id: v.branch_id || null, department_id: v.department_id || null, active: !!v.active,
                view_only: v.role === 'admin' && !!v.view_only };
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
  { key: 'vat_rate', label: 'VAT %', type: 'number', req: true, max: 100, help: 'For invoices (fines admin fee, damage), bills and expenses.' },
  { key: 'rental_vat_rate', label: 'Rental VAT %', type: 'number', req: true, max: 100, help: '0 = rental agreements without VAT. Used for new agreements only.' }, { key: 'salik_fee', label: 'Salik admin fee', type: 'money', req: true, help: 'Added to the real toll of Salik, Darb and mall parking when no price per crossing is set.' },
  { key: 'salik_rate', label: 'Salik price per crossing (company)', type: 'money', blank: true, max: 1000, help: 'Empty = real toll + admin fee. A car, a customer or an agreement can have its own price.' },
  { key: 'darb_rate', label: 'Darb price per crossing (company)', type: 'money', blank: true, max: 1000 },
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
        <li>${icon('circle-check')} Every add, change and delete is written to the activity log with the values before and after. Only the super admin can read it and nobody can edit or delete it.</li>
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

// ── Activity log (super admin only) ──────────────────────────────────────────
// Every add, change and delete in the database, with who did it and the values before and after.
// The database lets only the super admin read it and nobody change it (20261201000002_audit_log.sql).
const ACTIONS = { insert: ['payment', 'Added'], update: ['booked', 'Changed'], delete: ['refund', 'Deleted'] };
const HIDE_KEYS = new Set(['id', 'created_at', 'created_by', 'updated_at']);
const showVal = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
};
// Rows of [field, before, after] for one log entry.
function changeRows(r) {
  const o = r.old_data || {}; const n = r.new_data || {};
  const keys = [...new Set([...Object.keys(o), ...Object.keys(n)])]
    .filter((k) => r.action === 'update' || !HIDE_KEYS.has(k))
    .filter((k) => r.action === 'update' || ![null, '', undefined].includes(r.action === 'delete' ? o[k] : n[k]));
  return keys.map((k) => [k, r.action === 'insert' ? undefined : o[k], r.action === 'delete' ? undefined : n[k]]);
}
const changeText = (r) => (r.old_data || r.new_data
  ? changeRows(r).map(([k, a, b]) => (r.action === 'update' ? `${k}: ${showVal(a)} → ${showVal(b)}` : `${k}: ${showVal(r.action === 'delete' ? a : b)}`)).join('; ')
  : r.changes || '');

export function mountActivity(root) {
  const st = { q: '', who: '', area: '', act: '', from: '', to: '' };
  let rows = []; let failed = '';
  const pick = () => {
    const q = st.q.trim().toLowerCase();
    return rows.filter((r) => (!st.who || (r.actor || 'system') === st.who) && (!st.area || r.entity === st.area) && (!st.act || r.action === st.act)
      && (!st.from || dayOf(r.at) >= st.from) && (!st.to || dayOf(r.at) <= st.to)
      && (!q || [r.actor_name, r.actor_email, r.summary, r.entity, LABELS[r.entity], r.entity_id, changeText(r)].some((x) => String(x || '').toLowerCase().includes(q))));
  };
  const detail = (r) => {
    const list = changeRows(r);
    if (!list.length) return r.changes ? html`<details class="chg"><summary>${t('Changes')}</summary><small>${r.changes}</small></details>` : '';
    const upd = r.action === 'update';
    return html`<details class="chg"><summary>${upd ? `${list.length} ${t(list.length === 1 ? 'field changed' : 'fields changed')}` : t(r.action === 'delete' ? 'Deleted values' : 'Values entered')}</summary>
      <table class="tbl audit-diff"><thead><tr><th>${t('Field')}</th>${upd ? html`<th>${t('Before')}</th><th>${t('After')}</th>` : html`<th>${t('Value')}</th>`}</tr></thead>
      <tbody>${list.map(([k, a, b]) => html`<tr><td><code>${k}</code></td>${upd ? html`<td class="was">${showVal(a)}</td><td class="now">${showVal(b)}</td>` : html`<td>${showVal(r.action === 'delete' ? a : b)}</td>`}</tr>`)}</tbody></table></details>`;
  };
  const render = () => {
    const list = pick();
    const people = [...new Map(rows.map((r) => [r.actor || 'system', r.actor_name || r.actor_email || 'system'])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
    const areas = [...new Set(rows.map((r) => r.entity))].sort((a, b) => t(LABELS[a] || a).localeCompare(t(LABELS[b] || b)));
    const count = (a) => rows.filter((r) => r.action === a).length;
    const focus = document.activeElement?.dataset?.f; const pos = document.activeElement?.selectionStart;
    root.innerHTML = html`<div class="page-head"><div><h1>${icon('history')} ${t('Activity log')}</h1>
        <p class="muted">${list.length} / ${rows.length} · ${t('Super admin only')}</p></div>
        <div class="head-actions"><button class="btn ghost" data-act="csv">${icon('download')} ${t('Export CSV')}</button>
          <button class="btn ghost" data-act="refresh">${icon('refresh-cw')} ${t('Refresh')}</button></div></div>
      <div class="callout">${icon('lock')}<div><b>${t('Only you can see this page')}</b><p>${t('Every add, change and delete made by anyone in the ERP is recorded here with the person, the time and the values before and after. Nobody can edit or delete these entries, including admins. Changes made by the system itself (nightly jobs, the SQL Editor) show as "system".')}</p></div></div>
      ${failed ? html`<div class="callout warn">${icon('triangle-alert')}<div><b>${t('Could not load the log')}</b><p>${failed}</p></div></div>` : ''}
      <div class="toolbar">
        <label class="search">${icon('search')}<input type="search" data-f="q" placeholder="${t('Search…')}" value="${st.q}" aria-label="${t('Search…')}"></label>
        <div class="chips"><button class="chip ${!st.act ? 'on' : ''}" data-act="act" data-id="">${t('All')} <i>${rows.length}</i></button>
          ${Object.entries(ACTIONS).map(([a, [, label]]) => html`<button class="chip ${st.act === a ? 'on' : ''}" data-act="act" data-id="${a}">${t(label)} <i>${count(a)}</i></button>`)}</div>
      </div>
      <div class="toolbar sub">
        <label class="mini-select">${t('Person')}<select data-f="who"><option value="">${t('All')}</option>
          ${people.map(([id, name]) => html`<option value="${id}" ${st.who === id ? 'selected' : ''}>${name}</option>`)}</select></label>
        <label class="mini-select">${t('Area')}<select data-f="area"><option value="">${t('All')}</option>
          ${areas.map((a) => html`<option value="${a}" ${st.area === a ? 'selected' : ''}>${t(LABELS[a] || a)}</option>`)}</select></label>
        <label class="mini-select">${t('From')}<input type="date" data-f="from" value="${st.from}"></label>
        <label class="mini-select">${t('To')}<input type="date" data-f="to" value="${st.to}"></label>
      </div>
      ${table(list.slice(0, 500), [
        { label: 'When', cell: (r) => fmtDateTime(r.at) },
        { label: 'Who', cell: (r) => html`<b>${r.actor_name || '—'}</b>${r.actor_email ? html`<small class="muted block">${r.actor_email}${r.actor_role ? ` · ${t(r.actor_role)}` : ''}</small>` : ''}` },
        { label: 'What', cell: (r) => html`${badge(ACTIONS[r.action]?.[0] || 'booked', t(ACTIONS[r.action]?.[1] || r.action))} <b>${t(LABELS[r.entity] || r.entity)}</b>` },
        { label: 'Description', cell: (r) => html`${r.summary || html`<span class="muted">${r.entity_id}</span>`}${detail(r)}` },
      ], { empty: 'No activity matches these filters' })}
      ${list.length > 500 ? html`<p class="muted small">${t('Showing the newest 500. Narrow the filters or export CSV to see all.')}</p>` : ''}`.toString();
    if (focus) { const el = $(`[data-f="${focus}"]`, root); el?.focus(); if (pos != null && el?.setSelectionRange && el.type === 'search') el.setSelectionRange(pos, pos); }
  };
  const load = async () => {
    try { rows = await S.backend.list('activity_log'); failed = ''; } catch (e) { failed = e.message; }
    render();
  };
  root.addEventListener('input', (e) => { const f = e.target.dataset?.f; if (f === 'q') { st.q = e.target.value; render(); } });
  root.addEventListener('change', (e) => { const f = e.target.dataset?.f; if (f && f !== 'q') { st[f] = e.target.value; render(); } });
  wireActions(root, {
    act: (v) => { st.act = v; render(); },
    refresh: load,
    csv: () => exportCsv(`activity-log-${new Date().toISOString().slice(0, 10)}.csv`, 'Activity log', pick(), [
      { label: 'When', csv: (r) => fmtDateTime(r.at) }, { label: 'Who', csv: (r) => r.actor_name }, { label: 'Email', csv: (r) => r.actor_email || '' },
      { label: 'Role', csv: (r) => r.actor_role || '' }, { label: 'Action', csv: (r) => ACTIONS[r.action]?.[1] || r.action },
      { label: 'Area', csv: (r) => LABELS[r.entity] || r.entity }, { label: 'Record', csv: (r) => r.summary || r.entity_id },
      { label: 'Details', csv: (r) => changeText(r) },
    ]),
  });
  load();
  return () => {};
}
