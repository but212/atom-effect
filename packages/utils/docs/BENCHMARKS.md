# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-utils` to quantify the performance of internal data structures and utility functions.

## Performance Summary

| Category       | Key Metric   | Value          | Technical Context                       |
| :------------- | :----------- | :------------- | :-------------------------------------- |
| **SlotBuffer** | push (small) | 221.2K ops/sec | Internal high-performance buffer (x100) |
| **Result**     | ok creation  | 215.2K ops/sec | Error handling primitive (x100)         |

---

## Running Benchmarks

```bash
# Run all utility benchmarks
pnpm bench:all
```

## Benchmark Categories

### 1. Data Structures & Functional Primitives

- **SlotBuffer**: A specialized buffer optimized for frequent additions and iterations, used in the dependency tracking engine.
- **Result**: Functional programming primitive designed for safe error handling without the overhead of heavy abstractions.

---

## Latest Results

**Version**: v0.34.0
**Last Updated**: 2026-06-20
**Environment**:

- **Node.js**: v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

## Detailed Results

This document provides raw data and detailed breakdowns for the `@but212/atom-effect-utils` performance suite.

**Last Updated**: 2026-06-20
**Version**: v0.34.0

- **Runtime**: Node.js v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

---

### 1. Result Primitives

#### Result Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------- | :----------- | :-------- | :------- |
| Result.ok creation | 215,187.66 | 0.0048 | 0.0085 |
| Result.err creation | 213,038.24 | 0.0048 | 0.0073 |
| Result.tryCatch (mixed) | 53,932.58 | 0.0187 | 0.0252 |

---

### 2. Data Structures: SlotBuffer

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------- | :----------- | :-------- | :------- |
| push (small, x100) | 221,219.00 | 0.0046 | 0.0076 |
| push (large, x10) | 22,271.52 | 0.0456 | 0.0633 |
| has (x100) | 136,990.33 | 0.0074 | 0.0153 |
| forEach (x100) | 31,588.54 | 0.0318 | 0.0431 |
| compact (x100) | 26,794.87 | 0.0380 | 0.0526 |
| some (early exit, x100) | 233,211.81 | 0.0043 | 0.0064 |
| some (full scan, x100) | 85,212.46 | 0.0118 | 0.0169 |
