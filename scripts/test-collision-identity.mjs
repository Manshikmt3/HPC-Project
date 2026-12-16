import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bruteForce, gridScreen } from "../lib/screening.ts";
import { parseTlesWithStats } from "../lib/tle.ts";
import { ParallelCollisionEngine } from "../src/collision/parallel.js";
import { runNarrowPhase, testPair } from "../src/collision/narrowPhase.js";
import { runSequentialCollisionDetection } from "../src/collision/sequential.js";
import { compareCollisionResults } from "../src/collision/verify.js";
import { classifyRisk } from "../src/collision/config.js";

const activeTleText = readFileSync(
  new URL("../public/data/active.txt", import.meta.url),
  "utf8"
);

function getRecords(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const records = [];
  for (let i = 1; i + 1 < lines.length; i++) {
    if (lines[i].startsWith("1 ") && lines[i + 1].startsWith("2 ")) {
      records.push({
        name: lines[i - 1].replace(/^0\s+/, ""),
        line1: lines[i],
        line2: lines[i + 1],
      });
      i += 1;
    }
  }
  return records;
}

function withValidChecksum(line) {
  const body = line.slice(0, 68);
  let sum = 0;
  for (const character of body) {
    if (/[0-9]/.test(character)) sum += Number(character);
    else if (character === "-") sum += 1;
  }
  return `${body}${sum % 10}`;
}

const firstRecord = getRecords(activeTleText)[0];
const positions5Km = new Float32Array([0, 0, 0, 3, 4, 0]);

test("the active TLE catalog is deduplicated by NORAD ID", () => {
  const { tles, stats } = parseTlesWithStats(activeTleText);
  const ids = tles.map((tle) => tle.noradId);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(stats.duplicateRecordsRemoved > 0);
  assert.equal(stats.totalRecords, stats.uniqueRecords + stats.duplicateRecordsRemoved + stats.malformedSkipped);
});

test("an identical TLE record is retained once and conflicting elements are rejected", () => {
  const repeated = [firstRecord.name, firstRecord.line1, firstRecord.line2].join("\n");
  const parsed = parseTlesWithStats(`${repeated}\n${repeated}`);
  assert.equal(parsed.tles.length, 1);
  assert.equal(parsed.stats.duplicateRecordsRemoved, 1);
  assert.equal(parseTlesWithStats(repeated, 2).tles.length, 1);

  const changedCharacter = firstRecord.line2[17] === "0" ? "1" : "0";
  const changedLine2 = withValidChecksum(
    `${firstRecord.line2.slice(0, 17)}${changedCharacter}${firstRecord.line2.slice(18)}`
  );
  assert.throws(
    () => parseTlesWithStats(`${repeated}\n${firstRecord.name}\n${firstRecord.line1}\n${changedLine2}`),
    /Conflicting TLE records share NORAD Catalog ID .* at the same epoch/
  );
});

test("different TLE epochs for one ID select the record nearest the simulation time", () => {
  const withEpoch = (line, epoch) =>
    withValidChecksum(`${line.slice(0, 18)}${epoch}${line.slice(32)}`);
  const olderLine1 = withEpoch(firstRecord.line1, "26001.00000000");
  const newerLine1 = withEpoch(firstRecord.line1, "26010.00000000");
  const records = [
    ["OLDER NAME", olderLine1, firstRecord.line2],
    ["NEWER NAME", newerLine1, firstRecord.line2],
  ]
    .map((record) => record.join("\n"))
    .join("\n");
  const targetTimestamp = Date.UTC(2026, 0, 9, 12);
  const { tles, stats } = parseTlesWithStats(records, undefined, targetTimestamp);

  assert.equal(tles.length, 1);
  assert.equal(tles[0].name, "NEWER NAME");
  assert.equal(tles[0].line1, newerLine1);
  assert.equal(stats.alternateEpochRecordsSkipped, 1);
  assert.equal(stats.duplicateRecordsRemoved, 1);
});

test("TLE records with invalid checksums are rejected and counted", () => {
  const invalidLine1 = `${firstRecord.line1.slice(0, 68)}0`;
  const text = [firstRecord.name, invalidLine1, firstRecord.line2].join("\n");
  const parsed = parseTlesWithStats(text);
  assert.equal(parsed.tles.length, 0);
  assert.equal(parsed.stats.malformedSkipped, 1);
});

test("different satellites with the same display name remain distinct and screen as a pair", () => {
  const records = getRecords(activeTleText);
  const firstId = records[0].line1.slice(2, 7);
  const second = records.find((record) => record.line1.slice(2, 7) !== firstId);
  assert.ok(second);

  const sameNameInput = [
    "SAME DISPLAY NAME",
    records[0].line1,
    records[0].line2,
    "SAME DISPLAY NAME",
    second.line1,
    second.line2,
  ].join("\n");
  const { tles } = parseTlesWithStats(sameNameInput);
  assert.equal(tles.length, 2);
  assert.equal(tles[0].name, tles[1].name);
  assert.notEqual(tles[0].noradId, tles[1].noradId);

  const options = {
    satIds: tles.map((tle) => tle.noradId),
    timestamps: [1234, 1234],
  };
  const brutePairs = bruteForce(positions5Km, 10, options);
  const gridPairs = gridScreen(positions5Km, 10, options);
  assert.deepEqual(gridPairs, brutePairs);
  assert.equal(brutePairs.length, 1);
  const expectedIds = [tles[0].noradId, tles[1].noradId].sort();
  assert.deepEqual([brutePairs[0].satelliteIdA, brutePairs[0].satelliteIdB], [
    ...expectedIds,
  ]);
  assert.deepEqual(
    [tles[brutePairs[0].a].noradId, tles[brutePairs[0].b].noradId],
    expectedIds
  );
});

