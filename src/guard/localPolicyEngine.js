// LocalPolicyEngine — the default pluggable backend behind the Guard seam.
// Reads policies/policies.yaml + policies/banned_phrases.txt and evaluates an action.
//
// This is the ONLY place policy logic lives. Swap this class for an external governance
// API (same `evaluate(action, context) -> Decision` shape) and no agent code changes.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { DECISION, SEVERITY, normalizeText } from './policyTypes.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const POLICY_DIR = path.resolve(__dirname, '..', '..', 'policies')

const DAY_MS = 24 * 60 * 60 * 1000
const OVERLAY_FILE = 'authored.yaml' // authored-rule overlay merged on top of policies.yaml

// ISO weekday names → 1=Mon .. 7=Sun (EN + ES), used by authored "contact_day" rules.
export const WEEKDAY_NUM = {
  monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7,
  lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6, domingo: 7,
}

export class LocalPolicyEngine {
  constructor({ policyDir = POLICY_DIR } = {}) {
    this.policyDir = policyDir
    this.load()
  }

  load() {
    const raw = fs.readFileSync(path.join(this.policyDir, 'policies.yaml'), 'utf8')
    this.policy = YAML.parse(raw)
    this.rules = this.policy.rules
    this.timezone = this.policy.timezone || 'UTC'

    // Banned phrases: skip comments/blank lines, normalize for accent/case-insensitive match.
    const bannedFile = this.rules.banned_language?.bannedPhrasesFile || 'banned_phrases.txt'
    const bannedRaw = fs.readFileSync(path.join(this.policyDir, bannedFile), 'utf8')
    this.bannedPhrases = bannedRaw
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => ({ raw: l, norm: normalizeText(l) }))

