// v3.24 · correction pairs: an entry and the reversal that cancels it on the same date, made because the entry's document
// was edited, voided, cancelled or deleted, or because the entry was deleted (Delete) or changed (Edit). They add up to
// zero, so they are hidden by default in the General ledger and the Journal entries list, and in their print and Excel
// export, and shown again with "Show corrections". A reversal made with the Reverse button is the accountant's own
// decision and stays visible. Same rule as private.correction_ids() in the database.
export function correctionIds(journals) {
  const byId = new Map((journals || []).map((j) => [j.id, j]));
  const edited = new Set((journals || []).map((j) => j.edited_from).filter(Boolean));
  const out = new Set();
  for (const r of journals || []) {
    const o = r.reversal_of && byId.get(r.reversal_of);
    if (!o || o.entry_date !== r.entry_date) continue;
    if (o.source_type !== 'manual' || o.deleted_at || edited.has(o.id)) { out.add(r.id); out.add(o.id); }
  }
  return out;
}
