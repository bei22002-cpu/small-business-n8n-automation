'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { requireWebhookSecret } = require('./security');
const {
  loadState,
  saveState,
  nowIso,
  extractEmailFromFromHeader,
  hubspotContactFromBody,
  insertEvent,
  upsertLeadByContactId,
  makeId,
  normalizeEmail,
} = require('./state');

const app = express();
const PORT = Number(process.env.PORT || 8787);

app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '512kb' }));

const dashboardOrigins = (process.env.DASHBOARD_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: dashboardOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Orchestrator-Secret'],
  }),
);

const webhookLimiter = rateLimit({ windowMs: 60_000, max: 500, standardHeaders: true, legacyHeaders: false });
const dashboardLimiter = rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false });

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// single in-memory state (optionally persisted)
let state = loadState();

function persist() {
  saveState(state);
}

function last7DaysIso() {
  const since = new Date();
  since.setDate(since.getDate() - 7);
  return since.toISOString();
}

function countSince(rows, isoField, sinceIso) {
  const since = Date.parse(sinceIso);
  return rows.filter((r) => Date.parse(r[isoField]) >= since).length;
}

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, service: 'fake-orchestrator', persisted: Boolean(process.env.FAKE_PERSIST_PATH) });
});

app.post(
  '/__admin/reset',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (_req, res) => {
    state = loadState(); // reload from disk if configured
    // hard reset
    state.pipeline_leads = [];
    state.pipeline_events = [];
    state.closed_deals_log = [];
    state.automation_errors = [];
    persist();
    res.json({ ok: true });
  }),
);

app.get(
  '/api/dashboard/stats',
  dashboardLimiter,
  requireWebhookSecret,
  asyncHandler(async (_req, res) => {
    const sinceIso = last7DaysIso();
    const deals7 = state.closed_deals_log.filter((d) => Date.parse(d.closed_at) >= Date.parse(sinceIso));
    const revenue = deals7.reduce((sum, d) => sum + (Number.isFinite(Number(d.amount)) ? Number(d.amount) : 0), 0);

    res.json({
      ok: true,
      generatedAt: nowIso(),
      totals: {
        leadsAllTime: state.pipeline_leads.length,
        eventsLast7Days: countSince(state.pipeline_events, 'created_at', sinceIso),
        dealsClosedLast7Days: deals7.length,
        revenueLast7Days: revenue,
        automationErrorsLast7Days: countSince(state.automation_errors, 'created_at', sinceIso),
        activeSequences: state.pipeline_leads.filter((l) => l.sequence_status === 'active').length,
      },
    });
  }),
);

app.get(
  '/api/reports/weekly',
  dashboardLimiter,
  requireWebhookSecret,
  asyncHandler(async (_req, res) => {
    const sinceIso = last7DaysIso();
    const ev = state.pipeline_events.filter((e) => Date.parse(e.created_at) >= Date.parse(sinceIso));
    const deals = state.closed_deals_log.filter((d) => Date.parse(d.closed_at) >= Date.parse(sinceIso));
    const replies = state.pipeline_leads.filter((l) => l.replied_at && Date.parse(l.replied_at) >= Date.parse(sinceIso));

    const byType = {};
    for (const row of ev) byType[row.event_type] = (byType[row.event_type] || 0) + 1;

    res.json({
      ok: true,
      windowDays: 7,
      eventCountsByType: byType,
      deals,
      repliesCount: replies.length,
    });
  }),
);

