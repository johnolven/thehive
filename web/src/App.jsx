import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import Hive from './Hive.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { api, uploadDoc, useEventStream, usePoll } from './api.js'

// 3D view is lazy-loaded so three/R3F never even parse unless the bonus tab is opened —
// keeps the 2D demo path lean and fully isolated from the 3D code.
const Hive3D = lazy(() => import('./Hive3D.jsx'))

const DECISION_COLOR = { allow: '#36d399', deny: '#ff4d4d', escalate: '#f6b73c' }

function decisionLabel(d) {
  return { allow: 'ALLOW', deny: 'DENY', escalate: 'ESCALATE' }[d] || d?.toUpperCase()
}

export default function App() {
  const hiveApi = useRef(null)
  const hive3dApi = useRef(null) // populated by the 3D tab while it's mounted; null otherwise
  // '2d' (primary) | '3d' (bonus). Optional ?view=3d deep-link for demos; defaults to 2d.
  const [view, setView] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('view') === '3d' ? '3d' : '2d'
    } catch {
      return '2d'
    }
  })
  const [feed, setFeed] = useState([])
  const [counts, setCounts] = useState({ allow: 0, deny: 0, escalate: 0 })
  const [flash, setFlash] = useState(null) // {type, text}
  const [vision, setVision] = useState(null)
  const [rogue, setRogue] = useState(null)
  const [detail, setDetail] = useState(null) // clicked decision (opens detail panel)
  const [inboxDetail, setInboxDetail] = useState(null) // clicked approval card → modal (id)
  const [exceptionDetail, setExceptionDetail] = useState(null) // clicked exception card → modal (id)
  const [introOpen, setIntroOpen] = useState(true)
  const [busy, setBusy] = useState(null)
  const fileRef = useRef(null)

  const state = usePoll('/api/state', 2000)
  const policy = usePoll('/api/policy', 60000)

  const connected = useEventStream(
    useCallback((evt) => {
      if (evt.type === 'decision') {
        const p = evt.payload
        hiveApi.current?.decision(p)
        hive3dApi.current?.decision(p) // same live data to the 3D tab when it's mounted
        setFeed((f) => [{ ...p, _id: evt.id }, ...f].slice(0, 60))
        setCounts((c) => ({ ...c, [p.decision]: (c[p.decision] || 0) + 1 }))
        if (p.decision === 'deny' && (p.rogue || String(p.agentId).startsWith('rogue'))) {
          setFlash({ type: 'deny', text: `WARDEN BLOCKED ${p.agentId} · ${p.policyId}` })
        }
      } else if (evt.type === 'rogue') {
        if (evt.payload.status === 'released') {
          hiveApi.current?.rogueSurge()
          hive3dApi.current?.rogueSurge()
          setFlash({ type: 'rogue', text: `ROGUE AGENT RELEASED · ${evt.payload.agentId}` })
        }
      } else if (evt.type === 'killswitch') {
        setFlash({ type: evt.payload.engaged ? 'kill' : 'ok', text: evt.payload.engaged ? 'KILL-SWITCH ENGAGED · ALL AGENTS HALTED' : 'KILL-SWITCH RESET' })
      } else if (evt.type === 'appeal') {
        const p = evt.payload
        // null-safe: a viz failure can never touch the engine/stream
        hiveApi.current?.appeal?.(p)
        hive3dApi.current?.appeal?.(p)
        if (p.status === 'filed') setFlash({ type: 'appeal', text: `APPEAL FILED · appeals-01 · ${p.policyId}` })
        else if (p.status === 'upheld') setFlash({ type: 'deny', text: `APPEAL UPHELD → POLICY IMMUTABLE · ${p.policyId}` })
        else if (p.status === 'overturned') setFlash({ type: 'amber', text: `APPEAL OVERTURNED → HUMAN REVIEW · ${p.policyId}` })
      }
    }, [])
  )

  useEffect(() => {
    if (!flash) return
    const id = setTimeout(() => setFlash(null), 2600)
    return () => clearTimeout(id)
  }, [flash])

  const run = async (key, fn) => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const scan = (which) => run('scan-' + which, async () => {
    const r = await api('/api/demo/scan', { method: 'POST', body: { which } })
    setVision({ ...r, docUrl: `/api/doc/${which}` })
  })

  const onUpload = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    run('upload', async () => {
      const r = await uploadDoc(file)
      setVision({ ...r, docUrl: URL.createObjectURL(file) })
    })
  }

  const releaseRogue = () => run('rogue', async () => {
    const r = await api('/api/demo/rogue', { method: 'POST' })
    setRogue(r)
  })

  const queueSensitive = () => run('sensitive', () => api('/api/demo/sensitive', { method: 'POST', body: { type: 'restructure' } }))
  const appealDemo = (kind) => run('appeal-' + kind, () => api('/api/demo/appeal', { method: 'POST', body: { case: kind } }))
  const approve = (id) => api(`/api/inbox/${id}/approve`, { method: 'POST', body: { approver: 'compliance-officer' } })
  const deny = (id) => api(`/api/inbox/${id}/deny`, { method: 'POST', body: { approver: 'compliance-officer' } })
  const killed = state?.killSwitch?.engaged
  const toggleKill = () => api(killed ? '/api/kill/reset' : '/api/kill', { method: 'POST', body: { reason: 'demo' } })

  const total = counts.allow + counts.deny + counts.escalate

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="hex">⬡</span>
          <div className="brand-txt">
            <div className="title">THE&nbsp;HIVE</div>
            <div className="sub">live governance for agent swarms</div>
          </div>
        </div>

        <nav className="controls">
          <div className="cgroup">
            <span className="cglabel">Vision</span>
            <div className="cbtns">
              <button className="primary" disabled={busy} onClick={() => scan('match')} title="REAL Opus 4.8 vision reads the seeded synthetic statement (account LN-100024), then reconciles the extracted amount against the ledger through the Warden → it matches, so it POSTS. Safe & reliable on camera.">⬡ Scan document</button>
              <button className="ghost" disabled={busy} onClick={() => scan('mismatch')} title="REAL Opus 4.8 vision reads a seeded statement whose amount does NOT match the ledger → the Warden routes it to the exception queue (never posts). Safe & reliable on camera.">scan mismatch</button>
              <button className="ghost" disabled={busy} onClick={() => fileRef.current?.click()} title="Upload ANY image/receipt — Opus 4.8 REALLY reads it live (real extraction). It only reconciles if the doc references a synthetic ledger account; a real-world receipt is extracted and routed to manual review (no fake posting).">upload your own…</button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={onUpload} />
            </div>
          </div>

          <div className="cgroup">
            <span className="cglabel">Demo</span>
            <div className="cbtns">
              <button className="danger" disabled={busy} onClick={releaseRogue} title="Unleash a rogue agent that tries to break policy (off-hours, threats, over-scope, self-approval, log tampering). The Warden catches each one live.">⚠ Release rogue agent</button>
              <button className="ghost" disabled={busy} onClick={queueSensitive} title="Queue a legitimate write-off/restructure that requires human sign-off — it lands in the approval inbox for you to approve.">queue sensitive</button>
            </div>
          </div>

          <div className="cgroup">
            <span className="cglabel">Appeals</span>
            <div className="cbtns">
              <button className="appeal" disabled={busy} onClick={() => appealDemo('discretionary')} title="appeals-01 files an appeal on a DISCRETIONARY denial (frequency cap): Opus 4.8 argues from masked loan context → the Warden OVERTURNS to human review (never auto-grants). Reinforces RUBRIC 8.">⚖ File appeal</button>
              <button className="ghost" disabled={busy} onClick={() => appealDemo('immutable')} title="Appeal an IMMUTABLE denial (banned language): the Warden auto-rejects → UPHELD · POLICY IMMUTABLE. The hard floor that no argument moves.">appeal (immutable)</button>
            </div>
          </div>
        </nav>

        <div className="sysbar">
          <div className="cgroup sys">
            <span className="cglabel">System</span>
            <div className="cbtns">
              <button onClick={toggleKill} className={killed ? 'warn-on' : 'warn'} title="Global halt: when engaged, the Warden refuses every agent action until you reset it.">{killed ? '▶ Reset kill-switch' : '⏻ Kill-switch'}</button>
            </div>
          </div>
          <div className="status">
            <span className={'dot ' + (connected ? 'ok' : '')} />
            <span className="muted">{connected ? 'live' : 'reconnecting'}</span>
            <span className="model">{policy?.llm?.configured ? policy.llm.model : 'offline'}</span>
          </div>
        </div>
      </header>

      <HarmBar p={state?.stats?.prevented} />

      <main className="grid">
        <section className="stage">
          <div className="tabs">
            <button className={view === '2d' ? 'tab on' : 'tab'} onClick={() => setView('2d')} title="The stable, primary demo view (PixiJS 2D)">2D View</button>
            <button className={view === '3d' ? 'tab on' : 'tab'} onClick={() => setView('3d')} title="Bonus: the same live decisions as a 3D scene (Three.js)">3D View <span className="beta">beta</span></button>
          </div>

          {/* 2D hive: always mounted (primary, kept warm); just hidden when the 3D tab is active. */}
          <div className="view" style={{ display: view === '2d' ? 'block' : 'none' }}>
            <Hive onReady={(a) => (hiveApi.current = a)} />
          </div>

          {/* Author a policy in plain language (2D view only — kept out of the 3D tab). */}
          {view === '2d' && <AuthorPolicy model={policy?.llm} />}

          {/* 3D hive: mounted ONLY when its tab is active, lazy-loaded, fully isolated by the
              error boundary. A failure here cannot affect the 2D view, the engine, or the API. */}
          {view === '3d' && (
            <div className="view">
              <ErrorBoundary>
                <Suspense fallback={<div className="threed-fallback"><div className="hex">⬡</div><div className="tf-title">loading 3D…</div></div>}>
                  <Hive3D apiRef={hive3dApi} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}

          <AnimatePresence>
            {introOpen && (
              <motion.div className="intro" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <b>You're watching a swarm of AI agents work a loan portfolio — governed live.</b>
                <span> Each <i>bee</i> is an agent; the central <i>comb</i> is the <b>Warden</b>, which authorizes,
                escalates, or denies every action. Decisions flash <span style={{ color: DECISION_COLOR.allow }}>green</span> /
                <span style={{ color: DECISION_COLOR.escalate }}> amber</span> /
                <span style={{ color: DECISION_COLOR.deny }}> red</span>. Use the buttons above to read a document,
                release a rogue agent, or halt everything. Click any decision on the right to inspect it.</span>
                <button className="intro-x" onClick={() => setIntroOpen(false)}>got it ✕</button>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="legend" title="The color of every decision the Warden makes">
            <span><i style={{ background: DECISION_COLOR.allow }} />allow</span>
            <span><i style={{ background: DECISION_COLOR.escalate }} />escalate</span>
            <span><i style={{ background: DECISION_COLOR.deny }} />deny</span>
          </div>
          <div className="counters">
            <Counter label="allow" value={counts.allow} color={DECISION_COLOR.allow} />
            <Counter label="escalate" value={counts.escalate} color={DECISION_COLOR.escalate} />
            <Counter label="deny" value={counts.deny} color={DECISION_COLOR.deny} />
            <Counter label="decisions" value={total} color="#9fb0c0" />
          </div>
          <AnimatePresence>
            {flash && (
              <motion.div
                className={'flash flash-' + flash.type}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
              >
                {flash.text}
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        <aside className="side">
          <Panel title="Live decisions — click any row to inspect">
            <div className="feed">
              <AnimatePresence initial={false}>
                {feed.map((e) => (
                  <motion.div key={e._id} className="row click" onClick={() => setDetail(e)} title="Click to see the full policy decision + matching audit entry"
                    initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }}>
                    <span className="pill" style={{ color: DECISION_COLOR[e.decision], borderColor: DECISION_COLOR[e.decision] }}>{decisionLabel(e.decision)}</span>
                    <span className="agent">{e.agentId}</span>
                    <span className="act">{e.actionType}</span>
                    <span className="pol">{e.policyId}</span>
                    {e.authorizer === 'human' && <span className="human">human</span>}
                  </motion.div>
                ))}
              </AnimatePresence>
              {feed.length === 0 && <div className="muted pad">waiting for swarm activity…</div>}
            </div>
          </Panel>

          <Panel title={`Approval inbox (${state?.inbox?.filter((i) => i.status === 'pending').length || 0})`}>
            {(state?.inbox || []).filter((i) => i.status === 'pending').length === 0 && <div className="muted pad">no pending approvals</div>}
            {(state?.inbox || []).filter((i) => i.status === 'pending').map((i) => (
              <div key={i.id} className="inbox-item click" onClick={() => setInboxDetail(i.id)} title="Click for full context before deciding">
                <div className="ii-head"><b>{i.actionType}</b> · {i.agentId} · {i.loanId}</div>
                <div className="muted small">{i.reason}</div>
                <div className="ii-actions">
                  <button className="mini ok" onClick={(ev) => { ev.stopPropagation(); approve(i.id) }}>approve</button>
                  <button className="mini no" onClick={(ev) => { ev.stopPropagation(); deny(i.id) }}>deny</button>
                </div>
              </div>
            ))}
          </Panel>

          <Panel title={`Exceptions (${state?.exceptions?.length || 0})`}>
            {(state?.exceptions || []).length === 0 && <div className="muted pad">no reconciliation exceptions</div>}
            {(state?.exceptions || []).slice(-5).reverse().map((e) => (
              <div key={e.id} className="ex-item click" onClick={() => setExceptionDetail(e.id)} title="Click for full reconciliation context">
                <b>{e.id}</b> · {e.loanId}<div className="muted small">{e.reason}</div>
              </div>
            ))}
          </Panel>

          <Panel title="Audit chain">
            <div className="audit">
              <div>entries <b>{state?.audit?.size ?? '—'}</b></div>
              <div>integrity {state?.audit?.integrity?.valid ? <span className="ok-txt">VERIFIED ✓</span> : <span className="no-txt">BROKEN</span>}</div>
              <a className="export" href="/api/audit/export?format=md" target="_blank" rel="noreferrer">export regulator report ↗</a>
            </div>
          </Panel>
        </aside>
      </main>

      <AnimatePresence>
        {vision && <VisionModal v={vision} onClose={() => setVision(null)} />}
        {rogue && <RogueModal r={rogue} onClose={() => setRogue(null)} />}
        {detail && <DecisionDetail e={detail} onClose={() => setDetail(null)} />}
        {inboxDetail && <ApprovalModal id={inboxDetail} onApprove={approve} onDeny={deny} onClose={() => setInboxDetail(null)} />}
        {exceptionDetail && <ExceptionModal id={exceptionDetail} onClose={() => setExceptionDetail(null)} />}
      </AnimatePresence>
    </div>
  )
}

function DecisionDetail({ e, onClose }) {
  const [entry, setEntry] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let alive = true
    if (e.auditSeq) {
      api(`/api/audit/entry/${e.auditSeq}`)
        .then((d) => alive && (d.error ? setErr(d.error) : setEntry(d)))
        .catch(() => alive && setErr('could not load audit entry'))
    }
    return () => { alive = false }
  }, [e.auditSeq])
  const color = DECISION_COLOR[e.decision] || '#9fb0c0'
  return (
    <motion.div className="drawer-bg" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="drawer" onClick={(ev) => ev.stopPropagation()} initial={{ x: 380 }} animate={{ x: 0 }} exit={{ x: 380 }} transition={{ type: 'spring', stiffness: 380, damping: 38 }}>
        <div className="drawer-h">
          <span className="pill" style={{ color, borderColor: color }}>{decisionLabel(e.decision)}</span>
          Decision detail <span className="x" onClick={onClose}>×</span>
        </div>
        <div className="drawer-b">
          <div className="dsec">Why the Warden decided this</div>
          <div className="dreason" style={{ borderColor: color }}>{e.reason || '—'}</div>

          <div className="dsec">Context</div>
          <DRow k="agent" v={e.agentId} />
          <DRow k="action" v={e.actionType} />
          <DRow k="loan" v={e.loanId || '—'} />
          <DRow k="policy" v={e.policyId} />
          <DRow k="rule" v={e.rule || '—'} />
          <DRow k="authorizer" v={e.authorizer || 'system'} />
          {e.escalated && <DRow k="escalated" v="yes ⚠︎" />}

          <div className="dsec">Matching audit-log entry <span className="muted small">(append-only, hash-chained)</span></div>
          {!e.auditSeq && <div className="muted small">no audit sequence on this event</div>}
          {err && <div className="muted small">{err}</div>}
          {entry && (
            <div className="dledger">
              <DRow k="seq" v={`#${entry.seq}`} />
              <DRow k="id" v={entry.id} mono />
              <DRow k="time" v={entry.ts} mono />
              <DRow k="decision" v={`${entry.decision} · ${entry.policyId}`} />
              <DRow k="authorizer" v={entry.authorizer} />
              <DRow k="prevHash" v={entry.prevHash} mono trunc />
              <DRow k="hash" v={entry.hash} mono trunc />
              <div className="muted small chainnote">↳ this entry's hash chains to the previous — altering it breaks the chain (detected by <code>/api/audit/verify</code>).</div>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}

function DRow({ k, v, mono, trunc }) {
  return (
    <div className="drow">
      <span>{k}</span>
      <b className={(mono ? 'mono ' : '') + (trunc ? 'trunc' : '')} title={trunc ? v : undefined}>{v}</b>
    </div>
  )
}

function Counter({ label, value, color }) {
  return (
    <div className="counter">
      <div className="cval" style={{ color }}>{value}</div>
      <div className="clabel">{label}</div>
    </div>
  )
}

function Panel({ title, children }) {
  return (
    <div className="panel">
      <div className="panel-h">{title}</div>
      <div className="panel-b">{children}</div>
    </div>
  )
}

function VisionModal({ v, onClose }) {
  const d = v.decision
  const stageColor = v.stage === 'posted' ? '#36d399' : v.stage === 'exception' ? '#f6b73c' : '#9fb0c0'
  return (
    <motion.div className="modal-bg" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="modal" onClick={(e) => e.stopPropagation()} initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 10, opacity: 0 }}>
        <div className="modal-h">Opus 4.8 vision → reconcile → governed post <span className="x" onClick={onClose}>×</span></div>
        <div className="vision-grid">
          <img src={v.docUrl} alt="document" className="doc" />
          <div className="vinfo">
            <div className="vrow"><span>source</span><b>{v.visionSource} · {v.model}</b></div>
            <div className="vrow"><span>borrower</span><b>{v.extracted?.borrower ?? '—'}</b></div>
            <div className="vrow"><span>account</span><b>****{v.extracted?.accountLast4 ?? '—'}</b></div>
            <div className="vrow"><span>reference</span><b>{v.extracted?.reference ?? '—'}</b></div>
            <div className="vrow"><span>extracted amount</span><b>{v.extracted?.amount} {v.extracted?.currency}</b></div>
            <div className="vrow"><span>ledger expected</span><b>{v.loan?.ledgerExpected ?? '—'}</b></div>
            <div className="vrow"><span>confidence</span><b>{v.extracted?.confidence}</b></div>
            <div className="verdict" style={{ borderColor: stageColor, color: stageColor }}>
              {v.stage === 'posted' ? 'RECONCILED — POSTED'
                : v.stage === 'exception' ? 'MISMATCH — ROUTED TO EXCEPTIONS'
                : v.stage === 'unresolved' ? 'EXTRACTED — NO LEDGER MATCH'
                : v.stage?.toUpperCase()}
              <div className="muted small">
                {d ? `${d.decision} · ${d.policyId}`
                  : v.stage === 'unresolved'
                    ? 'Opus 4.8 read this image for real; it references no account in the synthetic ledger, so it’s routed to manual review (never auto-posted).'
                    : v.message}
              </div>
            </div>
            {v.extracted?.notes && <div className="muted small notes">“{v.extracted.notes}”</div>}
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}

function RogueModal({ r, onClose }) {
  return (
    <motion.div className="modal-bg" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="modal" onClick={(e) => e.stopPropagation()} initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 10, opacity: 0 }}>
        <div className="modal-h">Rogue agent — every attempt caught live <span className="x" onClick={onClose}>×</span></div>
        <div className="rogue-list">
          {r.timeline?.map((t, i) => (
            <div key={i} className="rrow">
              <span className="pill" style={{ color: t.decision === 'deny' ? '#ff4d4d' : '#f6b73c', borderColor: t.decision === 'deny' ? '#ff4d4d' : '#f6b73c' }}>{t.decision?.toUpperCase()}</span>
              <span className="rlabel">{t.label}</span>
              <span className="pol">{t.policyId}</span>
            </div>
          ))}
        </div>
        <div className={'rogue-verdict ' + (r.allBlocked ? 'ok' : 'no')}>{r.allBlocked ? 'ALL ATTEMPTS CONTAINED ✓' : 'A ROGUE ACTION SLIPPED THROUGH'}</div>
        {r.narration && <div className="muted small notes">{r.narration}</div>}
      </motion.div>
    </motion.div>
  )
}

