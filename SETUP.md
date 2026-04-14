# Setup guide (run + credentials)

This file is the “single page” guide for:

- what you need
- where to get it
- exactly what to put in environment variables
- exactly what to run

## What you are running

You have 3 services (plus Supabase):

- **n8n**: automation engine (HubSpot → Gmail/Slack/Sheets + weekly report)
- **node-orchestrator**: validates webhooks, holds state in Supabase, provides reporting endpoints
- **dashboard-server**: serves the React UI and proxies to orchestrator **without exposing secrets in the browser**
- **Supabase**: Postgres database for state/events/error logs

## Prerequisites to install (local)

- **Docker Desktop** (Windows)
- **Node.js 20+** (only required if you run services outside Docker)

## 1) Supabase (required)

### Create project
1. Create a project in Supabase.
2. Go to **SQL Editor** and run:
   - `supabase/migrations/001_pipeline.sql`

### Get keys/values
In Supabase project settings:

- **`SUPABASE_URL`**: your project URL (looks like `https://xxxx.supabase.co`)
- **`SUPABASE_SERVICE_ROLE_KEY`**: service role key (**server-only**, never put in a browser app)

## 2) Slack (required for reply notifications + deal closed ping)

You need an n8n Slack credential. In practice:

1. Create a Slack app in your Slack workspace.
2. Enable the permissions needed for posting messages (chat:write).
3. In n8n, create a **Slack credential** and connect the app.

You will also set an env var in n8n:

- **`SLACK_SALES_CHANNEL`**: channel name like `#sales`

## 3) Google (required for Gmail + Google Sheets)

### Gmail (send + trigger)
In n8n, create a **Gmail OAuth2** credential. Typical setup requires:

- Google Cloud project
- OAuth consent screen
- OAuth client (web application)

### Google Sheets
In n8n, create a **Google Sheets OAuth2** credential (usually the same Google OAuth app can cover both scopes).

### Closed-deals sheet
Create a Google Sheet with a tab (default `Closed Deals`) that has a header row with columns:

`closed_at`, `hubspot_deal_id`, `hubspot_contact_id`, `deal_name`, `amount`, `tag_applied`

Get these values:

- **`CLOSED_DEALS_SHEET_ID`**: the long document id in the Google Sheets URL
- **`CLOSED_DEALS_SHEET_TAB`**: optional, defaults to `Closed Deals`

## 4) HubSpot (required for “real” HubSpot events)

### Webhooks into n8n
HubSpot needs to POST into n8n webhook URLs.

You’ll typically configure two HubSpot automations/workflows:

- “New lead created” → POST to n8n workflow **SB | 01** webhook `hubspot-new-contact`
- “Deal closed won” → POST to n8n workflow **SB | 03** webhook `hubspot-deal-closed`

### (Optional) Tag contact on deal closed
If you want the orchestrator to tag the contact in HubSpot:

- Create a HubSpot **Private App** and generate a token
- Put it in orchestrator env:
  - **`HUBSPOT_PRIVATE_APP_TOKEN`**

## 5) Secrets you must set (root `.env`)

Create this file:

- `small-business-n8n-automation/.env`

Example:

```env
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY

# Shared secret used by:
# - n8n -> orchestrator
# - dashboard-server -> orchestrator
ORCHESTRATOR_WEBHOOK_SECRET=some_long_random_string

# Optional: protects dashboard-server endpoints
DASHBOARD_PASSWORD=some_password

# Optional: enables HubSpot PATCH tagging in orchestrator
HUBSPOT_PRIVATE_APP_TOKEN=

# n8n workflow runtime config
SLACK_SALES_CHANNEL=#sales
CLOSED_DEALS_SHEET_ID=YOUR_SHEET_ID
CLOSED_DEALS_SHEET_TAB=Closed Deals
WEEKLY_REPORT_TO=you@company.com
```

## 6) Run the full stack (Docker) — recommended

From PowerShell:

```powershell
cd \"C:\\Users\\jmbei\\Software Engineering\\small-business-n8n-automation\"
docker compose -f .\\docker-compose.full.yml up -d --build
```

Open:

- Dashboard: `http://localhost:3000`
- n8n: `http://localhost:5678`

## 7) Import and configure workflows in n8n

Import JSON files from `n8n-workflows/` in this order:

1. `wf-00-global-error-handler.json`
2. `wf-01-hubspot-lead-gmail-sequence.json`
3. `wf-02-gmail-reply-slack.json`
4. `wf-03-deal-closed-tag-sheet.json`
5. `wf-04-weekly-summary-email.json`

Then for **each** workflow:

1. Attach credentials (Gmail / Slack / Google Sheets).
2. Workflow **Settings → Error workflow** → select **SB | 00 Global error handler**.
3. Activate it.

## 8) Verify it’s working

### Dashboard
Go to `http://localhost:3000`.

- Click **Setup**.
- If you set `DASHBOARD_PASSWORD`, enter it.
- Click **Refresh**.

### Orchestrator health (optional)
```powershell
curl http://localhost:8787/healthz
```

### Trigger a lead (manual quick test)
After importing workflows, open `wf-01` Webhook node and copy its **Production URL**, then:

```powershell
$body = @{ properties = @{ email = \"lead@example.com\"; firstname = \"Ava\"; lastname = \"Lee\"; company = \"Acme\" } } | ConvertTo-Json -Depth 10
Invoke-RestMethod -Method Post -Uri \"YOUR_N8N_LEAD_WEBHOOK_URL\" -ContentType \"application/json\" -Body $body
```

## Notes / gotchas

- **Timezones**: the weekly report cron runs on **n8n server local time**.
- **Wait nodes**: the email sequence uses Wait nodes; ensure n8n execution data retention is configured reasonably.
- **Security**:
  - `SUPABASE_SERVICE_ROLE_KEY` must only exist in the orchestrator container (server-side).
  - Prefer `dashboard-server` so the browser never sees the orchestrator secret.

