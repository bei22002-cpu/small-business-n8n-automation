# Small business automation: HubSpot + Gmail + Slack (n8n + Supabase + Node)

This repository is a **production-minded starter** for wiring a self-hosted **n8n** instance to:

- **HubSpot** (new leads + closed deals via webhooks)
- **Gmail** (3-step nurture sequence + weekly summary)
- **Slack** (sales alerts)
- **Google Sheets** (closed-won dashboard rows)
- **Supabase** (durable pipeline state + audit events + error log)

A small **Node.js orchestrator** sits in front of Supabase so n8n can stay declarative while you keep **validation, idempotency hooks, and HubSpot API calls** in code.

## What you get

- **n8n workflow exports** in `n8n-workflows/` (import each JSON into n8n).
- **Supabase schema** in `supabase/migrations/001_pipeline.sql`.
- **Node orchestrator** in `node-orchestrator/` (Express + `@supabase/supabase-js`).
- **React dashboard** in `dashboard/` (Vite) for quick operational totals.

## Architecture (high level)

```mermaid
flowchart LR
  HS[HubSpot webhooks] --> N8N[n8n workflows]
  GM[Gmail triggers / sends] --> N8N
  N8N --> ORCH[Node orchestrator]
  ORCH --> SB[(Supabase)]
  N8N --> SL[Slack]
  N8N --> GS[Google Sheets]
  DASH[React dashboard] --> ORCH
```

## Prerequisites

- **Supabase** project (Postgres)
- **Self-hosted n8n** (Docker is fine; see `docker-compose.n8n.yml`)
- OAuth credentials in n8n for **Gmail**, **Google Sheets**, and **Slack**
- A reachable URL for:
  - n8n **production webhooks** (HubSpot must be able to POST to it)
  - the **Node orchestrator** (n8n must be able to call it)

If you want a single step-by-step setup page, see `SETUP.md`.

## 1) Supabase setup

1. Create a Supabase project.
2. Run `supabase/migrations/001_pipeline.sql` in the Supabase SQL editor (or apply via the Supabase CLI if you use it).
3. Copy:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (**server-only**)

## 2) Orchestrator setup

1. Copy `node-orchestrator/.env.example` to `node-orchestrator/.env`.
2. Fill in Supabase variables and generate a long random `ORCHESTRATOR_WEBHOOK_SECRET`.
3. Optional (recommended for deal tagging): create a HubSpot **private app** token and set `HUBSPOT_PRIVATE_APP_TOKEN`.
4. Install and run:

```bash
cd node-orchestrator
npm install
npm run dev
```

5. Verify:

```bash
curl http://localhost:8787/healthz
```

## 3) n8n environment variables

Your imported workflows read configuration from **n8n env vars** using `$env.*`.

Minimum recommended:

- `ORCHESTRATOR_URL` (example: `http://host.docker.internal:8787` from Docker Desktop)
- `ORCHESTRATOR_WEBHOOK_SECRET` (must match the orchestrator)
- `SLACK_SALES_CHANNEL` (example: `#sales`)
- `CLOSED_DEALS_SHEET_ID` (Google spreadsheet document id)
- `CLOSED_DEALS_SHEET_TAB` (optional; defaults to `Closed Deals` in the template)
- `WEEKLY_REPORT_TO` (recipient email for Monday report)

`docker-compose.n8n.yml` includes a starter set you can edit.

## 4) Import workflows (order matters for operator sanity)

Import these JSON files from `n8n-workflows/`:

1. `wf-00-global-error-handler.json`
2. `wf-01-hubspot-lead-gmail-sequence.json`
3. `wf-02-gmail-reply-slack.json`
4. `wf-03-deal-closed-tag-sheet.json`
5. `wf-04-weekly-summary-email.json`

Then:

1. Open each workflow → **Credentials**: attach Gmail / Slack / Google Sheets where required.
2. Open each workflow → **Settings** → **Error workflow** → select **SB | 00 Global error handler**.
3. Activate workflows once credentials validate.

