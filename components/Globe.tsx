"use client";

import React, { useEffect, useMemo, useRef, useState, Suspense } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Html, OrbitControls, Stars, useTexture } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import * as THREE from "three";
import { gstime, propagate, twoline2satrec } from "../lib/satellite";
import type { RiskLevel, Tle } from "../lib/types";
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
const MAX_MULTI_EVENTS = 32;
const MAX_PAIRS_PER_RISK = 4;

const RISK_HEX: Record<RiskLevel, string> = {
  high: "#f43f5e",
  medium: "#f59e0b",
  low: "#2dd4bf",
};

const ORBIT_PRIMARY_A = "#38bdf8";
const ORBIT_PRIMARY_B = "#fbbf24";

const RISK_PRIORITY: Record<RiskLevel, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Compute an exact SGP4 orbit loop or trajectory arc in Three.js scene coordinates.
 */
function computeOrbitPositions(
  tle: Tle,
  centerTimeMs: number,
  segments = 128,
  fractionOfPeriod = 1.0
): Float32Array | null {
  try {
    const satrec = twoline2satrec(tle.line1, tle.line2);
    if (!satrec || satrec.error !== 0) return null;

    const meanMotion = satrec.no; // rad/min
    const rawPeriodMin = meanMotion > 0 ? (2 * Math.PI) / meanMotion : 95;
    const periodMin = Math.min(1500, Math.max(45, rawPeriodMin));
    const spanMs = periodMin * 60_000 * fractionOfPeriod;
    const startMs = centerTimeMs - spanMs * 0.5;

    const coords: number[] = [];
    for (let i = 0; i <= segments; i++) {
      const tMs = startMs + (i / segments) * spanMs;
      const posVel = propagate(satrec, new Date(tMs));
      if (
        posVel &&
        posVel.position &&
        typeof posVel.position !== "boolean" &&
        Number.isFinite(posVel.position.x) &&
        Number.isFinite(posVel.position.y) &&
        Number.isFinite(posVel.position.z)
      ) {
        const p = posVel.position;
        coords.push(p.x * SCALE, p.z * SCALE, -p.y * SCALE);
      }
    }

    return coords.length >= 6 ? new Float32Array(coords) : null;
  } catch {
    return null;
  }
}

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
  userInteractingRef,
  transitionActiveRef,
}: {
  positionsRef: React.MutableRefObject<Float32Array>;
  pair: [number, number] | null;
  focusedObject: number | null | undefined;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  userInteractingRef: React.MutableRefObject<boolean>;
  transitionActiveRef: React.MutableRefObject<boolean>;
}) {
  const targetVec = useRef(new THREE.Vector3(0, 0, 0));
  const desiredPosVec = useRef(new THREE.Vector3());
  const dirVec = useRef(new THREE.Vector3());
  const originVec = useRef(new THREE.Vector3(0, 0, 0));

  const pairA = pair ? pair[0] : null;
  const pairB = pair ? pair[1] : null;

  useEffect(() => {
    transitionActiveRef.current = true;
  }, [pairA, pairB, focusedObject, transitionActiveRef]);

  useFrame(({ camera }, delta) => {
    if (!controlsRef.current) return;
    if (userInteractingRef.current || !transitionActiveRef.current) return;

    const alpha = 1 - Math.exp(-5.5 * Math.min(delta, 0.05));
    let hasTarget = false;
    let preferredDist = 4.5;

    if (pair) {
      const src = positionsRef.current;
      const oA = pair[0] * 3;
      const oB = pair[1] * 3;
      const validA =
        src &&
        oA + 2 < src.length &&
        Number.isFinite(src[oA]) &&
        Number.isFinite(src[oA + 1]) &&
        Number.isFinite(src[oA + 2]);
      const validB =
        src &&
        oB + 2 < src.length &&
        Number.isFinite(src[oB]) &&
        Number.isFinite(src[oB + 1]) &&
        Number.isFinite(src[oB + 2]);

      if (validA && validB) {
        const sx = ((src[oA] + src[oB]) * 0.5) * SCALE;
        const sy = ((src[oA + 2] + src[oB + 2]) * 0.5) * SCALE;
        const sz = (-(src[oA + 1] + src[oB + 1]) * 0.5) * SCALE;
        targetVec.current.set(sx, sy, sz);
        hasTarget = true;
        preferredDist = 4.2;
      } else if (validA) {
        targetVec.current.set(src[oA] * SCALE, src[oA + 2] * SCALE, -src[oA + 1] * SCALE);
        hasTarget = true;
      }
    } else if (typeof focusedObject === "number" && focusedObject >= 0) {
      const src = positionsRef.current;
      const o = focusedObject * 3;
      if (src && o + 2 < src.length) {
        const x = src[o], y = src[o + 1], z = src[o + 2];
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          targetVec.current.set(x * SCALE, z * SCALE, -y * SCALE);
          hasTarget = true;
          preferredDist = 5.5;
        }
      }
    }

    if (hasTarget) {
      controlsRef.current.target.lerp(targetVec.current, alpha);
      const currentDist = camera.position.distanceTo(controlsRef.current.target);
      if (currentDist > preferredDist + 1.5) {
        dirVec.current.subVectors(camera.position, controlsRef.current.target).normalize();
        desiredPosVec.current
          .copy(controlsRef.current.target)
          .addScaledVector(dirVec.current, preferredDist);
        camera.position.lerp(desiredPosVec.current, alpha);
      }
      if (controlsRef.current.target.distanceTo(targetVec.current) < 0.04) {
        transitionActiveRef.current = false;
      }
    } else {
      controlsRef.current.target.lerp(originVec.current, alpha);
      if (controlsRef.current.target.distanceTo(originVec.current) < 0.04) {
        controlsRef.current.target.copy(originVec.current);
        transitionActiveRef.current = false;
      }
    }
  });

  return null;
}

