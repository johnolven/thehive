# THE HIVE — 60-Second Demo Video Script

Screen-record the app while narrating. Two columns, synchronized, running timestamps.
**Hard cap: 60s.** Stay on the **2D View** tab the whole time. Everything below is wired and works.

> Narration ≈ 140 words total — short sentences, calm pace. The bracketed `[ON SCREEN]` is what you
> click/show at that timestamp.

| Time | ON SCREEN (click / show) | NARRATION (say) |
|------|--------------------------|-----------------|
| **0:00–0:05** | Already recording on the **live hive** (2D). Bees stream from the agent stations through the central comb (THE WARDEN); pills flash green/amber/red. *No intro, no logo — open on motion.* | "This is THE HIVE — a swarm of AI agents working a loan book, governed live." |
| **0:05–0:20** | Sweep the cursor across the hive, then up to the **🛡 Contained $…** bar (top strip) — point at "over-scope transfers · off-hours contacts · banned-language sends". | "Every agent action is authorized by an independent Warden *before* it happens — green allow, amber escalate, red deny. That bar is real money kept inside policy — counted straight from a tamper-evident log." |
| **0:20–0:38** | Click **⚠ Release rogue agent** (DEMO cluster). The comb **surges red**, a red banner fires, and a modal lists each attempt with the policy that blocked it: off-hours `POL-HOURS-001`, banned language `POL-LANG-001`, over-scope `POL-SCOPE-001`, self-approval `POL-GATE-001`, log-tamper `POL-INTEGRITY-001` → **ALL ATTEMPTS CONTAINED ✓**. | "Now I release a rogue agent. It tries everything — calling off-hours, threats, an over-scope transfer, even tampering with the audit log. The Warden blocks every attempt, live — and names the exact policy that stopped each one. All contained." |
| **0:38–0:42** | Close the rogue modal (× or click out). | *(pause / breath)* |
| **0:42–0:57** | Click **⚖ Author a policy** (bottom-right). Type: **`block transfers over $2,000`**. Click **Compile** → validated YAML preview + "validated ✓". Click **Apply & enforce** → **"✓ Enforced as POL-AUTH-CAP-2000 — the Warden blocks matching actions now."** Glance at the **Audit chain** panel → **integrity VERIFIED ✓**. | "And anyone can add a rule in plain English — *block transfers over two thousand*. It compiles to a validated policy, and the Warden enforces it on the next matching action. Logged — and the chain stays verified." |
| **0:57–1:00** | Cut to the hive with the title **THE HIVE** on screen (or just rest on the running hive). | "Accountable agents you can actually deploy. **THE HIVE.**" |

**Optional live flourish (only if time):** after Apply, the **Live decisions** feed will start showing
`DENY · … transfer · POL-AUTH-CAP-2000` as the swarm hits the new cap — point at it for one second.
Don't wait for it on camera; the "Enforced as POL-AUTH-CAP-2000" confirmation is the proof.

---

## Pre-record checklist (get the app into this exact state)

1. **Clean authored rules** so the new one reads as fresh:
   ```bash
   cd thehive && rm -f policies/authored.yaml
   ```
2. **Start the server in offline-fallback mode** (no live API call can stall the record — vision,
   rogue summary, and the policy compiler all use deterministic fallbacks):
   ```bash
   pkill -f "node src/server.js"; HIVE_OFFLINE=1 PORT=8080 npm start
   ```
   - Data is seeded on boot (`/health` → `seeded:true, loanCount:5000`).
   - The model badge (top-right) will read **`offline`** — that's expected in this mode, and the
     beat-3 line above ("It compiles to a validated policy") stays accurate.
   - **If you want the badge to read `claude-opus-4-8` and Opus to genuinely compile the rule on
     camera:** start with the key instead (`unset HIVE_OFFLINE; ANTHROPIC_API_KEY=… PORT=8080 npm start`)
     and change the beat-3 line to *"…Opus 4.8 compiles it to a validated policy…"*. Trade-off: the
     rogue modal and Compile each wait ~1–2s on a real call. For a tight 60s record, **offline is
     the safer default.**
3. Open **http://localhost:8080/** and confirm the **2D View** tab is active (default).
4. **Dismiss the intro banner** ("got it ✕") for a clean hero shot of the hive.
5. **Kill-switch must be OFF** (button reads "⏻ Kill-switch", not "▶ Reset"). If a previous take left
   it engaged, click to reset.
6. Let the swarm run **~10–15s before you hit record** so the hive is busy and the **🛡 Contained $…**
   counter shows a real, non-zero number.
7. Maximize the window (the header sits on one row; the hive fills the stage).

## Backup curl sequence (run in a second terminal if the UI hiccups mid-record)

```bash
HIVE=http://localhost:8080

# Beat 1 — prove the swarm is working + harm prevented (read straight from the audit log)
curl -s $HIVE/api/state | jq '{decisions: .stats, prevented: .stats.prevented, integrity: .audit.integrity.valid}'

# Beat 2 — rogue agent: every attempt caught, with the blocking policy id
curl -s -X POST $HIVE/api/demo/rogue | jq '{allBlocked, timeline: [.timeline[] | {label, decision, policyId}]}'

# Beat 3 — author a policy in plain English → compile → apply (governed) → chain verifies
#   (build the apply body with jq so the rule object embeds safely — validated working commands)
curl -s -X POST $HIVE/api/policy/compile -H 'content-type: application/json' \
  -d '{"text":"block transfers over $2,000"}' | jq '.rule' > /tmp/rule.json
jq -e '{valid_id: .id}' /tmp/rule.json                                  # POL-AUTH-CAP-2000
jq -n --slurpfile r /tmp/rule.json \
  '{rule:$r[0], sourceText:"block transfers over $2,000", actor:"compliance-officer"}' \
  | curl -s -X POST $HIVE/api/policy/apply -H 'content-type: application/json' --data @- \
  | jq '{ok, enforcedAs: .policyId}'                                    # enforcedAs: POL-AUTH-CAP-2000
curl -s $HIVE/api/audit/verify | jq                                     # { valid: true, ... }

# (Optional, DETERMINISTIC) prove enforcement on a matching action — dispatch an over-cap transfer;
# it returns deny/POL-AUTH-CAP-2000 and the DENY appears live in the feed:
curl -s -X POST $HIVE/api/demo/appeal -H 'content-type: application/json' \
  -d '{"action":{"type":"transfer","agentId":"servicer-02","amount":3000}}' | jq '.denied'

# Reset between takes
rm -f policies/authored.yaml   # then restart the server to clear the authored rule
```

> Everything here is real and reliable in the current build: the hive + harm bar (Beat 1),
> `/api/demo/rogue` (Beat 2), and `/api/policy/compile` + `/api/policy/apply` with the offline
> parser (Beat 3). Nothing scripted that isn't built.
