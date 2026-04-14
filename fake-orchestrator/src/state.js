const fs = require('fs');
const path = require('path');

function nowIso() {
  return new Date().toISOString();
}

function resolvePersistPath() {
  const p = process.env.FAKE_PERSIST_PATH;
  if (!p) return null;
  if (path.isAbsolute(p)) return p;
  return path.resolve(process.cwd(), p);
}

function defaultState() {
  return {
    pipeline_leads: [],
    pipeline_events: [],
    closed_deals_log: [],
    automation_errors: [],
    _meta: { createdAt: nowIso(), updatedAt: nowIso() },
  };
}

function loadState() {
  const persistPath = resolvePersistPath();
  if (!persistPath) return defaultState();
  try {
    if (!fs.existsSync(persistPath)) return defaultState();
    const raw = fs.readFileSync(persistPath, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaultState(), ...parsed, _meta: { ...(parsed._meta || {}), updatedAt: nowIso() } };
  } catch {
    return defaultState();
  }
}

function saveState(state) {
  const persistPath = resolvePersistPath();
  if (!persistPath) return;
  state._meta = { ...(state._meta || {}), updatedAt: nowIso() };
  fs.writeFileSync(persistPath, JSON.stringify(state, null, 2), 'utf8');
}

function makeId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

function normalizeEmail(email) {
  return email ? String(email).trim().toLowerCase() : null;
}

function extractEmailFromFromHeader(from) {
  const s = String(from || '');
  const bracket = s.match(/<([^>]+)>/);
  if (bracket) return bracket[1].trim().toLowerCase();
  const loose = s.match(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
  return loose ? loose[1].trim().toLowerCase() : null;
}

function hubspotContactFromBody(body) {
  const props = body?.properties || body?.propertyValues || body?.['0']?.properties || {};
  const vid = body?.objectId || body?.vid || body?.id || body?.['0']?.objectId || body?.contactId;
  const email = props.email || props.hs_email || body?.email || body?.['0']?.email;
  const first = props.firstname || props.first_name || '';
  const last = props.lastname || props.last_name || '';
  const company = props.company || props.hs_company_name || '';
  return {
    hubspot_contact_id: vid != null ? String(vid) : null,
    email: normalizeEmail(email),
    full_name: `${first} ${last}`.trim() || null,
    company: company || null,
  };
}

function insertEvent(state, row) {
  state.pipeline_events.push({
    id: state.pipeline_events.length + 1,
    created_at: nowIso(),
    source: row.source || 'n8n',
    event_type: row.event_type,
    hubspot_contact_id: row.hubspot_contact_id || null,
    hubspot_deal_id: row.hubspot_deal_id || null,
    payload: row.payload || {},
  });
}

function upsertLeadByContactId(state, lead) {
  const idx = state.pipeline_leads.findIndex((l) => l.hubspot_contact_id && l.hubspot_contact_id === lead.hubspot_contact_id);
  if (idx >= 0) {
    state.pipeline_leads[idx] = { ...state.pipeline_leads[idx], ...lead, updated_at: nowIso() };
    return state.pipeline_leads[idx];
  }
  const row = {
    id: makeId('lead'),
    created_at: nowIso(),
    updated_at: nowIso(),
    replied_at: null,
    last_email_sent_at: null,
    sequence_step: 0,
    sequence_status: 'active',
    metadata: {},
    ...lead,
  };
  state.pipeline_leads.push(row);
  return row;
}

module.exports = {
  loadState,
  saveState,
  defaultState,
  nowIso,
  makeId,
  normalizeEmail,
  extractEmailFromFromHeader,
  hubspotContactFromBody,
  insertEvent,
  upsertLeadByContactId,
};

