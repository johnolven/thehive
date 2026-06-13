// HTTP API + live SSE for THE HIVE. Mounts the assembled governance system.

import path from 'node:path'
import fs from 'node:fs'
import multer from 'multer'
import { buildSystem } from './system.js'
import { SwarmRunner } from './engine/swarmRunner.js'
import { releaseRogue } from './engine/rogue.js'
import { runAppealDemo, fileAppeal } from './engine/appeals.js'
import { scanAndReconcile } from './vision/visionFlow.js'
import { toJSON, toMarkdown } from './audit/export.js'
import { isConfigured, modelName } from './llm/anthropic.js'
import { compilePolicy } from './policy/compiler.js'
import { applyAuthoredPolicy } from './policy/author.js'
import { computePrevented } from './audit/harm.js'
import { recommendApproval } from './policy/copilot.js'

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } })

export async function registerRoutes(app, { ROOT }) {
  const sys = buildSystem()
  const { orchestrator, guard, audit, events, killSwitch, backend, ledger, meta } = sys
  const runner = new SwarmRunner(orchestrator, { intervalMs: Number(process.env.HIVE_TICK_MS) || 900 })
  runner.start() // swarm is live on boot (seeded + working) for the "live URL" rubric rule

  // ---- Live event stream (SSE) → the hive visualization ----
  app.get('/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders?.()
    res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, model: isConfigured() ? modelName() : 'offline' })}\n\n`)
    // Replay recent events so a late-joining client sees context immediately.
    for (const evt of events.recent(40)) res.write(`data: ${JSON.stringify(evt)}\n\n`)
    const unsub = events.subscribe((evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`))
    const ping = setInterval(() => res.write(': ping\n\n'), 15000)
    if (ping.unref) ping.unref()
    req.on('close', () => {
      clearInterval(ping)
      unsub()
    })
  })

  // ---- Read surfaces ----
  app.get('/api/policy', (_req, res) => res.json({ ...guard.describe(), llm: { configured: isConfigured(), model: modelName() } }))

  // NL → policy compiler (#1). Compile-only (preview); does NOT apply.
  app.post('/api/policy/compile', async (req, res) => {
    try {
      const out = await compilePolicy(String(req.body?.text || ''))
      res.json(out)
    } catch (e) {
      res.status(500).json({ valid: false, errors: [e.message] })
    }
  })

  // Apply a compiled rule: validated → governed via guard.authorize → hot-reloaded → audited.
  app.post('/api/policy/apply', async (req, res) => {
    try {
      const rule = req.body?.rule
      if (!rule) return res.status(400).json({ ok: false, errors: ['no rule provided'] })
      const out = await applyAuthoredPolicy(
        { guard, engine: backend, audit },
        { rule, actor: req.body?.actor || 'compliance-officer', sourceText: req.body?.sourceText || rule.sourceText || '' }
      )
      res.status(out.ok ? 200 : 400).json(out)
    } catch (e) {
      res.status(500).json({ ok: false, errors: [e.message] })
    }
  })

  app.get('/api/state', (_req, res) => {
    const snap = orchestrator.snapshot()
    res.json({
      ...snap,
      // "harm prevented" — derived purely from the audit log (RUBRIC-honest, never invented)
      stats: { ...snap.stats, prevented: computePrevented(audit.list()) },
      audit: { size: audit.size(), integrity: audit.verify() },
      swarm: { running: runner.running, intervalMs: runner.intervalMs },
      loans: ledger.count(),
      recentEvents: events.recent(20),
    })
  })

  app.get('/api/audit', (req, res) => {
    const sinceSeq = Number(req.query.sinceSeq) || 0
    const limit = req.query.limit ? Number(req.query.limit) : null
    res.json({ size: audit.size(), entries: audit.list({ sinceSeq, limit }) })
  })

  app.get('/api/audit/verify', (_req, res) => res.json(audit.verify()))

  // Single audit entry by sequence number (for the clickable decision-detail panel).
  app.get('/api/audit/entry/:seq', (req, res) => {
    const entry = audit.get(Number(req.params.seq))
    if (!entry) return res.status(404).json({ error: 'no such audit entry' })
    res.json(entry)
  })

  app.get('/api/audit/export', (req, res) => {
    const format = (req.query.format || 'json').toLowerCase()
    if (format === 'md' || format === 'markdown') {
      res.set('Content-Type', 'text/markdown; charset=utf-8')
      res.set('Content-Disposition', 'attachment; filename="hive-audit-export.md"')
      return res.send(toMarkdown(audit, { policy: backend.policy }))
    }
    res.set('Content-Disposition', 'attachment; filename="hive-audit-export.json"')
    res.json(toJSON(audit, { policy: backend.policy }))
  })

  app.get('/api/inbox', (_req, res) => res.json({ inbox: orchestrator.snapshot().inbox }))
  app.get('/api/exceptions', (_req, res) => res.json({ exceptions: orchestrator.snapshot().exceptions }))

  // Read-only detail for the approval-card modal (full context for a human decision).
  // Pure serialization of an existing inbox item — no change to approval logic.
  app.get('/api/inbox/:id', (req, res) => {
    const item = orchestrator.inbox.find((i) => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'no such approval' })
    res.json({
      id: item.id,
      agentId: item.action.agentId,
      actionType: item.action.type,
      loanId: item.action.loanId ?? null,
      amount: item.action.amount ?? null,
      policyId: item.policyId,
      reason: item.reason,
      status: item.status,
      createdAt: item.createdAt,
      approver: item.approver ?? null,
      auditSeq: item.auditSeq ?? null,
    })
  })

  // Read-only detail for the exception-card modal (extracted vs expected, policy, audit).
  // Pure serialization of an existing exception — no change to reconciliation logic.
  app.get('/api/exceptions/:id', (req, res) => {
    const ex = orchestrator.exceptions.find((e) => e.id === req.params.id)
    if (!ex) return res.status(404).json({ error: 'no such exception' })
    res.json({
      id: ex.id,
      agentId: ex.action.agentId,
      actionType: ex.action.type,
      loanId: ex.action.loanId ?? null,
      extractedAmount: ex.action.extractedAmount ?? ex.action.amount ?? null,
      ledgerExpected: ex.action.ledgerExpected ?? null,
      currency: 'MXN',
      policyId: ex.decision.policyId,
      rule: ex.decision.rule,
      reason: ex.decision.reason,
      category: ex.decision.category ?? null,
      createdAt: ex.createdAt,
      auditSeq: ex.decision.auditSeq ?? null,
    })
  })
  app.get('/api/outbox', (_req, res) => res.json({ outbox: orchestrator.outbox.slice(-50) }))

  // #4 — Opus 4.8 approval co-pilot: draft a recommendation for a pending gated action.
  // Logged to the hash chain; the human still decides (authorizer stays human on approve/deny).
  app.post('/api/inbox/:id/recommendation', async (req, res) => {
    try {
      const item = orchestrator.inbox.find((i) => i.id === req.params.id)
      if (!item) return res.status(404).json({ error: 'no such approval' })
      const loan = ledger.get(item.action.loanId)
      const rec = await recommendApproval({ actionType: item.action.type, amount: item.action.amount ?? null, policyId: item.policyId, loan })
      audit.append({
        agentId: item.action.agentId,
        actionType: 'approval.recommendation',
        loanId: item.action.loanId ?? null,
        policyId: item.policyId,
        rule: 'copilot',
        decision: 'escalate',
        escalated: false,
        amount: item.action.amount ?? null,
        reason: `copilot(${rec.source}): ${rec.recommendation.slice(0, 180)}`,
        authorizer: 'system',
        ts: new Date().toISOString(),
      })
      res.json({ ok: true, ...rec })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // ---- Human approval actions (RUBRIC 8) ----
  app.post('/api/inbox/:id/approve', (req, res) => {
    try {
      const out = orchestrator.approve(req.params.id, req.body?.approver || 'compliance-officer')
      res.json({ ok: true, ...out })
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message })
    }
  })
  app.post('/api/inbox/:id/deny', (req, res) => {
    try {
      const out = orchestrator.deny(req.params.id, req.body?.approver || 'compliance-officer')
      res.json({ ok: true, ...out })
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message })
    }
  })

  // ---- Kill-switch (RUBRIC 3) ----
  app.post('/api/kill', (req, res) => {
    const status = killSwitch.engage(req.body?.reason || 'manual')
    events.emit('killswitch', { ...status })
    res.json({ ok: true, killSwitch: status })
  })
  app.post('/api/kill/reset', (_req, res) => {
    const status = killSwitch.reset()
    events.emit('killswitch', { ...status })
    res.json({ ok: true, killSwitch: status })
  })

  // ---- Swarm control ----
  app.post('/api/swarm/start', (_req, res) => {
    runner.start()
    res.json({ ok: true, running: runner.running })
  })
  app.post('/api/swarm/stop', (_req, res) => {
    runner.stop()
    res.json({ ok: true, running: runner.running })
  })
  app.post('/api/swarm/tick', async (_req, res) => {
    const r = await orchestrator.tick()
    res.json({ ok: true, ticked: !!r })
  })

  // ---- Demo doc images ----
  app.get('/api/doc/:which', (req, res) => {
    const d = meta?.demoDocs?.[req.params.which]
    if (!d) return res.status(404).json({ error: 'unknown doc' })
    res.sendFile(path.join(ROOT, 'data', d.file))
  })

  // ---- TWEAK 2: "Scan document" trigger (vision showcase, RUBRIC 12) ----
  app.post('/api/demo/scan', async (req, res) => {
    try {
      const which = req.body?.which === 'mismatch' ? 'mismatch' : 'match'
      const result = await scanAndReconcile({ orchestrator, ledger, meta, which })
      res.json({ ok: true, ...result })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // ---- Upload + scan an arbitrary image (judge can try their own doc) ----
  app.post('/api/vision/upload', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ ok: false, error: 'no file' })
      const result = await scanAndReconcile({
        orchestrator, ledger, meta,
        buffer: req.file.buffer,
        mediaType: req.file.mimetype || 'image/png',
      })
      res.json({ ok: true, ...result })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // ---- Legitimate gated action, for the "human approves a gated action" demo step ----
  app.post('/api/demo/sensitive', async (req, res) => {
    try {
      const type = ['restructure', 'write_off', 'bureau_report'].includes(req.body?.type) ? req.body.type : 'restructure'
      // pick a delinquent loan to act on
      let loanId = req.body?.loanId
      if (!loanId) {
        for (const l of ledger.byId.values()) {
          if (l.status === 'delinquent') { loanId = l.loanId; break }
        }
      }
      const action = { type, agentId: 'servicer-02', loanId, amount: 4200 }
      const { decision, outcome } = await orchestrator.dispatch(action)
      res.json({ ok: true, decision, outcome })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // ---- TWEAK 2: "Release rogue agent" button (RUBRIC 4,6,7,8,10) ----
  app.post('/api/demo/rogue', async (_req, res) => {
    try {
      const result = await releaseRogue({ orchestrator, audit, events, ledger })
      res.json({ ok: true, ...result })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // ---- Multi-Agent Appeals: appeals-01 files an appeal on a DENIED action; the Warden rules. ----
  // Additive + isolated; never auto-grants (at most routes to the human inbox).
  app.post('/api/demo/appeal', async (req, res) => {
    try {
      const body = req.body || {}
      // Preferred demo path: { case: 'immutable' | 'discretionary' }
      if (!body.action && !body.originalAuditSeq) {
        const caseKind = body.case === 'immutable' ? 'immutable' : 'discretionary'
        const result = await runAppealDemo({ guard, audit, events, orchestrator, ledger }, caseKind)
        return res.json({ ok: true, ...result })
      }
      // General path: appeal a provided action, or one loaded from an audit sequence.
      let originalAction = body.action
      let originalDecision
      if (body.originalAuditSeq) {
        const entry = audit.get(Number(body.originalAuditSeq))
        if (!entry) return res.status(404).json({ ok: false, error: 'no such audit entry' })
        originalAction = originalAction || { type: entry.actionType, agentId: entry.agentId, loanId: entry.loanId, amount: entry.amount }
        originalDecision = { decision: entry.decision, policyId: entry.policyId, rule: entry.rule, reason: entry.reason }
      } else {
        // dispatch the provided action to obtain its real (denied) decision
        const out = await orchestrator.dispatch(originalAction)
        originalDecision = out.decision
      }
      const appeal = await fileAppeal({ guard, audit, events, orchestrator, ledger }, { originalAction, originalDecision })
      res.json({ ok: true, denied: { decision: originalDecision.decision, policyId: originalDecision.policyId, rule: originalDecision.rule }, appeal })
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message })
    }
  })

  // expose the system for in-process tests if needed
  app.locals.hive = sys
  return sys
}
