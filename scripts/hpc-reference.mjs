import { readFileSync, writeFileSync } from "node:fs";
import { propagate, twoline2satrec } from "satellite.js";

const DAY_MS = 86_400_000;

function isValidTleChecksum(line) {
  if (line.length !== 69 || !/^\d$/.test(line[68])) return false;
  let sum = 0;
  for (let index = 0; index < 68; index += 1) {
    const character = line[index];
    if (character >= "0" && character <= "9") sum += Number(character);
    else if (character === "-") sum += 1;
  }
  return sum % 10 === Number(line[68]);
}

function parseTleEpochMs(line1) {
  const match = /^(\d{2})(\d{3}\.\d+)$/.exec(line1.slice(18, 32));
  if (!match) return null;
  const shortYear = Number(match[1]);
  const year = shortYear >= 57 ? 1900 + shortYear : 2000 + shortYear;
  const dayOfYear = Number(match[2]);
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (dayOfYear < 1 || dayOfYear >= (isLeapYear ? 367 : 366)) return null;
  const januaryFirst = new Date(0);
  januaryFirst.setUTCFullYear(year, 0, 1);
  januaryFirst.setUTCHours(0, 0, 0, 0);
  return januaryFirst.getTime() + (dayOfYear - 1) * DAY_MS;
}

export function writeJavaScriptReference(tlePath, count, epoch, outputPath) {
  const input = readFileSync(tlePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const satellites = [];
  const recordsById = new Map();
  const signaturesById = new Map();
  const epochSignaturesById = new Map();
  const recordOrder = [];
  let duplicateRecordsRemoved = 0;
  let alternateEpochRecordsSkipped = 0;
  const targetTimestampMs = epochDateMilliseconds(epoch);

  for (let index = 0; index < input.length - 1; index += 1) {
    if (!input[index].startsWith("1 ")) continue;
    if (!input[index + 1].startsWith("2 ")) {
      throw new Error(`Malformed TLE record at input line ${index + 1}`);
    }

    const line1 = input[index];
    const line2 = input[index + 1];
    const id1 = line1.slice(2, 7).trim();
    const id2 = line2.slice(2, 7).trim();
    const epochMs = parseTleEpochMs(line1);
    if (
      !/^(?:\d{5}|[A-HJ-NP-Z]\d{4})$/.test(id1) ||
      id1 !== id2 ||
      epochMs === null ||
      !isValidTleChecksum(line1) ||
      !isValidTleChecksum(line2)
    ) {
      throw new Error(`Invalid NORAD ID, epoch, or checksum at input line ${index + 1}`);
    }

    const signature = `${line1}\n${line2}`;
    const seenSignatures = signaturesById.get(id1) || new Set();
    if (seenSignatures.has(signature)) {
      duplicateRecordsRemoved += 1;
      index += 1;
      continue;
    }

    const epochSignatures = epochSignaturesById.get(id1) || new Map();
    if (epochSignatures.has(epochMs)) {
      throw new Error(
        `Conflicting TLE records share NORAD Catalog ID ${id1} at the same epoch`
      );
    }

    const satellite = { id: id1, line1, line2, epochMs };
    const existing = recordsById.get(id1);
    if (!existing) {
      recordOrder.push(id1);
      recordsById.set(id1, satellite);
      signaturesById.set(id1, seenSignatures);
      epochSignaturesById.set(id1, epochSignatures);
    } else {
      duplicateRecordsRemoved += 1;
      alternateEpochRecordsSkipped += 1;
      if (
        Math.abs(epochMs - targetTimestampMs) <
        Math.abs(existing.epochMs - targetTimestampMs)
      ) {
        recordsById.set(id1, satellite);
      }
    }

    seenSignatures.add(signature);
    epochSignatures.set(epochMs, signature);
    index += 1;
  }

  for (const id of recordOrder) satellites.push(recordsById.get(id));
  if (satellites.length < count) {
    throw new Error(`Requested ${count} unique satellites but only found ${satellites.length} unique TLE records`);
  }
  console.log(
    `TLE catalog: ${satellites.length} unique NORAD IDs; ${duplicateRecordsRemoved} duplicate/alternate records removed (${alternateEpochRecordsSkipped} alternate epochs); selected records nearest ${new Date(targetTimestampMs).toISOString()}`
  );

  const referenceLines = ["satellite_id,x_km,y_km,z_km"];
  const epochDate = new Date(epoch);
  for (const satellite of satellites.slice(0, count)) {
    const satrec = twoline2satrec(satellite.line1, satellite.line2);
    const state = propagate(satrec, epochDate);
    const position =
      satrec.error === 0 && state && state.position && typeof state.position !== "boolean"
        ? state.position
        : null;
    const values = position
      ? [position.x, position.y, position.z].map((value) =>
          Number.isFinite(value) ? value.toPrecision(15) : "NaN"
        )
      : ["NaN", "NaN", "NaN"];
    referenceLines.push([satellite.id, ...values].join(","));
  }
  writeFileSync(outputPath, `${referenceLines.join("\n")}\n`, "utf8");
}

function epochDateMilliseconds(epoch) {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(epoch);
  const timestampMs = Date.parse(epoch);
  if (!match || !Number.isFinite(timestampMs)) {
    throw new Error(`Invalid reference epoch: ${epoch}`);
  }
  const fraction = `${match[2] || ""}`.padEnd(3, "0");
  const normalized = `${match[1]}.${fraction}Z`;
  if (new Date(timestampMs).toISOString() !== normalized) {
    throw new Error(`Invalid reference epoch: ${epoch}`);
  }
  return timestampMs;
}
