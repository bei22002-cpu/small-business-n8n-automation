// Copyright (c) 2026 John Beimfohr. All rights reserved.
'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { getSupabase } = require('./supabase');
const { requireWebhookSecret } = require('./security');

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

const webhookLimiter = rateLimit({
  windowMs: 60_000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

const dashboardLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function insertEvent(supabase, row) {
  const { error } = await supabase.from('pipeline_events').insert(row);
  if (error) throw error;
}

function hubspotContactFromBody(body) {
  const props =
    body?.properties ||
    body?.propertyValues ||
    body?.['0']?.properties ||
    {};
  const vid =
    body?.objectId ||
    body?.vid ||
    body?.id ||
    body?.['0']?.objectId ||
    body?.contactId;
  const email =
    props.email ||
    props.hs_email ||
    body?.email ||
    body?.['0']?.email;
  const first = props.firstname || props.first_name || '';
  const last = props.lastname || props.last_name || '';
  const company = props.company || props.hs_company_name || '';
  return {
    hubspot_contact_id: vid != null ? String(vid) : null,
    email: email ? String(email).trim().toLowerCase() : null,
    full_name: `${first} ${last}`.trim() || null,
    company: company || null,
  };
}

const hubspotDealSchema = z.object({
  hubspot_deal_id: z.string().min(1),
  hubspot_contact_id: z.string().optional().nullable(),
  deal_name: z.string().optional().nullable(),
  amount: z.union([z.number(), z.string()]).optional().nullable(),
  tag_applied: z.string().optional().nullable(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

const gmailReplySchema = z.object({
  hubspot_contact_id: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  thread_id: z.string().max(512).optional().nullable(),
  snippet: z.string().max(8000).optional().nullable(),
  from_address: z.string().max(512).optional().nullable(),
  subject: z.string().max(1024).optional().nullable(),
});

const gmailInboundSchema = z.object({
  from: z.string().max(2048),
  subject: z.string().max(1024).optional().nullable(),
  snippet: z.string().max(8000).optional().nullable(),
  thread_id: z.string().max(512).optional().nullable(),
});

function extractEmailFromFromHeader(from) {
  const s = String(from || '');
  const bracket = s.match(/<([^>]+)>/);
  if (bracket) return bracket[1].trim().toLowerCase();
  const loose = s.match(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
  return loose ? loose[1].trim().toLowerCase() : null;
}

const n8nErrorSchema = z.object({
  workflow: z.string().optional().nullable(),
  node: z.string().optional().nullable(),
  message: z.string().max(8000).optional().nullable(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const sequenceUpdateSchema = z.object({
  hubspot_contact_id: z.string().min(1),
  step: z.number().int().min(0).max(10),
  status: z.enum(['active', 'paused', 'completed', 'replied', 'unsubscribed']).optional(),
});

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, service: 'n8n-orchestrator' });
});

app.get(
  '/api/dashboard/stats',
  dashboardLimiter,
  requireWebhookSecret,
  asyncHandler(async (_req, res) => {
    const supabase = getSupabase();
    const since = new Date();
    since.setDate(since.getDate() - 7);

    const [leads, events, deals, errors] = await Promise.all([
      supabase.from('pipeline_leads').select('id', { count: 'exact', head: true }),
      supabase
        .from('pipeline_events')
        .select('id', { count: 'exact', head: true })
        .gte('created_at', since.toISOString()),
      supabase
        .from('closed_deals_log')
        .select('amount', { count: 'exact' })
        .gte('closed_at', since.toISOString()),
      supabase
        .from('automation_errors')
        .select('id', { count: 'exact', head: true })
        .gte('created_at', since.toISOString()),
    ]);

    if (leads.error) throw leads.error;
    if (events.error) throw events.error;
    if (deals.error) throw deals.error;
    if (errors.error) throw errors.error;

    const revenue = (deals.data || []).reduce((sum, row) => {
      const n = Number(row.amount);
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);

    const activeSequences = await supabase
      .from('pipeline_leads')
      .select('id', { count: 'exact', head: true })
      .eq('sequence_status', 'active');

    if (activeSequences.error) throw activeSequences.error;

    res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      totals: {
        leadsAllTime: leads.count ?? 0,
        eventsLast7Days: events.count ?? 0,
        dealsClosedLast7Days: deals.count ?? 0,
        revenueLast7Days: revenue,
        automationErrorsLast7Days: errors.count ?? 0,
        activeSequences: activeSequences.count ?? 0,
      },
    });
  }),
);

app.get(
  '/api/reports/weekly',
  dashboardLimiter,
  requireWebhookSecret,
  asyncHandler(async (_req, res) => {
    const supabase = getSupabase();
    const since = new Date();
    since.setDate(since.getDate() - 7);

    const [ev, deals, replies] = await Promise.all([
      supabase.from('pipeline_events').select('event_type').gte('created_at', since.toISOString()),
      supabase.from('closed_deals_log').select('deal_name, amount, closed_at').gte('closed_at', since.toISOString()),
      supabase.from('pipeline_leads').select('id').not('replied_at', 'is', null).gte('replied_at', since.toISOString()),
    ]);
    if (ev.error) throw ev.error;
    if (deals.error) throw deals.error;
    if (replies.error) throw replies.error;

    const byType = {};
    for (const row of ev.data || []) {
      byType[row.event_type] = (byType[row.event_type] || 0) + 1;
    }

    res.json({
      ok: true,
      windowDays: 7,
      eventCountsByType: byType,
      deals: deals.data || [],
      repliesCount: (replies.data || []).length,
    });
  }),
);

app.post(
  '/webhooks/hubspot/contact-created',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const supabase = getSupabase();
    const extracted = hubspotContactFromBody(req.body || {});
    await insertEvent(supabase, {
      event_type: 'hubspot_contact_webhook',
      source: 'hubspot',
      hubspot_contact_id: extracted.hubspot_contact_id,
      payload: req.body || {},
    });

    if (!extracted.email) {
      res.status(422).json({ ok: false, error: 'Could not resolve contact email from payload' });
      return;
    }

    const upsertRow = {
      hubspot_contact_id: extracted.hubspot_contact_id,
      email: extracted.email,
      full_name: extracted.full_name,
      company: extracted.company,
      sequence_step: 0,
      sequence_status: 'active',
      metadata: { last_webhook_at: new Date().toISOString() },
    };

    const { data, error } = await supabase
      .from('pipeline_leads')
      .upsert(upsertRow, { onConflict: 'hubspot_contact_id' })
      .select('id, hubspot_contact_id, email, sequence_status, sequence_step')
      .single();

    if (error) throw error;

    res.json({
      ok: true,
      lead: data,
      startSequence: data.sequence_status === 'active' && data.sequence_step === 0,
    });
  }),
);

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
    const supabase = getSupabase();
    const p = parsed.data;
    const amountNum =
      p.amount === null || p.amount === undefined ? null : Number(p.amount);

    const { data, error } = await supabase
      .from('closed_deals_log')
      .insert({
        hubspot_deal_id: p.hubspot_deal_id,
        hubspot_contact_id: p.hubspot_contact_id || null,
        deal_name: p.deal_name || null,
        amount: Number.isFinite(amountNum) ? amountNum : null,
        hubspot_tag_applied: p.tag_applied || null,
        raw_payload: p.raw || req.body || {},
      })
      .select('id')
      .single();

    if (error) throw error;

    await insertEvent(supabase, {
      event_type: 'deal_closed',
      source: 'n8n',
      hubspot_contact_id: p.hubspot_contact_id || null,
      hubspot_deal_id: p.hubspot_deal_id,
      payload: { closed_deal_log_id: data.id },
    });

    res.json({ ok: true, closedDealLogId: data.id });
  }),
);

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
    const supabase = getSupabase();
    const p = parsed.data;
    const email = extractEmailFromFromHeader(p.from);
    if (!email) {
      res.json({ ok: true, matchedLead: false, reason: 'unparseable_from' });
      return;
    }

    const { data: leads, error } = await supabase
      .from('pipeline_leads')
      .select('id, hubspot_contact_id, email, full_name, company, sequence_status')
      .eq('email', email)
      .limit(1);

    if (error) throw error;
    const lead = (leads || [])[0];
    if (!lead) {
      res.json({ ok: true, matchedLead: false, reason: 'unknown_sender' });
      return;
    }

    await insertEvent(supabase, {
      event_type: 'gmail_inbound_matched',
      source: 'gmail',
      hubspot_contact_id: lead.hubspot_contact_id,
      payload: {
        email,
        thread_id: p.thread_id,
        snippet: p.snippet,
        subject: p.subject,
      },
    });

    const { error: upErr } = await supabase
      .from('pipeline_leads')
      .update({
        sequence_status: 'replied',
        replied_at: new Date().toISOString(),
      })
      .eq('id', lead.id);

    if (upErr) throw upErr;

    const slackText =
      `*Lead reply*\n` +
      `• *Name:* ${lead.full_name || '—'}\n` +
      `• *Email:* ${lead.email}\n` +
      `• *Company:* ${lead.company || '—'}\n` +
      `• *HubSpot contact:* ${lead.hubspot_contact_id || '—'}\n` +
      `• *Subject:* ${p.subject || '—'}\n` +
      `• *Preview:* ${(p.snippet || '').slice(0, 500)}`;

    res.json({
      ok: true,
      matchedLead: true,
      lead,
      slack: { text: slackText },
    });
  }),
);

