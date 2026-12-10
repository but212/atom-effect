# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-utils` to quantify the performance of internal data structures and utility functions.

## Performance Summary

| Category       | Key Metric   | Value          | Technical Context                       |
| :------------- | :----------- | :------------- | :-------------------------------------- |
| **SlotBuffer** | push (small) | 233.6K ops/sec | Internal high-performance buffer (x100) |
| **Result** | ok creation | 237.3K ops/sec | Error handling primitive (x100) |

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
| Result.ok creation | 237,325.48 | 0.0044 | 0.0073 |
| Result.err creation | 238,034.42 | 0.0043 | 0.0060 |
| Result.tryCatch (mixed) | 60,332.20 | 0.0171 | 0.0341 |

---

### 2. Data Structures: SlotBuffer

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------- | :----------- | :-------- | :------- |
| push (small, x100) | 233,644.79 | 0.0044 | 0.0084 |
| push (large, x10) | 22,287.92 | 0.0455 | 0.0607 |
| has (x100) | 157,681.15 | 0.0065 | 0.0111 |
| forEach (x100) | 64,176.42 | 0.0158 | 0.0305 |
| compact (x100) | 26,794.87 | 0.0380 | 0.0526 |
| some (early exit, x100) | 239,201.90 | 0.0042 | 0.0060 |
| some (full scan, x100) | 103,399.62 | 0.0097 | 0.0160 |