/* ══════════════════════════════════════════════════════════════════
   Exact SGP4 Orbit Paths for Conjunction Satellites (High / Med / Low)
══════════════════════════════════════════════════════════════════ */
interface OrbitEntry {
  satIdx: number;
  color: string;
  opacity: number;
  priority: number;
  segments: number;
  fractionOfPeriod: number;
  isSelected: boolean;
}

function ConjunctionOrbits({
  tles,
  pair,
  collisionEvents,
  visibleRisks,
  simTimeRef,
  snapshotSimTimeRef,
}: {
  tles: Tle[];
  pair: [number, number] | null;
  collisionEvents: CollisionEventVisual[];
  visibleRisks: Record<RiskLevel, boolean>;
  simTimeRef: React.MutableRefObject<number>;
  snapshotSimTimeRef?: React.MutableRefObject<number>;
}) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Line;
      group.remove(child);
      child.geometry?.dispose();
      if (child.material) {
        (child.material as THREE.Material).dispose();
      }
    }

    if (!tles.length) return;

    const centerTimeMs =
      snapshotSimTimeRef?.current && snapshotSimTimeRef.current > 0
        ? snapshotSimTimeRef.current
        : simTimeRef.current > 0
          ? simTimeRef.current
          : Date.now();

    const orbitMap = new Map<number, OrbitEntry>();

    // When inspecting a specific pair, isolate ONLY their two orbits for maximum clarity
    if (pair) {
      if (pair[0] >= 0 && pair[0] < tles.length) {
        orbitMap.set(pair[0], {
          satIdx: pair[0],
          color: ORBIT_PRIMARY_A,
          opacity: 0.78,
          priority: 10,
          segments: 180,
          fractionOfPeriod: 1.0,
          isSelected: true,
        });
      }
      if (pair[1] >= 0 && pair[1] < tles.length) {
        orbitMap.set(pair[1], {
          satIdx: pair[1],
          color: ORBIT_PRIMARY_B,
          opacity: 0.78,
          priority: 10,
          segments: 180,
          fractionOfPeriod: 1.0,
          isSelected: true,
        });
      }
    } else {
      const tierCounts: Record<RiskLevel, number> = { high: 0, medium: 0, low: 0 };

      // Sort by risk tier (high -> medium -> low), then closest distance
      const sortedEvents = [...collisionEvents].sort((a, b) => {
        const diff = RISK_PRIORITY[b.riskLevel] - RISK_PRIORITY[a.riskLevel];
        return diff !== 0 ? diff : a.distance - b.distance;
      });

      for (const ev of sortedEvents) {
        if (!visibleRisks[ev.riskLevel]) continue;
        if (tierCounts[ev.riskLevel] >= MAX_PAIRS_PER_RISK) continue;
        tierCounts[ev.riskLevel] += 1;

        const color = RISK_HEX[ev.riskLevel];
        const opacity =
          ev.riskLevel === "high" ? 0.42 : ev.riskLevel === "medium" ? 0.30 : 0.22;
        const fractionOfPeriod =
          ev.riskLevel === "high" ? 1.0 : ev.riskLevel === "medium" ? 0.35 : 0.25;
        const segments =
          ev.riskLevel === "high" ? 144 : ev.riskLevel === "medium" ? 72 : 56;
        const priority = RISK_PRIORITY[ev.riskLevel];

        for (const satIdx of [ev.objectA, ev.objectB]) {
          if (satIdx < 0 || satIdx >= tles.length) continue;
          const existing = orbitMap.get(satIdx);
          if (!existing || priority > existing.priority) {
            orbitMap.set(satIdx, {
              satIdx,
              color,
              opacity,
              priority,
              segments,
              fractionOfPeriod,
              isSelected: false,
            });
          }
        }
      }
    }

    const lines: THREE.Line[] = [];
    for (const entry of orbitMap.values()) {
      const positions = computeOrbitPositions(
        tles[entry.satIdx],
        centerTimeMs,
        entry.segments,
        entry.fractionOfPeriod
      );
      if (!positions) continue;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const material = new THREE.LineBasicMaterial({
        color: entry.color,
        transparent: true,
        opacity: entry.opacity,
        depthWrite: false,
      });
      const line = new THREE.Line(geometry, material);
      line.renderOrder = entry.isSelected ? 4 : 2;
      group.add(line);
      lines.push(line);
    }

    return () => {
      for (const line of lines) {
        group.remove(line);
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
    };
  }, [tles, pair, collisionEvents, visibleRisks, simTimeRef, snapshotSimTimeRef]);

  return <group ref={groupRef} />;
}

