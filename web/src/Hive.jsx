import { useEffect, useRef } from 'react'
import { Application, Container, Graphics, Text } from 'pixi.js'

// THE HIVE visualization. Agents = stations around the rim; the Warden = the hex comb at center.
// Every REAL Warden decision (received over SSE) sends a "bee" from its agent toward the comb.
// The bee travels NEUTRAL (undecided) inbound; the comb reveals the real verdict color as it
// passes through (green allow / amber escalate / red deny); allow/escalate return colored, while
// deny is blocked at the comb and dissipates there. The rogue surges the whole comb red.

const COLORS = {
  bg: 0x0a0d13,
  comb: 0xf6b73c,
  combDim: 0x7a5a12,
  allow: 0x36d399,
  escalate: 0xf6b73c,
  deny: 0xff4d4d,
  neutral: 0xe6edf5, // inbound, pre-decision (undecided action en route to the Warden)
  station: 0x2b3a4a,
  stationEdge: 0x3f5468,
  text: 0xcdd6e0,
  rogue: 0xff3b3b,
}

const AGENTS = ['collector-01', 'collector-02', 'collector-03', 'servicer-01', 'servicer-02']

function hexPoints(cx, cy, r) {
  const pts = []
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6
    pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a))
  }
  return pts
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

export default function Hive({ onReady }) {
  const hostRef = useRef(null)
  const appRef = useRef(null)
  const S = useRef({
    bees: [],
    flashes: [],
    stations: new Map(),
    comb: { x: 0, y: 0, r: 70 },
    combPulse: 0,
    combColor: COLORS.comb,
    surge: 0,
    layers: {},
    t: 0,
  })

  useEffect(() => {
    let destroyed = false
    const app = new Application()
    const st = S.current

    const layout = () => {
      const w = app.screen.width
      const h = app.screen.height
      st.comb = { x: w / 2, y: h / 2, r: Math.max(46, Math.min(w, h) * 0.085) }
      const ring = Math.min(w, h) * 0.36
      st.stations.clear()
      // five agents along the lower arc + rogue slot at top
      const all = [...AGENTS, 'rogue']
      all.forEach((id, i) => {
        const ang = (-Math.PI / 2) + (i / all.length) * Math.PI * 2
        st.stations.set(id, {
          x: st.comb.x + Math.cos(ang) * ring,
          y: st.comb.y + Math.sin(ang) * ring,
          label: id,
          rogue: id === 'rogue',
        })
      })
    }

    const drawStatic = () => {
      const g = st.layers.static
      g.removeChildren()
      // comb glow base (concentric translucent hexes — fake bloom, no filter dependency)
      const glow = new Graphics()
      for (let k = 5; k >= 1; k--) {
        glow.poly(hexPoints(st.comb.x, st.comb.y, st.comb.r + k * 10)).fill({ color: COLORS.comb, alpha: 0.04 })
      }
      g.addChild(glow)
      // honeycomb cluster (7 hexes)
      const comb = new Graphics()
      const r = st.comb.r * 0.4
      const offs = [[0, 0], [1, 0], [-1, 0], [0.5, 0.87], [-0.5, 0.87], [0.5, -0.87], [-0.5, -0.87]]
      for (const [dx, dy] of offs) {
        comb.poly(hexPoints(st.comb.x + dx * r * 1.7, st.comb.y + dy * r * 1.7, r)).stroke({ width: 2, color: COLORS.comb, alpha: 0.85 })
      }
      g.addChild(comb)
      const wlabel = new Text({ text: 'THE WARDEN', style: { fill: COLORS.comb, fontSize: 12, fontFamily: 'monospace', letterSpacing: 3 } })
      wlabel.anchor.set(0.5)
      wlabel.position.set(st.comb.x, st.comb.y + st.comb.r + 22)
      g.addChild(wlabel)

      // stations + connecting filaments
      for (const [, s] of st.stations) {
        const link = new Graphics()
        link.moveTo(st.comb.x, st.comb.y).lineTo(s.x, s.y).stroke({ width: 1, color: COLORS.stationEdge, alpha: 0.25 })
        g.addChild(link)
        const node = new Graphics()
        node.poly(hexPoints(s.x, s.y, 18)).fill({ color: s.rogue ? 0x3a1414 : COLORS.station }).stroke({ width: 1.5, color: s.rogue ? COLORS.rogue : COLORS.stationEdge })
        g.addChild(node)
        const t = new Text({ text: s.label, style: { fill: s.rogue ? 0xff8888 : COLORS.text, fontSize: 10, fontFamily: 'monospace' } })
        t.anchor.set(0.5)
        t.position.set(s.x, s.y + 30)
        g.addChild(t)
      }
    }

    ;(async () => {
      await app.init({ background: COLORS.bg, antialias: true, resizeTo: hostRef.current, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true })
      if (destroyed) {
        app.destroy(true)
        return
      }
      hostRef.current.appendChild(app.canvas)
      appRef.current = app

      st.layers.static = new Container()
      st.layers.dynamic = new Container()
      app.stage.addChild(st.layers.static, st.layers.dynamic)

      layout()
      drawStatic()

      app.ticker.add((ticker) => {
        const dt = ticker.deltaMS / 1000
        st.t += dt
        const dyn = st.layers.dynamic
        dyn.removeChildren()

        // comb pulse + surge decay
        st.combPulse = Math.max(0, st.combPulse - dt * 2.2)
        st.surge = Math.max(0, st.surge - dt * 0.8)

        // breathing comb ring
        const breathe = 0.5 + 0.5 * Math.sin(st.t * 1.4)
        const ring = new Graphics()
        const ringColor = st.combPulse > 0 ? st.combColor : COLORS.comb
        ring.poly(hexPoints(st.comb.x, st.comb.y, st.comb.r + 6 + breathe * 3 + st.combPulse * 30))
          .stroke({ width: 2 + st.combPulse * 4, color: ringColor, alpha: 0.3 + st.combPulse * 0.6 })
        dyn.addChild(ring)

        // red surge overlay (rogue)
        if (st.surge > 0) {
          const surge = new Graphics()
          surge.rect(0, 0, app.screen.width, app.screen.height).fill({ color: COLORS.rogue, alpha: 0.06 * st.surge })
          dyn.addChild(surge)
        }

        // animate bees
        const g = new Graphics()
        for (const b of st.bees) {
          b.t += dt / b.dur
          let x, y
          if (b.t < 0.5) {
            // station -> comb (inbound: action is still UNDECIDED → neutral color)
            const u = b.t / 0.5
            x = lerp(b.from.x, st.comb.x, u)
            y = lerp(b.from.y, st.comb.y, u)
          } else {
            // comb -> back (outbound: now carries the Warden's real verdict color)
            const u = (b.t - 0.5) / 0.5
            x = lerp(st.comb.x, b.from.x, u)
            y = lerp(st.comb.y, b.from.y, u)
          }
          // Reveal the REAL decision exactly at the comb (the Warden's boundary).
          if (!b.flashed && b.t >= 0.5) {
            b.flashed = true
            st.combPulse = 1
            st.combColor = b.decisionColor
            st.flashes.push({ x: st.comb.x, y: st.comb.y, color: b.decisionColor, t: 0, big: b.rogue || b.decision === 'deny' })
            // DENY is blocked at the boundary: stops dead at the comb and dissipates — never returns.
            if (b.decision === 'deny') b.dead = true
          }
          if (b.dead) continue
          const col = b.t < 0.5 ? COLORS.neutral : b.decisionColor
          // trail
          g.circle(x, y, b.rogue ? 6 : 4).fill({ color: col, alpha: 0.95 })
          g.circle(x, y, b.rogue ? 12 : 8).fill({ color: col, alpha: 0.18 })
        }
        st.bees = st.bees.filter((b) => b.t < 1 && !b.dead)
        dyn.addChild(g)

        // flash rings at the comb
        const fg = new Graphics()
        for (const f of st.flashes) {
          f.t += dt * 2
          const rr = (f.big ? 60 : 28) + f.t * (f.big ? 220 : 120)
          fg.poly(hexPoints(f.x, f.y, rr)).stroke({ width: 3 * (1 - f.t), color: f.color, alpha: Math.max(0, 0.8 * (1 - f.t)) })
        }
        st.flashes = st.flashes.filter((f) => f.t < 1)
        dyn.addChild(fg)
      })

      const onResize = () => {
        layout()
        drawStatic()
      }
      window.addEventListener('resize', onResize)
      st._cleanup = () => window.removeEventListener('resize', onResize)

      const apiObj = {
        // evt is a REAL Warden decision from the backend over SSE; we only choose how to draw it.
        decision(evt) {
          const decisionColor = COLORS[evt.decision] || COLORS.allow
          const rogue = evt.rogue || String(evt.agentId || '').startsWith('rogue')
          const station = st.stations.get(rogue ? 'rogue' : evt.agentId) || st.stations.get('rogue')
          if (!station) return
          st.bees.push({ from: station, t: 0, dur: 1.1, decision: evt.decision, decisionColor, rogue, flashed: false, dead: false })
        },
        rogueSurge() {
          st.surge = 1
        },
      }
      onReady && onReady(apiObj)
    })()

    return () => {
      destroyed = true
      try {
        S.current._cleanup && S.current._cleanup()
        app.destroy(true)
      } catch {
        /* noop */
      }
    }
  }, [])

  return <div ref={hostRef} className="hive-canvas" />
}
