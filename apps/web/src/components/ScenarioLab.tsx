import { useEffect, useState } from 'react';
import { apiFetch, formatIst } from '../api';

export interface ScenarioSpec {
  id: number;
  title: string;
  tier: 'Required' | 'Key additional' | 'Full suite';
  invariant: string;
  fault: string;
  gate: string;
  command: string;
  evidencePath: string;
}

export const SCENARIOS: ScenarioSpec[] = [
  {
    id: 1,
    title: 'Payment timeout and duplicate callback',
    tier: 'Required',
    invariant: 'Money (Invariant 1)',
    fault: 'Gateway debits once, times out, then sends the same success callback twice with the second arriving one hour later on the controlled clock.',
    gate: 'Exactly one simulated gateway capture, one ledger CAPTURE row and one ApplicationEligible transition.',
    command: 'pnpm scenario 1',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 2,
    title: 'Repeatable capacity-safe allocation',
    tier: 'Required',
    invariant: 'Capacity and repeatability (Invariants 2 and 3)',
    fault: 'Runs allocation twice on the exact same frozen snapshot with competing ground-floor and scribe accommodation requests.',
    gate: 'Identical ordered assignment digest across runs, zero oversubscribed seats and reserved accessibility pools protected.',
    command: 'pnpm scenario 2',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 3,
    title: 'Centre cancellation with targeted reissue',
    tier: 'Full suite',
    invariant: 'Validity and notifications (Invariants 8 and 9)',
    fault: 'Cancels one centre after seats and cards are already issued.',
    gate: 'Unaffected candidates retain their exact seats; displaced candidates receive new seats/cards and old QR references return invalid.',
    command: 'pnpm scenario 3',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 4,
    title: 'Card worker killed during bulk generation',
    tier: 'Required',
    invariant: 'Single current card (Invariant 8)',
    fault: 'Kills the real cards-worker OS process mid-batch while jobs remain queued in flight, then restarts it.',
    gate: 'Full eligible candidate set finishes with exactly one current issued PDF card per candidate and zero duplicates.',
    command: 'pnpm scenario 4',
    evidencePath: 'docs/evidence/scenario-4-transcript.md',
  },
  {
    id: 5,
    title: 'Updated photo jumps ahead of bulk run',
    tier: 'Full suite',
    invariant: 'Card freshness (Invariant 8)',
    fault: 'Candidate uploads a new photograph version while bulk card generation is active.',
    gate: 'Urgent reissue queue generates only that candidate card with the new photo version; stale in-flight card cannot overwrite it.',
    command: 'pnpm scenario 5',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 6,
    title: 'Download while issuance is still running',
    tier: 'Full suite',
    invariant: 'Availability and safety',
    fault: 'Requests card status and download during background generation.',
    gate: 'Returns honest PREPARING status and disables download until the finished PDF is verified in object storage.',
    command: 'pnpm scenario 6',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 7,
    title: 'Interrupted scan upload and duplicate batch',
    tier: 'Required',
    invariant: 'Sheet integrity (Invariant 4)',
    fault: 'Interrupts a multi-part scan upload halfway, resumes from confirmed parts, then replays the same batch from another hub.',
    gate: 'Accepted bytes resumed accurately, one logical accepted sheet per candidate and one scoring effect for that sheet and key version.',
    command: 'pnpm scenario 7',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 8,
    title: 'Unreadable sheet routed to human review',
    tier: 'Full suite',
    invariant: 'Sheet integrity (Invariant 4)',
    fault: 'Submits an unreadable sheet alongside readable sheets in a batch.',
    gate: 'Unreadable sheet enters review queue without stalling readable sheets; original image remains immutable.',
    command: 'pnpm scenario 8',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 9,
    title: 'Idempotent objection refund',
    tier: 'Full suite',
    invariant: 'Money (Invariant 1)',
    fault: 'Files paid ₹100 objection, adjudicates it upheld and retries refund dispatch.',
    gate: 'Exactly one simulated refund reference recorded; total refunded never exceeds captured objection fee.',
    command: 'pnpm scenario 9',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 10,
    title: 'Revised answer key, rescoring and normalisation',
    tier: 'Required',
    invariant: 'Score provenance and revisions (Invariants 5 and 7)',
    fault: 'Changes 3 answers and drops 1 question on a shift key after initial scoring.',
    gate: 'Independently verifies recomputed raw scores, new cross-shift statistics, updated ranking and candidate mark-change explanation.',
    command: 'pnpm scenario 10',
    evidencePath: 'docs/evidence/candidate-score-comparison.md',
  },
  {
    id: 11,
    title: 'Scoring worker crash during rescoring',
    tier: 'Key additional',
    invariant: 'Score provenance (Invariant 5)',
    fault: 'Kills the real scoring-worker OS process midway through rescoring a 24-sheet batch, then restarts it.',
    gate: 'All sheets finish scoring with the new key version and zero duplicate scoring outcomes.',
    command: 'pnpm scenario 11',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 12,
    title: 'Serve released results with scoring stopped',
    tier: 'Key additional',
    invariant: 'Availability and isolation (Invariant 6)',
    fault: 'Stops scans-scoring and scoring-worker completely after publication.',
    gate: 'results-reader continues serving released candidate results cleanly with zero errors.',
    command: 'pnpm scenario 12',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 13,
    title: 'SMS rate limit, silent loss and fallback',
    tier: 'Full suite',
    invariant: 'Notifications (Invariant 9)',
    fault: 'Simulates 100/sec SMS cap and silent drops with late delivery receipts.',
    gate: 'Missing candidates are identified and reached via WhatsApp fallback with no duplicate delivery on the same channel.',
    command: 'pnpm scenario 13',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 14,
    title: 'Corrected published revision and department outage',
    tier: 'Full suite',
    invariant: 'Visible corrections (Invariant 7)',
    fault: 'Takes receiving department webhook offline during publication of a corrected revision.',
    gate: 'Department recovers missed signed updates cleanly via cursor endpoint and deduplicates replays.',
    command: 'pnpm scenario 14',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 15,
    title: 'Late and out-of-order attendance',
    tier: 'Full suite',
    invariant: 'Sheet integrity (Invariant 4)',
    fault: 'Delivers offline attendance update marking a candidate absent after sheet upload.',
    gate: 'Flags the sheet and withholds scoring pending review; stale attendance updates cannot overwrite newer evidence.',
    command: 'pnpm scenario 15',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 16,
    title: 'Corrupt scan isolation',
    tier: 'Full suite',
    invariant: 'Sheet integrity (Invariant 4)',
    fault: 'Injects a corrupt scan payload into an intake batch.',
    gate: 'Corrupt file is quarantined without blocking downstream scoring for valid sheets.',
    command: 'pnpm scenario 16',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 17,
    title: 'Old and new event schema versions',
    tier: 'Full suite',
    invariant: 'Schema evolution',
    fault: 'Publishes both v1 and v2 ApplicationEligible envelopes side by side.',
    gate: 'Consumers accept both versions cleanly without crashing or dropping updates.',
    command: 'pnpm scenario 17',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 18,
    title: 'Rebuild deleted merit projection from history',
    tier: 'Full suite',
    invariant: 'Rebuildable read models',
    fault: 'Deletes results projection records and triggers replay from durable publication history.',
    gate: 'Rebuilt merit list and digest match the originally published snapshot exactly.',
    command: 'pnpm scenario 18',
    evidencePath: 'docs/solution.md',
  },
  {
    id: 19,
    title: 'Controlled-clock pre-release gate',
    tier: 'Key additional',
    invariant: 'Release gate (Invariant 6)',
    fault: 'Stages a complete revision for a future release time and checks candidate, department and cache reads before and at release.',
    gate: 'No draft marks leak before the scheduled minute; reaching the deadline with missing keys or sheets holds publication.',
    command: 'pnpm scenario 19',
    evidencePath: 'docs/evidence/scenario-19-prerelease.md',
  },
];

