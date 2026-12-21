// Generic list page for any resource in schema.js: search, filters, table, CSV, create/edit/delete.
import { html, icon, $, matches, todayISO, raw, fmtDate, money } from '../util.js';
import { t } from '../i18n.js';
import { table, actBtn, wireActions, formModal, confirmBox, toast, openModal, closeModal } from '../ui.js';
import { RESOURCES, lookups } from '../schema.js';
import { S, reload } from '../store.js';
import { exportCsv } from './doc.js';
import { flagsFor, warnCell } from './checks.js';

// opts: headerExtra, rowActions, beforeTable, viewToggle, presets {key: {label, fn}}, initial {filter, extra, preset, q},
//       formExtra(row), onFormMount(w, row), afterSave(saved, isNew), title,
//       formFields(fields, row) → fields shown in the form, beforeSave(vals, row) → async, returns the values to save,
//       splitRows(out, row) → [out, ...more] (v3.36): one form saves several records (the first is the one being added or
//       edited, the rest are added): an expense shared by several cars
//       hideRow(row, state) → true keeps a row out of the list (v3.20: deleted journal entries)
//       superTools {copy(values, row) → values for the copy, openExtra(row) → html, hideFields: [keys the columns already show]} (v3.30): the super admin gets
//       Open (the record's details, with Edit, Duplicate and Delete in the window) and Duplicate (a new record filled in
//       from this one) on every row, next to Edit and Delete.
//       duplicate {copy(values, row) → values for the copy} (v3.32): Duplicate on every row for everyone who may add a new
//       record here (Money pages). A copy is only a filled-in New form: nothing is saved until Save is pressed.
// A ?q= in the address fills the search box (v3.20: Accounting → Edit / Delete of an entry made from a document).
export function recordsView(name, opts = {}) {
  const { headerExtra, rowActions, beforeTable, viewToggle, presets = {}, initial = {}, formExtra, onFormMount, afterSave, formFields, beforeSave, hideRow, superTools, duplicate: dupOpt, splitRows } = opts;
  const R = RESOURCES[name];
  const urlQ = new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
  const state = { q: initial.q || urlQ, filter: initial.filter || '', extra: initial.extra || '', preset: initial.preset || '', picks: {} };
  // Number checks: rows that look entered twice or do not add up get a glowing reminder and a "Needs a look" chip.
  const FLAG = '__flag';
  presets[FLAG] = { label: 'Needs a look', alert: true, hideEmpty: true, fn: (r) => flagsFor(name).has(r.id) };
  if (!state.preset && new URLSearchParams(location.hash.split('?')[1] || '').get('flag')) state.preset = FLAG;

  const pickF = R.pickFilters || [];
  // The choices of a pick filter: the values found in the records, by name, plus the one picked now.
  const pickOptions = (f, x) => {
    const n = new Map();
    for (const r of S.data[name]) { if (hideRow?.(r, state)) continue; const v = f.value(r, x); if (v) n.set(v, (n.get(v) || 0) + 1); }
    const cur = state.picks[f.key]; if (cur && !n.has(cur)) n.set(cur, 0);
    return [...n].map(([v, c]) => [v, f.name(v, x), c]).filter(([, label]) => label).sort((a, b) => a[1].localeCompare(b[1]));
  };

  function rows() {
    const x = lookups(S.data);
    const q = state.q.toLowerCase();
    const keys = R.search.map((k) => (typeof k === 'function' ? (r) => k(r, x) : k));
    const p = presets[state.preset]?.fn;
    const list = S.data[name].filter((r) => !hideRow?.(r, state) && (!state.filter || String(r[R.filters.key]) === state.filter)
      && (!state.extra || String(r[R.extraFilters.key]) === state.extra)
      && pickF.every((f) => !state.picks[f.key] || f.value(r, x) === state.picks[f.key])
      && (!p || p(r, x)) && matches(r, q, keys));
    return R.order ? R.order(list, S.data) : list;
  }

  function openForm(row, prefill = {}, { title } = {}) {
    const isNew = !row;
    const base = (!isNew && R.editFields) ? R.editFields(row) : R.fields;
    const fields = formFields ? formFields(base, row) : base;
    const start = isNew ? prefill : (R.toForm ? R.toForm(row) : row);
    formModal({
      title: title || (isNew ? `${t('New')} · ${t(R.title)}` : `${t('Edit')} · ${t(R.title)}`),
      fields, row: start, data: S.data, extra: formExtra?.(row) || '', ...(R.formOpts || {}),
      onMount: (w) => { R.onFormMount?.(w, row); onFormMount?.(w, row); },
      onSubmit: async (input) => {
        const vals = beforeSave ? await beforeSave(input, row) : input;
        const out = R.fromForm ? R.fromForm(vals, row) : vals;
        const [first, ...more] = splitRows ? splitRows(out, row) : [out];
        const saved = isNew ? await S.backend.insert(name, first) : await S.backend.update(name, row.id, first);
        for (const [i, m] of more.entries()) {
          try { await S.backend.insert(name, m); } catch (ex) {
            await reload(name); closeModal();   // what is saved stays saved: close the form so Save cannot add it twice
            throw new Error(`${i + 1} / ${more.length + 1} ${t('saved')}. ${t('The next one was refused')}: ${ex.message || ex}`);
          }
        }
        toast(more.length ? `${t('Saved')} · ${more.length + 1} ${t('records')}` : t('Saved')); await reload(name);
        afterSave?.(saved, isNew);
      },
    });
  }

  // v3.30 super admin tools: Open and Duplicate
  const sup = () => !!superTools && S.isAdmin;
  const canEditIt = (r) => S.can(name, R.permEdit || 'write') && (!R.canEditRow || R.canEditRow(r));
  const canDup = () => (sup() || !!dupOpt) && S.can(name, 'write') && !R.noCreate;
  const canDel = () => S.can(name, 'remove') && !R.noDelete;
  const find = (id) => S.data[name].find((r) => r.id === id);
  function duplicate(row) {
    const start = R.toForm ? R.toForm(row) : { ...row };
    const vals = {};
    for (const f of R.fields) if (start[f.key] !== undefined) vals[f.key] = start[f.key];
    const fn = dupOpt?.copy || superTools?.copy;
    const copy = fn ? fn(vals, row) : vals;
    openForm(null, copy, { title: `${t('Duplicate')} · ${t(R.title)}` });
  }
  async function remove(id) {
    if (!(await confirmBox(t('Are you sure?'), { okText: t('Yes, delete'), danger: true }))) return;
    try { await S.backend.remove(name, id); closeModal(); toast(t('Deleted')); await reload(name); } catch (e) { toast(e.message, 'err'); }
  }
  // the value of one form field, as text for the details window
  const shown = (f, v) => {
    if (f.type === 'checkbox') return v ? t('Yes') : t('No');
    if (v == null || v === '') return '—';
    if (f.type === 'ref') { const r = (S.data[f.ref] || []).find((x) => x.id === v); return r ? (f.refLabel ? f.refLabel(r) : r.name || r.code || v) : '—'; }
    if (f.type === 'select') return t(String(v));
    if (f.type === 'date') return fmtDate(v);
    if (f.type === 'money') return money(v);
    return String(v);
  };
  function openRecord(id) {
    const row = find(id); if (!row) return;
    const x = lookups(S.data);
    const cols = R.columns.filter((c) => !c.csvOnly);
    const colKeys = new Set(cols.map((c) => c.key).filter(Boolean));
    const fields = R.fields.filter((f) => !colKeys.has(f.key) && !superTools?.hideFields?.includes(f.key) && (!f.show || f.show(row)));
    const b = (act, ic, label, cls = 'ghost') => html`<button class="btn ${cls}" data-act="${act}" data-id="${id}">${icon(ic)} ${t(label)}</button>`;
    const w = openModal({
      title: `${t(R.title)} · ${row.code || row.ref || row.name || row.label || ''}`, wide: true,
      body: html`<div class="table-wrap"><table class="tbl details"><tbody>
          ${cols.map((c) => html`<tr><th>${t(c.label)}</th><td>${c.cell(row, x)}</td></tr>`)}
          ${fields.map((f) => html`<tr><th>${t(f.label)}</th><td>${shown(f, row[f.key])}</td></tr>`)}</tbody></table></div>
        ${superTools?.openExtra?.(row) || ''}
        <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Close')}</button>
          ${canEditIt(row) ? b('edit', 'pencil', 'Edit') : ''}${canDup() ? b('rdup', 'copy', 'Duplicate') : ''}${canDel() ? b('del', 'trash-2', 'Delete', 'ghost danger') : ''}</div>`,
    });
    // a link inside the window (e.g. a balance that opens the ledger) closes it first
    w.addEventListener('click', (e) => { if (e.target.closest('a[href^="#/"]')) closeModal(); });
    wireActions(w, {
      edit: (rid) => { closeModal(); openForm(find(rid)); },
      rdup: (rid) => { closeModal(); duplicate(find(rid)); },
      del: (rid) => remove(rid),
    });
  }

  return {
    state,
    render(root) {
      const x = lookups(S.data);
      const list = rows();
      const canWrite = S.can(name, 'write') && !R.noCreate;
      const canEdit = S.can(name, R.permEdit || 'write');
      const showLock = !S.can(name, 'write');
      const canRemove = S.can(name, 'remove') && !R.noDelete;
      const flags = flagsFor(name);
      const numCol = R.columns.findIndex((c) => c.cls === 'num');
      // csvOnly columns go to the CSV export, not on screen
      const cols = R.columns.map((c, i) => ({ ...c, cell: (r) => (i === numCol ? warnCell(c.cell(r, x), flags.get(r.id)) : c.cell(r, x)) })).filter((c) => !c.csvOnly);
      const chips = (F, cur, act) => {
        if (!F) return '';
        const counts = Object.fromEntries(F.values.map((v) => [v, S.data[name].filter((r) => String(r[F.key]) === v).length]));
        return html`<div class="chips" role="tablist">
          <button class="chip ${!cur ? 'on' : ''}" data-act="${act}" data-id="">${t('All')} <i>${S.data[name].length}</i></button>
          ${F.values.filter((v) => counts[v] || cur === v).map((v) => html`<button class="chip ${cur === v ? 'on' : ''}" data-act="${act}" data-id="${v}">${t(v)} <i>${counts[v]}</i></button>`)}</div>`;
      };
      root.innerHTML = html`
        <div class="page-head">
          <div><h1>${icon(R.icon)} ${t(opts.title || R.title)}</h1><p class="muted">${list.length} / ${S.data[name].length}</p></div>
          <div class="head-actions">${headerExtra?.() || ''}
            <button class="btn ghost" data-act="csv">${icon('download')} ${t('Export CSV')}</button>
            ${canWrite ? html`<button class="btn primary" data-act="new">${icon('plus')} ${t('New')}</button>` : showLock ? html`<span class="badge gray">${icon('lock')} ${t('Read only')}</span>` : ''}
          </div>
        </div>
        <div class="toolbar">
          <label class="search">${icon('search')}<input type="search" placeholder="${t('Search…')}" value="${state.q}" data-q aria-label="${t('Search…')}"></label>
          ${chips(R.filters, state.filter, 'filter')}
          ${viewToggle?.() || ''}
        </div>
        ${R.extraFilters || pickF.length || Object.entries(presets).some(([k, p]) => !p.hideEmpty || state.preset === k || S.data[name].some((r) => p.fn(r, x))) ? html`<div class="toolbar sub">
          ${R.extraFilters ? html`<label class="mini-select">${t(R.extraFilters.label || 'Kind')}<select data-extra><option value="">${t('All')}</option>
            ${R.extraFilters.values.map((v) => html`<option value="${v}" ${state.extra === v ? 'selected' : ''}>${t(v)}</option>`)}</select></label>` : ''}
          ${pickF.map((f) => html`<label class="mini-select">${t(f.label)}<select data-pick="${f.key}"><option value="">${t('All')}</option>
            ${pickOptions(f, x).map(([v, label, c]) => html`<option value="${v}" ${state.picks[f.key] === v ? 'selected' : ''}>${label} (${c})</option>`)}</select></label>`)}
          ${Object.keys(presets).length ? html`<div class="chips">${Object.entries(presets).map(([k, p]) => {
            const n = S.data[name].filter((r) => p.fn(r, x)).length;
            if (p.hideEmpty && !n && state.preset !== k) return '';
            return html`<button class="chip ${state.preset === k ? 'on' : ''} ${n && p.alert ? 'alert' : ''}" data-act="preset" data-id="${state.preset === k ? '' : k}">${t(p.label)} <i>${n}</i></button>`;
          })}</div>` : ''}</div>` : ''}
        ${beforeTable?.(list) || ''}
        <div data-body>${(viewToggle && viewToggle.custom?.(list)) || table(list, cols, { rowAttr: (r) => (flags.has(r.id) ? raw('class="row-warn"') : ''),
          actions: (canEdit || canRemove || rowActions || sup() || canDup()) ? (r) => html`${sup() ? actBtn('ropen', r.id, 'eye', 'Open') : ''}${rowActions?.(r) || ''}${canEdit && (!R.canEditRow || R.canEditRow(r)) ? actBtn('edit', r.id, 'pencil', 'Edit') : ''}${canDup() ? actBtn('rdup', r.id, 'copy', 'Duplicate') : ''}${canRemove ? actBtn('del', r.id, 'trash-2', 'Delete', 'danger') : ''}` : null,
        })}</div>`.toString();

      const input = $('[data-q]', root);
      input.addEventListener('input', () => {
        state.q = input.value; const pos = input.selectionStart;
        this.render(root); const i = $('[data-q]', root); i.focus(); i.setSelectionRange(pos, pos);
      });
      $('[data-extra]', root)?.addEventListener('change', (e) => { state.extra = e.target.value; this.render(root); });
      root.querySelectorAll('[data-pick]').forEach((s) => s.addEventListener('change', () => { state.picks[s.dataset.pick] = s.value; this.render(root); }));
    },
    wire(root, extraHandlers = {}) {
      wireActions(root, {
        new: () => openForm(null),
        edit: (id) => openForm(find(id)),
        del: (id) => remove(id),
        ropen: (id) => openRecord(id),
        rdup: (id) => duplicate(find(id)),
        filter: (v) => { state.filter = v; this.render(root); },
        preset: (v) => { state.preset = v; this.render(root); },
        csv: () => {
          const x = lookups(S.data);
          const cols = R.columns.map((c) => ({ label: t(c.label), csv: c.csv ? (r) => c.csv(r, x) : (r) => r[c.key] }));
          exportCsv(`${name}-${todayISO()}.csv`, R.title || name, rows(), cols);
        },
        ...extraHandlers,
      });
    },
    openForm,
    rows,
  };
}

// A page that is just the generic list.
export const simplePage = (name, opts) => (root) => { const v = recordsView(name, opts); v.wire(root); v.render(root); return () => v.render(root); };
