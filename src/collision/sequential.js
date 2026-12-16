import { COLLISION_CONFIG, normalizeRiskThresholds } from './config.js';
import { findBroadPhaseCandidates } from './broadPhase.js';
import { runNarrowPhase, validateSatelliteIds } from './narrowPhase.js';

/**
 * Sequential Collision Detection Runner
 * Single-threaded baseline implementation.
 *
 * @param {Float32Array} positions - Flat [x0, y0, z0, ...] in km
 * @param {Float32Array|null} velocities - Flat [vx0, vy0, vz0, ...] in km/s
 * @param {number} count - Total number of active objects
 * @param {number} thresholdKm - Distance threshold in km
 * @param {{ satIds?: string[], timestamps?: number[], riskThresholds?: { criticalKm?: number, warningKm?: number } }} [options]
 */
export function runSequentialCollisionDetection(
  positions,
  velocities = null,
  count = Math.floor(positions.length / 3),
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm,
  options = {}
) {
  const t0 = performance.now();
  const riskThresholds = normalizeRiskThresholds(options?.riskThresholds);
  if (!Number.isFinite(thresholdKm) || thresholdKm <= 0) {
    throw new RangeError('Screening threshold must be a finite positive distance in km');
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('Satellite count must be a non-negative integer');
  }
  validateSatelliteIds(options?.satIds, Math.min(count, Math.floor(positions.length / 3)));

  if (count < 2) {
    return {
      events: [],
      candidatePairsCount: 0,
      executionTimeMs: performance.now() - t0,
      mode: 'sequential'
    };
  }

  // 1. Broad Phase: 3D Spatial Grid hashing with cell size matched to thresholdKm
  const cellSize = Math.max(thresholdKm, 1e-6);
  const { pairs, candidateCount } = findBroadPhaseCandidates(
    positions,
    count,
    cellSize,
    COLLISION_CONFIG.coordOffsetKm
  );

  // 2. Narrow Phase: Exact pairwise geometric & astrodynamics test
  const events = runNarrowPhase(
    pairs,
    candidateCount,
    positions,
    velocities,
    thresholdKm,
    { ...options, riskThresholds }
  );

  const t1 = performance.now();

  return {
    events,
    candidatePairsCount: candidateCount,
    executionTimeMs: t1 - t0,
    mode: 'sequential'
  };
}
