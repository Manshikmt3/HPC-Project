"use client";

import React, { useMemo, useState } from "react";
import { AlertCircle, Satellite, Zap } from "lucide-react";
import {
  Conjunction,
  DEFAULT_RISK_THRESHOLDS,
  RiskLevel,
  RiskThresholds,
  riskOf,
  Tle,
} from "../lib/types";

interface ConjunctionTableProps {
  conjunctions: Conjunction[];
  selectedPair: [number, number] | null;
  onSelectPair: (pair: [number, number] | null) => void;
  tles: Tle[];
  thresholds?: RiskThresholds;
  simTimestampMs?: number | null;
}

const riskStyles: Record<RiskLevel, string> = {
  high: "border-rose-200 bg-rose-50 text-rose-700",
  medium: "border-amber-200 bg-amber-50 text-amber-800",
  low: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

function RiskBadge({ risk }: { risk: RiskLevel }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${riskStyles[risk]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {risk}
    </span>
  );
}

export default function ConjunctionTable({
  conjunctions,
  selectedPair,
  onSelectPair,
  tles,
  thresholds = DEFAULT_RISK_THRESHOLDS,
  simTimestampMs = null,
}: ConjunctionTableProps) {
  const [query, setQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState<"all" | RiskLevel>("all");
  const [sortKey, setSortKey] = useState<"distance" | "name" | "risk">("distance");
  const [descending, setDescending] = useState(false);
  const simTimeLabel = simTimestampMs
    ? new Date(simTimestampMs).toISOString().replace(".000Z", " UTC")
    : null;
  const visibleRows = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const filtered = conjunctions.filter((row) => {
      const satA = tles[row.a];
      const satB = tles[row.b];
      const risk = riskOf(row.distKm, thresholds);
      if (riskFilter !== "all" && risk !== riskFilter) return false;
      if (!search) return true;
      return [
        satA?.name,
        satA?.noradId,
        satB?.name,
        satB?.noradId,
      ].some((value) => value?.toLocaleLowerCase().includes(search));
    });
    const riskOrder: Record<RiskLevel, number> = {
      high: 0,
      medium: 1,
      low: 2,
    };
    filtered.sort((left, right) => {
      let comparison = 0;
      if (sortKey === "distance") {
        comparison = left.distKm - right.distKm;
      } else if (sortKey === "risk") {
        comparison =
          riskOrder[riskOf(left.distKm, thresholds)] -
          riskOrder[riskOf(right.distKm, thresholds)];
      } else {
        const leftName = `${tles[left.a]?.name ?? ""}:${tles[left.a]?.noradId ?? ""}:${tles[left.b]?.name ?? ""}:${tles[left.b]?.noradId ?? ""}`;
        const rightName = `${tles[right.a]?.name ?? ""}:${tles[right.a]?.noradId ?? ""}:${tles[right.b]?.name ?? ""}:${tles[right.b]?.noradId ?? ""}`;
        comparison = leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
      }
      if (comparison === 0) {
        comparison = left.a !== right.a ? left.a - right.a : left.b - right.b;
      }
      return descending ? -comparison : comparison;
    });
    return filtered;
  }, [conjunctions, descending, query, riskFilter, sortKey, thresholds, tles]);

  const chooseSort = (key: "distance" | "name" | "risk") => {
    if (sortKey === key) setDescending((value) => !value);
    else {
      setSortKey(key);
      setDescending(false);
    }
  };

  return (
    <section className="app-panel overflow-hidden" aria-labelledby="conjunctions-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-4 sm:px-5">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-[#1e5f8a]" />
          <div>
            <h2 id="conjunctions-title" className="text-sm font-bold text-[#0b1f33]">
              Closest current approaches
            </h2>
            <p className="text-[11px] text-slate-500">
              Demonstration thresholds: High ≤ {thresholds.criticalKm} km · Medium ≤{" "}
              {thresholds.warningKm} km · Low &gt; {thresholds.warningKm} km
            </p>
          </div>
        </div>
        <div className="text-right text-xs text-slate-500">
          <div>
            {conjunctions.length
              ? `${visibleRows.length} of ${conjunctions.length} unique pairs`
              : "No screening results"}
          </div>
          {simTimeLabel && (
            <div className="font-mono text-[10px] text-slate-400">Snapshot: {simTimeLabel}</div>
          )}
        </div>
      </header>

      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <input
          aria-label="Search satellites by name or NORAD ID"
          className="min-w-[180px] flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs outline-none focus:border-[#1e5f8a]"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search name or NORAD ID"
          type="search"
          value={query}
        />
        <select
          aria-label="Filter by risk level"
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
          onChange={(event) => setRiskFilter(event.target.value as "all" | RiskLevel)}
          value={riskFilter}
        >
          <option value="all">All risk levels</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <span className="self-center text-[10px] text-slate-500">
          Sort by{" "}
          <button className="font-semibold text-[#1e5f8a]" onClick={() => chooseSort("distance")} type="button">
            separation {sortKey === "distance" ? (descending ? "↓" : "↑") : ""}
          </button>
          {" · "}
          <button className="font-semibold text-[#1e5f8a]" onClick={() => chooseSort("name")} type="button">
            name {sortKey === "name" ? (descending ? "↓" : "↑") : ""}
          </button>
          {" · "}
          <button className="font-semibold text-[#1e5f8a]" onClick={() => chooseSort("risk")} type="button">
            risk {sortKey === "risk" ? (descending ? "↓" : "↑") : ""}
          </button>
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 sm:px-5">Satellite 1 (NORAD ID)</th>
              <th className="px-4 py-3">Satellite 2 (NORAD ID)</th>
              <th className="px-4 py-3 text-right">Current separation (km)</th>
              <th className="px-4 py-3 text-center">Risk</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-500">
                  {conjunctions.length === 0
                    ? "Run live screening to find close pairs in the current satellite snapshot."
                    : "No pairs match the current search and risk filters."}
                </td>
              </tr>
            ) : (
              visibleRows.slice(0, 250).map((row) => {
                const isSelected =
                  selectedPair?.[0] === row.a && selectedPair?.[1] === row.b;
                const satA = tles[row.a];
                const satB = tles[row.b];
                const nameA = satA?.name || `SAT #${row.a}`;
                const nameB = satB?.name || `SAT #${row.b}`;
                const idA = satA?.noradId || String(row.a);
                const idB = satB?.noradId || String(row.b);
                const risk = riskOf(row.distKm, thresholds);

                return (
                  <tr
                    key={`${row.a}-${row.b}`}
                    aria-selected={Boolean(isSelected)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? "bg-[#2a9d8f]/10" : "hover:bg-slate-50"
                    }`}
                    onClick={() =>
                      onSelectPair(isSelected ? null : [row.a, row.b])
                    }
                  >
                    <td className="px-4 py-3 sm:px-5">
                      <span className="inline-flex max-w-[260px] items-center gap-2 truncate font-medium text-[#1e5f8a]">
                        <Satellite className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{nameA}</span>
                        <span className="font-mono text-[10px] text-slate-500">
                          NORAD {idA}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex max-w-[260px] items-center gap-2 truncate text-slate-700">
                        <Zap className="h-3.5 w-3.5 shrink-0 text-[#2a9d8f]" />
                        <span className="truncate">{nameB}</span>
                        <span className="font-mono text-[10px] text-slate-500">
                          NORAD {idB}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {row.distKm.toFixed(3)} km
                    </td>
                    <td className="px-4 py-3 text-center">
                      <RiskBadge risk={risk} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {visibleRows.length > 250 && (
        <p className="border-t border-slate-100 px-4 py-2 text-center text-[10px] text-slate-500">
          Showing 250 of {visibleRows.length} matches. Refine the search or risk filter to narrow results.
        </p>
      )}

      {selectedPair && (
        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-xs text-[#1e5f8a] sm:px-5">
          <span>
            Pair {tles[selectedPair[0]]?.name || selectedPair[0]} (NORAD{" "}
            {tles[selectedPair[0]]?.noradId || selectedPair[0]}) ↔{" "}
            {tles[selectedPair[1]]?.name || selectedPair[1]} (NORAD{" "}
            {tles[selectedPair[1]]?.noradId || selectedPair[1]}) selected in the 3D view
          </span>
          <button
            className="font-semibold text-slate-500 hover:text-slate-800"
            onClick={() => onSelectPair(null)}
            type="button"
          >
            Clear
          </button>
        </footer>
      )}
    </section>
  );
}