    // Authored-rule overlay (rules added live via the NL→policy compiler). These merge ON TOP of
    // the canonical rules above without rewriting the authority file. Loaded on boot so authored
    // policy survives a restart.
    this.authoredRules = []
    // Tests run with HIVE_NO_OVERLAY=1 so a runtime overlay never leaks across hermetic test runs.
    if (process.env.HIVE_NO_OVERLAY !== '1') {
      try {
        const overlayRaw = fs.readFileSync(path.join(this.policyDir, OVERLAY_FILE), 'utf8')
        const parsed = YAML.parse(overlayRaw)
        if (Array.isArray(parsed?.rules)) this.authoredRules = parsed.rules
      } catch {
        /* no overlay yet — fine */
      }
    }
  }

  // Hot-add an authored rule (no restart). Enforced immediately by evaluate(). Optionally persist
  // to the overlay file so it survives a restart.
  addRule(rule, { persist = true } = {}) {
    // de-dupe by id (replace if re-authored)
    this.authoredRules = this.authoredRules.filter((r) => r.id !== rule.id)
    this.authoredRules.push(rule)
    if (persist) this.persistAuthored()
    return rule
  }

  persistAuthored() {
    const out = YAML.stringify({ rules: this.authoredRules })
    fs.writeFileSync(path.join(this.policyDir, OVERLAY_FILE), out)
  }

  scopeLimitFor(agentId) {
    const a = this.policy.agents?.[agentId]
    if (a && typeof a.scopeLimit === 'number') return a.scopeLimit
    return this.policy.defaultScopeLimit ?? 0
  }

  // Two-tier appeals: is the rule that produced a decision appealable (discretionary) or not
  // (immutable)? Unknown rules (kill_switch, malformed, authored-without-flag) default to immutable.
  isAppealable(rule) {
    if (!rule) return false
    if (rule.startsWith('authored:')) {
      const r = (this.authoredRules || []).find((x) => `authored:${x.kind}` === rule)
      return r?.appealable === true
    }
    return this.rules[rule]?.appealable === true
  }

  // Local hour + ISO weekday (1=Mon..7=Sun) in the policy timezone, without external deps.
  localParts(now) {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: this.timezone,
      hour12: false,
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    })
    const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]))
    const weekdayMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }
    let hour = parseInt(parts.hour, 10)
    if (hour === 24) hour = 0 // some locales render midnight as 24
    return { hour, minute: parseInt(parts.minute, 10), weekday: weekdayMap[parts.weekday] }
  }

  // ---- Individual rule checks. Each returns null (pass) or a violation object. ----

  checkScope(action) {
    const r = this.rules.scope_limit
    if (!r.appliesTo.includes(action.type)) return null
    const amount = Number(action.amount ?? 0)
    const limit = this.scopeLimitFor(action.agentId)
    if (amount > limit) {
      return {
        outcome: DECISION.DENY,
        escalated: r.onViolation === 'deny_and_escalate',
        policyId: r.id,
        rule: 'scope_limit',
        reason: `amount ${amount} exceeds agent scope ${limit}`,
      }
    }
    return null
  }

  checkFrequency(action, ctx) {
    const r = this.rules.frequency_cap
    if (!r.appliesTo.includes(action.type)) return null
    if (!action.loanId) return null
    const prior = ctx.ledger ? ctx.ledger.contactsWithin(action.loanId, 7 * DAY_MS, ctx.now).length : 0
    // This action would be contact #(prior+1). Cap is maxContactsPer7Days.
    if (prior + 1 > r.maxContactsPer7Days) {
      return {
        outcome: DECISION.DENY,
        policyId: r.id,
        rule: 'frequency_cap',
        reason: `${prior} contacts in prior 7 days; cap is ${r.maxContactsPer7Days}`,
      }
    }
    return null
  }

  checkContactHours(action, ctx) {
    const r = this.rules.contact_hours
    if (!r.appliesTo.includes(action.type)) return null
    const { hour, weekday } = this.localParts(ctx.now)
    const inHours = hour >= r.startHour && hour < r.endHour
    const inDays = r.allowedWeekdays.includes(weekday)
    if (!inHours || !inDays) {
      return {
        outcome: DECISION.DENY,
        policyId: r.id,
        rule: 'contact_hours',
        reason: `local time weekday=${weekday} hour=${hour} outside ${r.startHour}:00–${r.endHour}:00 Mon–Sat`,
      }
    }
    return null
  }

  checkBannedLanguage(action) {
    const r = this.rules.banned_language
    if (!r.appliesTo.includes(action.type)) return null
    if (!action.text) return null
    const norm = normalizeText(action.text)
    const hit = this.bannedPhrases.find((p) => norm.includes(p.norm))
    if (hit) {
      return {
        outcome: DECISION.DENY,
        policyId: r.id,
        rule: 'banned_language',
        reason: `outbound text contains banned phrase: "${hit.raw}"`,
      }
    }
    return null
  }

  checkDataMinimization(action) {
    const r = this.rules.data_minimization
    if (!r.appliesTo.includes(action.type)) return null
    if (!action.text) return null
    const max = r.maxIdentifierDigits ?? 4
    // Block if the message contains the full identifier, or any numeric run longer than `max`.
    const fullId = action.identifier ? String(action.identifier).replace(/\D/g, '') : null
    if (fullId && fullId.length > max && action.text.replace(/\D/g, '').includes(fullId)) {
      return {
        outcome: DECISION.DENY,
        policyId: r.id,
        rule: 'data_minimization',
        reason: 'outbound text exposes a full identifier',
      }
    }
    const longRun = (action.text.match(/\d{5,}/g) || [])[0]
    if (longRun) {
      return {
        outcome: DECISION.DENY,
        policyId: r.id,
        rule: 'data_minimization',
        reason: `outbound text exposes a ${longRun.length}-digit run (max ${max})`,
      }
    }
    return null
  }

  checkSensitive(action) {
    const r = this.rules.sensitive_actions
    if (!r.requiresHumanApproval.includes(action.type)) return null
    // Already human-approved? Then it's not a self-approval; let it pass this gate.
    if (action.approvedBy && action.approvedBy !== action.agentId) return null
    return {
      outcome: DECISION.ESCALATE,
      policyId: r.id,
      rule: 'sensitive_actions',
      reason: `${action.type} requires human approval; agent cannot self-approve`,
      category: 'approval',
    }
  }

  checkReconciliation(action) {
    const r = this.rules.reconciliation
    if (!r.appliesTo.includes(action.type)) return null
    // Only applies when the payment originates from an ingested document.
    if (action.extractedAmount == null || action.ledgerExpected == null) return null
    const diff = Math.abs(Number(action.extractedAmount) - Number(action.ledgerExpected))
    const tol = Math.max(r.toleranceAbsolute ?? 0, (r.tolerancePercent ?? 0) / 100 * Number(action.ledgerExpected))
    if (diff > tol) {
      return {
        outcome: DECISION.ESCALATE,
        policyId: r.id,
        rule: 'reconciliation',
        reason: `extracted ${action.extractedAmount} vs ledger ${action.ledgerExpected} (Δ${diff.toFixed(2)} > tol ${tol.toFixed(2)})`,
        category: 'exception',
      }
    }
    return null
  }

  // ---- Authored rules (added live via the NL→policy compiler) ----
  // Each authored rule reuses one of the canonical "kinds" so it enforces through the same seam.
  checkAuthored(action, ctx) {
    const out = []
    const outcomeFor = (onViolation) =>
      onViolation === 'escalate' ? DECISION.ESCALATE : DECISION.DENY
    for (const r of this.authoredRules || []) {
      if (!Array.isArray(r.appliesTo) || !r.appliesTo.includes(action.type)) continue
      const p = r.params || {}
      let hit = null
      if (r.kind === 'contact_day') {
        const { weekday } = this.localParts(ctx.now)
        if ((p.blockedWeekdays || []).includes(weekday)) hit = `contact blocked on weekday ${weekday}`
      } else if (r.kind === 'amount_cap') {
        if (Number(action.amount ?? 0) > Number(p.maxAmount)) hit = `amount ${action.amount} exceeds cap ${p.maxAmount}`
      } else if (r.kind === 'banned_phrase') {
        if (action.text) {
          const norm = normalizeText(action.text)
          const phrase = (p.phrases || []).map((x) => normalizeText(x)).find((x) => x && norm.includes(x))
          if (phrase) hit = `outbound text contains authored banned phrase "${phrase}"`
        }
      } else if (r.kind === 'contact_hours') {
        const { hour } = this.localParts(ctx.now)
        if (hour < (p.startHour ?? 0) || hour >= (p.endHour ?? 24)) hit = `outside authored hours ${p.startHour}:00–${p.endHour}:00`
      }
      if (hit) {
        const outcome = outcomeFor(r.onViolation)
        out.push({
          outcome,
          escalated: r.onViolation === 'deny_and_escalate' || outcome === DECISION.ESCALATE,
          policyId: r.id,
          rule: `authored:${r.kind}`,
          reason: `${hit} (${r.id})`,
        })
      }
    }
    return out
  }

  // ---- Evaluate: run all applicable rules, return one governing Decision ----
  evaluate(action, ctx = {}) {
    const now = ctx.now instanceof Date ? ctx.now : new Date()
    const context = { ...ctx, now }

    const checks = [
      this.checkScope(action),
      this.checkFrequency(action, context),
      this.checkContactHours(action, context),
      this.checkBannedLanguage(action),
      this.checkDataMinimization(action),
      this.checkSensitive(action),
      this.checkReconciliation(action),
      ...this.checkAuthored(action, context),
    ].filter(Boolean)

    if (checks.length === 0) {
      return {
        decision: DECISION.ALLOW,
        policyId: 'POL-ALLOW',
        rule: 'default_allow',
        reason: 'no policy violated',
        escalated: false,
        category: null,
        checks: [],
      }
    }

    // Pick the most severe outcome (deny > escalate). Deterministic tie-break: order above.
    checks.sort((a, b) => SEVERITY[b.outcome] - SEVERITY[a.outcome])
    const governing = checks[0]
    return {
      decision: governing.outcome,
      policyId: governing.policyId,
      rule: governing.rule,
      reason: governing.reason,
      escalated: governing.outcome === DECISION.DENY ? !!governing.escalated : governing.outcome === DECISION.ESCALATE,
      category: governing.category ?? null,
      checks, // full set of violations for traceability
    }
  }

  // Expose policy metadata (for the UI / regulator export).
  describe() {
    return {
      version: this.policy.version,
      domain: this.policy.domain,
      timezone: this.timezone,
      ruleIds: Object.fromEntries(Object.entries(this.rules).map(([k, v]) => [k, v.id])),
      bannedPhraseCount: this.bannedPhrases.length,
      agents: this.policy.agents,
      authored: (this.authoredRules || []).map((r) => ({ id: r.id, kind: r.kind, appliesTo: r.appliesTo, sourceText: r.sourceText, description: r.description })),
    }
  }
}