app.post(
  '/webhooks/gmail/lead-replied',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const parsed = gmailReplySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    const supabase = getSupabase();
    const p = parsed.data;

    await insertEvent(supabase, {
      event_type: 'gmail_lead_reply',
      source: 'n8n',
      hubspot_contact_id: p.hubspot_contact_id || null,
      payload: {
        email: p.email,
        thread_id: p.thread_id,
        snippet: p.snippet,
        from_address: p.from_address,
        subject: p.subject,
      },
    });

    let leadQuery = supabase.from('pipeline_leads').update({
      sequence_status: 'replied',
      replied_at: new Date().toISOString(),
    });

    if (p.hubspot_contact_id) {
      leadQuery = leadQuery.eq('hubspot_contact_id', p.hubspot_contact_id);
    } else if (p.email) {
      leadQuery = leadQuery.eq('email', p.email.trim().toLowerCase());
    } else {
      res.status(422).json({ ok: false, error: 'hubspot_contact_id or email required' });
      return;
    }

    const { data, error } = await leadQuery.select('id').limit(1);
    if (error) throw error;

    res.json({ ok: true, updatedLeadIds: (data || []).map((r) => r.id) });
  }),
);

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
    const supabase = getSupabase();
    const p = parsed.data;
    const { error } = await supabase.from('automation_errors').insert({
      workflow_name: p.workflow || null,
      node_name: p.node || null,
      message: p.message || 'Unknown error',
      details: p.details || {},
    });
    if (error) throw error;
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
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('pipeline_leads')
      .select('id, sequence_status, sequence_step, email, replied_at')
      .eq('hubspot_contact_id', hubspot_contact_id)
      .limit(1);
    if (error) throw error;
    const lead = (data || [])[0] || null;
    res.json({
      ok: true,
      lead,
      shouldContinueSequence: !!(lead && lead.sequence_status === 'active' && !lead.replied_at),
    });
  }),
);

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
    const supabase = getSupabase();
    const p = parsed.data;
    const patch = {
      sequence_step: p.step,
      last_email_sent_at: new Date().toISOString(),
    };
    if (p.status) patch.sequence_status = p.status;

    const { data, error } = await supabase
      .from('pipeline_leads')
      .update(patch)
      .eq('hubspot_contact_id', p.hubspot_contact_id)
      .select('id, sequence_step, sequence_status')
      .limit(1);

    if (error) throw error;
    res.json({ ok: true, leads: data || [] });
  }),
);