### HubSpot webhook wiring

- **New lead → sequence**: point HubSpot (workflow or automation) to the production URL of **SB | 01** webhook path `hubspot-new-contact`.
  - Send JSON that includes a resolvable email (or standard HubSpot webhook payloads; the orchestrator tries multiple shapes).
- **Deal closed**: POST to **SB | 03** webhook path `hubspot-deal-closed` with at least `hubspot_deal_id`.

### Google Sheet format (deal logging)

Create a tab (default name `Closed Deals`) with a header row containing exactly:

`closed_at`, `hubspot_deal_id`, `hubspot_contact_id`, `deal_name`, `amount`, `tag_applied`

If your sheet differs, update the **Google Sheets** node mapping in `wf-03` after import.

## 5) Dashboard setup (local)

### Option A (recommended): dashboard-server (no secrets in browser)

This repo includes `dashboard-server/`, which serves the React UI and proxies to the orchestrator **server-side**.

Run everything together with Docker:

1. Create a `.env` file at repo root (see env list below).
2. Then:

```bash
docker compose -f docker-compose.full.yml up -d --build
```

- Dashboard: `http://localhost:3000`
- n8n: `http://localhost:5678`
- Orchestrator: `http://localhost:8787`

If you set `DASHBOARD_PASSWORD`, the UI will prompt via the **Setup** panel (it stores the password in localStorage).

### Option B (dev only): direct browser → orchestrator (secret exposed)

1. Copy `dashboard/.env.example` to `dashboard/.env.local`.
2. Set:
   - `VITE_ORCHESTRATOR_URL`
   - `VITE_ORCHESTRATOR_SECRET` (same value as `ORCHESTRATOR_WEBHOOK_SECRET`)

```bash
cd dashboard
npm install
npm run dev
```

**Security note:** Vite embeds `VITE_*` secrets in the browser bundle. For real production, put the dashboard behind **auth** and prefer a **server-side proxy** that injects secrets, or issue a **dedicated read-only API token** implemented in the orchestrator.

## Root `.env` (for docker-compose.full.yml)

Create `small-business-n8n-automation/.env` with:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ORCHESTRATOR_WEBHOOK_SECRET`
- `DASHBOARD_PASSWORD` (optional)
- `HUBSPOT_PRIVATE_APP_TOKEN` (optional)
- `SLACK_SALES_CHANNEL`
- `CLOSED_DEALS_SHEET_ID`
- `CLOSED_DEALS_SHEET_TAB` (optional)
- `WEEKLY_REPORT_TO`

## Error handling model

There are two complementary layers:

1. **Per-node `onError: continueErrorOutput`** routes integration failures into an **HTTP logger** node that POSTs to `/webhooks/n8n/node-error` (stored in Supabase `automation_errors`).
2. **Workflow-level** capture via n8n **Error workflow** assignment to **SB | 00**.

If an **IF** node routes the “wrong way” after import (n8n UI differences), swap the true/false connections once—this is the most common import friction point.

## Operational notes

- **Wait nodes** offload executions in n8n; ensure your n8n deployment is configured for your expected volume (execution retention, scaling, and DB health).
- **Gmail reply matching** is intentionally conservative: the orchestrator only treats inbound mail as a “lead reply” if the sender email matches `pipeline_leads.email`.
- **HubSpot tagging** in the orchestrator maps `tag_name` to the `hs_lead_status` property by default. If your portal uses a different property, adjust `node-orchestrator/src/server.js` accordingly.

## Repository layout

- `n8n-workflows/` — exported workflows
- `node-orchestrator/` — webhook + reporting API
- `supabase/migrations/` — schema
- `dashboard/` — React UI
- `docker-compose.n8n.yml` — starter n8n compose file

## License

This template is provided as-is for internal use. Add your own license if you redistribute.