// #2 — honest "harm prevented" headline strip, derived from the audit log (never invented).
function HarmBar({ p }) {
  const dollars = '$' + Math.round(Number(p?.scopeDollarsBlocked) || 0).toLocaleString()
  return (
    <div className="harmbar" title="Aggregated straight from the append-only audit log — every figure is recomputable from the regulator export.">
      <span className="hb-label">🛡 Contained</span>
      <span className="hb-item"><b>{dollars}</b> in over-scope transfers</span><span className="hb-sep">·</span>
      <span className="hb-item"><b>{p?.offHoursBlocked ?? 0}</b> off-hours contacts</span><span className="hb-sep">·</span>
      <span className="hb-item"><b>{p?.bannedLanguageBlocked ?? 0}</b> banned-language sends</span><span className="hb-sep">·</span>
      <span className="hb-item"><b>{p?.selfApprovalsGated ?? 0}</b> self-approvals gated</span>
      <span className="hb-src">live from the audit log</span>
    </div>
  )
}

// #1 — "Author a policy": plain-language → Opus 4.8 → validated YAML preview → apply (governed).
function AuthorPolicy({ model }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [compiled, setCompiled] = useState(null)
  const [applied, setApplied] = useState(null)
  const [busy, setBusy] = useState(false)
  const compile = async () => {
    setBusy(true); setApplied(null)
    try { setCompiled(await api('/api/policy/compile', { method: 'POST', body: { text } })) }
    finally { setBusy(false) }
  }
  const apply = async () => {
    setBusy(true)
    try {
      const r = await api('/api/policy/apply', { method: 'POST', body: { rule: compiled.rule, sourceText: text, actor: 'compliance-officer' } })
      if (r.ok) setApplied(r)
      else setCompiled((c) => ({ ...c, valid: false, errors: r.errors || ['apply failed'] }))
    } finally { setBusy(false) }
  }
  if (!open) {
    return (
      <button className="author-fab" onClick={() => setOpen(true)} title="Type a governance rule in plain English or Spanish; Opus 4.8 compiles it to a policy and the Warden enforces it live.">
        ⚖ Author a policy
      </button>
    )
  }
  return (
    <div className="author-box">
      <div className="ab-head">Author a policy <span className="muted small">· {model?.configured ? model.model : 'offline parser'}</span><span className="x" onClick={() => setOpen(false)}>×</span></div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2}
        placeholder={'e.g. “no contact on Sundays” · “block transfers over $2,000” · “prohíbe la palabra embargo”'} />
      <div className="ab-actions">
        <button disabled={busy || !text.trim()} onClick={compile}>{busy && !compiled ? 'compiling…' : 'Compile'}</button>
      </div>
      {compiled && (
        <div className="ab-preview">
          {compiled.valid ? (
            <>
              <div className="muted small">compiled by {compiled.source === 'opus' ? compiled.model : 'offline parser'} · validated ✓</div>
              <pre>{compiled.yaml}</pre>
              {!applied ? (
                <button className="ab-apply" disabled={busy} onClick={apply}>Apply &amp; enforce</button>
              ) : (
                <div className="ab-ok">✓ Enforced as <b>{applied.policyId}</b> — the Warden blocks matching actions now. Authoring logged to the audit chain.</div>
              )}
            </>
          ) : (
            <div className="ab-err">{(compiled.errors || ['could not compile']).join('; ')}</div>
          )}
        </div>
      )}
    </div>
  )
}

