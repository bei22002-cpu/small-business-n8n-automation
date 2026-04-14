# n8n workflow exports

Files:

- `wf-00-global-error-handler.json` — assign as the **Error workflow** in each SB workflow’s settings.
- `wf-01-hubspot-lead-gmail-sequence.json` — HubSpot webhook → orchestrator → Gmail sequence (3 emails; waits 3d + 2d; checks sequence status between sends).
- `wf-02-gmail-reply-slack.json` — Gmail polling trigger → orchestrator match → Slack.
- `wf-03-deal-closed-tag-sheet.json` — HubSpot webhook → orchestrator → HubSpot tag (via orchestrator) → Google Sheets → Slack.
- `wf-04-weekly-summary-email.json` — Monday 08:00 cron → weekly report → Gmail.

Import tips:

- After import, re-attach **credentials** (Gmail/Slack/Sheets).
- Re-check **IF** node output wiring if a branch looks inverted.
- Confirm **Wait** nodes show **After time interval** in the UI (some n8n versions display imported parameters differently).
