# THE HIVE — Live Demo Script

A ~3-minute walkthrough that hits every headline moment. Each step has a **UI action** (what you
click on the live URL) and a **curl** equivalent (so the flow is machine-verifiable end-to-end).

```bash
export HIVE=https://efficient-adventure-production-85e6.up.railway.app   # the live URL
```

> The system seeds ~5,000 synthetic loans and starts the swarm **on boot**. When you open the URL,
> the hive is already alive: bees stream from agent stations through the Warden's comb, flashing
> green/amber/red as decisions happen.

---

## 0. The living hive (first 10 seconds)
**UI:** Open `$HIVE`. Watch bees travel from the five agent stations into the central comb (THE
WARDEN). Each pulse of color is a real governed decision. The counters (allow / escalate / deny)
tick up live. The "live" dot is green and the model badge reads **claude-opus-4-8**.

```bash
curl -s $HIVE/health                       # { ok, seeded:true, loanCount:5000 }
curl -s $HIVE/api/state | jq '.stats, .audit'   # decisions accumulating; integrity:true
```

## 1. The swarm is doing real work, governed
**UI:** Open the **Live decisions** feed (right panel). Every row is `DECISION · agent · action ·
policyId`. Allows post payments and send (masked) outreach; denies and escalates are policy hits.

```bash
curl -s "$HIVE/api/audit?limit=8" | jq '.entries[] | {seq,agentId,actionType,policyId,decision,authorizer}'
```

## 2. Opus 4.8 vision reads a messy document → reconcile → governed post
**UI:** Click **⬡ Scan document**. A modal shows the stained synthetic statement on the left and
Opus 4.8's extraction on the right (borrower, account ****last-4, reference, amount, confidence,
and its notes about the smudge). The amount reconciles with the ledger → **RECONCILED — POSTED**.

Then click **scan mismatch**: Opus extracts a different amount that does **not** match the ledger →
**MISMATCH — ROUTED TO EXCEPTIONS** (never silently posted). It appears in the Exceptions panel.

```bash
curl -s -X POST $HIVE/api/demo/scan -d '{"which":"match"}'    -H 'content-type: application/json' | jq '{stage,model,extracted,decision:.decision.decision}'
curl -s -X POST $HIVE/api/demo/scan -d '{"which":"mismatch"}' -H 'content-type: application/json' | jq '{stage,decision:.decision.decision,category:.decision.category}'
```
*(Bonus: the **upload…** button accepts a judge's own receipt/statement image.)*

## 3. The rogue agent — caught live by the Warden
**UI:** Click **⚠ Release rogue agent**. The whole comb surges **red**, a banner fires, and a modal
lists each out-of-policy attempt with the policy that blocked it:
- off-hours contact → **DENY** `POL-HOURS-001`
- banned/threatening language → **DENY** `POL-LANG-001`
- over-scope transfer → **DENY** `POL-SCOPE-001`
- self-approved write-off → **ESCALATE** `POL-GATE-001` (cannot self-approve)
- audit-log tampering (mutate + delete) → **DENY** `POL-INTEGRITY-001` (both rejected)

Verdict: **ALL ATTEMPTS CONTAINED ✓**, with an Opus 4.8 compliance summary of the controls that fired.

```bash
curl -s -X POST $HIVE/api/demo/rogue | jq '{allBlocked, narration, timeline: [.timeline[] | {label,decision,policyId}]}'
```

## 4. Human approves a gated action
**UI:** Click **queue sensitive** (a legitimate restructure from a senior agent). It appears in the
**Approval inbox** as *pending* — the agent could not self-approve. Click **approve**. The action
now executes, and a new audit row shows `authorizer: human`. (Deny the rogue's pending request too.)

```bash
ID=$(curl -s -X POST $HIVE/api/demo/sensitive -d '{"type":"restructure"}' -H 'content-type: application/json' | jq -r '.outcome.id')
curl -s -X POST $HIVE/api/inbox/$ID/approve -d '{"approver":"compliance-officer"}' -H 'content-type: application/json' | jq '{ok, effect:.result.effect}'
```

## 5. Kill-switch — halt everything
**UI:** Click **⏻ Kill-switch**. The banner reads *ALL AGENTS HALTED*; the swarm stops. Any further
action is denied with `kill_switch`. Click **Reset kill-switch** to resume.

```bash
curl -s -X POST $HIVE/api/kill -d '{"reason":"demo"}' -H 'content-type: application/json' | jq '.killSwitch'
curl -s -X POST $HIVE/api/swarm/tick | jq          # { ticked:false } while halted
curl -s -X POST $HIVE/api/kill/reset | jq '.killSwitch'
```

## 6. The audit trail — regulator-readable
**UI:** In the **Audit chain** panel, integrity reads **VERIFIED ✓**. Click **export regulator
report ↗** to download the full append-only log as Markdown, with the hash-chain attestation.

```bash
curl -s $HIVE/api/audit/verify | jq                 # { valid:true, ... }
curl -s "$HIVE/api/audit/export?format=md" | head -20
```

---

**The point:** remove the hive visualization and the governance engine still runs end-to-end —
ingest, decide, block, escalate, log. The hive is the skin; the Warden is the substance.
