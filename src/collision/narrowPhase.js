import { COLLISION_CONFIG, classifyRisk } from './config.js';

/**
 * Narrow-Phase Collision Detection Engine
 * Performs exact 3D pairwise calculations:
 * - Current Euclidean separation distance in km
 * - Validation of distinct satellite indices, unique NORAD IDs, and matching timestamps
 * - Linear short-horizon closest-approach estimate (when velocities are available)
 * - Configurable demonstration risk classification
 */

/**
 * @typedef {Object} CollisionEvent
 * @property {number} objectA - Canonical lower index of first object
 * @property {number} objectB - Canonical higher index of second object
 * @property {string|null} satelliteIdA - NORAD ID of the first object when supplied
 * @property {string|null} satelliteIdB - NORAD ID of the second object when supplied
 * @property {number} distance - Current 3D separation between objects in km
 * @property {number} closestApproachDistance - Linear-velocity estimated closest distance in km
 * @property {number} timeOfClosestApproach - Linear-velocity estimated seconds until closest approach
 * @property {number} relativeSpeed - Relative speed between objects in km/s
 * @property {boolean} predictionAvailable - Whether finite relative velocities were supplied
 * @property {'high' | 'medium' | 'low'} riskLevel - High/Medium/Low risk classification
 * @property {boolean} isDirectCollision - True if bounding spheres overlap (distance <= 2 * radiusKm)
 */

/**
 * Evaluates an exact pairwise close approach between two distinct objects.
 *
 * @param {number} a - First object index
 * @param {number} b - Second object index
 * @param {Float32Array} positions - Flat [x0, y0, z0, x1, y1, z1, ...] in km
 * @param {Float32Array|null} velocities - Flat [vx0, vy0, vz0, ...] in km/s (optional)
 * @param {number} thresholdKm - Maximum distance threshold in km to register an event
 * @param {number} radiusKm - Bounding sphere radius in km
 * @param {{ satIds?: string[], timestamps?: number[], riskThresholds?: { criticalKm?: number, warningKm?: number } }} [options]
 * @returns {CollisionEvent | null}
 */
export function testPair(
  a,
  b,
  positions,
  velocities = null,
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm,
  radiusKm = COLLISION_CONFIG.defaultObjectRadiusKm,
  options = {}
) {
  if (!Number.isFinite(thresholdKm) || thresholdKm <= 0) {
    throw new RangeError('Screening threshold must be a finite positive distance in km');
  }
  if (!Number.isFinite(radiusKm) || radiusKm < 0) {
    throw new RangeError('Object radius must be a finite non-negative distance in km');
  }

  if (
    !positions ||
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a < 0 ||
    b < 0 ||
    a === b ||
    (a + 1) * 3 > positions.length ||
    (b + 1) * 3 > positions.length
  ) {
    return null;
  }

  let idxA = a;
  let idxB = b;
  if (options?.satIds) {
    const idA = options.satIds[a];
    const idB = options.satIds[b];
    if (!idA || !idB || idA === idB) {
      return null;
    }
    if (idA > idB) {
      idxA = b;
      idxB = a;
    }
  } else if (idxA > idxB) {
    [idxA, idxB] = [idxB, idxA];
  }

  if (options?.timestamps) {
    const tA = options.timestamps[idxA];
    const tB = options.timestamps[idxB];
    if (!Number.isFinite(tA) || !Number.isFinite(tB) || tA !== tB) {
      return null;
    }
  }

  const oA = idxA * 3;
  const oB = idxB * 3;
  if (oB + 2 >= positions.length) {
    return null;
  }

  const rxA = positions[oA];
  const ryA = positions[oA + 1];
  const rzA = positions[oA + 2];

  const rxB = positions[oB];
  const ryB = positions[oB + 1];
  const rzB = positions[oB + 2];

  // Validate coordinates
  if (
    !Number.isFinite(rxA) || !Number.isFinite(ryA) || !Number.isFinite(rzA) ||
    !Number.isFinite(rxB) || !Number.isFinite(ryB) || !Number.isFinite(rzB)
  ) {
    return null;
  }

  // Relative position vector: dr = rB - rA
  const dx = rxB - rxA;
  const dy = ryB - ryA;
  const dz = rzB - rzA;
  const distSq = dx * dx + dy * dy + dz * dz;

  const thresholdSq = thresholdKm * thresholdKm;
  if (!Number.isFinite(distSq) || distSq > thresholdSq) {
    return null;
  }

  const distance = Math.sqrt(distSq);
  const isDirectCollision = distance <= (radiusKm * 2);

  // Relative velocity & short-horizon linear closest approach estimate
  let vx = 0;
  let vy = 0;
  let vz = 0;
  let relSpeed = 0;
  let tca = 0;
  let minDistance = distance;
  let predictionAvailable = false;

  if (velocities && velocities.length >= oB + 3) {
    const vxA = velocities[oA];
    const vyA = velocities[oA + 1];
    const vzA = velocities[oA + 2];

    const vxB = velocities[oB];
    const vyB = velocities[oB + 1];
    const vzB = velocities[oB + 2];

    if (
      Number.isFinite(vxA) && Number.isFinite(vyA) && Number.isFinite(vzA) &&
      Number.isFinite(vxB) && Number.isFinite(vyB) && Number.isFinite(vzB)
    ) {
      predictionAvailable = true;
      vx = vxB - vxA;
      vy = vyB - vyA;
      vz = vzB - vzA;

      const vSq = vx * vx + vy * vy + vz * vz;
      relSpeed = Math.sqrt(vSq);

      if (vSq > 1e-8) {
        const dot = dx * vx + dy * vy + dz * vz;
        const rawTca = -dot / vSq;

        if (rawTca > 0 && rawTca <= COLLISION_CONFIG.maxTimeHorizonSec) {
          tca = rawTca;
          const minDx = dx + vx * tca;
          const minDy = dy + vy * tca;
          const minDz = dz + vz * tca;
          minDistance = Math.sqrt(minDx * minDx + minDy * minDy + minDz * minDz);
        } else {
          tca = 0;
          minDistance = distance;
        }
      }
    }
  }

  const riskLevel = classifyRisk(distance, options?.riskThresholds);

  return {
    objectA: idxA,
    objectB: idxB,
    satelliteIdA: options?.satIds ? options.satIds[idxA] : null,
    satelliteIdB: options?.satIds ? options.satIds[idxB] : null,
    distance,
    closestApproachDistance: minDistance,
    timeOfClosestApproach: tca,
    relativeSpeed: relSpeed,
    predictionAvailable,
    riskLevel,
    isDirectCollision
  };
}

