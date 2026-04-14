-- Small business pipeline state for n8n + Node orchestrator
-- Run in Supabase SQL editor or via supabase db push

create extension if not exists "pgcrypto";

create table if not exists public.pipeline_leads (
  id uuid primary key default gen_random_uuid(),
  hubspot_contact_id text unique,
  hubspot_deal_id text,
  email text not null,
  full_name text,
  company text,
  sequence_step int not null default 0,
  sequence_status text not null default 'active'
    check (sequence_status in ('active', 'paused', 'completed', 'replied', 'unsubscribed')),
  last_email_sent_at timestamptz,
  replied_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_pipeline_leads_email on public.pipeline_leads (lower(email));
create index if not exists idx_pipeline_leads_sequence on public.pipeline_leads (sequence_status, sequence_step);

create table if not exists public.pipeline_events (
  id bigserial primary key,
  event_type text not null,
  source text not null default 'n8n',
  hubspot_contact_id text,
  hubspot_deal_id text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_pipeline_events_type_time on public.pipeline_events (event_type, created_at desc);

create table if not exists public.closed_deals_log (
  id uuid primary key default gen_random_uuid(),
  hubspot_deal_id text not null,
  hubspot_contact_id text,
  deal_name text,
  amount numeric(14,2),
  closed_at timestamptz not null default now(),
  google_sheet_row_id text,
  hubspot_tag_applied text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_closed_deals_time on public.closed_deals_log (closed_at desc);

create table if not exists public.automation_errors (
  id bigserial primary key,
  workflow_name text,
  node_name text,
  message text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_pipeline_leads_updated on public.pipeline_leads;
create trigger trg_pipeline_leads_updated
before update on public.pipeline_leads
for each row execute function public.set_updated_at();

alter table public.pipeline_leads enable row level security;
alter table public.pipeline_events enable row level security;
alter table public.closed_deals_log enable row level security;
alter table public.automation_errors enable row level security;

-- No broad anon policies: the Node orchestrator uses SUPABASE_SERVICE_ROLE_KEY (bypasses RLS).
-- The React dashboard calls the orchestrator HTTP API only.