test("a satellite is never compared with itself or a duplicate NORAD ID", () => {
  assert.equal(
    testPair(0, 0, positions5Km, null, 10, undefined, { satIds: ["25544", "25545"] }),
    null
  );
  assert.equal(
    testPair(0, 1, positions5Km, null, 10, undefined, { satIds: ["25544", "25544"] }),
    null
  );
  assert.throws(
    () =>
      runSequentialCollisionDetection(
        positions5Km,
        null,
        2,
        10,
        { satIds: ["25544", "25544"] }
      ),
    RangeError
  );
});

test("distinct IDs at 100 km, 10 km, 1 km, and zero separation have exact 3D distances", () => {
  for (const distanceKm of [100, 10, 1, 0]) {
    const event = testPair(
      0,
      1,
      new Float32Array([0, 0, 0, distanceKm, 0, 0]),
      null,
      100,
      undefined,
      { satIds: ["10001", "10002"], timestamps: [5, 5] }
    );
    assert.ok(event);
    assert.equal(event.distance, distanceKm);
    assert.equal(event.satelliteIdA, "10001");
    assert.equal(event.satelliteIdB, "10002");
  }
});

test("risk classes use validated, configurable demonstration thresholds", () => {
  const thresholds = { criticalKm: 10, warningKm: 50 };
  assert.equal(classifyRisk(100, thresholds), "low");
  assert.equal(classifyRisk(50, thresholds), "medium");
  assert.equal(classifyRisk(10, thresholds), "high");
  assert.equal(classifyRisk(1, thresholds), "high");
  assert.equal(classifyRisk(0, thresholds), "high");
  assert.throws(() => classifyRisk(5, { criticalKm: 10, warningKm: 10 }), RangeError);
  assert.throws(() => classifyRisk(Number.NaN, thresholds), RangeError);
});

test("reversed and repeated candidate pairs canonicalize and emit only once", () => {
  const forward = testPair(0, 1, positions5Km, null, 10, undefined, {
    satIds: ["10001", "10002"],
  });
  const reversed = testPair(1, 0, positions5Km, null, 10, undefined, {
    satIds: ["10001", "10002"],
  });
  assert.deepEqual(reversed, forward);

  const reverseCatalogOrder = { satIds: ["10002", "10001"] };
  const byId = testPair(0, 1, positions5Km, null, 10, undefined, reverseCatalogOrder);
  const reversedById = testPair(1, 0, positions5Km, null, 10, undefined, reverseCatalogOrder);
  assert.deepEqual(byId, reversedById);
  assert.deepEqual([byId.objectA, byId.objectB], [1, 0]);
  assert.deepEqual([byId.satelliteIdA, byId.satelliteIdB], ["10001", "10002"]);

  const events = runNarrowPhase(
    new Uint32Array([0, 1, 1, 0, 0, 1]),
    3,
    positions5Km,
    null,
    10,
    { satIds: ["10001", "10002"] }
  );
  assert.equal(events.length, 1);
});

test("spatial grid matches brute force at cell boundaries and exact thresholds", () => {
  const positions = new Float32Array([
    0, 0, 0,
    100, 0, 0,
    0, 100, 0,
    100, 100, 0,
    101, 0, 0,
  ]);
  const options = {
    satIds: ["10001", "10002", "10003", "10004", "10005"],
    timestamps: [50, 50, 50, 50, 50],
  };
  const brute = bruteForce(positions, 100, options);
  const grid = gridScreen(positions, 100, options);
  assert.deepEqual(grid, brute);
  assert.ok(brute.some((pair) => pair.distKm === 100));
});

test("invalid coordinates and mismatched timestamps cannot produce a close-approach pair", () => {
  assert.equal(
    testPair(0, 1, new Float32Array([0, 0, 0, NaN, 0, 0]), null, 10),
    null
  );
  assert.equal(
    testPair(0, 1, positions5Km, null, 10, undefined, {
      satIds: ["10001", "10002"],
      timestamps: [10, 11],
    }),
    null
  );
});

test("parallel engine fallback preserves the sequential results when Workers are unavailable", async () => {
  const engine = new ParallelCollisionEngine(2);
  try {
    const options = {
      satIds: ["10001", "10002"],
      timestamps: [1234, 1234],
      riskThresholds: { criticalKm: 1, warningKm: 10 },
    };
    const sequential = runSequentialCollisionDetection(
      positions5Km,
      null,
      2,
      10,
      options
    );
    const parallel = await engine.run(positions5Km, null, 2, 10, options);
    const parity = compareCollisionResults(sequential.events, parallel.events);

    assert.equal(parity.matches, true, parity.message);
    assert.equal(parallel.events.length, 1);
    assert.equal(parallel.events[0].riskLevel, "medium");
    assert.equal(parallel.workerCount, 0);
  } finally {
    engine.terminate();
  }
});
