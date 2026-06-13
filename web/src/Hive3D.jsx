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
}
const AGENTS = ['collector-01', 'collector-02', 'collector-03', 'servicer-01', 'servicer-02', 'rogue']
const RING = 7
const CENTER = new THREE.Vector3(0, 1.2, 0)
const MAX_BEES = 180

function stationPos(id) {
  const i = AGENTS.indexOf(id)
  const idx = i < 0 ? AGENTS.length - 1 : i
  const ang = (idx / AGENTS.length) * Math.PI * 2
  return new THREE.Vector3(Math.cos(ang) * RING, 0.6, Math.sin(ang) * RING)
}

// Shared mutable FX channel between Bees (writes) and the Warden core (reads).
function makeFx() {
  return { pulse: 0, surge: 0, color: new THREE.Color(COLORS.comb) }
}

function Warden({ fx }) {
  const core = useRef()
  const ringA = useRef()
  const ringB = useRef()
  const baseColor = useMemo(() => new THREE.Color(COLORS.comb), [])
  useFrame((_, dt) => {
    fx.pulse = Math.max(0, fx.pulse - dt * 2.0)
    fx.surge = Math.max(0, fx.surge - dt * 0.6)
    const t = (typeof performance !== 'undefined' ? performance.now() : 0) / 1000
    if (core.current) {
      const s = 1 + 0.06 * Math.sin(t * 1.6) + fx.pulse * 0.5 + fx.surge * 0.4
      core.current.scale.setScalar(s)
      core.current.rotation.y += dt * 0.4
      core.current.rotation.x += dt * 0.15
      const m = core.current.material
      // blend toward the last decision color on a pulse, red on a rogue surge
      const target = fx.surge > 0.01 ? new THREE.Color(COLORS.deny) : (fx.pulse > 0.01 ? fx.color : baseColor)
      m.emissive.lerp(target, 0.2)
      m.emissiveIntensity = 1.3 + fx.pulse * 2.2 + fx.surge * 2.5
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
        return (
          <group key={id} position={p}>
            <mesh>
              <octahedronGeometry args={[0.42, 0]} />
              <meshStandardMaterial color={rogue ? 0x3a1414 : 0x1c2734} emissive={rogue ? 0xff3b3b : 0x2a3a4a} emissiveIntensity={rogue ? 0.8 : 0.3} metalness={0.4} roughness={0.5} />
            </mesh>
            {/* filament to the Warden */}
            <Filament from={p} />
          </group>
        )
      })}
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

function Bees({ apiRef, fx }) {
  const mesh = useRef()
  const bees = useRef(
    Array.from({ length: MAX_BEES }, () => ({ active: false, from: new THREE.Vector3(), t: 0, dur: 1.1, color: new THREE.Color(), hex: COLORS.allow, rogue: false }))
  )
  const cursor = useRef(0)
  const dummy = useMemo(() => new THREE.Object3D(), [])
  const tmp = useMemo(() => new THREE.Vector3(), [])

  useEffect(() => {
    const spawn = (evt) => {
      const decision = evt?.decision
      const hex = COLORS[decision] ?? COLORS.allow
      const rogue = evt?.rogue || String(evt?.agentId || '').startsWith('rogue')
      // find a free slot (round-robin reuse if saturated)
      let idx = -1
      for (let k = 0; k < MAX_BEES; k++) {
        const i = (cursor.current + k) % MAX_BEES
        if (!bees.current[i].active) { idx = i; break }
      }
      if (idx === -1) { idx = cursor.current % MAX_BEES }
      cursor.current = (idx + 1) % MAX_BEES
      const b = bees.current[idx]
      b.active = true
      b.t = 0
      b.dur = rogue ? 1.5 : 1.1
      b.hex = hex
      b.color.setHex(hex)
      b.rogue = rogue
      b.flashed = false
      b.from.copy(stationPos(rogue ? 'rogue' : evt.agentId))
    }
    apiRef.current = {
      decision: spawn,
      rogueSurge: () => { fx.surge = 1 },
    }
    return () => {
      // critical isolation: clear the ref on unmount so the SSE handler never calls into a
      // disposed scene.
      if (apiRef.current && apiRef.current.decision === spawn) apiRef.current = null
    }
  }, [apiRef, fx])

  useFrame((_, dt) => {
    const m = mesh.current
    if (!m) return
    const arr = bees.current
    for (let i = 0; i < MAX_BEES; i++) {
      const b = arr[i]
      if (!b.active) {
        dummy.position.set(0, -9999, 0)
        dummy.scale.setScalar(0.0001)
        dummy.updateMatrix()
        m.setMatrixAt(i, dummy.matrix)
        continue
      }
      b.t += dt / b.dur
      if (b.t >= 1) {
        b.active = false
        dummy.position.set(0, -9999, 0)
        dummy.scale.setScalar(0.0001)
        dummy.updateMatrix()
        m.setMatrixAt(i, dummy.matrix)
        continue
      }
      // station -> center -> station, with a vertical arc
      let u
      if (b.t < 0.5) {
        u = b.t / 0.5
        tmp.lerpVectors(b.from, CENTER, u)
      } else {
        u = (b.t - 0.5) / 0.5
        tmp.lerpVectors(CENTER, b.from, u)
        if (b.hex === COLORS.deny) tmp.x += Math.sin(u * 36) * 0.18 // repelled jitter on deny
      }
      const arc = Math.sin(b.t * Math.PI) * 1.6
      tmp.y += arc
      // crossing the Warden → pulse the core in this bee's color
      if (!b.flashed && b.t >= 0.5) {
        b.flashed = true
        fx.pulse = 1
        fx.color.setHex(b.hex)
      }
      dummy.position.copy(tmp)
      const sc = (b.rogue ? 0.26 : 0.17) * (1 + 0.3 * Math.sin(b.t * Math.PI))
      dummy.scale.setScalar(sc)
      dummy.updateMatrix()
      m.setMatrixAt(i, dummy.matrix)
      m.setColorAt(i, b.color)
    }
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  })

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, MAX_BEES]} frustumCulled={false}>
      <sphereGeometry args={[1, 14, 14]} />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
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
      <Bees apiRef={apiRef} fx={fx} />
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
