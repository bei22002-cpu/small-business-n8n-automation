'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');

const app = express();
const PORT = Number(process.env.PORT || 3000);

const ORCH = (process.env.ORCHESTRATOR_URL || '').replace(/\/+$/, '');
const ORCH_SECRET = process.env.ORCHESTRATOR_WEBHOOK_SECRET || '';
const DASHBOARD_PASSWORD = (process.env.DASHBOARD_PASSWORD || '').trim();

if (!ORCH) {
  throw new Error('Missing ORCHESTRATOR_URL');
}
if (!ORCH_SECRET) {
  throw new Error('Missing ORCHESTRATOR_WEBHOOK_SECRET');
}

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false })); // keep simple; add CSP when you have a fixed origin
app.use(express.json({ limit: '256kb' }));

function requireDashboardPassword(req, res, next) {
  if (!DASHBOARD_PASSWORD) return next();
  const provided = String(req.get('x-dashboard-password') || '');
  if (provided !== DASHBOARD_PASSWORD) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }
  next();
}

async function proxyJson(req, res, method, upstreamPath) {
  const url = `${ORCH}${upstreamPath}`;
  const upstream = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ORCH_SECRET}`,
      'X-Orchestrator-Secret': ORCH_SECRET,
    },
    body: method === 'GET' ? undefined : JSON.stringify(req.body ?? {}),
  });
  const text = await upstream.text();
  res.status(upstream.status);
  // best-effort: forward JSON, else raw text
  try {
    res.json(JSON.parse(text));
  } catch {
    res.type('text/plain').send(text);
  }
}

// Dashboard API (browser calls these; secrets stay server-side)
app.get('/api/dashboard/stats', requireDashboardPassword, async (req, res) => {
  await proxyJson(req, res, 'GET', '/api/dashboard/stats');
});

app.get('/api/reports/weekly', requireDashboardPassword, async (req, res) => {
  await proxyJson(req, res, 'GET', '/api/reports/weekly');
});

app.post('/api/example/working', requireDashboardPassword, async (req, res) => {
  // Only meaningful for the fake orchestrator; safe if 404s.
  // We try reset + seed-lead + a deal close + inbound mail, then return stats.
  try {
    await fetch(`${ORCH}/__admin/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ORCH_SECRET}`, 'X-Orchestrator-Secret': ORCH_SECRET },
    });
  } catch {
    // ignore
  }

  try {
    await fetch(`${ORCH}/__admin/seed-lead`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ORCH_SECRET}` },
      body: JSON.stringify({ hubspot_contact_id: '123', email: 'lead@example.com', full_name: 'Ava Lee', company: 'Acme Co' }),
    });
    await fetch(`${ORCH}/webhooks/hubspot/deal-closed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ORCH_SECRET}` },
      body: JSON.stringify({
        hubspot_deal_id: 'D-1000',
        hubspot_contact_id: '123',
        deal_name: 'Acme Co — Starter Package',
        amount: 2500,
        tag_applied: 'customer',
        raw: { source: 'working-example' },
      }),
    });
    await fetch(`${ORCH}/webhooks/gmail/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ORCH_SECRET}` },
      body: JSON.stringify({
        from: 'Ava Lee <lead@example.com>',
        subject: 'Re: Quick hello',
        snippet: 'This looks great — what are next steps?',
        thread_id: 't_demo_1',
      }),
    });
  } catch (e) {
    // If it fails, still return something helpful
    res.status(200).json({ ok: true, note: 'Working example attempted; some endpoints may not exist on real orchestrator.' });
    return;
  }

  await proxyJson(req, res, 'GET', '/api/dashboard/stats');
});

// Serve built dashboard assets
const dist = path.resolve(__dirname, '..', '..', 'dashboard', 'dist');
app.use(express.static(dist));
app.get('*', (_req, res) => {
  res.sendFile(path.join(dist, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`dashboard-server listening on :${PORT}`);
});

