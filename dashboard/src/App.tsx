// Copyright (c) 2026 John Beimfohr. All rights reserved.
import { useCallback, useEffect, useMemo, useState } from 'react';

type StatsResponse = {
  ok: true;
  generatedAt: string;
  totals: {
    leadsAllTime: number;
    eventsLast7Days: number;
    dealsClosedLast7Days: number;
    revenueLast7Days: number;
    automationErrorsLast7Days: number;
    activeSequences: number;
  };
};

function money(n: number) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(
      n,
    );
  } catch {
    return String(n);
  }
}

const LS_KEY = 'sb_automation_starter_v2';

type StarterConfig = {
  // If you're using dashboard-server, baseUrl can be left empty and we'll call same-origin.
  baseUrl?: string;
  // Simple login password for dashboard-server (optional).
  dashboardPassword?: string;
};

function normalizeBaseUrl(raw: string) {
  const s = raw.trim();
  if (!s) return '';
  if (s === '.') return '';
  // allow "localhost:8787"
  if (!/^https?:\/\//i.test(s)) return `http://${s}`;
  return s.replace(/\/+$/, '');
}

function loadConfigFromLocalStorage(): StarterConfig | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StarterConfig>;
    const baseUrl = typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '';
    const dashboardPassword = typeof parsed.dashboardPassword === 'string' ? parsed.dashboardPassword : '';
    return { baseUrl, dashboardPassword };
  } catch {
    return null;
  }
}

function saveConfigToLocalStorage(cfg: StarterConfig) {
  localStorage.setItem(LS_KEY, JSON.stringify(cfg));
}

