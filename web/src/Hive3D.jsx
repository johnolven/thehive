import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { OrbitControls, Stars } from '@react-three/drei'
import { EffectComposer, Bloom } from '@react-three/postprocessing'
import * as THREE from 'three'

// THE HIVE — 3D View (isolated bonus tab). Renders the SAME live data as the 2D hive:
// every Warden decision becomes a bee that flies from its agent station through the central
// Warden core; color = decision (green allow / amber escalate / red deny); bloom adds depth.
// Fully self-contained — exposes an imperative api via apiRef that App feeds from the SSE stream.

const COLORS = {
  allow: 0x36d399,
  escalate: 0xf6b73c,
  deny: 0xff4d4d,
  comb: 0xf6b73c,
  neutral: 0xdfe7ef, // inbound, pre-decision (undecided action en route to the Warden)
  appeal: 0xa76eff, // appeals-01 — governed negotiation (violet)
}
const AGENTS = ['collector-01', 'collector-02', 'collector-03', 'servicer-01', 'servicer-02', 'rogue', 'appeals']
const RING = 7
const CENTER = new THREE.Vector3(0, 1.2, 0) // the Warden core centroid — beams anchor here exactly
// human-review inbox (overturn target): in the open gap between collector-01 (0°) and appeals
// (-51°), pushed just outside the ring and slightly elevated so it never overlaps a station.
const INBOX = (() => {
  const a = (-25.7 * Math.PI) / 180
  const r = RING * 1.3
  return new THREE.Vector3(Math.cos(a) * r, 1.4, Math.sin(a) * r)
})()
const MAX_BEAMS = 96

function stationPos(id) {
  const i = AGENTS.indexOf(id)
  const idx = i < 0 ? AGENTS.length - 1 : i
  const ang = (idx / AGENTS.length) * Math.PI * 2
  return new THREE.Vector3(Math.cos(ang) * RING, 0.6, Math.sin(ang) * RING)
}

// Shared mutable FX channel between Beams (writes) and the Warden core (reads).
function makeFx() {
  return { pulse: 0, surge: 0, deliberate: 0, color: new THREE.Color(COLORS.comb) }
}

function Warden({ fx }) {
  const core = useRef()
  const ringA = useRef()
  const ringB = useRef()
  const baseColor = useMemo(() => new THREE.Color(COLORS.comb), [])
  const amber = useMemo(() => new THREE.Color(COLORS.escalate), [])
  useFrame((_, dt) => {
    fx.pulse = Math.max(0, fx.pulse - dt * 2.0)
    fx.surge = Math.max(0, fx.surge - dt * 0.6)
    fx.deliberate = Math.max(0, fx.deliberate - dt)
    const t = (typeof performance !== 'undefined' ? performance.now() : 0) / 1000
    if (core.current) {
      const delib = fx.deliberate > 0.01 ? (0.5 + 0.5 * Math.sin(t * 9)) : 0
      const s = 1 + 0.06 * Math.sin(t * 1.6) + fx.pulse * 0.5 + fx.surge * 0.4 + delib * 0.15
      core.current.scale.setScalar(s)
      core.current.rotation.y += dt * 0.4
      core.current.rotation.x += dt * 0.15
      const m = core.current.material
      // blend toward the last decision color on a pulse, red on a rogue surge, amber while deliberating
      const target = fx.surge > 0.01 ? new THREE.Color(COLORS.deny)
        : fx.pulse > 0.01 ? fx.color
        : delib > 0 ? amber
        : baseColor
      m.emissive.lerp(target, 0.2)
      m.emissiveIntensity = 1.3 + fx.pulse * 2.2 + fx.surge * 2.5 + delib * 1.4
    }
    if (ringA.current) ringA.current.rotation.z += dt * 0.6
    if (ringB.current) {
      ringB.current.rotation.x += dt * 0.5
      ringB.current.rotation.y += dt * 0.3
    }
  })
  return (
    <group position={CENTER}>
      <mesh ref={core}>
        <icosahedronGeometry args={[1.25, 1]} />
        <meshStandardMaterial color={0x120e04} emissive={COLORS.comb} emissiveIntensity={1.4} metalness={0.3} roughness={0.4} flatShading />
      </mesh>
      <mesh ref={ringA}>
        <torusGeometry args={[2.1, 0.045, 16, 90]} />
        <meshBasicMaterial color={COLORS.comb} toneMapped={false} />
      </mesh>
      <mesh ref={ringB}>
        <torusGeometry args={[2.6, 0.03, 16, 90]} />
        <meshBasicMaterial color={0xffd27a} toneMapped={false} transparent opacity={0.7} />
      </mesh>
      <pointLight color={COLORS.comb} intensity={2.2} distance={20} />
    </group>
  )
}

