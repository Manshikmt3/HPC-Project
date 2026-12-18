"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  Layers3,
  Radio,
  ShieldAlert,
  Zap,
} from "lucide-react";
import {
  DEFAULT_RISK_THRESHOLDS,
  RiskThresholds,
  Tle,
  Conjunction,
  riskOf,
} from "@/lib/types";
import { parseTlesWithStats } from "@/lib/tle";
import { usePropagation } from "@/hooks/usePropagation";
import { bruteForce, gridScreen } from "@/lib/screening";
import AppHeader from "@/components/AppHeader";
import ConjunctionTable from "@/components/ConjunctionTable";
import type { CollisionEventVisual } from "@/components/Globe";

const CollisionPanel = dynamic(() => import("@/src/ui/collisionPanel"), {
  ssr: false,
});

const Globe = dynamic(() => import("@/components/Globe"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full min-h-[460px] items-center justify-center rounded-xl bg-[#0b1f33] text-sm text-slate-200">
      <span className="app-status-dot mr-3 animate-pulse" />
      Loading Earth and satellite scene…
    </div>
  ),
});

const SATELLITE_COUNTS = [500, 1000, 1500];
const THREAD_COUNTS = [1, 2, 4, 8];
const SIMULATION_SPEEDS = [1, 5, 10, 30];
const THRESHOLDS_KM = [25, 50, 100];

