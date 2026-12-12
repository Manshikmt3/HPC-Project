#!/bin/bash
#SBATCH --job-name=oure-collision-omp
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --time=00:10:00
#SBATCH --output=oure-collision-omp-%j.out

set -euo pipefail

ROOT="${PROJECT_ROOT:-$SLURM_SUBMIT_DIR}"
cd "$ROOT"
TLE_FILE="${TLE_FILE:-public/data/active.txt}"
REFERENCE_FILE="${REFERENCE_FILE:-hpc/input/js-reference-500.csv}"
SATELLITE_COUNT="${SATELLITE_COUNT:-500}"
EPOCH="${EPOCH:-2026-12-01T00:00:00Z}"
THRESHOLD_KM="${THRESHOLD_KM:-50}"
THREADS="${THREADS:-${SLURM_CPUS_PER_TASK:-8}}"
RESULTS_FILE="${RESULTS_FILE:-hpc/results/hpc-${SLURM_JOB_ID}.csv}"
mkdir -p "$(dirname "$RESULTS_FILE")"
export OMP_NUM_THREADS="$THREADS"
export OMP_PROC_BIND=close
export OMP_PLACES=cores

srun --cpu-bind=cores hpc/build/hpc-benchmark \
  --workload collisions --implementation openmp --algorithm brute_force \
  --tle "$TLE_FILE" --js-reference "$REFERENCE_FILE" \
  --epoch "$EPOCH" --count "$SATELLITE_COUNT" --threshold-km "$THRESHOLD_KM" \
  --threads "$THREADS" --repetitions 5 --results "$RESULTS_FILE"
