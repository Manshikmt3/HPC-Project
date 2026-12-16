import type { Tle } from "./types";

const DAY_MS = 86_400_000;

export interface TleParseStats {
  totalRecords: number;
  uniqueRecords: number;
  duplicateRecordsRemoved: number;
  alternateEpochRecordsSkipped: number;
  malformedSkipped: number;
}

function isValidTleChecksum(line: string): boolean {
  if (line.length !== 69 || !/^\d$/.test(line[68])) return false;
  let sum = 0;
  for (let index = 0; index < 68; index += 1) {
    const character = line[index];
    if (character >= "0" && character <= "9") sum += Number(character);
    else if (character === "-") sum += 1;
  }
  return sum % 10 === Number(line[68]);
}

function parseTleEpochMs(line1: string): number | null {
  const epoch = line1.slice(18, 32);
  const match = /^(\d{2})(\d{3}\.\d+)$/.exec(epoch);
  if (!match) return null;

  const shortYear = Number(match[1]);
  const year = shortYear >= 57 ? 1900 + shortYear : 2000 + shortYear;
  const dayOfYear = Number(match[2]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (dayOfYear < 1 || dayOfYear >= (leapYear ? 367 : 366)) return null;

  const januaryFirst = new Date(0);
  januaryFirst.setUTCFullYear(year, 0, 1);
  januaryFirst.setUTCHours(0, 0, 0, 0);
  return januaryFirst.getTime() + (dayOfYear - 1) * DAY_MS;
}

/**
 * Extracts the NORAD Catalog ID from TLE lines 1 and 2.
 * Returns null if the lines or their IDs do not agree.
 */
export function extractNoradId(line1: string, line2: string): string | null {
  if (!line1.startsWith("1 ") || !line2.startsWith("2 ")) return null;
  const id1 = line1.slice(2, 7).trim();
  const id2 = line2.slice(2, 7).trim();
  const validId = /^(?:\d{5}|[A-HJ-NP-Z]\d{4})$/;
  if (!validId.test(id1) || id1 !== id2) return null;
  return id1;
}

/**
 * Parses CelesTrak 3-line TLE text. Exact duplicate records are collapsed.
 * For different epochs of one NORAD ID, the record nearest the requested
 * simulation timestamp is selected; conflicting records at the same epoch fail.
 */
export function parseTlesWithStats(
  rawText: string,
  targetCount?: number,
  simulationTimestampMs = Date.now()
): { tles: Tle[]; stats: TleParseStats } {
  if (!Number.isFinite(simulationTimestampMs)) {
    throw new RangeError("Simulation timestamp must be finite");
  }
  if (
    targetCount !== undefined &&
    (!Number.isInteger(targetCount) || targetCount < 0)
  ) {
    throw new RangeError("Target satellite count must be a non-negative integer");
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const recordsByNoradId = new Map<string, Tle>();
  const signaturesByNoradId = new Map<string, Set<string>>();
  const epochSignaturesByNoradId = new Map<string, Map<number, string>>();
  const recordOrder: string[] = [];
  let totalRecords = 0;
  let duplicateRecordsRemoved = 0;
  let alternateEpochRecordsSkipped = 0;
  let malformedSkipped = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line1 = lines[index];
    if (!line1.startsWith("1 ")) continue;
    totalRecords += 1;

    const line2 = lines[index + 1];
    if (!line2?.startsWith("2 ")) {
      malformedSkipped += 1;
      continue;
    }

    const noradId = extractNoradId(line1, line2);
    const epochMs = parseTleEpochMs(line1);
    if (
      !noradId ||
      epochMs === null ||
      !isValidTleChecksum(line1) ||
      !isValidTleChecksum(line2)
    ) {
      malformedSkipped += 1;
      index += 1;
      continue;
    }

    const signature = `${line1}\n${line2}`;
    const seenSignatures =
      signaturesByNoradId.get(noradId) ?? new Set<string>();
    if (seenSignatures.has(signature)) {
      duplicateRecordsRemoved += 1;
      index += 1;
      continue;
    }

    const epochSignatures =
      epochSignaturesByNoradId.get(noradId) ?? new Map<number, string>();
    const sameEpochSignature = epochSignatures.get(epochMs);
    if (sameEpochSignature !== undefined) {
      throw new Error(
        `Conflicting TLE records share NORAD Catalog ID ${noradId} at the same epoch`
      );
    }

    const rawName = lines[index - 1]?.replace(/^0\s+/, "").trim() ?? "";
    const name =
      rawName && !rawName.startsWith("1 ") && !rawName.startsWith("2 ")
        ? rawName
        : `NORAD-${noradId}`;
    const candidate: Tle = {
      noradId,
      name,
      line1,
      line2,
      epochMs,
    };
    const selected = recordsByNoradId.get(noradId);

    if (!selected) {
      recordOrder.push(noradId);
      recordsByNoradId.set(noradId, candidate);
      signaturesByNoradId.set(noradId, seenSignatures);
      epochSignaturesByNoradId.set(noradId, epochSignatures);
    } else {
      duplicateRecordsRemoved += 1;
      alternateEpochRecordsSkipped += 1;
      if (
        Math.abs(epochMs - simulationTimestampMs) <
        Math.abs(selected.epochMs - simulationTimestampMs)
      ) {
        recordsByNoradId.set(noradId, candidate);
      }
    }

    seenSignatures.add(signature);
    epochSignatures.set(epochMs, signature);
    index += 1;
  }

  const orderedRecords = recordOrder.map(
    (noradId) => recordsByNoradId.get(noradId)!
  );
  const selectedRecords =
    targetCount === undefined
      ? orderedRecords
      : orderedRecords.slice(0, targetCount);
  const stats: TleParseStats = {
    totalRecords,
    uniqueRecords: recordOrder.length,
    duplicateRecordsRemoved,
    alternateEpochRecordsSkipped,
    malformedSkipped,
  };
  return { tles: selectedRecords, stats };
}

export function parseTles(
  rawText: string,
  targetCount?: number,
  simulationTimestampMs = Date.now()
): Tle[] {
  return parseTlesWithStats(rawText, targetCount, simulationTimestampMs).tles;
}