app.post(
  '/webhooks/hubspot/contact-created',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const extracted = hubspotContactFromBody(req.body || {});
    insertEvent(state, {
      event_type: 'hubspot_contact_webhook',
      source: 'hubspot',
      hubspot_contact_id: extracted.hubspot_contact_id,
      payload: req.body || {},
    });

    if (!extracted.email) {
      persist();
      res.status(422).json({ ok: false, error: 'Could not resolve contact email from payload' });
      return;
    }

    const lead = upsertLeadByContactId(state, {
      hubspot_contact_id: extracted.hubspot_contact_id || makeId('hs'),
      email: extracted.email,
      full_name: extracted.full_name,
      company: extracted.company,
      sequence_step: 0,
      sequence_status: 'active',
      metadata: { last_webhook_at: nowIso() },
    });

    persist();
    res.json({
      ok: true,
      lead: {
        id: lead.id,
        hubspot_contact_id: lead.hubspot_contact_id,
        email: lead.email,
        sequence_status: lead.sequence_status,
        sequence_step: lead.sequence_step,
      },
      startSequence: lead.sequence_status === 'active' && lead.sequence_step === 0,
    });
  }),
);

const hubspotDealSchema = z.object({
  hubspot_deal_id: z.string().min(1),
  hubspot_contact_id: z.string().optional().nullable(),
  deal_name: z.string().optional().nullable(),
  amount: z.union([z.number(), z.string()]).optional().nullable(),
  tag_applied: z.string().optional().nullable(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

app.post(
  '/webhooks/hubspot/deal-closed',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const parsed = hubspotDealSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const p = parsed.data;
    const amountNum = p.amount === null || p.amount === undefined ? null : Number(p.amount);

    const row = {
      id: makeId('deal'),
      hubspot_deal_id: p.hubspot_deal_id,
      hubspot_contact_id: p.hubspot_contact_id || null,
      deal_name: p.deal_name || null,
      amount: Number.isFinite(amountNum) ? amountNum : null,
      closed_at: nowIso(),
      google_sheet_row_id: null,
      hubspot_tag_applied: p.tag_applied || null,
      raw_payload: p.raw || req.body || {},
      created_at: nowIso(),
    };
    state.closed_deals_log.push(row);

    insertEvent(state, {
      event_type: 'deal_closed',
      source: 'n8n',
      hubspot_contact_id: p.hubspot_contact_id || null,
      hubspot_deal_id: p.hubspot_deal_id,
      payload: { closed_deal_log_id: row.id },
    });

    persist();
    res.json({ ok: true, closedDealLogId: row.id });
  }),
);

const gmailInboundSchema = z.object({
  from: z.string().max(2048),
  subject: z.string().max(1024).optional().nullable(),
  snippet: z.string().max(8000).optional().nullable(),
  thread_id: z.string().max(512).optional().nullable(),
});

app.post(
  '/webhooks/gmail/inbound',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const parsed = gmailInboundSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const p = parsed.data;
    const email = extractEmailFromFromHeader(p.from);
    if (!email) {
      res.json({ ok: true, matchedLead: false, reason: 'unparseable_from' });
      return;
    }

    const lead = state.pipeline_leads.find((l) => l.email === email);
    if (!lead) {
      res.json({ ok: true, matchedLead: false, reason: 'unknown_sender' });
      return;
    }

    insertEvent(state, {
      event_type: 'gmail_inbound_matched',
      source: 'gmail',
      hubspot_contact_id: lead.hubspot_contact_id,
      payload: { email, thread_id: p.thread_id, snippet: p.snippet, subject: p.subject },
    });

    lead.sequence_status = 'replied';
    lead.replied_at = nowIso();
    lead.updated_at = nowIso();
    persist();

    const slackText =
      `*Lead reply*\n` +
      `• *Name:* ${lead.full_name || '—'}\n` +
      `• *Email:* ${lead.email}\n` +
      `• *Company:* ${lead.company || '—'}\n` +
      `• *HubSpot contact:* ${lead.hubspot_contact_id || '—'}\n` +
      `• *Subject:* ${p.subject || '—'}\n` +
      `• *Preview:* ${(p.snippet || '').slice(0, 500)}`;

    res.json({ ok: true, matchedLead: true, lead, slack: { text: slackText } });
  }),
);

const n8nErrorSchema = z.object({
  workflow: z.string().optional().nullable(),
  node: z.string().optional().nullable(),
  message: z.string().max(8000).optional().nullable(),
  details: z.record(z.string(), z.unknown()).optional(),
});