function Stations() {
  return (
    <group>
      {AGENTS.map((id) => {
        const p = stationPos(id)
        const rogue = id === 'rogue'
        const appeals = id === 'appeals'
        const body = rogue ? 0x3a1414 : appeals ? 0x241a3a : 0x1c2734
        const emis = rogue ? 0xff3b3b : appeals ? COLORS.appeal : 0x2a3a4a
        return (
          <group key={id} position={p}>
            <mesh>
              <octahedronGeometry args={[0.42, 0]} />
              <meshStandardMaterial color={body} emissive={emis} emissiveIntensity={rogue ? 0.8 : appeals ? 0.7 : 0.3} metalness={0.4} roughness={0.5} />
            </mesh>
            {/* filament to the Warden */}
            <Filament from={p} />
          </group>
        )
      })}
      {/* human-review inbox marker — a DESTINATION INDICATOR, not a control: a translucent
          holographic target (wireframe cage + flat ring), so it never reads as a clickable object.
          The real approve/deny lives in the inbox column. */}
      <group position={INBOX}>
        <mesh>
          <boxGeometry args={[0.7, 0.5, 0.7]} />
          <meshBasicMaterial color={0x4a6a9a} wireframe transparent opacity={0.45} toneMapped={false} />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.75, 0.02, 8, 48]} />
          <meshBasicMaterial color={0x6a86ad} transparent opacity={0.5} toneMapped={false} />
        </mesh>
      </group>
    </group>
  )
}

function Filament({ from }) {
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const local = CENTER.clone().sub(from) // line drawn in the station's local space
    g.setFromPoints([new THREE.Vector3(0, 0, 0), local])
    return g
  }, [from])
  return (
    <line geometry={geo}>
      <lineBasicMaterial color={0x2c3a48} transparent opacity={0.35} toneMapped={false} />
    </line>
  )
}

// Beams = the core metaphor: every REAL Warden decision (over SSE) routes as a thin beam from its
// agent to the Warden's exact centroid. It flows NEUTRAL inbound (undecided); the verdict color is
// revealed at the Warden (green allow / amber escalate / red deny). Allow/escalate return colored
// toward the agent (authorized); DENY stops dead at the centroid and dissipates there (blocked at
// the boundary, never reaching its destination). Rendered as one GPU LineSegments buffer (a bright
// "comet" head + dim tail), so it reads as a deliberate beam, not a placeholder ball.
const COMET = 0.34 // comet length as a fraction of the agent→Warden channel

