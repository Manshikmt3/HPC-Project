import type { Conjunction } from "./types";

const COORD_OFFSET = 200000; // 200,000 km positive offset for spatial hashing

export interface ScreeningOptions {
  /** Optional NORAD Catalog IDs indexed by satellite index. Pairs with identical IDs are never compared. */
  satIds?: string[];
  /** Optional per-satellite simulation timestamps (ms). Pairs with mismatched timestamps are skipped. */
  timestamps?: number[];
}

function isValidCoord(x: number, y: number, z: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
}

function validateScreeningInput(
  pos: Float32Array,
  thresholdKm: number,
  options?: ScreeningOptions
): number {
  if (!Number.isFinite(thresholdKm) || thresholdKm <= 0) {
    throw new RangeError("Screening threshold must be a finite positive distance in km");
  }
  if (pos.length % 3 !== 0) {
    throw new RangeError("Position array must contain complete x/y/z triples");
  }
  const count = pos.length / 3;
  if (options?.satIds) {
    if (options.satIds.length < count) {
      throw new RangeError("Satellite ID list must contain an ID for every position");
    }
    const seen = new Set<string>();
    for (let index = 0; index < count; index += 1) {
      const id = options.satIds[index];
      if (!id || seen.has(id)) {
        throw new RangeError(
          `Satellite IDs must be present and unique; invalid or repeated ID at index ${index}`
        );
      }
      seen.add(id);
    }
  }
  return count;
}

function evaluatePair(
  pos: Float32Array,
  i: number,
  j: number,
  thresholdSq: number,
  options?: ScreeningOptions
): Conjunction | null {
  if (i === j || i < 0 || j < 0) return null;
  let a = i;
  let b = j;

  if (options?.satIds) {
    const idA = options.satIds[i];
    const idB = options.satIds[j];
    if (!idA || !idB || idA === idB) return null;
    if (idA > idB) {
      a = j;
      b = i;
    }
  } else if (a > b) {
    [a, b] = [b, a];
  }

  if (options?.timestamps) {
    const tA = options.timestamps[a];
    const tB = options.timestamps[b];
    if (!Number.isFinite(tA) || !Number.isFinite(tB) || tA !== tB) return null;
  }

  const o1 = a * 3;
  const o2 = b * 3;
  if (o2 + 2 >= pos.length) return null;

  const x1 = pos[o1];
  const y1 = pos[o1 + 1];
  const z1 = pos[o1 + 2];
  const x2 = pos[o2];
  const y2 = pos[o2 + 1];
  const z2 = pos[o2 + 2];

  if (!isValidCoord(x1, y1, z1) || !isValidCoord(x2, y2, z2)) {
    return null;
  }

  const dx = x1 - x2;
  const dy = y1 - y2;
  const dz = z1 - z2;
  const distSq = dx * dx + dy * dy + dz * dz;

  if (!Number.isFinite(distSq) || distSq > thresholdSq) {
    return null;
  }

  const result: Conjunction = {
    a,
    b,
    distKm: Math.sqrt(distSq),
  };
  if (options?.satIds) {
    result.satelliteIdA = options.satIds[a];
    result.satelliteIdB = options.satIds[b];
  }
  return result;
}

function deduplicateAndSort(results: Conjunction[]): Conjunction[] {
  const compareIdentity = (left: Conjunction, right: Conjunction): number => {
    if (
      left.satelliteIdA &&
      right.satelliteIdA &&
      left.satelliteIdB &&
      right.satelliteIdB
    ) {
      if (left.satelliteIdA !== right.satelliteIdA) {
        return left.satelliteIdA < right.satelliteIdA ? -1 : 1;
      }
      if (left.satelliteIdB !== right.satelliteIdB) {
        return left.satelliteIdB < right.satelliteIdB ? -1 : 1;
      }
      return 0;
    }
    return left.a !== right.a ? left.a - right.a : left.b - right.b;
  };
  results.sort(compareIdentity);
  const unique: Conjunction[] = [];
  for (let i = 0; i < results.length; i++) {
    const curr = results[i];
    if (
      unique.length === 0 ||
      compareIdentity(unique[unique.length - 1], curr) !== 0
    ) {
      unique.push(curr);
    }
  }
  return unique;
}

/**
 * Brute-force O(N^2) pairwise conjunction screening.
 * Evaluates unique pairs (i < j) at a single consistent simulation timestamp.
 */
export function bruteForce(
  pos: Float32Array,
  thresholdKm: number,
  options?: ScreeningOptions
): Conjunction[] {
  const count = validateScreeningInput(pos, thresholdKm, options);
  const thresholdSq = thresholdKm * thresholdKm;
  const results: Conjunction[] = [];

  for (let i = 0; i < count; i++) {
    const o1 = i * 3;
    if (!isValidCoord(pos[o1], pos[o1 + 1], pos[o1 + 2])) {
      continue;
    }

    for (let j = i + 1; j < count; j++) {
      const match = evaluatePair(pos, i, j, thresholdSq, options);
      if (match) {
        results.push(match);
      }
    }
  }

  return deduplicateAndSort(results);
}

/**
 * Spatial-hash grid conjunction screening (O(N) expected).
 * Grid cell size equals thresholdKm. Coordinates are shifted by COORD_OFFSET.
 */
export function gridScreen(
  pos: Float32Array,
  thresholdKm: number,
  options?: ScreeningOptions
): Conjunction[] {
  const count = validateScreeningInput(pos, thresholdKm, options);
  const thresholdSq = thresholdKm * thresholdKm;
  const results: Conjunction[] = [];

  const grid = new Map<string, number[]>();

  const getCellCoords = (x: number, y: number, z: number): [number, number, number] => [
    Math.floor((x + COORD_OFFSET) / thresholdKm),
    Math.floor((y + COORD_OFFSET) / thresholdKm),
    Math.floor((z + COORD_OFFSET) / thresholdKm),
  ];

  // 1. Populate the spatial hash grid with valid coordinates
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const x = pos[o];
    const y = pos[o + 1];
    const z = pos[o + 2];

    if (!isValidCoord(x, y, z)) {
      continue;
    }

    const [cx, cy, cz] = getCellCoords(x, y, z);
    const key = `${cx},${cy},${cz}`;

    const cellList = grid.get(key);
    if (cellList) {
      cellList.push(i);
    } else {
      grid.set(key, [i]);
    }
  }

  // 2. Query 27 neighboring cells for each valid satellite
  for (let i = 0; i < count; i++) {
    const o1 = i * 3;
    const x1 = pos[o1];
    const y1 = pos[o1 + 1];
    const z1 = pos[o1 + 2];

    if (!isValidCoord(x1, y1, z1)) {
      continue;
    }

    const [cx, cy, cz] = getCellCoords(x1, y1, z1);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const neighborKey = `${cx + dx},${cy + dy},${cz + dz}`;
          const candidates = grid.get(neighborKey);

          if (!candidates) continue;

          for (let c = 0; c < candidates.length; c++) {
            const j = candidates[c];
            // Only test each pair once: require i < j
            if (j <= i) continue;

            const match = evaluatePair(pos, i, j, thresholdSq, options);
            if (match) {
              results.push(match);
            }
          }
        }
      }
    }
  }

  return deduplicateAndSort(results);
}

/**
 * Returns the top K closest conjunction pairs sorted by distance ascending.
 */
export function topClosest(pairs: Conjunction[], k: number): Conjunction[] {
  return [...pairs].sort((p1, p2) => p1.distKm - p2.distKm).slice(0, k);
}