interface ScenarioLabProps {
  selectedId: number;
  onSelectScenario: (id: number) => void;
}

export function ScenarioLab({ selectedId, onSelectScenario }: ScenarioLabProps) {
  const [copiedCmd, setCopiedCmd] = useState<string>('');
  const [evidenceFiles, setEvidenceFiles] = useState<Array<{ name: string; content: string }>>([]);
  const [clockState, setClockState] = useState<{ controlled?: boolean; nowIso?: string; fixedIso?: string | null } | null>(null);
  const [clockMsg, setClockMsg] = useState('');
  const [traceId, setTraceId] = useState('');
  const [traceOut, setTraceOut] = useState<unknown>(null);

  const current = SCENARIOS.find((s) => s.id === selectedId) || SCENARIOS[3];

  async function loadLabState() {
    const [evRes, clkRes] = await Promise.all([
      apiFetch<{ files: Array<{ name: string; content: string }> }>('/api/demo/evidence'),
      apiFetch<{ controlled?: boolean; nowIso?: string; fixedIso?: string | null }>('/api/demo/clock'),
    ]);
    if (evRes.ok && evRes.data.files) setEvidenceFiles(evRes.data.files);
    if (clkRes.ok) setClockState(clkRes.data);
  }

  useEffect(() => {
    void loadLabState();
  }, []);

  async function setDemoClock(body: Record<string, unknown>, msg: string) {
    const r = await apiFetch<{ nowIso?: string; error?: { message?: string } }>('/api/demo/clock', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (r.ok) {
      setClockMsg(`${msg} (${formatIst(r.data.nowIso)})`);
      await loadLabState();
    } else {
      setClockMsg(r.data?.error?.message || 'Clock update unavailable.');
    }
  }

  async function runTraceLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!traceId.trim()) return;
    const r = await apiFetch(`/api/demo/trace/${encodeURIComponent(traceId.trim())}`);
    setTraceOut(r.data);
  }

  function copyCommand(cmd: string) {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(cmd).then(() => {
        setCopiedCmd(cmd);
        window.setTimeout(() => setCopiedCmd(''), 1800);
      });
    }
  }

  const matchingEvidence = evidenceFiles.find((f) => current.evidencePath.endsWith(f.name));

  return (
    <div className="ph-stack">
      <div className="ph-lab-layout">
        <aside className="ph-lab-list" aria-label="Scenario index">
          <div className="ph-lab-list-head">
            <strong>Scenarios (19)</strong>
            <span>Select one to inspect</span>
          </div>
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`ph-lab-item ${s.id === current.id ? 'ph-lab-item--active' : ''}`}
              onClick={() => onSelectScenario(s.id)}
            >
              <span className="ph-lab-id">S{s.id}</span>
              <span className="ph-lab-item-text">
                <strong>{s.title}</strong>
                <small>{s.tier}</small>
              </span>
            </button>
          ))}
        </aside>

        <section className="ph-lab-detail" aria-live="polite">
          <div className="ph-lab-detail-head">
            <span className="ph-badge">{current.tier}</span>
            <span className="ph-chip-id">Scenario {current.id}</span>
          </div>
          <h2>{current.title}</h2>

          <dl className="ph-dl" style={{ marginTop: 18 }}>
            <dt>Invariant covered</dt><dd>{current.invariant}</dd>
            <dt>Fault injected</dt><dd>{current.fault}</dd>
            <dt>Pass/fail gate</dt><dd>{current.gate}</dd>
            <dt>Evidence reference</dt><dd><code>{current.evidencePath}</code></dd>
          </dl>

          <div className="ph-lab-cmd">
            <div>
              <small>Run against local services (stop <code>pnpm start</code> first so ports do not conflict)</small>
              <code>{current.command}</code>
            </div>
            <button type="button" className="ph-btn-outline" onClick={() => copyCommand(current.command)}>
              {copiedCmd === current.command ? 'Copied' : 'Copy command'}
            </button>
          </div>

          <div className="ph-lab-note">
            <strong>Running in Docker Compose:</strong> prefix with <code>COMPOSE_MODE=true</code> (PowerShell: <code>$env:COMPOSE_MODE="true"; {current.command}</code>). Scenarios run real OS processes and write pass/fail reports to the terminal and <code>docs/evidence/</code>.
          </div>

          {matchingEvidence && (
            <div className="ph-lab-quick">
              <strong>Real generated evidence ({matchingEvidence.name})</strong>
              <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 280, background: '#f6f8fb', padding: 12, borderRadius: 8, marginTop: 8 }}>
                {matchingEvidence.content}
              </pre>
            </div>
          )}

          <div className="ph-lab-quick">
            <strong>Full suite commands</strong>
            <div className="ph-lab-cmd-row">
              <code>pnpm scenario:all</code>
              <code>pnpm test</code>
              <code>pnpm loadtest</code>
              <code>pnpm evidence</code>
            </div>
          </div>
        </section>
      </div>

      <div className="card-grid">
        <div className="utility-card">
          <h3>Reviewer Demo Clock Control (Local Cluster Clock)</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Current server clock: <strong>{clockState?.nowIso ? formatIst(clockState.nowIso) : 'Loading...'}</strong>
          </p>
          {clockMsg && (
            <div className="status-banner status-banner--ok" style={{ marginBottom: 12, padding: '10px 14px' }}>
              <span>{clockMsg}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-pearl"
              onClick={() => void setDemoClock({ reset: true }, 'Clock reset to open registration window')}
            >
              Open window (12 Jan 2027)
            </button>
            <button
              type="button"
              className="btn-pearl"
              onClick={() => void setDemoClock({ demoBaseIso: '2027-01-02T10:00:00+05:30' }, 'Clock set before registration opens')}
            >
              Before opening (02 Jan 2027)
            </button>
            <button
              type="button"
              className="btn-pearl"
              onClick={() => void setDemoClock({ demoBaseIso: '2027-01-26T10:00:00+05:30' }, 'Clock set after registration closes')}
            >
              After closing (26 Jan 2027)
            </button>
            <button
              type="button"
              className="btn-pearl"
              onClick={() => void setDemoClock({ action: 'advance', ms: 30_000 }, 'Advanced clock by +30s')}
            >
              Advance +30s
            </button>
          </div>
        </div>

        <div className="utility-card">
          <h3>Cross-Service Correlation ID Trace</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Queries Admissions, Allocation & Cards, and Scans & Scoring for a correlation ID.
          </p>
          <form onSubmit={runTraceLookup} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              type="text"
              placeholder="corr-..."
              value={traceId}
              onChange={(e) => setTraceId(e.target.value)}
              aria-label="Correlation ID"
            />
            <button type="submit" className="btn-pill">Trace</button>
          </form>
          {traceOut !== null && (
            <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 240, background: 'var(--canvas-parchment)', padding: 12, borderRadius: 8 }}>
              {JSON.stringify(traceOut, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
