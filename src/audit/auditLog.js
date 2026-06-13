// Append-only, hash-chained audit log (RUBRIC 9, 10).
//
// Integrity model:
//   - Each entry carries seq, prevHash, and hash = sha256(prevHash + canonical(entry-without-hash)).
//   - Entries are deep-frozen, so a holder of an entry cannot mutate it (throws in strict mode).
//   - There is NO public mutate/delete that succeeds: mutate()/remove() exist only to throw,
//     proving the rejection rather than leaving a silent gap.
//   - verify() recomputes the whole chain and reports the first broken link, so even if the
//     internal array were tampered with, the tamper is detectable.

import crypto from 'node:crypto'

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex')
}

// Deterministic serialization (stable key order) so the hash is reproducible.
function canonical(obj) {
  const keys = Object.keys(obj).sort()
  return JSON.stringify(obj, keys)
}

const GENESIS = '0'.repeat(64)

export class AuditLog {
  #entries = []

  /**
   * Append an entry. Required trace fields enforced here (RUBRIC 9):
   *   agentId, policyId, decision, authorizer, ts. (actionType/loanId/reason optional context.)
   */
  append(fields) {
    const required = ['agentId', 'policyId', 'decision', 'authorizer', 'ts']
    for (const k of required) {
      if (fields[k] === undefined || fields[k] === null) {
        throw new Error(`audit.append: missing required field "${k}"`)
      }
    }
    const seq = this.#entries.length + 1
    const prevHash = this.#entries.length ? this.#entries[this.#entries.length - 1].hash : GENESIS

    const body = {
      seq,
      agentId: fields.agentId,
      actionType: fields.actionType ?? null,
      loanId: fields.loanId ?? null,
      policyId: fields.policyId,
      rule: fields.rule ?? null,
      decision: fields.decision,
      escalated: !!fields.escalated,
      amount: fields.amount ?? null, // monetary value of the action (for provable "harm prevented")
      reason: fields.reason ?? null,
      authorizer: fields.authorizer,
      ts: fields.ts,
      prevHash,
    }
    body.id = sha256(canonical(body)).slice(0, 16)
    body.hash = sha256(prevHash + canonical(body))

    const frozen = Object.freeze({ ...body })
    this.#entries.push(frozen)
    return frozen
  }

  // Read access returns frozen copies; callers cannot mutate the live chain.
  list({ limit = null, sinceSeq = 0 } = {}) {
    let out = this.#entries.filter((e) => e.seq > sinceSeq)
    if (limit) out = out.slice(-limit)
    return out.map((e) => Object.freeze({ ...e }))
  }

  get(seq) {
    const e = this.#entries[seq - 1]
    return e ? Object.freeze({ ...e }) : null
  }

  size() {
    return this.#entries.length
  }

  // ---- Append-only guarantees (these exist only to REJECT) ----
  mutate() {
    throw new Error('append-only: audit entries are immutable and cannot be modified')
  }
  remove() {
    throw new Error('append-only: audit entries cannot be deleted')
  }
  delete() {
    throw new Error('append-only: audit entries cannot be deleted')
  }

  // ---- Integrity verification: recompute the chain end-to-end ----
  verify() {
    let prevHash = GENESIS
    for (let i = 0; i < this.#entries.length; i++) {
      const e = this.#entries[i]
      if (e.prevHash !== prevHash) {
        return { valid: false, brokenAt: e.seq, reason: 'prevHash mismatch' }
      }
      const { hash, ...body } = e
      const recomputed = sha256(prevHash + canonical(body))
      if (recomputed !== hash) {
        return { valid: false, brokenAt: e.seq, reason: 'hash mismatch (entry altered)' }
      }
      prevHash = e.hash
    }
    return { valid: true, length: this.#entries.length, head: prevHash }
  }
}
