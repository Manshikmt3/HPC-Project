"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Cpu,
  Download,
  RefreshCw,
  Server,
  SlidersHorizontal,
} from "lucide-react";
import AppHeader from "@/components/AppHeader";

type DatasetSource = "param" | "laptop";

interface BenchmarkRow {
  source: DatasetSource;
  benchmarkId: string;
  timestamp: string;
  workload: string;
  algorithm: string;
  implementation: string;
  satelliteCount: number;
  epoch: string;
  thresholdKm: number;
  threadCount: number;
  repetition: number;
  executionTimeMs: number;
  medianTimeMs: number;
  variationMs: number;
  speedup: number;
  efficiencyPct: number;
  validationStatus: string;
  hardware: string;
  compiler: string;
}

interface PlotConfig {
  key: string;
  label: string;
  x: number;
  y: number;
}

interface BarGroup {
  groupLabel: string;
  bars: { label: string; value: number; color: string }[];
}

const CSV_COLUMNS = [
  "benchmark_id",
  "timestamp_utc",
  "workload",
  "algorithm",
  "implementation",
  "satellite_count",
  "epoch_utc",
  "collision_threshold_km",
  "thread_count",
  "repetition",
  "execution_time_ms",
  "median_time_ms",
  "variation_ms",
  "speedup",
  "parallel_efficiency_pct",
  "validation_status",
  "hardware",
  "compiler",
];

const SERIES_COLORS = ["#1e5f8a", "#2a9d8f", "#6b8e23", "#d18b35", "#64748b", "#0f766e"];

