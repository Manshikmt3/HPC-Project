/// <reference lib="webworker" />

import { propagate, twoline2satrec } from "../lib/satellite";
import type { SatRec } from "../lib/satellite";
import { Tle } from "../lib/types";

export interface WorkerInitMessage {
  type: "init";
  tles: Tle[];
  workerIndex: number;
}

export interface WorkerPropagateMessage {
  type: "propagate";
  simTime: number;
  tickId: number;
}

export interface WorkerResultMessage {
  type: "result";
  workerIndex: number;
  tickId: number;
  simTime: number;
  positions: Float32Array;
  velocities: Float32Array;
}

let satrecs: SatRec[] = [];
let assignedWorkerIndex = 0;

self.onmessage = (event: MessageEvent<WorkerInitMessage | WorkerPropagateMessage>) => {
  const data = event.data;

  if (data.type === "init") {
    assignedWorkerIndex = data.workerIndex;
    satrecs = data.tles.map((tle) => twoline2satrec(tle.line1, tle.line2));
    return;
  }

  if (data.type === "propagate") {
    const simDate = new Date(data.simTime);
    const count = satrecs.length;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
      const sat = satrecs[i];
      const offset = i * 3;

      if (!sat || sat.error !== 0) {
        positions[offset] = NaN;
        positions[offset + 1] = NaN;
        positions[offset + 2] = NaN;
        velocities[offset] = NaN;
        velocities[offset + 1] = NaN;
        velocities[offset + 2] = NaN;
        continue;
      }

      const posVel = propagate(sat, simDate);

      if (
        posVel &&
        posVel.position &&
        typeof posVel.position !== "boolean" &&
        Number.isFinite(posVel.position.x) &&
        Number.isFinite(posVel.position.y) &&
        Number.isFinite(posVel.position.z)
      ) {
        const p = posVel.position;
        positions[offset] = p.x;
        positions[offset + 1] = p.y;
        positions[offset + 2] = p.z;
      } else {
        positions[offset] = NaN;
        positions[offset + 1] = NaN;
        positions[offset + 2] = NaN;
      }

      if (
        posVel &&
        posVel.velocity &&
        typeof posVel.velocity !== "boolean" &&
        Number.isFinite(posVel.velocity.x) &&
        Number.isFinite(posVel.velocity.y) &&
        Number.isFinite(posVel.velocity.z)
      ) {
        const v = posVel.velocity;
        velocities[offset] = v.x;
        velocities[offset + 1] = v.y;
        velocities[offset + 2] = v.z;
      } else {
        velocities[offset] = NaN;
        velocities[offset + 1] = NaN;
        velocities[offset + 2] = NaN;
      }
    }

    // Post back with transferable ArrayBuffer
    const response: WorkerResultMessage = {
      type: "result",
      workerIndex: assignedWorkerIndex,
      tickId: data.tickId,
      simTime: data.simTime,
      positions,
      velocities,
    };

    (self as unknown as Worker).postMessage(response, [positions.buffer, velocities.buffer]);
  }
};
