export interface Tle {
  noradId: string;
  name: string;
  line1: string;
  line2: string;
  epochMs: number;
}

export interface Conjunction {
  a: number;
  b: number;
  distKm: number;
  satelliteIdA?: string;
  satelliteIdB?: string;
}

export type RiskLevel = "high" | "medium" | "low";

export interface RiskThresholds {
  /** Critical separation threshold in km (demonstration default, not an operational standard) */
  criticalKm: number;
  /** Warning separation threshold in km (demonstration default, not an operational standard) */
  warningKm: number;
}

/**
 * Demonstration risk thresholds in kilometres.
 * These are configurable demonstration thresholds, not validated operational conjunction standards.
 * - HIGH: distance <= criticalKm (enters configured critical range)
 * - MEDIUM: criticalKm < distance <= warningKm (enters configured warning range)
 * - LOW: distance > warningKm (outside configured warning range)
 */
export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  criticalKm: 10,
  warningKm: 50,
};

export function riskOf(
  distKm: number,
  thresholds: RiskThresholds = DEFAULT_RISK_THRESHOLDS
): RiskLevel {
  if (!Number.isFinite(distKm) || distKm < 0) {
    throw new RangeError("Risk classification requires a finite non-negative separation in km");
  }
  const { criticalKm, warningKm } = thresholds ?? DEFAULT_RISK_THRESHOLDS;
  if (
    !Number.isFinite(criticalKm) ||
    !Number.isFinite(warningKm) ||
    criticalKm < 0 ||
    warningKm <= criticalKm
  ) {
    throw new RangeError(
      "Risk thresholds must be finite kilometre values with 0 <= criticalKm < warningKm"
    );
  }
  if (distKm <= criticalKm) return "high";
  if (distKm <= warningKm) return "medium";
  return "low";
}
