"use client";

import { useEffect, useRef, useState } from "react";
import { Tle } from "../lib/types";
import { WorkerResultMessage } from "../workers/propagator.worker";

export interface PropagationState {
  positionsRef: React.MutableRefObject<Float32Array>;
  velocitiesRef: React.MutableRefObject<Float32Array>;
  simTimeRef: React.MutableRefObject<number>;
  snapshotSimTimeRef: React.MutableRefObject<number>;
  latencyMs: number;
}

export function usePropagation(
  tles: Tle[],
  workerCount: number,
  speed: number,
  initialSimTimeMs?: number
): PropagationState {
  const positionsRef = useRef<Float32Array>(new Float32Array(0));
  const velocitiesRef = useRef<Float32Array>(new Float32Array(0));
  const simTimeRef = useRef<number>(0);
  const snapshotSimTimeRef = useRef<number>(0);
  const [latencyMs, setLatencyMs] = useState<number>(0);

  // Keep speed in a ref so requestAnimationFrame always accesses latest speed
  const speedRef = useRef<number>(speed);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const totalSats = tles.length;
    if (totalSats === 0) {
      positionsRef.current = new Float32Array(0);
      velocitiesRef.current = new Float32Array(0);
      snapshotSimTimeRef.current = 0;
      return;
    }

    if (simTimeRef.current === 0) {
      simTimeRef.current =
        initialSimTimeMs !== undefined && Number.isFinite(initialSimTimeMs)
          ? initialSimTimeMs
          : Date.now();
    }

    // Initialize published buffers with NaN so unpropagated indices are never mistaken for (0, 0, 0)
    const initPos = new Float32Array(totalSats * 3);
    initPos.fill(NaN);
    const initVel = new Float32Array(totalSats * 3);
    initVel.fill(NaN);
    positionsRef.current = initPos;
    velocitiesRef.current = initVel;
    snapshotSimTimeRef.current = 0;

    // Staging buffers for atomic tick publication (guarantees all satellites share one timestamp)
    let stagingPos: Float32Array<ArrayBufferLike> = new Float32Array(totalSats * 3);
    let stagingVel: Float32Array<ArrayBufferLike> = new Float32Array(totalSats * 3);
    stagingPos.fill(NaN);
    stagingVel.fill(NaN);

    const effectiveWorkers = Math.max(1, Math.min(workerCount, totalSats));
    const workers: Worker[] = [];
    const ranges: { start: number; length: number }[] = [];

    const baseChunk = Math.floor(totalSats / effectiveWorkers);
    let remainder = totalSats % effectiveWorkers;
    let currentStart = 0;

    for (let w = 0; w < effectiveWorkers; w++) {
      const chunkLen = baseChunk + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;

      ranges.push({ start: currentStart, length: chunkLen });
      currentStart += chunkLen;
    }

    for (let w = 0; w < effectiveWorkers; w++) {
      const worker = new Worker(
        new URL("../workers/propagator.worker.ts", import.meta.url),
        { type: "module" }
      );

      const slice = tles.slice(ranges[w].start, ranges[w].start + ranges[w].length);
      worker.postMessage({
        type: "init",
        tles: slice,
        workerIndex: w,
      });

      workers.push(worker);
    }

    let animFrameId: number;
    let pendingWorkers = 0;
    let currentTickId = 0;
    let currentTickSimTime = 0;
    let tickStartTime = 0;
    let lastTimestamp = performance.now();
    const latencies: number[] = [];
    const settledWorkers = new Set<number>();

    const publishSnapshot = (simTime: number) => {
      const publishedPos = positionsRef.current;
      const publishedVel = velocitiesRef.current;
      positionsRef.current = stagingPos;
      velocitiesRef.current = stagingVel;
      snapshotSimTimeRef.current = simTime;

      stagingPos = publishedPos;
      stagingVel = publishedVel;

      const tickDuration = performance.now() - tickStartTime;
      latencies.push(tickDuration);
      if (latencies.length > 10) {
        latencies.shift();
      }

      const avgLatency =
        latencies.reduce((sum, val) => sum + val, 0) / latencies.length;
      setLatencyMs(Math.round(avgLatency * 10) / 10);
    };

    workers.forEach((worker, workerIndex) => {
      worker.onmessage = (event: MessageEvent<WorkerResultMessage>) => {
        const {
          positions,
          velocities,
          workerIndex: responseWorkerIndex,
          tickId,
          simTime,
        } = event.data;
        if (tickId !== currentTickId || settledWorkers.has(workerIndex)) return;

        const range = ranges[workerIndex];
        if (
          responseWorkerIndex !== workerIndex ||
          simTime !== currentTickSimTime ||
          !range
        ) {
          console.error(`Propagation worker ${workerIndex} returned a mismatched snapshot`);
          if (range) {
            stagingPos.fill(NaN, range.start * 3, (range.start + range.length) * 3);
            stagingVel.fill(NaN, range.start * 3, (range.start + range.length) * 3);
          }
          settledWorkers.add(workerIndex);
          pendingWorkers--;
          if (pendingWorkers === 0) {
            publishSnapshot(currentTickSimTime);
          }
          return;
        }

        if (range && positions?.length === range.length * 3) {
          stagingPos.set(positions, range.start * 3);
        } else if (range) {
          stagingPos.fill(NaN, range.start * 3, (range.start + range.length) * 3);
        }
        if (range && velocities?.length === range.length * 3) {
          stagingVel.set(velocities, range.start * 3);
        } else if (range) {
          stagingVel.fill(NaN, range.start * 3, (range.start + range.length) * 3);
        }

        settledWorkers.add(workerIndex);
        pendingWorkers--;

        if (pendingWorkers === 0) {
          publishSnapshot(currentTickSimTime);
        }
      };

      worker.onerror = (error) => {
        console.error(`Propagation worker ${workerIndex} failed:`, error.message);
        if (pendingWorkers <= 0 || settledWorkers.has(workerIndex)) return;
        const range = ranges[workerIndex];
        if (range) {
          stagingPos.fill(NaN, range.start * 3, (range.start + range.length) * 3);
          stagingVel.fill(NaN, range.start * 3, (range.start + range.length) * 3);
        }
        settledWorkers.add(workerIndex);
        pendingWorkers--;
        if (pendingWorkers === 0) {
          publishSnapshot(currentTickSimTime);
        }
      };
    });

    const loop = (currentTimestamp: number) => {
      const deltaMs = Math.min(100, currentTimestamp - lastTimestamp);
      lastTimestamp = currentTimestamp;

      // Advance simulation time by real delta * speed multiplier
      simTimeRef.current += deltaMs * speedRef.current;

      // Back-pressure: only launch next tick if all workers from previous tick completed
      if (pendingWorkers <= 0) {
        currentTickId += 1;
        currentTickSimTime = simTimeRef.current;
        tickStartTime = performance.now();
        settledWorkers.clear();
        pendingWorkers = effectiveWorkers;

        for (let w = 0; w < effectiveWorkers; w++) {
          workers[w].postMessage({
            type: "propagate",
            simTime: currentTickSimTime,
            tickId: currentTickId,
          });
        }
      }

      animFrameId = requestAnimationFrame(loop);
    };

    animFrameId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(animFrameId);
      workers.forEach((w) => w.terminate());
    };
  }, [tles, workerCount, initialSimTimeMs]);

  return { positionsRef, velocitiesRef, simTimeRef, snapshotSimTimeRef, latencyMs };
}