app.post(
  '/internal/hubspot/tag-contact',
  webhookLimiter,
  requireWebhookSecret,
  asyncHandler(async (req, res) => {
    const token = process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    const schema = z.object({
      hubspot_contact_id: z.string().min(1),
      tag_name: z.string().min(1).max(128),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.flatten() });
      return;
    }
    if (!token) {
      res.status(503).json({ ok: false, error: 'HUBSPOT_PRIVATE_APP_TOKEN not configured' });
      return;
    }

    const { hubspot_contact_id: id, tag_name: tag } = parsed.data;
    const url = `https://api.hubapi.com/crm/v3/objects/contacts/${encodeURIComponent(id)}`;
    const hs = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: {
          hs_lead_status: tag,
        },
      }),
    });

    const text = await hs.text();
    if (!hs.ok) {
      res.status(502).json({ ok: false, error: 'HubSpot API error', status: hs.status, body: text.slice(0, 2000) });
      return;
    }

    res.json({ ok: true, hubspotStatus: hs.status, note: 'Mapped to hs_lead_status; adjust property in server.js if you use a custom property.' });
  }),
);

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status && Number.isInteger(err.status) ? err.status : 500;
  const payload = {
    ok: false,
    error: status === 500 ? 'Internal Server Error' : err.message || 'Error',
  };
  if (process.env.NODE_ENV !== 'production' && err.stack) {
    payload.stack = err.stack;
  }
  if (process.env.NODE_ENV === 'production' && status === 500) {
    console.error('[orchestrator]', err);
  } else if (status === 500) {
    console.error(err);
  }
  res.status(status).json(payload);
});

app.listen(PORT, () => {
  console.log(`orchestrator listening on :${PORT}`);
});