export function validateSatelliteIds(satIds, count) {
  if (satIds === undefined || satIds === null) return;
  if (!Array.isArray(satIds) || satIds.length < count) {
    throw new RangeError('Satellite ID list must contain an ID for every position');
  }
  const seen = new Set();
  for (let index = 0; index < count; index += 1) {
    const id = satIds[index];
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) {
      throw new RangeError(`Satellite IDs must be present and unique; invalid or repeated ID at index ${index}`);
    }
    seen.add(id);
  }
}

/**
 * Runs narrow-phase tests on a list of candidate pair indices, deduplicating and sorting results.
 *
 * @param {Uint32Array} candidatePairs - Flat [a0, b0, a1, b1, ...]
 * @param {number} candidateCount
 * @param {Float32Array} positions
 * @param {Float32Array|null} velocities
 * @param {number} thresholdKm
 * @param {{ satIds?: string[], timestamps?: number[], riskThresholds?: { criticalKm?: number, warningKm?: number } }} [options]
 * @returns {CollisionEvent[]}
 */
export function runNarrowPhase(
  candidatePairs,
  candidateCount,
  positions,
  velocities = null,
  thresholdKm = COLLISION_CONFIG.maxDistanceThresholdKm,
  options = {}
) {
  if (!Number.isFinite(thresholdKm) || thresholdKm <= 0) {
    throw new RangeError('Screening threshold must be a finite positive distance in km');
  }
  const events = [];
  let requiredCount = 0;
  for (let index = 0; index < candidateCount; index += 1) {
    requiredCount = Math.max(
      requiredCount,
      candidatePairs[index * 2] + 1,
      candidatePairs[index * 2 + 1] + 1
    );
  }
  validateSatelliteIds(options?.satIds, requiredCount);

  for (let i = 0; i < candidateCount; i++) {
    const a = candidatePairs[i * 2];
    const b = candidatePairs[i * 2 + 1];

    const result = testPair(
      a,
      b,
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

  const compareIdentity = (left, right) => {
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
  };
  events.sort(compareIdentity);
  const unique = [];
  for (let i = 0; i < events.length; i++) {
    const curr = events[i];
    const previous = unique[unique.length - 1];
    if (
      unique.length === 0 ||
      compareIdentity(previous, curr) !== 0
    ) {
      unique.push(curr);
    }
  }
  return unique;
}
