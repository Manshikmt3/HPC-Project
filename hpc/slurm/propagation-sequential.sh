#!/bin/bash
#SBATCH --job-name=oure-sgp4-seq
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=1
#SBATCH --time=00:10:00
#SBATCH --output=oure-sgp4-seq-%j.out

set -euo pipefail

ROOT="${PROJECT_ROOT:-$SLURM_SUBMIT_DIR}"
cd "$ROOT"
TLE_FILE="${TLE_FILE:-public/data/active.txt}"
REFERENCE_FILE="${REFERENCE_FILE:-hpc/input/js-reference-500.csv}"
SATELLITE_COUNT="${SATELLITE_COUNT:-500}"
EPOCH="${EPOCH:-2026-12-01T00:00:00Z}"
RESULTS_FILE="${RESULTS_FILE:-hpc/results/hpc-${SLURM_JOB_ID}.csv}"
mkdir -p "$(dirname "$RESULTS_FILE")"

srun --cpu-bind=cores hpc/build/hpc-benchmark \
  --workload propagation --implementation sequential --algorithm sgp4 \
  --tle "$TLE_FILE" --js-reference "$REFERENCE_FILE" \
  --epoch "$EPOCH" --count "$SATELLITE_COUNT" --threads 1 --repetitions 5 \
  --results "$RESULTS_FILE"
