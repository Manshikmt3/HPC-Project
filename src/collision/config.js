/**
 * Collision Detection Configuration
 * Holds tunable demonstration thresholds, spatial grid parameters, and risk-level definitions.
 *
 * NOTE: The default risk thresholds below (10 km critical, 50 km warning, 100 km screening)
 * are configurable demonstration thresholds, NOT validated operational conjunction standards.
 */

export const COLLISION_CONFIG = {
  // Spatial partitioning grid cell size in kilometers (dynamically matched to thresholdKm)
  gridCellSizeKm: 100.0,

  // Coordinate offset to keep spatial hash indices strictly non-negative
  coordOffsetKm: 200000.0,

  // Maximum distance threshold (km) to consider for narrow-phase evaluation
  maxDistanceThresholdKm: 100.0,

  // Default physical radius (km) per satellite/debris object
  defaultObjectRadiusKm: 0.05, // 50 meters

  // Short-horizon linear relative-velocity look-ahead window (seconds)
  maxTimeHorizonSec: 300.0, // 5 minutes (linear approx only valid over short arcs)

  // Configurable Demonstration Risk Classification Thresholds (km)
  risk: {
    criticalKm: 10.0, // Enters critical range (HIGH risk)
    warningKm: 50.0,  // Enters warning range (MEDIUM risk)
    high: {
      maxDistanceKm: 10.0,
      color: '#ef4444', // red
      label: 'HIGH',
      description: 'Separation is within the configured critical range (demonstration threshold).'
    },
    medium: {
      maxDistanceKm: 50.0,
      color: '#f59e0b', // amber
      label: 'MEDIUM',
      description: 'Separation is within the configured warning range (demonstration threshold).'
    },
    low: {
      maxDistanceKm: 100.0,
      color: '#10b981', // emerald
      label: 'LOW',
      description: 'Separation is outside the configured warning range.'
    }
  },

  // Benchmark defaults
  benchmark: {
    defaultWarmupRuns: 1,
    defaultMeasuredRuns: 3,
    objectCountSteps: [1000, 5000, 10000, 25000, 50000, 100000],
    workerCountOptions: [1, 2, 4, 8, 16]
  }
};

/**
 * Classifies the risk level of a close approach based on current 3D separation
 * and configurable demonstration thresholds.
 * @param {number} distanceKm - Current 3D Euclidean separation in km
 * @param {{ criticalKm?: number, warningKm?: number }} [thresholds]
 * @returns {'high' | 'medium' | 'low'}
 */
export function classifyRisk(distanceKm, thresholds = {}) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError('Risk classification requires a finite non-negative separation in km');
  }
  const { criticalKm, warningKm } = normalizeRiskThresholds(thresholds);

  if (distanceKm <= criticalKm) {
    return 'high';
  }
  if (distanceKm <= warningKm) {
    return 'medium';
  }
  return 'low';
}

export function normalizeRiskThresholds(thresholds = {}) {
  const supplied = thresholds ?? {};
  const criticalKm = supplied.criticalKm ?? COLLISION_CONFIG.risk.criticalKm;
  const warningKm = supplied.warningKm ?? COLLISION_CONFIG.risk.warningKm;
  if (
    !Number.isFinite(criticalKm) ||
    !Number.isFinite(warningKm) ||
    criticalKm < 0 ||
    warningKm <= criticalKm
  ) {
    throw new RangeError(
      'Risk thresholds must be finite kilometre values with 0 <= criticalKm < warningKm'
    );
  }
  return { criticalKm, warningKm };
}