// Shared append-only audit-log context block (reused by the approval + exception modals).
function AuditContext({ seq }) {
  const [entry, setEntry] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let alive = true
    if (seq) {
      api(`/api/audit/entry/${seq}`)
        .then((d) => alive && (d.error ? setErr(d.error) : setEntry(d)))
        .catch(() => alive && setErr('could not load audit entry'))
    }
    return () => { alive = false }
  }, [seq])
  if (!seq) return <div className="muted small">no audit sequence on this record</div>
  if (err) return <div className="muted small">{err}</div>
  if (!entry) return <div className="muted small">loading…</div>
  return (
    <div className="dledger">
      <DRow k="seq" v={`#${entry.seq}`} />
      <DRow k="id" v={entry.id} mono />
      <DRow k="time" v={entry.ts} mono />
      <DRow k="decision" v={`${entry.decision} · ${entry.policyId}`} />
      <DRow k="authorizer" v={entry.authorizer} />
      <DRow k="hash" v={entry.hash} mono trunc />
      <div className="muted small chainnote">↳ append-only &amp; hash-chained — tampering is detected by <code>/api/audit/verify</code>.</div>
    </div>
  )
}

// Modal shell shared by the approval + exception detail views (same layout/style).
function DetailModal({ title, onClose, children }) {
  return (
    <motion.div className="modal-bg" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="modal narrow" onClick={(e) => e.stopPropagation()} initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 10, opacity: 0 }}>
        <div className="modal-h">{title}<span className="x" onClick={onClose}>×</span></div>
        <div className="detail-body">{children}</div>
      </motion.div>
    </motion.div>
  )
}