function Beams({ apiRef, fx }) {
  const beams = useRef(Array.from({ length: MAX_BEAMS }, () => ({ active: false, from: new THREE.Vector3() })))
  const cursor = useRef(0)
  const appealQueue = useRef([]) // indices of in-flight appeal beams awaiting a ruling (FIFO)
  const posAttr = useMemo(() => new THREE.BufferAttribute(new Float32Array(MAX_BEAMS * 2 * 3), 3), [])
  const colAttr = useMemo(() => new THREE.BufferAttribute(new Float32Array(MAX_BEAMS * 2 * 3), 3), [])
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', posAttr)
    g.setAttribute('color', colAttr)
    return g
  }, [posAttr, colAttr])
  const tip = useMemo(() => new THREE.Vector3(), [])
  const tail = useMemo(() => new THREE.Vector3(), [])
  const c = useMemo(() => new THREE.Color(), [])

  useEffect(() => {
    const spawn = (evt) => {
      const decision = evt?.decision || 'allow'
      const hex = COLORS[decision] ?? COLORS.allow
      const rogue = evt?.rogue || String(evt?.agentId || '').startsWith('rogue')
      let idx = -1
      for (let k = 0; k < MAX_BEAMS; k++) {
        const i = (cursor.current + k) % MAX_BEAMS
        if (!beams.current[i].active) { idx = i; break }
      }
      if (idx === -1) idx = cursor.current % MAX_BEAMS
      cursor.current = (idx + 1) % MAX_BEAMS
      const b = beams.current[idx]
      b.active = true
      b.appeal = false // recycled slot may have held an appeal beam — reset
      b.t = 0
      b.dur = rogue ? 1.7 : 1.25
      b.decision = decision
      b.hex = hex
      b.hit = false
      b.dieT = 0
      b.from.copy(stationPos(rogue ? 'rogue' : evt.agentId))
    }
    const freeSlot = () => {
      for (let k = 0; k < MAX_BEAMS; k++) {
        const i = (cursor.current + k) % MAX_BEAMS
        if (!beams.current[i].active) return i
      }
      return cursor.current % MAX_BEAMS
    }
    const spawnAppeal = () => {
      const idx = freeSlot()
      cursor.current = (idx + 1) % MAX_BEAMS
      const b = beams.current[idx]
      b.active = true; b.appeal = true; b.t = 0; b.inDur = 0.95
      b.arrived = false; b.status = null; b.dieT = 0; b.outT = 0
      b.from.copy(stationPos('appeals'))
      appealQueue.current.push(idx)
    }
    // Multi-Agent Appeals — mirrors decision(); evt.status is the REAL Warden ruling.
    const appeal = (evt) => {
      if (evt?.status === 'filed') {
        spawnAppeal()
        fx.deliberate = 1.6
      } else if (evt?.status === 'upheld' || evt?.status === 'overturned') {
        const idx = appealQueue.current.shift()
        const b = idx != null ? beams.current[idx] : null
        if (b && b.active && b.appeal && !b.status) { b.status = evt.status; b.arrived = true }
        fx.deliberate = 0
        fx.pulse = 1
        fx.color.setHex(evt.status === 'upheld' ? COLORS.deny : COLORS.escalate)
      }
    }
    apiRef.current = { decision: spawn, rogueSurge: () => { fx.surge = 1 }, appeal }
    return () => {
      // isolation: clear the ref on unmount so the SSE handler never calls a disposed scene.
      if (apiRef.current && apiRef.current.decision === spawn) apiRef.current = null
    }
  }, [apiRef, fx])

  const pos = posAttr.array
  const col = colAttr.array
  const hide = (o) => { for (let k = 0; k < 6; k++) { pos[o + k] = 0; col[o + k] = 0 } }
  const write = (o, hex, alpha) => {
    c.setHex(hex)
    pos[o] = tail.x; pos[o + 1] = tail.y; pos[o + 2] = tail.z
    pos[o + 3] = tip.x; pos[o + 4] = tip.y; pos[o + 5] = tip.z
    const aT = alpha * 0.12 // dim trailing end
    col[o] = c.r * aT; col[o + 1] = c.g * aT; col[o + 2] = c.b * aT
    col[o + 3] = c.r * alpha; col[o + 4] = c.g * alpha; col[o + 5] = c.b * alpha // bright head
  }

  useFrame((_, dt) => {
    for (let i = 0; i < MAX_BEAMS; i++) {
      const b = beams.current[i]
      const o = i * 6
      if (!b.active) { hide(o); continue }

      // ---- appeal beams (violet): filed → deliberate (hold) → ruling ----
      if (b.appeal) {
        b.t += dt
        if (!b.status && !b.arrived) {
          // inbound: agent (appeals-01) → Warden centroid
          const u = Math.min(1, b.t / b.inDur)
          tip.lerpVectors(b.from, CENTER, u)
          tail.lerpVectors(b.from, CENTER, Math.max(0, u - COMET))
          write(o, COLORS.appeal, 0.6 + 0.4 * u)
          if (u >= 1) { b.arrived = true; b.t = 0 }
        } else if (!b.status) {
          // holding at the centroid while the Warden deliberates
          tip.copy(CENTER)
          tail.lerpVectors(CENTER, b.from, COMET * 0.5)
          write(o, COLORS.appeal, 0.55 + 0.35 * Math.sin(b.t * 9))
        } else if (b.status === 'upheld') {
          // upheld → dissipate at the centroid (denial stands; policy immutable)
          b.dieT += dt
          const q = Math.min(1, b.dieT / 0.6)
          tip.copy(CENTER)
          tail.lerpVectors(CENTER, b.from, (1 - q) * COMET)
          write(o, COLORS.deny, 1 - q)
          if (b.dieT > 0.6) { b.active = false; b.appeal = false; hide(o) }
        } else {
          // overturned → travel from the centroid out to the human-review inbox (amber)
          b.outT += dt
          const uo = Math.min(1, b.outT / 0.9)
          tip.lerpVectors(CENTER, INBOX, uo)
          tail.lerpVectors(CENTER, INBOX, Math.max(0, uo - COMET))
          write(o, COLORS.escalate, 1)
          if (b.outT > 1.1) { b.active = false; b.appeal = false; hide(o) }
        }
        continue
      }

      b.t += dt
      const p = b.t / b.dur
      if (p < 0.5) {
        // inbound — undecided → neutral, flowing agent → Warden centroid
        const u = p / 0.5
        tip.lerpVectors(b.from, CENTER, u)
        tail.lerpVectors(b.from, CENTER, Math.max(0, u - COMET))
        write(o, COLORS.neutral, 0.55 + 0.45 * u)
        continue
      }
      // verdict revealed exactly at the Warden centroid
      if (!b.hit) { b.hit = true; fx.pulse = 1; fx.color.setHex(b.hex) }
      if (b.decision === 'deny') {
        // blocked at the boundary: stop dead at the centroid and dissipate there
        b.dieT += dt
        const q = Math.min(1, b.dieT / 0.5)
        tip.copy(CENTER)
        tail.lerpVectors(CENTER, b.from, (1 - q) * COMET) // stub collapses into the centroid
        write(o, COLORS.deny, 1 - q)
        if (b.dieT > 0.5) { b.active = false; hide(o) }
      } else {
        // authorized: the verdict-colored beam returns Warden → agent
        const u = (p - 0.5) / 0.5
        if (u >= 1) { b.active = false; hide(o); continue }
        tip.lerpVectors(CENTER, b.from, u)
        tail.lerpVectors(CENTER, b.from, Math.max(0, u - COMET))
        write(o, b.hex, 1)
      }
    }
    posAttr.needsUpdate = true
    colAttr.needsUpdate = true
  })

  return (
    <lineSegments geometry={geo} frustumCulled={false}>
      <lineBasicMaterial vertexColors transparent toneMapped={false} blending={THREE.AdditiveBlending} depthWrite={false} />
    </lineSegments>
  )
}

