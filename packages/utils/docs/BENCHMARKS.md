# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-utils` to quantify the performance of internal data structures and utility functions.

## Performance Summary

| Category       | Key Metric   | Value          | Technical Context                       |
| :------------- | :----------- | :------------- | :-------------------------------------- |
| **SlotBuffer** | push (small) | 221.1K ops/sec | Internal high-performance buffer (x100) |
| **Result**     | ok creation  | 214.1K ops/sec | Error handling primitive (x100)         |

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

### 1. Result Primitives (x100)

#### Result Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------- | :----------- | :-------- | :------- |
| Result.ok creation | 214,060.47 | 0.0049 | 0.0080 |
| Result.err creation | 211,226.75 | 0.0049 | 0.0067 |
| Result.tryCatch (mixed) | 54,544.83 | 0.0185 | 0.0249 |

---

### 2. Data Structures: SlotBuffer (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------- | :----------- | :-------- | :------- |
| push (small, x100) | 221,060.76 | 0.0046 | 0.0075 |
| push (large, x10) | 22,235.00 | 0.0456 | 0.0591 |
| has (x100) | 137,662.33 | 0.0073 | 0.0124 |
| forEach (x100) | 31,673.87 | 0.0316 | 0.0388 |
| compact (x100) | 26,794.87 | 0.0380 | 0.0526 |
| some (early exit, x100) | 232,338.25 | 0.0044 | 0.0085 |
| some (full scan, x100) | 84,815.07 | 0.0119 | 0.0186 |