/* ══════════════════════════════════════════════════════════════════
   Satellite Point Cloud & Animated Conjunction Markers
══════════════════════════════════════════════════════════════════ */
function SatelliteFleet({
  positionsRef,
  count,
  pair,
  tles = [],
  collisionEvents = [],
  visibleRisks,
}: {
  positionsRef: React.MutableRefObject<Float32Array>;
  count: number;
  pair: [number, number] | null;
  tles?: Tle[];
  collisionEvents?: CollisionEventVisual[];
  visibleRisks: Record<RiskLevel, boolean>;
}) {
  const pointsRef = useRef<THREE.Points>(null);
  const markerARef = useRef<THREE.Group>(null);
  const markerARingRef = useRef<THREE.Mesh>(null);
  const markerBRef = useRef<THREE.Group>(null);
  const markerBRingRef = useRef<THREE.Mesh>(null);
  const midpointRef = useRef<THREE.Group>(null);
  const distBadgeRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<THREE.Line>(null);
  const multiLinesRef = useRef<THREE.LineSegments>(null);
  const multiBeaconsRef = useRef<THREE.InstancedMesh>(null);

  const selectedLineObj = useMemo(
    () =>
      new THREE.Line(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({
          color: "#f43f5e",
          linewidth: 1.5,
          transparent: true,
          opacity: 0.85,
        })
      ),
    []
  );

  const sceneBuffer = useMemo(() => new Float32Array(count * 3), [count]);

  const dotColor = "#93c5fd";

  const filteredEvents = useMemo(
    () => collisionEvents.filter((ev) => visibleRisks[ev.riskLevel]).slice(0, MAX_MULTI_EVENTS),
    [collisionEvents, visibleRisks]
  );

  // Max 32 simultaneous conjunction visual lines
  const multiLinePositions = useMemo(() => new Float32Array(MAX_MULTI_EVENTS * 6), []);
  const multiLineColors = useMemo(() => new Float32Array(MAX_MULTI_EVENTS * 6), []);
  const tempMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tempPos = useMemo(() => new THREE.Vector3(), []);
  const tempScale = useMemo(() => new THREE.Vector3(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);

  useFrame(({ clock, camera }) => {
    if (!pointsRef.current) return;

    const elapsed = clock.getElapsedTime();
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

    // Dim background fleet when inspecting a specific conjunction
    const ptsMat = pointsRef.current.material as THREE.PointsMaterial;
    ptsMat.opacity = pair ? 0.35 : 0.85;
    ptsMat.size = pair ? 0.07 : 0.088;

    // Target A: Compact Cyan Core + Camera-facing Precision Reticle Ring
    if (markerARef.current) {
      if (posA) {
        markerARef.current.position.set(...posA);
        markerARef.current.visible = true;
        if (markerARingRef.current) {
          markerARingRef.current.quaternion.copy(camera.quaternion);
          (markerARingRef.current.material as THREE.MeshBasicMaterial).opacity =
            0.72 + 0.22 * Math.sin(elapsed * 2.2);
        }
      } else {
        markerARef.current.visible = false;
      }
    }

    // Target B: Compact Rose Core + Concentric Outer Camera-facing Reticle Ring
    if (markerBRef.current) {
      if (posB) {
        markerBRef.current.position.set(...posB);
        markerBRef.current.visible = true;
        if (markerBRingRef.current) {
          markerBRingRef.current.quaternion.copy(camera.quaternion);
          (markerBRingRef.current.material as THREE.MeshBasicMaterial).opacity =
            0.72 + 0.22 * Math.cos(elapsed * 2.2);
        }
      } else {
        markerBRef.current.visible = false;
      }
    }

    // Selected pair separation vector & live midpoint distance badge
    if (lineRef.current) {
      if (posA && posB && pair) {
        lineRef.current.geometry.setFromPoints([
          new THREE.Vector3(...posA),
          new THREE.Vector3(...posB),
        ]);
        lineRef.current.visible = true;

        const oA = pair[0] * 3;
        const oB = pair[1] * 3;
        const dx = src[oA] - src[oB];
        const dy = src[oA + 1] - src[oB + 1];
        const dz = src[oA + 2] - src[oB + 2];
        const distKm = Math.sqrt(dx * dx + dy * dy + dz * dz);

        const lineMat = selectedLineObj.material as THREE.LineBasicMaterial;
        if (distKm <= 10) {
          lineMat.color.set(RISK_HEX.high);
          lineMat.opacity = 0.92;
        } else if (distKm <= 50) {
          lineMat.color.set(RISK_HEX.medium);
          lineMat.opacity = 0.85;
        } else {
          lineMat.color.set("#94a3b8");
          lineMat.opacity = 0.65;
        }

        if (midpointRef.current) {
          midpointRef.current.position.set(
            (posA[0] + posB[0]) * 0.5,
            (posA[1] + posB[1]) * 0.5,
            (posA[2] + posB[2]) * 0.5
          );
          midpointRef.current.visible = true;
        }
        if (distBadgeRef.current) {
          distBadgeRef.current.textContent = `${distKm.toFixed(1)} km`;
          distBadgeRef.current.style.borderColor =
            distKm <= 10
              ? "rgba(244, 63, 94, 0.65)"
              : distKm <= 50
                ? "rgba(245, 158, 11, 0.65)"
                : "rgba(148, 163, 184, 0.45)";
          distBadgeRef.current.style.color =
            distKm <= 10 ? "#fda4af" : distKm <= 50 ? "#fcd34d" : "#cbd5e1";
        }
      } else {
        lineRef.current.visible = false;
        if (midpointRef.current) midpointRef.current.visible = false;
      }
    }

    // Hide background multi-pair clutter whenever inspecting a selected pair
    if (!pair && multiLinesRef.current && filteredEvents.length > 0) {
      const maxLines = filteredEvents.length;
      const geom = multiLinesRef.current.geometry;
      const linePos = geom.attributes.position.array as Float32Array;
      const lineCols = geom.attributes.color.array as Float32Array;

      let validSegments = 0;
      for (let e = 0; e < maxLines; e++) {
        const ev = filteredEvents[e];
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

          const cr = ev.riskLevel === "high" ? 0.96 : ev.riskLevel === "medium" ? 0.96 : 0.18;
          const cg = ev.riskLevel === "high" ? 0.25 : ev.riskLevel === "medium" ? 0.62 : 0.83;
          const cb = ev.riskLevel === "high" ? 0.37 : ev.riskLevel === "medium" ? 0.04 : 0.75;

          lineCols[pIdx] = cr; lineCols[pIdx + 1] = cg; lineCols[pIdx + 2] = cb;
          lineCols[pIdx + 3] = cr; lineCols[pIdx + 4] = cg; lineCols[pIdx + 5] = cb;

          if (multiBeaconsRef.current) {
            const pulseFreq = ev.riskLevel === "high" ? 2.4 : ev.riskLevel === "medium" ? 1.6 : 1.0;
            const baseSize = ev.riskLevel === "high" ? 0.08 : ev.riskLevel === "medium" ? 0.06 : 0.045;
            const s = baseSize * (1 + 0.2 * Math.sin(elapsed * pulseFreq + e));
            tempPos.set((xA + xB) * 0.5, (yA + yB) * 0.5, (zA + zB) * 0.5);
            tempScale.setScalar(s);
            tempMatrix.compose(tempPos, camera.quaternion, tempScale);
            multiBeaconsRef.current.setMatrixAt(validSegments, tempMatrix);
            tempColor.setRGB(cr, cg, cb);
            multiBeaconsRef.current.setColorAt(validSegments, tempColor);
          }

          validSegments++;
        }
      }

      for (let p = validSegments * 6; p < MAX_MULTI_EVENTS * 6; p++) {
        linePos[p] = 0;
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.color.needsUpdate = true;
      multiLinesRef.current.visible = validSegments > 0;

      if (multiBeaconsRef.current) {
        multiBeaconsRef.current.count = validSegments;
        multiBeaconsRef.current.instanceMatrix.needsUpdate = true;
        if (multiBeaconsRef.current.instanceColor) {
          multiBeaconsRef.current.instanceColor.needsUpdate = true;
        }
        multiBeaconsRef.current.visible = validSegments > 0;
      }
    } else {
      if (multiLinesRef.current) multiLinesRef.current.visible = false;
      if (multiBeaconsRef.current) multiBeaconsRef.current.visible = false;
    }
  });

  const labelA = pair ? tles[pair[0]]?.name || `SAT #${pair[0]}` : "";
  const labelB = pair ? tles[pair[1]]?.name || `SAT #${pair[1]}` : "";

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
          opacity={0.85}
          sizeAttenuation
        />
      </points>

      {/* Primary Target Marker A (Cyan Core + Inner Concentric Reticle) */}
      <group ref={markerARef} visible={false}>
        <mesh>
          <sphereGeometry args={[0.042, 16, 16]} />
          <meshBasicMaterial color="#38bdf8" />
        </mesh>
        <mesh ref={markerARingRef}>
          <ringGeometry args={[0.082, 0.098, 36]} />
          <meshBasicMaterial color="#38bdf8" side={THREE.DoubleSide} transparent opacity={0.85} depthWrite={false} />
        </mesh>
        {pair && (
          <Html position={[0, 0, 0]} style={{ pointerEvents: "none" }}>
            <div
              style={{ transform: "translate(-50%, calc(-100% - 18px))" }}
              className="max-w-[68px] truncate whitespace-nowrap rounded border border-sky-400/35 bg-slate-950/80 px-1 py-0 font-mono text-[7px] leading-[12px] font-medium text-sky-300 backdrop-blur-sm select-none"
            >
              {labelA}
            </div>
          </Html>
        )}
      </group>

      {/* Primary Target Marker B (Amber-Gold Core + Outer Concentric Reticle) */}
      <group ref={markerBRef} visible={false}>
        <mesh>
          <sphereGeometry args={[0.042, 16, 16]} />
          <meshBasicMaterial color={ORBIT_PRIMARY_B} />
        </mesh>
        <mesh ref={markerBRingRef}>
          <ringGeometry args={[0.114, 0.132, 36]} />
          <meshBasicMaterial color={ORBIT_PRIMARY_B} side={THREE.DoubleSide} transparent opacity={0.85} depthWrite={false} />
        </mesh>
        {pair && (
          <Html position={[0, 0, 0]} style={{ pointerEvents: "none" }}>
            <div
              style={{ transform: "translate(-50%, 18px)" }}
              className="max-w-[68px] truncate whitespace-nowrap rounded border border-amber-400/35 bg-slate-950/80 px-1 py-0 font-mono text-[7px] leading-[12px] font-medium text-amber-300 backdrop-blur-sm select-none"
            >
              {labelB}
            </div>
          </Html>
        )}
      </group>

      {/* Midpoint Live Separation Distance Pill */}
      <group ref={midpointRef} visible={false}>
        {pair && (
          <Html position={[0, 0, 0]} style={{ pointerEvents: "none" }}>
            <div
              ref={distBadgeRef}
              style={{ transform: "translate(18px, -50%)" }}
              className="whitespace-nowrap rounded-full border border-slate-400/35 bg-slate-950/85 px-1.5 py-0 font-mono text-[7px] leading-[12px] font-medium text-slate-200 backdrop-blur-sm select-none shadow-sm"
            >
              — km
            </div>
          </Html>
        )}
      </group>

      {/* Selected Pair Conjunction Link Line */}
      <primitive object={selectedLineObj} ref={lineRef} />

      {/* Multi-Pair Risk Colored Conjunction Segments */}
      <lineSegments ref={multiLinesRef} visible={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[multiLinePositions, 3]} />
          <bufferAttribute attach="attributes-color" args={[multiLineColors, 3]} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors transparent opacity={0.55} linewidth={1} />
      </lineSegments>

      {/* Multi-Pair Calm Midpoint Risk Beacons */}
      <instancedMesh ref={multiBeaconsRef} args={[undefined, undefined, MAX_MULTI_EVENTS]} visible={false}>
        <ringGeometry args={[0.7, 1.0, 24]} />
        <meshBasicMaterial side={THREE.DoubleSide} transparent opacity={0.65} depthWrite={false} />
      </instancedMesh>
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
  const [visibleRisks, setVisibleRisks] = useState<Record<RiskLevel, boolean>>({
    high: true,
    medium: true,
    low: true,
  });
  const [pairTelemetry, setPairTelemetry] = useState<{
    distKm: number | null;
    simTimeIso: string | null;
  }>({ distKm: null, simTimeIso: null });
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const userInteractingRef = useRef(false);
  const transitionActiveRef = useRef(false);
  const hasFocusTarget = Boolean(
    pair || (typeof focusedObject === "number" && focusedObject >= 0)
  );

  const riskCounts = useMemo(() => {
    const counts: Record<RiskLevel, number> = { high: 0, medium: 0, low: 0 };
    for (const ev of collisionEvents) {
      counts[ev.riskLevel] += 1;
    }
    return counts;
  }, [collisionEvents]);

  const toggleRisk = (level: RiskLevel) => {
    setVisibleRisks((prev) => ({ ...prev, [level]: !prev[level] }));
  };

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
    transitionActiveRef.current = false;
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
          tles={tles}
          collisionEvents={collisionEvents}
          visibleRisks={visibleRisks}
        />

        {/* ── Exact SGP4 Orbit Paths for Conjunction Satellites ── */}
        <ConjunctionOrbits
          tles={tles}
          pair={pair}
          collisionEvents={collisionEvents}
          visibleRisks={visibleRisks}
          simTimeRef={simTimeRef}
          snapshotSimTimeRef={snapshotSimTimeRef}
        />

        {/* ── Camera Focus Controller ── */}
        <CameraFocusController
          positionsRef={positionsRef}
          pair={pair}
          focusedObject={focusedObject}
          controlsRef={controlsRef}
          userInteractingRef={userInteractingRef}
          transitionActiveRef={transitionActiveRef}
        />

        {/* ── Smooth Interactive Orbit Controls with Boundaries ── */}
        <OrbitControls
          ref={controlsRef}
          enablePan={hasFocusTarget}
          screenSpacePanning
          minDistance={hasFocusTarget ? 0.8 : 7.5}
          maxDistance={45}
          rotateSpeed={0.75}
          zoomSpeed={1.0}
          autoRotate={false}
          target={[0, 0, 0]}
          enableDamping
          dampingFactor={0.07}
          onStart={() => {
            userInteractingRef.current = true;
            transitionActiveRef.current = false;
          }}
          onEnd={() => {
            userInteractingRef.current = false;
          }}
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
        <div className="absolute top-3 right-3 max-w-xs rounded-md bg-slate-950/85 backdrop-blur-md border border-slate-700/60 px-3 py-1.5 text-[11px] font-mono text-slate-200 pointer-events-none select-none space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <span className="h-2 w-2 rounded-full bg-sky-400 shrink-0" />
            <span className="truncate">
              {tles[pair[0]]?.name || `SAT #${pair[0]}`} ({tles[pair[0]]?.noradId || pair[0]})
            </span>
            <span className="text-slate-400">↔</span>
            <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" />
            <span className="truncate">
              {tles[pair[1]]?.name || `SAT #${pair[1]}`} ({tles[pair[1]]?.noradId || pair[1]})
            </span>
          </div>
          <div className="text-[10px] text-slate-300/90">
            Current proximity:{" "}
            <span className="font-bold text-white">
              {pairTelemetry.distKm !== null ? `${pairTelemetry.distKm.toFixed(3)} km` : "—"}
            </span>
            {pairTelemetry.simTimeIso ? ` · ${pairTelemetry.simTimeIso}` : ""}
          </div>
        </div>
      )}

      {/* ── Bottom-Left Risk Orbit Filter & Legend ── */}
      {collisionEvents.length > 0 && (
        <div
          style={{
            backgroundColor: "var(--panel-bg)",
            borderColor: "var(--panel-border)",
          }}
          className="absolute bottom-3 left-3 hidden sm:flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-mono backdrop-blur-md select-none"
        >
          {(
            [
              { level: "high" as const, label: "HIGH", color: RISK_HEX.high },
              { level: "medium" as const, label: "MED", color: RISK_HEX.medium },
              { level: "low" as const, label: "LOW", color: RISK_HEX.low },
            ] as const
          ).map(({ level, label, color }) => {
            const active = visibleRisks[level];
            return (
              <button
                key={level}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleRisk(level);
                }}
                aria-pressed={active}
                className={`flex items-center gap-1 rounded px-1.5 py-0.5 transition-opacity cursor-pointer ${
                  active ? "opacity-100" : "opacity-40"
                }`}
                style={{ color: "var(--text-primary, #e2e8f0)" }}
                title={`Toggle ${label.toLowerCase()} risk orbits and markers`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: color }}
                />
                <span>
                  {label} ({riskCounts[level]})
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