export function App() {
  const envBaseUrl = useMemo(() => (import.meta.env.VITE_ORCHESTRATOR_URL as string | undefined) || '', []);

  const [starter, setStarter] = useState<StarterConfig>(() => {
    const ls = typeof window !== 'undefined' ? loadConfigFromLocalStorage() : null;
    return {
      baseUrl: normalizeBaseUrl(ls?.baseUrl || envBaseUrl || ''),
      dashboardPassword: (ls?.dashboardPassword || '').trim(),
    };
  });

  const baseUrl = starter.baseUrl || '';
  const dashboardPassword = starter.dashboardPassword || '';

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<StatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = baseUrl
        ? new URL('/api/dashboard/stats', baseUrl).toString()
        : '/api/dashboard/stats';

      const res = await fetch(url, {
        headers: {
          ...(dashboardPassword ? { 'X-Dashboard-Password': dashboardPassword } : {}),
        },
      });
      const json = (await res.json()) as Partial<StatsResponse> & { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setData(json as StatsResponse);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, [baseUrl, dashboardPassword]);

  useEffect(() => {
    void load();
  }, [load]);

  const health = useMemo(() => {
    if (!data) return { label: 'No data', tone: 'warn' as const };
    if (data.totals.automationErrorsLast7Days > 0) return { label: 'Attention: automation errors', tone: 'warn' as const };
    return { label: 'Healthy', tone: 'ok' as const };
  }, [data]);

  const [showStarter, setShowStarter] = useState(() => true);
  const [starterBaseUrlInput, setStarterBaseUrlInput] = useState(baseUrl);
  const [starterPasswordInput, setStarterPasswordInput] = useState(dashboardPassword);
  const [exampleRunning, setExampleRunning] = useState(false);
  const [exampleNote, setExampleNote] = useState<string | null>(null);

  const saveStarter = useCallback(() => {
    const next = {
      baseUrl: normalizeBaseUrl(starterBaseUrlInput),
      dashboardPassword: starterPasswordInput.trim(),
    };
    setStarter(next);
    saveConfigToLocalStorage(next);
    setExampleNote(null);
    setShowStarter(false);
  }, [starterBaseUrlInput, starterPasswordInput]);

  const runWorkingExample = useCallback(async () => {
    setExampleRunning(true);
    setExampleNote(null);
    try {
      const url = baseUrl ? new URL('/api/example/working', baseUrl).toString() : '/api/example/working';
      const res = await fetch(url, {
        method: 'POST',
        headers: { ...(dashboardPassword ? { 'X-Dashboard-Password': dashboardPassword } : {}) },
      });
      if (!res.ok) throw new Error(`Working example failed: HTTP ${res.status}`);
      setExampleNote('Working example ran. Refreshing stats…');
      await load();
    } catch (e) {
      setExampleNote(e instanceof Error ? e.message : 'Working example failed.');
    } finally {
      setExampleRunning(false);
    }
  }, [baseUrl, dashboardPassword, load]);

  return (
    <div className="page">
      <div className="top">
        <div>
          <h1 className="title">Pipeline operations</h1>
          <p className="subtitle">
            Live totals from the Node orchestrator + Supabase. This UI is intentionally small: it is meant for an ops
            TV or a founder’s morning check-in.
          </p>
        </div>
        <div className="row">
          <span className={`pill`}>
            <span className={`dot ${health.tone === 'ok' ? 'ok' : health.tone === 'bad' ? 'bad' : ''}`} />
            {health.label}
          </span>
          <button className="btn" onClick={() => setShowStarter((v) => !v)}>
            {showStarter ? 'Hide setup' : 'Setup'}
          </button>
          <button className="btn" onClick={() => void runWorkingExample()} disabled={exampleRunning}>
            {exampleRunning ? 'Running…' : 'Working example'}
          </button>
          <button className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {showStarter ? (
        <div className="card wide" style={{ marginBottom: 12 }}>
          <div className="k">Starter setup (saved in this browser)</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10, marginTop: 12 }}>
            <label>
              <div className="k" style={{ marginBottom: 6 }}>
                Base URL (optional)
              </div>
              <input
                className="input"
                value={starterBaseUrlInput}
                onChange={(e) => setStarterBaseUrlInput(e.target.value)}
                placeholder="Leave blank when using dashboard-server"
              />
            </label>
            <label>
              <div className="k" style={{ marginBottom: 6 }}>
                Dashboard password (optional)
              </div>
              <input
                className="input"
                value={starterPasswordInput}
                onChange={(e) => setStarterPasswordInput(e.target.value)}
                placeholder="Set DASHBOARD_PASSWORD on dashboard-server"
                type="password"
              />
            </label>
            <div className="row">
              <button className="btn" onClick={saveStarter}>
                Save
              </button>
              <button
                className="btn"
                onClick={() => {
                  localStorage.removeItem(LS_KEY);
                  setStarterPasswordInput('');
                  setStarter((s) => ({ ...s, dashboardPassword: '' }));
                  setData(null);
                  setError(null);
                }}
              >
                Clear
              </button>
              <span className="mono">Auth header: <b>X-Dashboard-Password</b> (optional)</span>
            </div>
            {exampleNote ? <div className="mono" style={{ marginTop: 8 }}>{exampleNote}</div> : null}
          </div>
        </div>
      ) : null}

      <div className="grid">
        <div className="card">
          <div className="k">Active sequences</div>
          <div className="v">{data?.totals.activeSequences ?? '—'}</div>
        </div>
        <div className="card">
          <div className="k">Leads (all time)</div>
          <div className="v">{data?.totals.leadsAllTime ?? '—'}</div>
        </div>
        <div className="card">
          <div className="k">Events (7 days)</div>
          <div className="v">{data?.totals.eventsLast7Days ?? '—'}</div>
        </div>
        <div className="card">
          <div className="k">Deals closed (7 days)</div>
          <div className="v">{data?.totals.dealsClosedLast7Days ?? '—'}</div>
        </div>
        <div className="card">
          <div className="k">Revenue (7 days)</div>
          <div className="v">{data ? money(data.totals.revenueLast7Days) : '—'}</div>
        </div>
        <div className="card">
          <div className="k">Automation errors (7 days)</div>
          <div className="v">{data?.totals.automationErrorsLast7Days ?? '—'}</div>
        </div>
        <div className="card wide">
          <div className="k">Last generated</div>
          <div className="mono" style={{ marginTop: 10 }}>
            {data?.generatedAt ? new Date(data.generatedAt).toString() : '—'}
          </div>
          <div className="mono" style={{ marginTop: 10 }}>
            Orchestrator: <span style={{ color: 'rgba(255,255,255,0.85)' }}>{baseUrl || '(unset)'}</span>
          </div>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
    </div>
  );
}