function Scene({ apiRef }) {
  const fx = useMemo(makeFx, [])
  // seed with recent events so the scene isn't empty on first open
  useEffect(() => {
    let alive = true
    fetch('/api/state')
      .then((r) => r.json())
      .then((s) => {
        if (!alive || !apiRef.current) return
        for (const evt of (s.recentEvents || []).filter((e) => e.type === 'decision')) {
          apiRef.current.decision(evt.payload)
        }
      })
      .catch(() => {})
    return () => { alive = false }
  }, [apiRef])
  return (
    <>
      <color attach="background" args={[0x07090e]} />
      <fog attach="fog" args={[0x07090e, 14, 34]} />
      <ambientLight intensity={0.35} />
      <directionalLight position={[6, 10, 6]} intensity={0.5} />
      <Stars radius={60} depth={30} count={1800} factor={3} saturation={0} fade speed={0.5} />
      {/* faint ground grid for depth */}
      <gridHelper args={[40, 40, 0x16202c, 0x0e151d]} position={[0, -0.01, 0]} />
      <Warden fx={fx} />
      <Stations />
      <Beams apiRef={apiRef} fx={fx} />
      <OrbitControls enablePan={false} enableDamping dampingFactor={0.08} minDistance={8} maxDistance={26} autoRotate autoRotateSpeed={0.5} target={[0, 1, 0]} />
      <EffectComposer disableNormalPass>
        <Bloom intensity={0.9} luminanceThreshold={0.2} luminanceSmoothing={0.3} mipmapBlur />
      </EffectComposer>
    </>
  )
}

export default function Hive3D({ apiRef }) {
  return (
    <div className="hive-canvas">
      <Canvas camera={{ position: [0, 7, 16], fov: 50 }} dpr={[1, 1.8]} gl={{ antialias: true, powerPreference: 'high-performance' }}>
        <Scene apiRef={apiRef} />
      </Canvas>
      <div className="threed-tag">3D · same live Warden decisions · drag to orbit</div>
    </div>
  )
}