export default function RadarPage() {
  const [rawTleText, setRawTleText] = useState("");
  const [tleError, setTleError] = useState("");
  const [simulationStartMs, setSimulationStartMs] = useState<number | null>(null);
  const [satelliteCount, setSatelliteCount] = useState(1000);
  const [workerCount, setWorkerCount] = useState(4);
  const [simSpeed, setSimSpeed] = useState(5);
  const [thresholdKm, setThresholdKm] = useState(50);
  const [riskThresholds, setRiskThresholds] = useState<RiskThresholds>(
    DEFAULT_RISK_THRESHOLDS
  );
  const [isScreening, setIsScreening] = useState(false);
  const [screeningStats, setScreeningStats] = useState<{
    bruteTimeMs: number;
    gridTimeMs: number;
    speedup: number;
    pairCount: number;
    matches: boolean;
    simTimestampMs: number;
  } | null>(null);
  const [conjunctions, setConjunctions] = useState<Conjunction[]>([]);
  const [panelEvents, setPanelEvents] = useState<CollisionEventVisual[]>([]);
  const [selectedPair, setSelectedPair] = useState<[number, number] | null>(null);
  const [utcTime, setUtcTime] = useState("");
  const [collisionPanelOpen, setCollisionPanelOpen] = useState(false);
  const [focusedObject, setFocusedObject] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    setSimulationStartMs(Date.now());
    fetch("/data/active.txt", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`TLE catalog request failed (${response.status})`);
        }
        return response.text();
      })
      .then((text) => {
        if (active) {
          setRawTleText(text);
          setTleError("");
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setTleError(error instanceof Error ? error.message : "Could not load the TLE catalog");
        }
      });

    const updateTime = () => setUtcTime(`${new Date().toISOString().slice(11, 19)} UTC`);
    updateTime();
    const timer = window.setInterval(updateTime, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const catalog = useMemo(() => {
    if (!rawTleText || simulationStartMs === null) {
      return { tles: [] as Tle[], stats: null, error: null as string | null };
    }
    try {
      return {
        ...parseTlesWithStats(rawTleText, satelliteCount, simulationStartMs),
        error: null as string | null,
      };
    } catch (error) {
      return {
        tles: [] as Tle[],
        stats: null,
        error: error instanceof Error ? error.message : "Invalid TLE catalog",
      };
    }
  }, [rawTleText, satelliteCount, simulationStartMs]);
  const tles = catalog.tles;

  const {
    positionsRef,
    velocitiesRef,
    simTimeRef,
    snapshotSimTimeRef,
    latencyMs,
  } = usePropagation(tles, workerCount, simSpeed, simulationStartMs ?? undefined);

  const throughputSatsPerSec = useMemo(() => {
    if (latencyMs <= 0 || tles.length === 0) return 0;
    return Math.round(tles.length / (latencyMs / 1000));
  }, [tles.length, latencyMs]);

  const handleRunScreening = useCallback(() => {
    if (
      latencyMs <= 0 ||
      positionsRef.current.length === 0 ||
      !Number.isFinite(snapshotSimTimeRef.current) ||
      snapshotSimTimeRef.current <= 0
    ) return;
    setIsScreening(true);

    window.setTimeout(() => {
      try {
        const positions = positionsRef.current;
        const snapshotMs = snapshotSimTimeRef.current;
        const count = Math.min(tles.length, Math.floor(positions.length / 3));
        const options = {
          satIds: tles.slice(0, count).map((tle) => tle.noradId),
          timestamps: new Array(count).fill(snapshotMs),
        };
        const bruteStart = performance.now();
        const brutePairs = bruteForce(positions, thresholdKm, options);
        const bruteTimeMs = performance.now() - bruteStart;

        const gridStart = performance.now();
        const gridPairs = gridScreen(positions, thresholdKm, options);
        const gridTimeMs = performance.now() - gridStart;

        const matches =
          brutePairs.length === gridPairs.length &&
          brutePairs.every(
            (pair, index) =>
              pair.a === gridPairs[index].a &&
              pair.b === gridPairs[index].b &&
              Math.abs(pair.distKm - gridPairs[index].distKm) <= 1e-4
          );
        setScreeningStats({
          bruteTimeMs,
          gridTimeMs,
          speedup: bruteTimeMs / Math.max(gridTimeMs, 0.001),
          pairCount: gridPairs.length,
          matches,
          simTimestampMs: snapshotMs,
        });
        setConjunctions(gridPairs);
        setPanelEvents([]);
        const closestPair = gridPairs.reduce(
          (closest, pair) => (pair.distKm < closest.distKm ? pair : closest),
          gridPairs[0]
        );
        setSelectedPair(
          closestPair ? [closestPair.a, closestPair.b] : null
        );
      } finally {
        setIsScreening(false);
      }
    }, 20);
  }, [latencyMs, positionsRef, snapshotSimTimeRef, thresholdKm, tles]);

  const collisionEvents = useMemo<CollisionEventVisual[]>(() => {
    if (panelEvents.length > 0) return panelEvents;
    return conjunctions.map((c) => ({
      objectA: c.a,
      objectB: c.b,
      distance: c.distKm,
      riskLevel: riskOf(c.distKm, riskThresholds),
    }));
  }, [panelEvents, conjunctions, riskThresholds]);

  const firstTle = tles[0];

  return (
    <div className="app-shell">
      <AppHeader
        active="radar"
        status={tleError || catalog.error ? "DATA UNAVAILABLE" : rawTleText ? "CATALOG LOADED" : "LOADING DATA"}
        timestamp={utcTime}
      />

      <main className="mx-auto w-full max-w-[1680px] px-4 py-6 sm:px-6 lg:px-8">
        <section className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-[0.16em] text-[#2a9d8f]">
              Space situational awareness
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#0b1f33] sm:text-3xl">
              Earth and satellite operations
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Inspect the live Earth-centered satellite view, review TLE inputs, and screen
              close approaches using the browser propagation engine.
            </p>
          </div>
          <button
            className="app-button app-button-secondary"
            onClick={() => setCollisionPanelOpen(true)}
            type="button"
          >
            <ShieldAlert className="h-4 w-4" />
            Open collision engine
          </button>
        </section>

        {(tleError || catalog.error) && (
          <div
            className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            role="alert"
          >
            Could not load the satellite catalog: {tleError || catalog.error}
          </div>
        )}

        <section className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Live telemetry">
          <MetricCard
            icon={<Layers3 className="h-4 w-4" />}
            label="Tracked satellites"
            value={tles.length ? tles.length.toLocaleString() : "—"}
            detail={rawTleText ? "Parsed from active TLE catalog" : "Waiting for TLE data"}
          />
          <MetricCard
            icon={<Cpu className="h-4 w-4" />}
            label="Browser workers"
            value={`${workerCount}`}
            detail="JavaScript SGP4 worker pool"
          />
          <MetricCard
            icon={<Activity className="h-4 w-4" />}
            label="Propagation tick"
            value={latencyMs > 0 ? `${latencyMs} ms` : "Starting…"}
            detail="Rolling browser-worker latency"
          />
          <MetricCard
            icon={<Radio className="h-4 w-4" />}
            label="Throughput"
            value={throughputSatsPerSec ? throughputSatsPerSec.toLocaleString() : "—"}
            detail="Satellite updates per second"
          />
        </section>

        <div className="grid items-start gap-5 xl:grid-cols-[290px_minmax(0,1fr)]">
          <aside className="space-y-4">
            <section className="app-panel p-4 sm:p-5" aria-labelledby="configuration-title">
              <div className="mb-4 flex items-center gap-2">
                <Cpu className="h-4 w-4 text-[#1e5f8a]" />
                <h2 id="configuration-title" className="text-sm font-bold text-[#0b1f33]">
                  Live view controls
                </h2>
              </div>

              <div className="space-y-5">
                <ControlGroup label="Satellite count" value={`${tles.length.toLocaleString()} loaded`}>
                  <div className="grid grid-cols-3 gap-2">
                    {SATELLITE_COUNTS.map((count) => (
                      <ChoiceButton
                        key={count}
                        selected={satelliteCount === count}
                        onClick={() => setSatelliteCount(count)}
                      >
                        {count.toLocaleString()}
                      </ChoiceButton>
                    ))}
                  </div>
                </ControlGroup>

                <ControlGroup label="Browser worker count" value={`${workerCount} workers`}>
                  <div className="grid grid-cols-4 gap-2">
                    {THREAD_COUNTS.map((count) => (
                      <ChoiceButton
                        key={count}
                        selected={workerCount === count}
                        onClick={() => setWorkerCount(count)}
                      >
                        {count}
                      </ChoiceButton>
                    ))}
                  </div>
                </ControlGroup>

                <ControlGroup label="Simulation rate" value={`${simSpeed}× real time`}>
                  <div className="grid grid-cols-4 gap-2">
                    {SIMULATION_SPEEDS.map((speed) => (
                      <ChoiceButton
                        key={speed}
                        selected={simSpeed === speed}
                        onClick={() => setSimSpeed(speed)}
                      >
                        {speed}×
                      </ChoiceButton>
                    ))}
                  </div>
                </ControlGroup>

                <ControlGroup label="Current-proximity range" value={`${thresholdKm} km`}>
                  <div className="grid grid-cols-3 gap-2">
                    {THRESHOLDS_KM.map((threshold) => (
                      <ChoiceButton
                        key={threshold}
                        selected={thresholdKm === threshold}
                        onClick={() => setThresholdKm(threshold)}
                      >
                        {threshold} km
                      </ChoiceButton>
                    ))}
                  </div>
                </ControlGroup>

                <div>
                  <button
                    className="app-button app-button-primary w-full"
                    disabled={latencyMs <= 0 || isScreening || !tles.length}
                    onClick={handleRunScreening}
                    type="button"
                  >
                    <Zap className="h-4 w-4" />
                    {isScreening ? "Screening…" : "Run live screening"}
                  </button>
                  <p className="mt-2 text-center text-xs text-slate-500">
                    Browser brute-force and spatial-grid parity check
                  </p>
                </div>
              </div>
            </section>

            <section id="tle-data" className="app-panel scroll-mt-24 p-4 sm:p-5">
              <div className="mb-3 flex items-center gap-2">
                <Database className="h-4 w-4 text-[#1e5f8a]" />
                <h2 className="text-sm font-bold text-[#0b1f33]">TLE catalog</h2>
              </div>
              <p className="text-xs leading-5 text-slate-600">
                The viewer uses the existing CelesTrak active catalog and parses standard
                three-line TLE records. Satellite count changes select a prefix of this source.
              </p>
              {firstTle && (
                <details className="mt-3 rounded-lg bg-slate-50 p-3">
                  <summary className="cursor-pointer text-xs font-semibold text-[#1e5f8a]">
                    Show sample record · {firstTle.name}
                  </summary>
                  <code className="mt-2 block break-all text-[10px] leading-5 text-slate-600">
                    {firstTle.line1}
                    <br />
                    {firstTle.line2}
                  </code>
                </details>
              )}
              {catalog.stats && (
                <p className="mt-3 text-[11px] leading-5 text-slate-500">
                  {catalog.stats.totalRecords.toLocaleString()} TLE records ·{" "}
                  {catalog.stats.uniqueRecords.toLocaleString()} unique NORAD IDs ·{" "}
                  {catalog.stats.duplicateRecordsRemoved.toLocaleString()} duplicate/alternate records removed
                  {catalog.stats.alternateEpochRecordsSkipped > 0
                    ? ` (${catalog.stats.alternateEpochRecordsSkipped} alternate epochs)`
                    : ""}
                  {" · "}
                  {catalog.stats.malformedSkipped.toLocaleString()} malformed records skipped
                </p>
              )}
            </section>
          </aside>

          <div className="min-w-0 space-y-5">
            <section id="visualization" className="app-panel scroll-mt-24 overflow-hidden p-3 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
                <div>
                  <h2 className="text-base font-bold text-[#0b1f33]">Earth and satellite visualization</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Earth-fixed texture rotation · satellite positions in TEME · drag to rotate, scroll to zoom
                  </p>
                </div>
                <span className="inline-flex items-center gap-2 rounded-full bg-[#2a9d8f]/10 px-3 py-1.5 text-xs font-semibold text-[#18766c]">
                  <span className="app-status-dot" />
                  Earth scene active
                </span>
              </div>
              <div className="h-[460px] overflow-hidden rounded-xl sm:h-[540px]">
                <Globe
                  positionsRef={positionsRef}
                  simTimeRef={simTimeRef}
                  snapshotSimTimeRef={snapshotSimTimeRef}
                  count={tles.length}
                  pair={selectedPair}
                  tles={tles}
                  collisionEvents={collisionEvents}
                  focusedObject={focusedObject}
                />
              </div>
            </section>

            {screeningStats && (
              <section className="app-panel p-4 sm:p-5" aria-labelledby="screening-report-title">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 id="screening-report-title" className="text-sm font-bold text-[#0b1f33]">
                      Browser screening comparison
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Measured on this browser for {tles.length.toLocaleString()} satellites at a{" "}
                      {thresholdKm} km threshold.
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${
                      screeningStats.matches
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-rose-50 text-rose-800"
                    }`}
                  >
                    {screeningStats.matches ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <Activity className="h-4 w-4" />
                    )}
                    {screeningStats.matches ? "Results match" : "Results differ"}
                  </span>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <ResultMetric label="Brute-force O(N²)" value={`${screeningStats.bruteTimeMs.toFixed(2)} ms`} />
                  <ResultMetric label="Spatial grid" value={`${screeningStats.gridTimeMs.toFixed(2)} ms`} />
                  <ResultMetric label="Measured ratio" value={`${screeningStats.speedup.toFixed(2)}×`} />
                  <ResultMetric label="Close pairs" value={screeningStats.pairCount.toLocaleString()} />
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  This is a browser JavaScript comparison, not a native C++ or OpenMP result.
                  Native benchmark history is available on the HPC Results page.
                </p>
              </section>
            )}

            <section id="screening-results" className="scroll-mt-24">
              <ConjunctionTable
                conjunctions={conjunctions}
                selectedPair={selectedPair}
                onSelectPair={setSelectedPair}
                tles={tles}
                thresholds={riskThresholds}
                simTimestampMs={screeningStats?.simTimestampMs ?? null}
              />
            </section>
          </div>
        </div>
      </main>

      <CollisionPanel
        positionsRef={positionsRef}
        velocitiesRef={velocitiesRef}
        snapshotSimTimeRef={snapshotSimTimeRef}
        totalObjects={tles.length}
        tles={tles}
        selectedPair={selectedPair}
        onSelectPair={(pair: [number, number] | null) => {
          setSelectedPair(pair);
          if (pair) setFocusedObject(pair[0]);
        }}
        onRiskThresholdsChange={setRiskThresholds}
        onEventsChange={setPanelEvents}
        onSelectEvent={(event) => {
          if (event) setFocusedObject(event.objectA);
        }}
        isOpen={collisionPanelOpen}
        onClose={() => setCollisionPanelOpen(false)}
      />
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  detail,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <article className="app-panel flex items-start justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <p className="mt-1 text-2xl font-bold tracking-tight text-[#0b1f33]">{value}</p>
        <p className="mt-1 truncate text-xs text-slate-500">{detail}</p>
      </div>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#1e5f8a]/10 text-[#1e5f8a]">
        {icon}
      </span>
    </article>
  );
}

function ControlGroup({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <label className="text-xs font-semibold text-slate-700">{label}</label>
        <span className="text-[11px] text-slate-500">{value}</span>
      </div>
      {children}
    </div>
  );
}

function ChoiceButton({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`min-h-9 rounded-lg border px-2 text-xs font-semibold transition-colors ${
        selected
          ? "border-[#1e5f8a] bg-[#1e5f8a] text-white"
          : "border-slate-200 bg-white text-slate-600 hover:border-[#2a9d8f] hover:text-[#1e5f8a]"
      }`}
      onClick={onClick}
      type="button"
      aria-pressed={selected}
    >
      {children}
    </button>
  );
}

function ResultMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-3">
      <p className="text-[11px] font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-bold text-[#0b1f33]">{value}</p>
    </div>
  );
}