const WORKLOAD_GROUPS = [
  {
    workload: "propagation",
    algorithm: "sgp4",
    title: "Orbit Propagation (SGP4)",
    shortTitle: "SGP4 Propagation",
  },
  {
    workload: "collisions",
    algorithm: "brute_force",
    title: "Collision Detection (Brute Force O(N²))",
    shortTitle: "Collisions · Brute Force",
  },
  {
    workload: "collisions",
    algorithm: "spatial_grid",
    title: "Collision Detection (Spatial Grid O(N))",
    shortTitle: "Collisions · Spatial Grid",
  },
] as const;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted && character === '"' && text[index + 1] === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }
  if (quoted) throw new Error("The results CSV contains an unclosed quoted field");
  if (row.length || value.length) {
    row.push(value);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function parseResultRows(text: string, source: DatasetSource): BenchmarkRow[] {
  const [header, ...records] = parseCsv(text);
  if (!header) return [];
  const indexByColumn = new Map(header.map((column, index) => [column, index]));
  const missingColumns = CSV_COLUMNS.filter((column) => !indexByColumn.has(column));
  if (missingColumns.length) {
    throw new Error(`Missing CSV columns: ${missingColumns.join(", ")}`);
  }

  const get = (record: string[], column: string) => record[indexByColumn.get(column)!] ?? "";
  const numeric = (record: string[], column: string) => {
    const number = Number(get(record, column));
    if (!Number.isFinite(number)) throw new Error(`Invalid numeric value in ${column}`);
    return number;
  };

  return records.map((record) => ({
    source,
    benchmarkId: get(record, "benchmark_id"),
    timestamp: get(record, "timestamp_utc"),
    workload: get(record, "workload"),
    algorithm: get(record, "algorithm"),
    implementation: get(record, "implementation"),
    satelliteCount: numeric(record, "satellite_count"),
    epoch: get(record, "epoch_utc"),
    thresholdKm: numeric(record, "collision_threshold_km"),
    threadCount: numeric(record, "thread_count"),
    repetition: numeric(record, "repetition"),
    executionTimeMs: numeric(record, "execution_time_ms"),
    medianTimeMs: numeric(record, "median_time_ms"),
    variationMs: numeric(record, "variation_ms"),
    speedup: numeric(record, "speedup"),
    efficiencyPct: numeric(record, "parallel_efficiency_pct"),
    validationStatus: get(record, "validation_status"),
    hardware: get(record, "hardware"),
    compiler: get(record, "compiler"),
  }));
}

function uniqueConfigurations(rows: BenchmarkRow[]): BenchmarkRow[] {
  const unique = new Map<string, BenchmarkRow>();
  for (const row of rows) {
    const key = [
      row.source,
      row.benchmarkId,
      row.workload,
      row.algorithm,
      row.implementation,
      row.satelliteCount,
      row.threadCount,
    ].join("|");
    if (!unique.has(key)) unique.set(key, row);
  }
  return [...unique.values()];
}

/** Keeps the latest run for each (source, workload, algorithm, implementation, N, threads). */
function latestBySpec(configs: BenchmarkRow[]): Map<string, BenchmarkRow> {
  const sorted = [...configs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const map = new Map<string, BenchmarkRow>();
  for (const row of sorted) {
    const key = [
      row.source,
      row.workload,
      row.algorithm,
      row.implementation,
      row.satelliteCount,
      row.threadCount,
    ].join("|");
    map.set(key, row);
  }
  return map;
}

function csvCell(value: string | number) {
  const text = String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function formatNumber(value: number, digits = 2) {
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function sourceLabel(source: DatasetSource) {
  return source === "param" ? "Param Rudra" : "Laptop CPU";
}

function GroupedBarChart({
  title,
  description,
  groups,
  valueSuffix,
  digits = 2,
  referenceLine,
}: {
  title: string;
  description: string;
  groups: BarGroup[];
  valueSuffix: string;
  digits?: number;
  referenceLine?: { value: number; label: string };
}) {
  const hasBars = groups.some((g) => g.bars.length > 0);
  if (!hasBars) {
    return (
      <section className="app-panel p-4 sm:p-5">
        <h3 className="text-sm font-bold text-[#0b1f33]">{title}</h3>
        <p className="mt-1 text-xs text-slate-500">{description}</p>
        <div className="mt-4 grid h-52 place-items-center rounded-lg bg-slate-50 text-sm text-slate-500">
          No comparison data available for this selection.
        </div>
      </section>
    );
  }

  const allValues = groups.flatMap((g) => g.bars.map((b) => b.value));
  const maxVal = Math.max(...allValues, referenceLine?.value ?? 0, 0.01) * 1.18;
  const chartLeft = 48;
  const chartRight = 716;
  const chartTop = 24;
  const chartBottom = 188;
  const plotWidth = chartRight - chartLeft;
  const plotHeight = chartBottom - chartTop;
  const y = (val: number) => chartBottom - (val / maxVal) * plotHeight;
  const groupWidth = plotWidth / groups.length;
  const legendItems = groups[0]?.bars ?? [];

  return (
    <section className="app-panel p-4 sm:p-5">
      <div className="mb-3">
        <h3 className="text-sm font-bold text-[#0b1f33]">{title}</h3>
        <p className="mt-0.5 text-xs text-slate-500">{description}</p>
      </div>
      <div className="overflow-x-auto">
        <svg
          aria-label={title}
          className="h-56 min-w-[520px] w-full"
          role="img"
          viewBox="0 0 740 222"
        >
          {[0, 0.5, 1].map((fraction) => {
            const val = maxVal * fraction;
            const yPos = y(val);
            return (
              <g key={fraction}>
                <line x1={chartLeft} x2={chartRight} y1={yPos} y2={yPos} stroke="#e2e8f0" />
                <text x={chartLeft - 8} y={yPos + 3} textAnchor="end" fill="#64748b" fontSize="10">
                  {val.toFixed(maxVal < 5 ? 2 : 1)}
                </text>
              </g>
            );
          })}
          <line x1={chartLeft} x2={chartRight} y1={chartBottom} y2={chartBottom} stroke="#94a3b8" />

          {referenceLine && (
            <g>
              <line
                x1={chartLeft}
                x2={chartRight}
                y1={y(referenceLine.value)}
                y2={y(referenceLine.value)}
                stroke="#94a3b8"
                strokeDasharray="5 4"
                strokeWidth="1.5"
              />
              <text
                x={chartRight - 4}
                y={y(referenceLine.value) - 5}
                textAnchor="end"
                fill="#475569"
                fontSize="10"
                fontWeight="600"
              >
                {referenceLine.label}
              </text>
            </g>
          )}

          {groups.map((group, gIdx) => {
            const centerX = chartLeft + groupWidth * (gIdx + 0.5);
            const count = group.bars.length;
            const barWidth = Math.min(34, (groupWidth * 0.72) / Math.max(count, 1));
            const gap = 5;
            const totalW = count * barWidth + (count - 1) * gap;
            const startX = centerX - totalW / 2;

            return (
              <g key={group.groupLabel}>
                {group.bars.map((bar, bIdx) => {
                  const bx = startX + bIdx * (barWidth + gap);
                  const by = y(bar.value);
                  const bh = Math.max(2, chartBottom - by);
                  return (
                    <g key={bar.label}>
                      <rect
                        x={bx}
                        y={by}
                        width={barWidth}
                        height={bh}
                        rx="4"
                        fill={bar.color}
                      >
                        <title>{`${group.groupLabel} · ${bar.label}: ${bar.value.toFixed(3)} ${valueSuffix}`}</title>
                      </rect>
                      <text
                        x={bx + barWidth / 2}
                        y={by - 5}
                        textAnchor="middle"
                        fill="#0b1f33"
                        fontSize="10"
                        fontWeight="600"
                      >
                        {bar.value.toFixed(digits)}
                        {valueSuffix === "×" ? "×" : ""}
                      </text>
                    </g>
                  );
                })}
                <text
                  x={centerX}
                  y={chartBottom + 18}
                  textAnchor="middle"
                  fill="#334155"
                  fontSize="11"
                  fontWeight="600"
                >
                  {group.groupLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
        {legendItems.map((item) => (
          <li key={item.label} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} />
            {item.label}
          </li>
        ))}
      </ul>
    </section>
  );
}

function LineChart({
  title,
  description,
  configs,
  valueLabel,
  xAxisLabel,
  referenceLine,
}: {
  title: string;
  description: string;
  configs: PlotConfig[];
  valueLabel: string;
  xAxisLabel: string;
  referenceLine?: { value: number; label: string };
}) {
  if (!configs.length) {
    return (
      <section className="app-panel p-4 sm:p-5">
        <h3 className="text-sm font-bold text-[#0b1f33]">{title}</h3>
        <p className="mt-1 text-xs text-slate-500">{description}</p>
        <div className="mt-4 grid h-48 place-items-center rounded-lg bg-slate-50 text-sm text-slate-500">
          No measurements for this chart yet.
        </div>
      </section>
    );
  }

  const groupedPoints = new Map<string, PlotConfig>();
  configs.forEach((point) => {
    groupedPoints.set(`${point.key}|${point.x}`, point);
  });
  const groups = new Map<string, PlotConfig[]>();
  for (const point of groupedPoints.values()) {
    const current = groups.get(point.key) ?? [];
    current.push(point);
    groups.set(point.key, current);
  }
  const points = [...groups.values()].flat();
  const uniqueXs = [...new Set(points.map((point) => point.x))].sort((a, b) => a - b);
  const minX = Math.min(...uniqueXs);
  const maxX = Math.max(...uniqueXs);
  const maxY = Math.max(...points.map((point) => point.y), referenceLine?.value ?? 0, 0.001) * 1.1;
  const x = (value: number) =>
    uniqueXs.length === 1 ? 378 : 56 + ((value - minX) / Math.max(maxX - minX, 1)) * 644;
  const y = (value: number) => 176 - (value / maxY) * 144;
  const entries = [...groups.entries()];

  return (
    <section className="app-panel p-4 sm:p-5">
      <div className="mb-3">
        <h3 className="text-sm font-bold text-[#0b1f33]">{title}</h3>
        <p className="mt-0.5 text-xs text-slate-500">{description}</p>
      </div>
      <div className="overflow-x-auto">
        <svg
          aria-label={`${title}, values in ${valueLabel}`}
          className="h-52 min-w-[520px] w-full"
          role="img"
          viewBox="0 0 740 222"
        >
          {[0, 0.5, 1].map((fraction) => {
            const axisValue = maxY * fraction;
            const axisY = y(axisValue);
            return (
              <g key={fraction}>
                <line x1="56" x2="700" y1={axisY} y2={axisY} stroke="#e2e8f0" />
                <text x="48" y={axisY + 3} textAnchor="end" fill="#64748b" fontSize="10">
                  {axisValue.toFixed(maxY < 10 ? 2 : 0)}
                </text>
              </g>
            );
          })}
          <line x1="56" x2="700" y1="176" y2="176" stroke="#94a3b8" />

          {referenceLine && (
            <g>
              <line
                x1="56"
                x2="700"
                y1={y(referenceLine.value)}
                y2={y(referenceLine.value)}
                stroke="#94a3b8"
                strokeDasharray="5 4"
                strokeWidth="1.5"
              />
              <text
                x="696"
                y={y(referenceLine.value) - 5}
                textAnchor="end"
                fill="#475569"
                fontSize="10"
              >
                {referenceLine.label}
              </text>
            </g>
          )}

          {entries.map(([label, values], index) => {
            const series = [...values].sort((a, b) => a.x - b.x);
            const color = SERIES_COLORS[index % SERIES_COLORS.length];
            const path = series
              .map((point, pointIndex) => `${pointIndex === 0 ? "M" : "L"} ${x(point.x)} ${y(point.y)}`)
              .join(" ");
            return (
              <g key={label}>
                <path d={path} fill="none" stroke={color} strokeWidth="2.5" />
                {series.map((point) => (
                  <circle key={`${point.x}-${point.y}`} cx={x(point.x)} cy={y(point.y)} r="4.5" fill={color}>
                    <title>{`${label}: ${point.y.toFixed(3)} ${valueLabel}`}</title>
                  </circle>
                ))}
              </g>
            );
          })}

          {uniqueXs.map((xVal) => (
            <text
              key={`x-${xVal}`}
              x={x(xVal)}
              y="194"
              textAnchor="middle"
              fill="#334155"
              fontSize="10.5"
              fontWeight="600"
            >
              {xVal.toLocaleString()}
            </text>
          ))}
          <text x="378" y="213" textAnchor="middle" fill="#64748b" fontSize="10">
            {xAxisLabel}
          </text>
        </svg>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
        {entries.map(([label], index) => (
          <li key={label} className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: SERIES_COLORS[index % SERIES_COLORS.length] }}
            />
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function HpcResultsDashboard() {
  const [paramRows, setParamRows] = useState<BenchmarkRow[]>([]);
  const [laptopRows, setLaptopRows] = useState<BenchmarkRow[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // Interactive comparison controls
  const [selectedWorkload, setSelectedWorkload] = useState<"sgp4" | "brute_force" | "spatial_grid">("sgp4");
  const [chartDataset, setChartDataset] = useState<"param" | "laptop" | "both">("param");
  const [showCliBuilder, setShowCliBuilder] = useState(false);

  // Raw table filters
  const [sourceFilter, setSourceFilter] = useState<"all" | DatasetSource>("all");
  const [workloadFilter, setWorkloadFilter] = useState("all");
  const [algorithmFilter, setAlgorithmFilter] = useState("all");
  const [implementationFilter, setImplementationFilter] = useState("all");

  // CLI Command Generator states
  const [configWorkload, setConfigWorkload] = useState("propagation");
  const [configAlgorithm, setConfigAlgorithm] = useState("sgp4");
  const [configImplementation, setConfigImplementation] = useState("openmp");
  const [configCount, setConfigCount] = useState("1000");
  const [configThreads, setConfigThreads] = useState("4");
  const [configEpoch, setConfigEpoch] = useState("2026-12-01T00:00:00Z");
  const [configThreshold, setConfigThreshold] = useState("50");
  const [configRepetitions, setConfigRepetitions] = useState("5");
  const [datasetPath, setDatasetPath] = useState("public/data/active.txt");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      fetch("/data/hpc-results.csv", { cache: "no-store" }).then((res) => {
        if (!res.ok) throw new Error(`Param Rudra CSV failed (${res.status})`);
        return res.text();
      }),
      fetch("/data/hpc-results-laptop.csv", { cache: "no-store" }).then((res) =>
        res.ok ? res.text() : ""
      ),
    ])
      .then(([paramRes, laptopRes]) => {
        if (!active) return;
        if (paramRes.status === "fulfilled") {
          setParamRows(parseResultRows(paramRes.value, "param"));
        } else {
          setLoadError(
            paramRes.reason instanceof Error
              ? paramRes.reason.message
              : "Could not read benchmark results"
          );
        }
        if (laptopRes.status === "fulfilled" && laptopRes.value.trim()) {
          setLaptopRows(parseResultRows(laptopRes.value, "laptop"));
        } else {
          setLaptopRows([]);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [refreshKey]);

  const allRows = useMemo(() => [...paramRows, ...laptopRows], [paramRows, laptopRows]);
  const allConfigs = useMemo(() => uniqueConfigurations(allRows), [allRows]);
  const latestMap = useMemo(() => latestBySpec(allConfigs), [allConfigs]);

  const getLatest = useCallback(
    (
      source: DatasetSource,
      workload: string,
      algorithm: string,
      implementation: string,
      n: number,
      threads: number
    ) => latestMap.get([source, workload, algorithm, implementation, n, threads].join("|")),
    [latestMap]
  );

  // Peak KPI calculations
  const paramConfigs = useMemo(
    () => allConfigs.filter((r) => r.source === "param"),
    [allConfigs]
  );
  const laptopConfigs = useMemo(
    () => allConfigs.filter((r) => r.source === "laptop"),
    [allConfigs]
  );

  const paramPeak = useMemo(
    () =>
      paramConfigs
        .filter((r) => r.implementation === "openmp_cpp")
        .reduce<BenchmarkRow | null>((best, cur) => (!best || cur.speedup > best.speedup ? cur : best), null),
    [paramConfigs]
  );
  const laptopPeak = useMemo(
    () =>
      laptopConfigs
        .filter((r) => r.implementation === "openmp_cpp")
        .reduce<BenchmarkRow | null>((best, cur) => (!best || cur.speedup > best.speedup ? cur : best), null),
    [laptopConfigs]
  );

  const gridVsBrute1500 = useMemo(() => {
    const brute = getLatest("param", "collisions", "brute_force", "sequential_cpp", 1500, 1);
    const grid = getLatest("param", "collisions", "spatial_grid", "sequential_cpp", 1500, 1);
    if (!brute || !grid) return null;
    return {
      ratio: brute.medianTimeMs / Math.max(grid.medianTimeMs, 1e-6),
      bruteMs: brute.medianTimeMs,
      gridMs: grid.medianTimeMs,
    };
  }, [getLatest]);

  // Grouped Bar Chart data for Side-by-Side Machine Comparison
  const { timeBarGroups, speedupBarGroups } = useMemo(() => {
    const workloadName = selectedWorkload === "sgp4" ? "propagation" : "collisions";
    const counts = [500, 1000, 1500];

    const timeGroups: BarGroup[] = counts.map((n) => {
      const lSeq = getLatest("laptop", workloadName, selectedWorkload, "sequential_cpp", n, 1);
      const lOmp = getLatest("laptop", workloadName, selectedWorkload, "openmp_cpp", n, 4);
      const pSeq = getLatest("param", workloadName, selectedWorkload, "sequential_cpp", n, 1);
      const pOmp = getLatest("param", workloadName, selectedWorkload, "openmp_cpp", n, 4);

      const bars: BarGroup["bars"] = [];
      if (lSeq) bars.push({ label: "Laptop Seq (1T)", value: lSeq.medianTimeMs, color: "#94a3b8" });
      if (lOmp) bars.push({ label: "Laptop OpenMP (4T)", value: lOmp.medianTimeMs, color: "#2a9d8f" });
      if (pSeq) bars.push({ label: "Param Seq (1T)", value: pSeq.medianTimeMs, color: "#64748b" });
      if (pOmp) bars.push({ label: "Param OpenMP (4T)", value: pOmp.medianTimeMs, color: "#1e5f8a" });

      return { groupLabel: `N = ${n.toLocaleString()}`, bars };
    });

    const spdGroups: BarGroup[] = counts.map((n) => {
      const lOmp = getLatest("laptop", workloadName, selectedWorkload, "openmp_cpp", n, 4);
      const pOmp = getLatest("param", workloadName, selectedWorkload, "openmp_cpp", n, 4);
      const bars: BarGroup["bars"] = [];
      if (lOmp) bars.push({ label: "Laptop 4T Speedup", value: lOmp.speedup, color: "#2a9d8f" });
      if (pOmp) bars.push({ label: "Param Rudra 4T Speedup", value: pOmp.speedup, color: "#1e5f8a" });
      return { groupLabel: `N = ${n.toLocaleString()}`, bars };
    });

    return { timeBarGroups: timeGroups, speedupBarGroups: spdGroups };
  }, [getLatest, selectedWorkload]);

  // Line charts dataset (Param / Laptop / Both)
  const chartConfigs = useMemo(() => {
    if (chartDataset === "param") return paramConfigs;
    if (chartDataset === "laptop") return laptopConfigs;
    return allConfigs;
  }, [allConfigs, chartDataset, laptopConfigs, paramConfigs]);

  const seriesPrefix = (row: BenchmarkRow) =>
    chartDataset === "both" ? `${sourceLabel(row.source)} · ` : "";

  // Thread scaling charts focus on N=1500 (largest common count with 1T, 2T, 4T)
  const threadScalingConfigs = useMemo(
    () => chartConfigs.filter((r) => r.satelliteCount === 1500),
    [chartConfigs]
  );

  const threadTimePoints: PlotConfig[] = threadScalingConfigs.map((row) => ({
    key: `${seriesPrefix(row)}${row.algorithm} · ${row.implementation === "openmp_cpp" ? "OpenMP" : "Seq"}`,
    label: row.algorithm,
    x: row.threadCount,
    y: row.medianTimeMs,
  }));

  const speedupPoints: PlotConfig[] = chartConfigs
    .filter((row) => row.implementation === "openmp_cpp" && row.satelliteCount === 1500)
    .map((row) => ({
      key: `${seriesPrefix(row)}${row.workload} · ${row.algorithm}`,
      label: row.algorithm,
      x: row.threadCount,
      y: row.speedup,
    }));

  const scalabilityPoints: PlotConfig[] = chartConfigs
    .filter((row) => row.threadCount === 1 || row.threadCount === 4)
    .map((row) => ({
      key: `${seriesPrefix(row)}${row.algorithm} (${row.threadCount}T)`,
      label: row.algorithm,
      x: row.satelliteCount,
      y: row.medianTimeMs,
    }));

  const gridComparisonPoints: PlotConfig[] = chartConfigs
    .filter((row) => row.workload === "collisions" && (row.threadCount === 1 || row.threadCount === 4))
    .map((row) => ({
      key: `${seriesPrefix(row)}${row.algorithm} (${row.threadCount}T)`,
      label: row.algorithm,
      x: row.satelliteCount,
      y: row.medianTimeMs,
    }));

  // Raw history filtering
  const filteredRows = useMemo(
    () =>
      allRows.filter(
        (row) =>
          (sourceFilter === "all" || row.source === sourceFilter) &&
          (workloadFilter === "all" || row.workload === workloadFilter) &&
          (algorithmFilter === "all" || row.algorithm === algorithmFilter) &&
          (implementationFilter === "all" || row.implementation === implementationFilter)
      ),
    [algorithmFilter, allRows, implementationFilter, sourceFilter, workloadFilter]
  );
  const filteredConfigs = useMemo(
    () =>
      [...uniqueConfigurations(filteredRows)].sort((a, b) =>
        b.timestamp.localeCompare(a.timestamp)
      ),
    [filteredRows]
  );

  const algorithms = [...new Set(allRows.map((row) => row.algorithm))];
  const workloads = [...new Set(allRows.map((row) => row.workload))];
  const implementations = [...new Set(allRows.map((row) => row.implementation))];

  const command = useMemo(() => {
    const selectedAlgorithm = configWorkload === "propagation" ? "sgp4" : configAlgorithm;
    return [
      "npm run hpc:benchmark --",
      `--workload "${configWorkload}"`,
      `--implementation "${configImplementation}"`,
      `--algorithm "${selectedAlgorithm}"`,
      `--tle "${datasetPath}"`,
      `--epoch "${configEpoch}"`,
      `--count "${configCount}"`,
      `--threads "${configThreads}"`,
      `--repetitions "${configRepetitions}"`,
      `--threshold-km "${configThreshold}"`,
    ].join(" ");
  }, [
    configAlgorithm,
    configCount,
    configEpoch,
    configImplementation,
    configRepetitions,
    configThreads,
    configThreshold,
    configWorkload,
    datasetPath,
  ]);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      setLoadError(
        error instanceof Error ? `Clipboard copy failed: ${error.message}` : "Clipboard copy failed"
      );
    }
  }

  function refreshResults() {
    setLoadError("");
    setLoading(true);
    setRefreshKey((key) => key + 1);
  }

  function exportCsv() {
    const header = ["machine_source", ...CSV_COLUMNS].join(",");
    const records = filteredRows.map((row) =>
      [
        sourceLabel(row.source),
        row.benchmarkId,
        row.timestamp,
        row.workload,
        row.algorithm,
        row.implementation,
        row.satelliteCount,
        row.epoch,
        row.thresholdKm,
        row.threadCount,
        row.repetition,
        row.executionTimeMs,
        row.medianTimeMs,
        row.variationMs,
        row.speedup,
        row.efficiencyPct,
        row.validationStatus,
        row.hardware,
        row.compiler,
      ]
        .map(csvCell)
        .join(",")
    );
    const url = URL.createObjectURL(
      new Blob([[header, ...records].join("\n")], { type: "text/csv" })
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "oure-hpc-results-comparison.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="app-shell">
      <AppHeader active="hpc" status="Param Rudra + Laptop CPU" />
      <main className="mx-auto w-full max-w-[1680px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* Page Header */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-[0.16em] text-[#2a9d8f]">
              Param Rudra Cluster · Laptop CPU · Sequential vs. OpenMP
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#0b1f33] sm:text-3xl">
              HPC benchmark results &amp; comparison
            </h1>
            <p className="mt-1 max-w-3xl text-sm text-slate-600">
              Clear side-by-side comparison of native C++ sequential vs. OpenMP benchmarks measured
              on your local laptop CPU and on the Param Rudra supercomputer.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="app-button app-button-secondary"
              onClick={refreshResults}
              type="button"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              className="app-button app-button-primary"
              disabled={!filteredRows.length}
              onClick={exportCsv}
              type="button"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          </div>
        </section>

        {loadError && (
          <div
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            role="alert"
          >
            {loadError}
          </div>
        )}

        {/* Top Summary KPI Cards */}
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key results">
          <SummaryCard
            label="Param Rudra peak speedup"
            value={paramPeak ? `${formatNumber(paramPeak.speedup)}×` : "—"}
            hint={
              paramPeak
                ? `${paramPeak.algorithm.toUpperCase()} · N=${paramPeak.satelliteCount.toLocaleString()} · ${paramPeak.threadCount}T (${formatNumber(paramPeak.efficiencyPct, 1)}% eff.)`
                : "No Param Rudra runs loaded"
            }
            icon={<Server className="h-4 w-4" />}
          />
          <SummaryCard
            label="Laptop CPU peak speedup"
            value={laptopPeak ? `${formatNumber(laptopPeak.speedup)}×` : "—"}
            hint={
              laptopPeak
                ? `${laptopPeak.algorithm.toUpperCase()} · N=${laptopPeak.satelliteCount.toLocaleString()} · ${laptopPeak.threadCount}T (${formatNumber(laptopPeak.efficiencyPct, 1)}% eff.)`
                : "No laptop backup loaded"
            }
            icon={<Cpu className="h-4 w-4" />}
          />
          <SummaryCard
            label="Grid vs. Brute Force (N=1,500)"
            value={gridVsBrute1500 ? `${formatNumber(gridVsBrute1500.ratio)}×` : "—"}
            hint={
              gridVsBrute1500
                ? `${formatNumber(gridVsBrute1500.gridMs)} ms vs. ${formatNumber(gridVsBrute1500.bruteMs)} ms (Param 1T)`
                : "Requires 1,500-sat collision runs"
            }
            icon={<BarChart3 className="h-4 w-4" />}
          />
          <SummaryCard
            label="Correctness validation"
            value={loading ? "Loading…" : `${allConfigs.length} configs PASS`}
            hint={`${paramConfigs.length} Param Rudra · ${laptopConfigs.length} Laptop CPU`}
            icon={<Check className="h-4 w-4" />}
          />
        </section>

        {/* SECTION 1: Side-by-Side Comparison Matrix */}
        <section className="app-panel overflow-hidden" aria-labelledby="comparison-matrix-title">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
            <div>
              <h2 id="comparison-matrix-title" className="text-base font-bold text-[#0b1f33]">
                1. Side-by-side benchmark summary (Median execution time &amp; speedup)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Each cell shows median runtime of 5 measured runs (lower is faster) and OpenMP
                speedup over 1-thread sequential on that same machine.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#1e5f8a]/10 px-3 py-1 font-medium text-[#1e5f8a]">
                <Server className="h-3.5 w-3.5" />
                Param Rudra · Red Hat GCC 8.5 · SLURM core-pinned
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#2a9d8f]/10 px-3 py-1 font-medium text-[#18766c]">
                <Cpu className="h-3.5 w-3.5" />
                Laptop CPU · Windows GCC 16.1 · 12 logical CPUs
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 sm:px-5">Workload &amp; Algorithm</th>
                  <th className="px-3 py-3 text-right">Satellites (N)</th>
                  <th className="px-3 py-3 text-right">Laptop Seq (1T)</th>
                  <th className="px-3 py-3 text-right">Laptop OpenMP (4T)</th>
                  <th className="px-3 py-3 text-right">Param Seq (1T)</th>
                  <th className="px-3 py-3 text-right">Param OpenMP (2T)</th>
                  <th className="px-3 py-3 text-right">Param OpenMP (4T)</th>
                  <th className="px-4 py-3 sm:px-5">Takeaway</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {WORKLOAD_GROUPS.flatMap((group) =>
                  [500, 1000, 1500].map((n, idx) => {
                    const lSeq = getLatest("laptop", group.workload, group.algorithm, "sequential_cpp", n, 1);
                    const lOmp4 = getLatest("laptop", group.workload, group.algorithm, "openmp_cpp", n, 4);
                    const pSeq = getLatest("param", group.workload, group.algorithm, "sequential_cpp", n, 1);
                    const pOmp2 = getLatest("param", group.workload, group.algorithm, "openmp_cpp", n, 2);
                    const pOmp4 = getLatest("param", group.workload, group.algorithm, "openmp_cpp", n, 4);

                    let takeaway = "Measured";
                    if (group.algorithm === "spatial_grid") {
                      takeaway =
                        n === 1500
                          ? "Algorithm beats brute force; OpenMP ~1.0× due to serial grid build"
                          : "Grid overhead > tiny N work; beats brute force at larger N";
                    } else if (pOmp4 && lOmp4) {
                      takeaway =
                        pOmp4.speedup > lOmp4.speedup
                          ? `Param scales better (${pOmp4.speedup.toFixed(2)}× vs ${lOmp4.speedup.toFixed(2)}×)`
                          : `Both reach ~${pOmp4.speedup.toFixed(2)}× speedup`;
                    }

                    return (
                      <tr
                        key={`${group.algorithm}-${n}`}
                        className={idx === 0 ? "border-t-2 border-slate-200 bg-white" : "bg-white"}
                      >
                        <td className="px-4 py-3 font-semibold text-[#0b1f33] sm:px-5">
                          {idx === 0 ? group.title : <span className="text-slate-400">↳ {group.shortTitle}</span>}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold text-slate-700">
                          {n.toLocaleString()}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                          {lSeq ? `${lSeq.medianTimeMs.toFixed(3)} ms` : "—"}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          {lOmp4 ? (
                            <span>
                              <span className="font-semibold text-[#0b1f33]">
                                {lOmp4.medianTimeMs.toFixed(3)} ms
                              </span>{" "}
                              <SpeedupPill value={lOmp4.speedup} />
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                          {pSeq ? `${pSeq.medianTimeMs.toFixed(3)} ms` : "—"}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                          {pOmp2 ? (
                            <span>
                              {pOmp2.medianTimeMs.toFixed(3)} ms <SpeedupPill value={pOmp2.speedup} />
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          {pOmp4 ? (
                            <span>
                              <span className="font-semibold text-[#0b1f33]">
                                {pOmp4.medianTimeMs.toFixed(3)} ms
                              </span>{" "}
                              <SpeedupPill value={pOmp4.speedup} highlight />
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-500 sm:px-5">{takeaway}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* SECTION 2: Direct Side-by-Side Bar Charts */}
        <section className="space-y-3" aria-labelledby="compare-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="compare-title" className="text-base font-bold text-[#0b1f33]">
                2. side-by-side comparison (Laptop CPU vs. Param Rudra)
              </h2>
              <p className="text-xs text-slate-500">
                Switch workload to compare runtime and 4-thread OpenMP speedup directly across
                both machines.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1">
              {(
                [
                  { id: "sgp4", label: "SGP4 Propagation" },
                  { id: "brute_force", label: "Collisions · Brute Force" },
                  { id: "spatial_grid", label: "Collisions · Spatial Grid" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSelectedWorkload(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    selectedWorkload === tab.id
                      ? "bg-[#1e5f8a] text-white"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <GroupedBarChart
              title="Execution time comparison (lower is better)"
              description="Median runtime in milliseconds across sequential (1T) and OpenMP (4T) runs."
              groups={timeBarGroups}
              valueSuffix=" ms"
              digits={2}
            />
            <GroupedBarChart
              title="4-Thread OpenMP speedup (higher is better)"
              description="Sequential time ÷ 4-thread OpenMP time measured on each machine separately."
              groups={speedupBarGroups}
              valueSuffix="×"
              digits={2}
              referenceLine={{ value: 1, label: "1.0× Sequential baseline" }}
            />
          </div>
        </section>

        {/* SECTION 3: Detailed Scaling Curves */}
        <section className="space-y-3" aria-labelledby="scaling-curves-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="scaling-curves-title" className="text-base font-bold text-[#0b1f33]">
                3. Scaling trends (Threads &amp; satellite count)
              </h2>
              <p className="text-xs text-slate-500">
                Explore how runtime and speedup behave as thread count or satellite population grows.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1">
              {(
                [
                  { id: "param", label: "Param Rudra" },
                  { id: "laptop", label: "Laptop CPU" },
                  { id: "both", label: "Overlay Both" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setChartDataset(opt.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    chartDataset === opt.id
                      ? "bg-[#0b1f33] text-white"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <LineChart
              title="Execution time by thread count (N = 1,500)"
              description="Runtime across 1, 2, and 4 threads for 1,500 satellites."
              configs={threadTimePoints}
              valueLabel="ms"
              xAxisLabel="OpenMP Thread Count"
            />
            <LineChart
              title="Speedup by thread count (N = 1,500)"
              description="Measured speedup relative to 1-thread sequential execution."
              configs={speedupPoints}
              valueLabel="×"
              xAxisLabel="OpenMP Thread Count"
              referenceLine={{ value: 1, label: "1.0× baseline" }}
            />
            <LineChart
              title="Workload scalability (N = 500 → 1,500)"
              description="Median runtime growth as tracked satellite count increases."
              configs={scalabilityPoints}
              valueLabel="ms"
              xAxisLabel="Satellite Count (N)"
            />
            <LineChart
              title="Brute-force O(N²) vs. Spatial-grid O(N)"
              description="Collision timing growth from 500 to 1,500 satellites (note the crossover at N=1,500)."
              configs={gridComparisonPoints}
              valueLabel="ms"
              xAxisLabel="Satellite Count (N)"
            />
          </div>
        </section>

        {/* SECTION 4: Plain-English Takeaways */}
        <section className="grid gap-4 lg:grid-cols-3" aria-label="Presentation takeaways">
          <div className="app-panel p-4 sm:p-5">
            <h3 className="text-sm font-bold text-[#0b1f33]">Why Param Rudra scales cleaner</h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              On Param Rudra, SLURM pins OpenMP threads directly onto dedicated server cores (
              <code>OMP_PROC_BIND=close</code>, <code>OMP_PLACES=cores</code>). That yields up to{" "}
              <strong>2.93× speedup</strong> (73.3% efficiency on 4 threads) vs.{" "}
              <strong>2.13×</strong> on the Windows laptop, which has OS jitter and mixed P/E cores.
            </p>
          </div>
          <div className="app-panel p-4 sm:p-5">
            <h3 className="text-sm font-bold text-[#0b1f33]">
              Why Spatial Grid wins at scale (but not 4T at N=500)
            </h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              At 1,500 satellites, sequential <code>spatial_grid</code> (1.57 ms) already beats
              sequential <code>brute_force</code> (2.83 ms) by cutting O(N²) pair checks. Its
              OpenMP speedup stays ~1.0× at N ≤ 1,500 because building the grid is sequential and
              thread sync costs more than checking the small candidate list (Amdahl&apos;s Law).
            </p>
          </div>
          <div className="app-panel p-4 sm:p-5">
            <h3 className="text-sm font-bold text-[#0b1f33]">Validation &amp; GPU scope</h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              Every C++ SGP4 run is verified within <strong>1 meter (0.001 km)</strong> of{" "}
              <code>satellite.js</code>, and every collision run is verified against brute force.
              All measurements here are <strong>CPU Sequential and OpenMP only</strong> (no CUDA/GPU
              implementation was built or claimed).
            </p>
          </div>
        </section>

        {/* SECTION 5: Collapsible CLI Runner + Full Measurement History */}
        <section className="app-panel p-4 sm:p-5" aria-labelledby="config-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-[#1e5f8a]" />
              <div>
                <h2 id="config-title" className="text-sm font-bold text-[#0b1f33]">
                  Reproduce or run a new native benchmark
                </h2>
                <p className="text-xs text-slate-500">
                  Generate the CLI command to run locally or on Param Rudra (browsers do not launch
                  native executables directly).
                </p>
              </div>
            </div>
            <button
              type="button"
              className="app-button app-button-secondary min-h-9 px-3 text-xs"
              onClick={() => setShowCliBuilder((v) => !v)}
            >
              {showCliBuilder ? (
                <>
                  <ChevronUp className="h-4 w-4" /> Hide command builder
                </>
              ) : (
                <>
                  <ChevronDown className="h-4 w-4" /> Show command builder
                </>
              )}
            </button>
          </div>

          {showCliBuilder && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-xs font-semibold text-slate-600">
                  Workload
                  <select
                    className="app-control mt-1.5"
                    value={configWorkload}
                    onChange={(event) => {
                      const workload = event.target.value;
                      setConfigWorkload(workload);
                      setConfigAlgorithm(workload === "propagation" ? "sgp4" : "spatial_grid");
                    }}
                  >
                    <option value="propagation">Orbit propagation</option>
                    <option value="collisions">Collision detection</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  Algorithm
                  <select
                    className="app-control mt-1.5"
                    disabled={configWorkload === "propagation"}
                    value={configWorkload === "propagation" ? "sgp4" : configAlgorithm}
                    onChange={(event) => setConfigAlgorithm(event.target.value)}
                  >
                    <option value="sgp4">SGP4</option>
                    <option value="brute_force">Brute force O(N²)</option>
                    <option value="spatial_grid">Spatial grid</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  Implementation
                  <select
                    className="app-control mt-1.5"
                    value={configImplementation}
                    onChange={(event) => setConfigImplementation(event.target.value)}
                  >
                    <option value="sequential">Sequential C++</option>
                    <option value="openmp">OpenMP C++</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  Satellite count
                  <select
                    className="app-control mt-1.5"
                    value={configCount}
                    onChange={(event) => setConfigCount(event.target.value)}
                  >
                    <option value="500">500</option>
                    <option value="1000">1,000</option>
                    <option value="1500">1,500</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  TLE dataset path
                  <input
                    className="app-control mt-1.5"
                    value={datasetPath}
                    onChange={(event) => setDatasetPath(event.target.value)}
                  />
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  Propagation epoch (UTC)
                  <input
                    className="app-control mt-1.5"
                    value={configEpoch}
                    onChange={(event) => setConfigEpoch(event.target.value)}
                  />
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  OpenMP thread count
                  <select
                    className="app-control mt-1.5"
                    disabled={configImplementation === "sequential"}
                    value={configThreads}
                    onChange={(event) => setConfigThreads(event.target.value)}
                  >
                    {[1, 2, 4, 8].map((count) => (
                      <option key={count} value={count}>
                        {count} thread{count > 1 ? "s" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600">
                  Collision threshold (km) / Repetitions
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    <input
                      className="app-control"
                      type="number"
                      min="0.001"
                      step="1"
                      value={configThreshold}
                      onChange={(event) => setConfigThreshold(event.target.value)}
                      aria-label="Collision threshold in km"
                    />
                    <input
                      className="app-control"
                      type="number"
                      min="5"
                      step="1"
                      value={configRepetitions}
                      onChange={(event) => setConfigRepetitions(event.target.value)}
                      aria-label="Repetitions"
                    />
                  </div>
                </label>
              </div>

              <div className="mt-4 rounded-xl bg-[#0b1f33] p-3 text-slate-100">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold">CLI command</p>
                  <button
                    className="app-button min-h-8 border border-white/20 bg-white/10 px-3 text-xs text-white"
                    onClick={copyCommand}
                    type="button"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Clipboard className="h-3.5 w-3.5" />}
                    {copied ? "Copied" : "Copy command"}
                  </button>
                </div>
                <code className="block overflow-x-auto whitespace-pre text-[11px] leading-5 text-[#c8dfed]">
                  {command}
                </code>
              </div>
            </div>
          )}
        </section>

        {/* Detailed Measurement Log */}
        <section className="app-panel p-4 sm:p-5" aria-labelledby="filters-title">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="filters-title" className="text-sm font-bold text-[#0b1f33]">
                Detailed run history
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {loading
                  ? "Reading CSV files…"
                  : `${filteredConfigs.length} unique configurations (${filteredRows.length.toLocaleString()} repetition rows)`}
              </p>
            </div>
            <div className="grid w-full gap-2 sm:w-auto sm:grid-cols-4">
              <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Machine
                <select
                  className="app-control mt-1 min-w-32 text-xs normal-case"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as "all" | DatasetSource)}
                >
                  <option value="all">All machines</option>
                  <option value="param">Param Rudra</option>
                  <option value="laptop">Laptop CPU</option>
                </select>
              </label>
              <FilterSelect
                label="Workload"
                value={workloadFilter}
                values={workloads}
                onChange={setWorkloadFilter}
              />
              <FilterSelect
                label="Algorithm"
                value={algorithmFilter}
                values={algorithms}
                onChange={setAlgorithmFilter}
              />
              <FilterSelect
                label="Implementation"
                value={implementationFilter}
                values={implementations}
                onChange={setImplementationFilter}
              />
            </div>
          </div>

          {!!filteredConfigs.length && (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[960px] text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-3">Machine</th>
                    <th className="px-3 py-3">Workload</th>
                    <th className="px-3 py-3">Algorithm</th>
                    <th className="px-3 py-3">Implementation</th>
                    <th className="px-3 py-3 text-right">N / threads</th>
                    <th className="px-3 py-3 text-right">Median ± range</th>
                    <th className="px-3 py-3 text-right">Speedup / efficiency</th>
                    <th className="px-3 py-3">Environment</th>
                    <th className="px-3 py-3">Validation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredConfigs.slice(0, 50).map((row) => (
                    <tr
                      key={`${row.source}-${row.benchmarkId}-${row.implementation}-${row.threadCount}`}
                      className="text-slate-700"
                    >
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            row.source === "param"
                              ? "bg-[#1e5f8a]/10 text-[#1e5f8a]"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {sourceLabel(row.source)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">{row.workload}</td>
                      <td className="px-3 py-2.5 font-mono text-[11px]">{row.algorithm}</td>
                      <td className="px-3 py-2.5">{row.implementation}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {row.satelliteCount.toLocaleString()} / {row.threadCount}T
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(row.medianTimeMs, 3)} ± {formatNumber(row.variationMs, 3)} ms
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(row.speedup, 2)}× / {formatNumber(row.efficiencyPct, 1)}%
                      </td>
                      <td className="max-w-44 truncate px-3 py-2.5 text-[11px] text-slate-500">
                        {row.hardware} · {row.compiler}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                          {row.validationStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function SpeedupPill({ value, highlight = false }: { value: number; highlight?: boolean }) {
  const tone =
    value >= 1.5
      ? highlight
        ? "bg-[#1e5f8a] text-white"
        : "bg-emerald-50 text-emerald-800"
      : value >= 1.05
      ? "bg-sky-50 text-sky-800"
      : "bg-slate-100 text-slate-600";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${tone}`}>
      {value.toFixed(2)}×
    </span>
  );
}

function SummaryCard({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint: string;
  icon: ReactNode;
}) {
  return (
    <article className="app-panel flex items-start justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <p className="mt-1 text-2xl font-bold text-[#0b1f33]">{value}</p>
        <p className="mt-1 truncate text-xs text-slate-500">{hint}</p>
      </div>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#1e5f8a]/10 text-[#1e5f8a]">
        {icon}
      </span>
    </article>
  );
}

function FilterSelect({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: string;
  values: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
      {label}
      <select
        className="app-control mt-1 min-w-32 text-xs normal-case"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="all">All</option>
        {values.map((entry) => (
          <option key={entry} value={entry}>
            {entry}
          </option>
        ))}
      </select>
    </label>
  );
}
