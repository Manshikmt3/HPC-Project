"use client";

import React, { useMemo, useRef, useState, Suspense } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, Stars, useTexture } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import * as THREE from "three";
import { gstime } from "../lib/satellite";
import type { Tle } from "../lib/types";
import { RotateCcw, Pause, Play } from "lucide-react";

export interface CollisionEventVisual {
  objectA: number;
  objectB: number;
  distance: number;
  riskLevel: "high" | "medium" | "low";
  timeOfClosestApproach?: number;
  relativeSpeed?: number;
  isDirectCollision?: boolean;
}

export interface GlobeProps {
  positionsRef: React.MutableRefObject<Float32Array>;
  simTimeRef: React.MutableRefObject<number>;
  snapshotSimTimeRef?: React.MutableRefObject<number>;
  count: number;
  pair: [number, number] | null;
  tles?: Tle[];
  collisionEvents?: CollisionEventVisual[];
  focusedObject?: number | null;
}

const SCALE = 1 / 1000;
const BODY_RADIUS = 6.371;

/* ══════════════════════════════════════════════════════════════════
   1. EARTH — Full 360° Sphere with Realistic NASA Blue Marble Map,
      Rotating Cloud Layer, and Atmospheric Limb Glow
══════════════════════════════════════════════════════════════════ */
function EarthSphere({
  simTimeRef,
  isPaused,
}: {
  simTimeRef: React.MutableRefObject<number>;
  isPaused: boolean;
}) {
  const earthGroupRef = useRef<THREE.Group>(null);
  const cloudMeshRef  = useRef<THREE.Mesh>(null);

  // Load equirectangular 2:1 textures (360° x 180°)
  const [earthMap, cloudsMap] = useTexture([
    "/textures/earth_equirect.jpg",
    "/textures/earth_clouds.png",
  ]);

  useFrame(() => {
    if (!earthGroupRef.current) return;
    if (!isPaused) {
      // Physically accurate Earth sidereal rotation based on simulation time
      const gst = gstime(new Date(simTimeRef.current));
      earthGroupRef.current.rotation.y = gst;

      // Dynamic clouds drift slightly faster than Earth rotation
      if (cloudMeshRef.current) {
        cloudMeshRef.current.rotation.y += 0.00025;
      }
    }
  });

  return (
    <group ref={earthGroupRef}>
      {/* ── Main 360° Earth Globe ── */}
      <mesh castShadow receiveShadow>
        <sphereGeometry args={[BODY_RADIUS, 128, 128]} />
        <meshStandardMaterial
          map={earthMap}
          roughness={0.65}
          metalness={0.05}
        />
      </mesh>

      {/* ── Semi-transparent Rotating Cloud Deck (DepthWrite=false prevents clipping) ── */}
      <mesh ref={cloudMeshRef}>
        <sphereGeometry args={[BODY_RADIUS * 1.012, 128, 128]} />
        <meshStandardMaterial
          map={cloudsMap}
          transparent
          opacity={0.38}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          roughness={1.0}
        />
      </mesh>

      {/* ── Atmospheric Rim Glow (Sky Blue) ── */}
      <mesh>
        <sphereGeometry args={[BODY_RADIUS * 1.025, 64, 64]} />
        <meshBasicMaterial
          color="#38bdf8"
          transparent
          opacity={0.16}
          side={THREE.BackSide}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* ── Outer Exosphere Haze ── */}
      <mesh>
        <sphereGeometry args={[BODY_RADIUS * 1.06, 48, 48]} />
        <meshBasicMaterial
          color="#1e40af"
          transparent
          opacity={0.05}
          side={THREE.BackSide}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

/* ── Fallback Wireframe while textures stream in ── */
function EarthFallback() {
  const meshRef = useRef<THREE.Mesh>(null);

  useFrame(() => {
    if (meshRef.current) meshRef.current.rotation.y += 0.005;
  });

  return (
    <mesh ref={meshRef}>
      <sphereGeometry args={[BODY_RADIUS, 32, 32]} />
      <meshBasicMaterial color="#38bdf8" wireframe transparent opacity={0.35} />
    </mesh>
  );
}

/* ══════════════════════════════════════════════════════════════════
   Camera Focus Controller for Conjunction Tracking
══════════════════════════════════════════════════════════════════ */
function CameraFocusController({
  positionsRef,
  pair,
  focusedObject,
  controlsRef,
}: {
  positionsRef: React.MutableRefObject<Float32Array>;
  pair: [number, number] | null;
  focusedObject: number | null | undefined;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  const targetVec = useRef(new THREE.Vector3(0, 0, 0));
  const isFocusing = useRef(false);

  useFrame(({ camera }) => {
    if (!controlsRef.current) return;

    let targetIdx: number | null = null;
    if (pair) targetIdx = pair[0];
    else if (typeof focusedObject === 'number' && focusedObject >= 0) targetIdx = focusedObject;

    if (targetIdx !== null) {
      const src = positionsRef.current;
      const o = targetIdx * 3;
      if (src && o + 2 < src.length) {
        const x = src[o], y = src[o + 1], z = src[o + 2];
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          const sx = x * SCALE, sy = z * SCALE, sz = -y * SCALE;
          targetVec.current.set(sx, sy, sz);
          isFocusing.current = true;
        } else {
          isFocusing.current = false;
        }
      } else {
        isFocusing.current = false;
      }
    } else {
      isFocusing.current = false;
    }

    if (isFocusing.current) {
      // Smoothly lerp OrbitControls target to focused satellite position
      controlsRef.current.target.lerp(targetVec.current, 0.08);

      // Maintain a safe camera distance (approx 4.5 units from target)
      const dist = camera.position.distanceTo(controlsRef.current.target);
      if (dist > 7.0) {
        const dir = new THREE.Vector3().subVectors(camera.position, controlsRef.current.target).normalize();
        const desiredPos = new THREE.Vector3().copy(controlsRef.current.target).addScaledVector(dir, 6.0);
        camera.position.lerp(desiredPos, 0.05);
      }
    }
  });

  return null;
}

/* ══════════════════════════════════════════════════════════════════
   Satellite Point Cloud & Highlighted Conjunction Pairs
══════════════════════════════════════════════════════════════════ */
function SatelliteFleet({
  positionsRef,
  count,
  pair,
  collisionEvents = [],
}: {
  positionsRef: React.MutableRefObject<Float32Array>;
  count: number;
  pair: [number, number] | null;
  collisionEvents?: CollisionEventVisual[];
}) {
  const pointsRef = useRef<THREE.Points>(null);
  const markerARef = useRef<THREE.Mesh>(null);
  const markerBRef = useRef<THREE.Group>(null);
  const lineRef = useRef<THREE.Line>(null);
  const multiLinesRef = useRef<THREE.LineSegments>(null);

  const selectedLineObj = useMemo(
    () =>
      new THREE.Line(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({
          color: "#ef4444",
          linewidth: 2,
          transparent: true,
          opacity: 0.95,
        })
      ),
    []
  );

  const sceneBuffer = useMemo(() => new Float32Array(count * 3), [count]);

  const dotColor = "#93c5fd";

  // Max 32 simultaneous conjunction visual lines
  const multiLinePositions = useMemo(() => new Float32Array(32 * 6), []);
  const multiLineColors = useMemo(() => new Float32Array(32 * 6), []);

  useFrame(() => {
    if (!pointsRef.current) return;

    const src = positionsRef.current;
    const posAttr = pointsRef.current.geometry.attributes.position as THREE.BufferAttribute;
    const dst = posAttr.array as Float32Array;
    const n = Math.min(count, Math.floor(src.length / 3));

    let posA: [number, number, number] | null = null;
    let posB: [number, number, number] | null = null;
    let validPointCount = 0;

    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const x = src[o], y = src[o + 1], z = src[o + 2];

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }

      const sx = x * SCALE, sy = z * SCALE, sz = -y * SCALE;
      const pointOffset = validPointCount * 3;
      dst[pointOffset] = sx;
      dst[pointOffset + 1] = sy;
      dst[pointOffset + 2] = sz;
      validPointCount += 1;
      if (pair) {
        if (i === pair[0]) posA = [sx, sy, sz];
        if (i === pair[1]) posB = [sx, sy, sz];
      }
    }
    pointsRef.current.geometry.setDrawRange(0, validPointCount);
    posAttr.needsUpdate = true;

    if (markerARef.current) {
      if (posA) {
        markerARef.current.position.set(...posA);
        markerARef.current.visible = true;
      } else {
        markerARef.current.visible = false;
      }
    }

    if (markerBRef.current) {
      if (posB) {
        markerBRef.current.position.set(...posB);
        markerBRef.current.visible = true;
      } else {
        markerBRef.current.visible = false;
      }
    }

    if (lineRef.current) {
      if (posA && posB) {
        lineRef.current.geometry.setFromPoints([
          new THREE.Vector3(...posA),
          new THREE.Vector3(...posB),
        ]);
        lineRef.current.visible = true;
      } else {
        lineRef.current.visible = false;
      }
    }

    // Update multi-collision visual lines
    if (multiLinesRef.current && collisionEvents && collisionEvents.length > 0) {
      const maxLines = Math.min(32, collisionEvents.length);
      const geom = multiLinesRef.current.geometry;
      const linePos = geom.attributes.position.array as Float32Array;
      const lineCols = geom.attributes.color.array as Float32Array;

      let validSegments = 0;
      for (let e = 0; e < maxLines; e++) {
        const ev = collisionEvents[e];
        const oA = ev.objectA * 3;
        const oB = ev.objectB * 3;

        if (
          oA + 2 < src.length &&
          oB + 2 < src.length &&
          Number.isFinite(src[oA]) &&
          Number.isFinite(src[oA + 1]) &&
          Number.isFinite(src[oA + 2]) &&
          Number.isFinite(src[oB]) &&
          Number.isFinite(src[oB + 1]) &&
          Number.isFinite(src[oB + 2])
        ) {
          const xA = src[oA] * SCALE, yA = src[oA + 2] * SCALE, zA = -src[oA + 1] * SCALE;
          const xB = src[oB] * SCALE, yB = src[oB + 2] * SCALE, zB = -src[oB + 1] * SCALE;

          const pIdx = validSegments * 6;
          linePos[pIdx] = xA; linePos[pIdx + 1] = yA; linePos[pIdx + 2] = zA;
          linePos[pIdx + 3] = xB; linePos[pIdx + 4] = yB; linePos[pIdx + 5] = zB;

          // Color by risk: High = Red, Med = Amber, Low = Emerald
          const cr = ev.riskLevel === 'high' ? 0.94 : ev.riskLevel === 'medium' ? 0.96 : 0.06;
          const cg = ev.riskLevel === 'high' ? 0.27 : ev.riskLevel === 'medium' ? 0.62 : 0.72;
          const cb = ev.riskLevel === 'high' ? 0.27 : ev.riskLevel === 'medium' ? 0.04 : 0.51;

          lineCols[pIdx] = cr; lineCols[pIdx + 1] = cg; lineCols[pIdx + 2] = cb;
          lineCols[pIdx + 3] = cr; lineCols[pIdx + 4] = cg; lineCols[pIdx + 5] = cb;

          validSegments++;
        }
      }

      for (let p = validSegments * 6; p < 32 * 6; p++) {
        linePos[p] = 0;
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.color.needsUpdate = true;
      multiLinesRef.current.visible = validSegments > 0;
    } else if (multiLinesRef.current) {
      multiLinesRef.current.visible = false;
    }
  });

  const markerAColor = "#38bdf8";

  return (
    <>
      <points ref={pointsRef} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[sceneBuffer, 3]} />
        </bufferGeometry>
        <pointsMaterial
          size={0.088}
          color={dotColor}
          transparent
          opacity={0.88}
          sizeAttenuation
        />
      </points>

      {/* Primary Target Marker A (Solid Cyan Core) */}
      <mesh ref={markerARef} visible={false}>
        <sphereGeometry args={[0.16, 16, 16]} />
        <meshBasicMaterial color={markerAColor} />
      </mesh>

      {/* Primary Target Marker B (Outer Wireframe Halo + Core so overlapping pairs stay distinguishable) */}
      <group ref={markerBRef} visible={false}>
        <mesh>
          <sphereGeometry args={[0.28, 12, 12]} />
          <meshBasicMaterial color="#ef4444" wireframe transparent opacity={0.95} />
        </mesh>
        <mesh>
          <sphereGeometry args={[0.1, 12, 12]} />
          <meshBasicMaterial color="#fb7185" />
        </mesh>
      </group>

      {/* Selected Pair Conjunction Link Line */}
      <primitive object={selectedLineObj} ref={lineRef} />

      {/* Multi-Pair Risk Colored Conjunction Segments */}
      <lineSegments ref={multiLinesRef} visible={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[multiLinePositions, 3]} />
          <bufferAttribute attach="attributes-color" args={[multiLineColors, 3]} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors transparent opacity={0.75} linewidth={1.5} />
      </lineSegments>
    </>
  );
}

