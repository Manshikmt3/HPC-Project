import { COLLISION_CONFIG } from './config.js';
import { testPair, validateSatelliteIds } from './narrowPhase.js';

/**
 * Verification Engine
 * Implements canonical brute-force O(N^2) pairwise evaluation and cross-mode parity verification.
 */

/**
 * Ground-truth Brute-Force O(N^2) Collision Detection.
 * Tests every unique pair (i < j) unconditionally without spatial acceleration.
 * Used exclusively for correctness verification on small-to-medium dataset slices.
 * 
 * @param {Float32Array} positions
 * @param {Float32Array|null} velocities
 * @param {number} count
 * @param {number} thresholdKm
 * @returns {{
 *   events: import('./narrowPhase.js').CollisionEvent[],
 *   totalPairsChecked: number,
 *   executionTimeMs: number
 * }}
 */
export function runBruteForceVerification(
  positions,
  velocities = null,
  count = Math.floor(positions.length / 3),
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm,
  options = {}
) {
  const t0 = performance.now();
  if (!Number.isFinite(thresholdKm) || thresholdKm <= 0) {
    throw new RangeError('Screening threshold must be a finite positive distance in km');
  }
  const n = Math.min(count, Math.floor(positions.length / 3));
  validateSatelliteIds(options?.satIds, n);
  const events = [];
  let pairsChecked = 0;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      pairsChecked++;
      const result = testPair(
        i,
        j,
        positions,
        velocities,
        thresholdKm,
        COLLISION_CONFIG.defaultObjectRadiusKm,
        options
      );
      if (result !== null) {
        events.push(result);
      }
    }
  }

  const t1 = performance.now();

  events.sort((left, right) => {
    if (left.satelliteIdA && right.satelliteIdA) {
      if (left.satelliteIdA !== right.satelliteIdA) {
        return left.satelliteIdA < right.satelliteIdA ? -1 : 1;
      }
      if (left.satelliteIdB !== right.satelliteIdB) {
        return left.satelliteIdB < right.satelliteIdB ? -1 : 1;
      }
      return 0;
    }
    return left.objectA !== right.objectA
      ? left.objectA - right.objectA
      : left.objectB - right.objectB;
  });

  return {
    events,
    totalPairsChecked: pairsChecked,
    executionTimeMs: t1 - t0
  };
}

/**
 * Cross-mode results comparison.
 * Compares two collision event lists for strict mathematical equivalence.
 * 
 * @param {import('./narrowPhase.js').CollisionEvent[]} listA - Sequential (or baseline) events
 * @param {import('./narrowPhase.js').CollisionEvent[]} listB - Parallel (or verified) events
 * @param {number} toleranceKm - Numerical tolerance for floating point distance equality
 * @returns {{
 *   matches: boolean,
 *   countA: number,
 *   countB: number,
 *   mismatchIndex: number,
 *   message: string
 * }}
 */
export function compareCollisionResults(listA, listB, toleranceKm = 1e-4) {
  if (!listA || !listB) {
    return {
      matches: false,
      countA: listA ? listA.length : 0,
      countB: listB ? listB.length : 0,
      mismatchIndex: -1,
      message: 'One or both result sets are null/undefined'
    };
  }

  if (listA.length !== listB.length) {
    return {
      matches: false,
      countA: listA.length,
      countB: listB.length,
      mismatchIndex: Math.min(listA.length, listB.length),
      message: `Event count mismatch: expected ${listA.length}, received ${listB.length}`
    };
  }

  // Both lists are sorted by (objectA asc, objectB asc)
  for (let i = 0; i < listA.length; i++) {
    const a = listA[i];
    const b = listB[i];

    if (a.objectA !== b.objectA || a.objectB !== b.objectB) {
      return {
        matches: false,
        countA: listA.length,
        countB: listB.length,
        mismatchIndex: i,
        message: `Pair index mismatch at index ${i}: [${a.objectA}, ${a.objectB}] vs [${b.objectA}, ${b.objectB}]`
      };
    }

    if (
      a.satelliteIdA !== b.satelliteIdA ||
      a.satelliteIdB !== b.satelliteIdB
    ) {
      return {
        matches: false,
        countA: listA.length,
        countB: listB.length,
        mismatchIndex: i,
        message: `Satellite ID mismatch at pair (${a.objectA}, ${a.objectB})`
      };
    }

    if (Math.abs(a.distance - b.distance) > toleranceKm) {
      return {
        matches: false,
        countA: listA.length,
        countB: listB.length,
        mismatchIndex: i,
        message: `Distance mismatch at pair (${a.objectA}, ${a.objectB}): ${a.distance.toFixed(4)} vs ${b.distance.toFixed(4)} km`
      };
    }

    if (a.riskLevel !== b.riskLevel) {
      return {
        matches: false,
        countA: listA.length,
        countB: listB.length,
        mismatchIndex: i,
        message: `Risk level mismatch at pair (${a.objectA}, ${a.objectB}): ${a.riskLevel} vs ${b.riskLevel}`
      };
    }

    if (
      a.predictionAvailable !== b.predictionAvailable ||
      Math.abs(a.closestApproachDistance - b.closestApproachDistance) > toleranceKm ||
      Math.abs(a.timeOfClosestApproach - b.timeOfClosestApproach) > 1e-6 ||
      Math.abs(a.relativeSpeed - b.relativeSpeed) > 1e-6
    ) {
      return {
        matches: false,
        countA: listA.length,
        countB: listB.length,
        mismatchIndex: i,
        message: `Predicted-approach mismatch at pair (${a.objectA}, ${a.objectB})`
      };
    }
  }

  return {
    matches: true,
    countA: listA.length,
    countB: listB.length,
    mismatchIndex: -1,
    message: 'Results match 100% identically'
  };
}