app.post(
  '/webhooks/n8n/node-error',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const parsed = n8nErrorSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const p = parsed.data;
    state.automation_errors.push({
      id: state.automation_errors.length + 1,
      created_at: nowIso(),
      workflow_name: p.workflow || null,
      node_name: p.node || null,
      message: p.message || 'Unknown error',
      details: p.details || {},
    });
    persist();
    res.json({ ok: true });
  }),
);

app.get(
  '/internal/sequence/status',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const hubspot_contact_id = String(req.query.hubspot_contact_id || '').trim();
    if (!hubspot_contact_id) {
      res.status(400).json({ ok: false, error: 'hubspot_contact_id query required' });
      return;
    }
    const lead = state.pipeline_leads.find((l) => l.hubspot_contact_id === hubspot_contact_id) || null;
    res.json({
      ok: true,
      lead,
      shouldContinueSequence: !!(lead && lead.sequence_status === 'active' && !lead.replied_at),
    });
  }),
);

const sequenceUpdateSchema = z.object({
  hubspot_contact_id: z.string().min(1),
  step: z.number().int().min(0).max(10),
  status: z.enum(['active', 'paused', 'completed', 'replied', 'unsubscribed']).optional(),
});

app.post(
  '/internal/sequence/step',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const parsed = sequenceUpdateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const p = parsed.data;
    const lead = state.pipeline_leads.find((l) => l.hubspot_contact_id === p.hubspot_contact_id);
    if (!lead) {
      res.json({ ok: true, leads: [] });
      return;
    }
    lead.sequence_step = p.step;
    lead.last_email_sent_at = nowIso();
    if (p.status) lead.sequence_status = p.status;
    lead.updated_at = nowIso();
    persist();
    res.json({ ok: true, leads: [{ id: lead.id, sequence_step: lead.sequence_step, sequence_status: lead.sequence_status }] });
  }),
);

app.post(
  '/internal/hubspot/tag-contact',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    // Fake implementation: just return OK and record an event
    const schema = z.object({
      hubspot_contact_id: z.string().min(1),
      tag_name: z.string().min(1).max(128),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const { hubspot_contact_id, tag_name } = parsed.data;

    insertEvent(state, {
      event_type: 'hubspot_tag_contact_fake',
      source: 'fake',
      hubspot_contact_id,
      payload: { tag_name },
    });

    // optionally also patch local lead
    const lead = state.pipeline_leads.find((l) => l.hubspot_contact_id === hubspot_contact_id);
    if (lead) {
      lead.metadata = { ...(lead.metadata || {}), last_tag_applied: tag_name, last_tag_at: nowIso() };
      lead.updated_at = nowIso();
    }

    persist();
    res.json({ ok: true, note: 'Fake tag applied (no HubSpot call made)' });
  }),
);

// helper endpoint: create a lead without HubSpot
app.post(
  '/__admin/seed-lead',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const schema = z.object({
      hubspot_contact_id: z.string().optional(),
      email: z.string().email(),
      full_name: z.string().optional().nullable(),
      company: z.string().optional().nullable(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const p = parsed.data;
    const lead = upsertLeadByContactId(state, {
      hubspot_contact_id: p.hubspot_contact_id || makeId('hs'),
      email: normalizeEmail(p.email),
      full_name: p.full_name || null,
      company: p.company || null,
      sequence_step: 0,
      sequence_status: 'active',
      metadata: { seeded_at: nowIso() },
    });
    persist();
    res.json({ ok: true, lead });
  }),
);

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status && Number.isInteger(err.status) ? err.status : 500;
  const payload = { ok: false, error: status === 500 ? 'Internal Server Error' : err.message || 'Error' };
  if (process.env.NODE_ENV !== 'production' && err.stack) payload.stack = err.stack;
  console.error('[fake-orchestrator]', err);
  res.status(status).json(payload);
});

app.listen(PORT, () => {
  console.log(`fake orchestrator listening on :${PORT}`);
});