/* ══════════════════════════════════════════════════════════════════
   4. MAIN GLOBE CANVAS COMPONENT
══════════════════════════════════════════════════════════════════ */
export default function Globe({
  positionsRef,
  simTimeRef,
  snapshotSimTimeRef,
  count,
  pair,
  tles = [],
  collisionEvents = [],
  focusedObject = null,
}: GlobeProps) {
  const [isPaused, setIsPaused] = useState(false);
  const [pairTelemetry, setPairTelemetry] = useState<{
    distKm: number | null;
    simTimeIso: string | null;
  }>({ distKm: null, simTimeIso: null });
  const controlsRef = useRef<OrbitControlsImpl>(null);

  React.useEffect(() => {
    if (!pair) {
      setPairTelemetry({ distKm: null, simTimeIso: null });
      return;
    }
    const updateTelemetry = () => {
      const src = positionsRef.current;
      const oA = pair[0] * 3;
      const oB = pair[1] * 3;
      let distKm: number | null = null;
      if (src && oA + 2 < src.length && oB + 2 < src.length) {
        const xA = src[oA], yA = src[oA + 1], zA = src[oA + 2];
        const xB = src[oB], yB = src[oB + 1], zB = src[oB + 2];
        if (
          Number.isFinite(xA) && Number.isFinite(yA) && Number.isFinite(zA) &&
          Number.isFinite(xB) && Number.isFinite(yB) && Number.isFinite(zB)
        ) {
          const dx = xA - xB;
          const dy = yA - yB;
          const dz = zA - zB;
          distKm = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
      }
      const ts = snapshotSimTimeRef?.current ?? 0;
      const simTimeIso = ts > 0 ? new Date(ts).toISOString().replace(".000Z", "Z") : null;
      setPairTelemetry({ distKm, simTimeIso });
    };
    updateTelemetry();
    const timer = window.setInterval(updateTelemetry, 250);
    return () => window.clearInterval(timer);
  }, [pair, positionsRef, simTimeRef, snapshotSimTimeRef]);

  /* Reset camera position & OrbitControls target */
  const handleResetCamera = () => {
    if (controlsRef.current) {
      controlsRef.current.reset();
    }
  };

  return (
    <div
      style={{
        backgroundColor: "var(--globe-space)",
        borderColor: "var(--panel-border)",
      }}
      className="relative w-full h-full min-h-[460px] rounded-xl overflow-hidden border backdrop-blur-md themed-transition"
    >
      <Canvas
        camera={{ position: [0, 4, 19], fov: 45, near: 0.1, far: 1000 }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
        }}
      >
        {/* ── 360° Omnidirectional Balanced Lighting ── */}
        <ambientLight
          intensity={0.72}
          color="#e0f2fe"
        />

        <directionalLight position={[18, 10, 16]} intensity={1.45} color="#fff8f0" />
        <directionalLight position={[-18, -6, -16]} intensity={0.6} color="#e0f2fe" />
        <directionalLight position={[0, 20, 0]} intensity={0.35} color="#ffffff" />

        {/* ── Background Deep Starfield ── */}
        <Stars
          radius={80}
          depth={40}
          count={1800}
          factor={4}
          saturation={0}
          fade
          speed={0.4}
        />

        {/* ── Earth globe and satellites ── */}
        <Suspense fallback={<EarthFallback />}>
          <EarthSphere simTimeRef={simTimeRef} isPaused={isPaused} />
        </Suspense>

        {/* ── Real-Time Satellite Fleet Ephemeris ── */}
        <SatelliteFleet
          positionsRef={positionsRef}
          count={count}
          pair={pair}
          collisionEvents={collisionEvents}
        />

        {/* ── Camera Focus Controller ── */}
        <CameraFocusController
          positionsRef={positionsRef}
          pair={pair}
          focusedObject={focusedObject}
          controlsRef={controlsRef}
        />

        {/* ── Smooth Interactive Orbit Controls with Boundaries ── */}
        <OrbitControls
          ref={controlsRef}
          enablePan={false}
          minDistance={8.5}
          maxDistance={45}
          rotateSpeed={0.65}
          zoomSpeed={0.85}
          autoRotate={false}
          target={[0, 0, 0]}
          enableDamping
          dampingFactor={0.05}
        />
      </Canvas>

      {/* ── Top-Left Frame HUD Badge ── */}
      <div
        style={{
          backgroundColor: "var(--panel-bg)",
          borderColor: "var(--panel-border)",
          color: "var(--accent)",
        }}
        className="absolute top-3 left-3 flex items-center gap-2 px-2.5 py-1 rounded-md border text-[11px] font-mono themed-transition backdrop-blur-md pointer-events-none select-none"
      >
        <span
          style={{ backgroundColor: "var(--accent)" }}
          className="h-1.5 w-1.5 rounded-full animate-pulse"
        />
        TEME POSITIONS · GST EARTH ORIENTATION
      </div>

      {/* ── Bottom-Right Scale/Interaction HUD ── */}
      <div
        style={{
          backgroundColor: "var(--panel-bg)",
          borderColor: "var(--panel-border)",
          color: "var(--text-dim)",
        }}
        className="absolute bottom-3 right-3 text-[11px] font-mono px-2.5 py-1 rounded-md border themed-transition backdrop-blur-md pointer-events-none select-none hidden sm:block"
      >
        Drag to rotate · Scroll to zoom
      </div>

      {/* ── Bottom-Center Interactive Controls (Pause/Resume & Reset Camera) ── */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 select-none">
        <button
          onClick={(e) => {
            e.stopPropagation();
            setIsPaused((p) => !p);
          }}
          aria-label={isPaused ? "Resume rotation" : "Pause rotation"}
          style={{
            backgroundColor: "var(--panel-bg)",
            borderColor: "var(--panel-border)",
            color: "var(--accent)",
          }}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-mono backdrop-blur-md hover:brightness-125 active:scale-95 transition-all cursor-pointer themed-transition shadow-lg"
        >
          {isPaused ? (
            <>
              <Play className="h-3 w-3" />
              <span>Resume</span>
            </>
          ) : (
            <>
              <Pause className="h-3 w-3" />
              <span>Pause</span>
            </>
          )}
        </button>

        <button
          onClick={(e) => {
            e.stopPropagation();
            handleResetCamera();
          }}
          aria-label="Reset 3D camera"
          style={{
            backgroundColor: "var(--panel-bg)",
            borderColor: "var(--panel-border)",
            color: "var(--text-dim)",
          }}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-mono backdrop-blur-md hover:brightness-125 active:scale-95 transition-all cursor-pointer themed-transition shadow-lg"
        >
          <RotateCcw className="h-3 w-3" />
          <span>Reset</span>
        </button>
      </div>

      {/* ── Top-Right Target Conjunction Alert ── */}
      {pair && (
        <div className="absolute top-3 right-3 max-w-xs rounded-md bg-rose-950/90 backdrop-blur-md border border-rose-500/40 px-3 py-1.5 text-[11px] font-mono text-rose-200 pointer-events-none select-none space-y-0.5">
          <div className="flex items-center gap-1.5 font-semibold text-rose-300">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400 animate-pulse" />
            <span>
              {tles[pair[0]]?.name || `SAT #${pair[0]}`} ({tles[pair[0]]?.noradId || pair[0]}) ↔{" "}
              {tles[pair[1]]?.name || `SAT #${pair[1]}`} ({tles[pair[1]]?.noradId || pair[1]})
            </span>
          </div>
          <div className="text-[10px] text-rose-200/90">
            Current proximity:{" "}
            <span className="font-bold text-white">
              {pairTelemetry.distKm !== null ? `${pairTelemetry.distKm.toFixed(3)} km` : "—"}
            </span>
            {pairTelemetry.simTimeIso ? ` · ${pairTelemetry.simTimeIso}` : ""}
          </div>
        </div>
      )}
    </div>
  );
}