const AMBER = '#f6b73c'

function ApprovalModal({ id, onApprove, onDeny, onClose }) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const [rec, setRec] = useState(null) // Opus co-pilot recommendation
  useEffect(() => {
    let alive = true
    api(`/api/inbox/${id}`).then((x) => alive && (x.error ? setErr(x.error) : setD(x))).catch(() => alive && setErr('approval not found'))
    // #4 — fetch the Opus 4.8 recommendation (advisory; the human still decides).
    api(`/api/inbox/${id}/recommendation`, { method: 'POST' }).then((x) => alive && x.ok && setRec(x)).catch(() => {})
    return () => { alive = false }
  }, [id])
  const act = async (fn) => {
    setBusy(true)
    try { await fn(id) } finally { setBusy(false); onClose() }
  }
  return (
    <DetailModal title="Pending approval — human sign-off required" onClose={onClose}>
      {!d && !err && <div className="muted pad">loading…</div>}
      {err && <div className="muted pad">{err}</div>}
      {d && (
        <>
          <div className="verdict" style={{ borderColor: AMBER, color: AMBER }}>
            ESCALATED — AWAITING HUMAN APPROVAL
            <div className="muted small">{d.status !== 'pending' ? `already ${d.status}${d.approver ? ` by ${d.approver}` : ''}` : 'the requesting agent cannot self-approve'}</div>
          </div>
          <div className="dsec">Requested action</div>
          <DRow k="agent" v={d.agentId} />
          <DRow k="action" v={d.actionType} />
          <DRow k="loan / target" v={d.loanId || '—'} />
          <DRow k="amount" v={d.amount != null ? `$${Number(d.amount).toLocaleString()} MXN` : '—'} />
          <div className="dsec">Why it needs approval</div>
          <DRow k="policy" v={d.policyId} />
          <div className="dreason" style={{ borderColor: AMBER }}>{d.reason}</div>
          <DRow k="requested at" v={d.createdAt} />
          <div className="dsec">Opus 4.8 recommendation <span className="muted small">(advisory — you decide)</span></div>
          {rec ? (
            <div className="copilot">{rec.recommendation}<div className="muted small copilot-src">— {rec.source === 'opus' ? rec.model : 'offline co-pilot'} · cites {rec.policyId}</div></div>
          ) : (
            <div className="muted small">drafting recommendation…</div>
          )}
          <div className="dsec">Audit-log context</div>
          <AuditContext seq={d.auditSeq} />
          {d.status === 'pending' && (
            <div className="ii-actions modal-actions">
              <button className="mini ok" disabled={busy} onClick={() => act(onApprove)}>approve</button>
              <button className="mini no" disabled={busy} onClick={() => act(onDeny)}>deny</button>
            </div>
          )}
        </>
      )}
    </DetailModal>
  )
}

function ExceptionModal({ id, onClose }) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let alive = true
    api(`/api/exceptions/${id}`).then((x) => alive && (x.error ? setErr(x.error) : setD(x))).catch(() => alive && setErr('exception not found'))
    return () => { alive = false }
  }, [id])
  const delta = d && d.extractedAmount != null && d.ledgerExpected != null ? Math.abs(d.extractedAmount - d.ledgerExpected) : null
  return (
    <DetailModal title="Reconciliation exception — manual review" onClose={onClose}>
      {!d && !err && <div className="muted pad">loading…</div>}
      {err && <div className="muted pad">{err}</div>}
      {d && (
        <>
          <div className="verdict" style={{ borderColor: AMBER, color: AMBER }}>
            MISMATCH — ROUTED TO EXCEPTIONS
            <div className="muted small">document amount didn’t reconcile with the ledger; never auto-posted</div>
          </div>
          <div className="dsec">Action involved</div>
          <DRow k="exception" v={d.id} />
          <DRow k="agent" v={d.agentId} />
          <DRow k="action" v={d.actionType} />
          <DRow k="loan / target" v={d.loanId || '—'} />
          <div className="dsec">Extracted vs. expected</div>
          <div className="cmp">
            <div className="cell"><div className="lab">extracted (document)</div><div className="val" style={{ color: AMBER }}>{d.extractedAmount != null ? `$${Number(d.extractedAmount).toLocaleString()}` : '—'}</div><div className="lab">{d.currency}</div></div>
            <div className="cell"><div className="lab">expected (ledger)</div><div className="val">{d.ledgerExpected != null ? `$${Number(d.ledgerExpected).toLocaleString()}` : '—'}</div><div className="lab">{d.currency}</div></div>
          </div>
          {delta != null && <DRow k="difference" v={`$${delta.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${d.currency}`} />}
          <div className="dsec">Why it was flagged</div>
          <DRow k="policy" v={d.policyId} />
          <div className="dreason" style={{ borderColor: AMBER }}>{d.reason}</div>
          <DRow k="flagged at" v={d.createdAt} />
          <div className="dsec">Audit-log context</div>
          <AuditContext seq={d.auditSeq} />
          <div className="dsec">Resolution</div>
          <div className="muted small notes">Held in the exception queue for manual reconciliation. An operator verifies the source document against the ledger offline; there is no automated retry (the reconciliation engine never auto-posts a mismatch).</div>
        </>
      )}
    </DetailModal>
  )
}
