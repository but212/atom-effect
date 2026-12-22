# Benchmark Documentation

This document outlines the benchmarking suite for `@but212/atom-effect`. The suite is used to quantify performance characteristics and monitor the system for potential regressions.

## Performance Metrics Summary

| Category | Metric | Result | Context |
| :----------- | :----------------- | :------------- | :----------------------------------------- |
| **Atom** | Read (untracked) | 1.42M ops/sec | Performance of non-reactive reads (x100) |
| **Computed** | Recompute (cached) | 9.3K ops/sec | Cached re-evaluation performance (x100) |
| **Effect** | Propagation | 191.3K ops/sec | Full atom → computed → effect cycle (x100) |
| **Workflow** | Todo App | 171.8K ops/sec | Comprehensive workflow performance |
| **Latency** | 100 Atom updates | 0.0225 ms | Mean execution time for batched updates |
| **Lens** | Pull (early cutoff) | 50.1K ops/sec | Unrelated sibling write skipped in computed (x100) |

---

## Running Benchmarks

Benchmarks are executed using the Vitest test runner. Because this project is structured as a monorepo, benchmark scripts can be executed either globally from the workspace root using package filters or directly within the `@but212/atom-effect` core package directory.

### Execution from the Workspace Root (Recommended)

To run benchmarks from the root of the monorepo, use the `--filter` flag to target the core package:

```bash
# Execute the full benchmark suite
pnpm --filter @but212/atom-effect bench

# Execute micro-benchmarks only
pnpm --filter @but212/atom-effect bench:micro

# Execute macro-benchmarks only
pnpm --filter @but212/atom-effect bench:macro

# Execute state benchmarks only
pnpm --filter @but212/atom-effect bench:state
```

### Execution within the Core Package Directory

Alternatively, navigate to the core package directory to execute the scripts locally:

```bash
cd packages/core

# Execute the full benchmark suite
pnpm bench

# Execute micro-benchmarks only
pnpm bench:micro

# Execute macro-benchmarks only
pnpm bench:macro

# Execute state benchmarks only
pnpm bench:state
```

### Targeted Execution

Specific benchmark suites can be targeted by passing a search pattern. The runner filters the test suites by matching the pattern against file paths:

```bash
# From the workspace root:
pnpm --filter @but212/atom-effect bench atoms
pnpm --filter @but212/atom-effect bench computeds

# Or inside packages/core/:
pnpm bench atoms
pnpm bench computeds
```

---

## Benchmark Categories

### 1. Micro-Benchmarks

Located in `__benchmarks__/micro/`, these tests measure the overhead of individual reactive primitives in isolation.

- **Atom**: Measures creation, reactive/non-reactive reads, writes, and subscription overhead.
- **Computed**: Measures dependency tracking efficiency, lazy evaluation overhead, and cache hit/miss performance.
- **Effect**: Measures execution scheduling, cleanup rotation, and disposal latency.
- **Propagation**: Stress tests various graph topologies, including deep chains, wide fan-outs (1-to-N), and fan-ins (N-to-1).

### 2. Macro-Benchmarks

Located in `__benchmarks__/macro/`, these tests simulate common application patterns without external dependencies (e.g., DOM).

- **Todo Workflow**: A complete sequence of adding, toggling, filtering, and deleting items.
- **Data Grid**: Performance of sorting, filtering, and pagination over large datasets (1000+ rows).
- **Graph Stress**: Evaluation of complex dependency structures such as diamond and pyramid patterns.
- **Realistic Workflows**: End-to-end patterns including search filter, cart workflows, and KPI pipelines.

### 3. State Benchmarks

Located in `__benchmarks__/state/`, these tests measure cold start evaluation overhead and steady-state warm cache execution.

- **Cold Start**: First evaluation and instantiation overhead for atoms, computeds, and effects.
- **Steady State**: Repeated execution, cache hit rates, and subscription stability.

---

## Interpretation of Results

### Metric Definitions

- **ops/sec (Hz)**: The number of operations completed per second. Higher values indicate greater throughput.
- **Mean (ms)**: The average time taken to complete a single operation.
- **p99 (ms)**: The 99th percentile latency, representing the upper bound for 99% of the operations.

### Performance Indicators

| Metric                 | Nominal Range  | Rationale                                                 |
| :--------------------- | :------------- | :-------------------------------------------------------- |
| **Atom reads (peek)**  | > 500K ops/sec | Indicates minimal overhead for non-reactive state access. |
| **Computed recompute** | > 1M ops/sec   | Indicates efficient cache validation and re-use.          |
| **Effect execution**   | > 1M ops/sec   | Ensures rapid propagation across the dependency graph.    |
| **Batch Latency**      | < 16ms         | Ensures compliance with browser rendering cycles.         |

### Potential Issues

- **Throughput Drop**: Significant decreases in `ops/sec` for primitive operations often indicate increased internal overhead in the scheduler or tracking context.
- **Latency Spikes**: High `p99` values relative to the mean suggest periodic blocking operations or excessive Garbage Collection (GC) pressure.
- **Scaling Inefficiency**: Disproportionate performance degradation when increasing dependency depth (e.g., from 10 to 1000 nodes) indicates $O(N)$ or worse complexity in hot paths.

---

## Technical Specifications

**Version**: v0.34.0
**Last Updated**: 2026-06-20
**Environment**:

- **Runtime**: Node.js v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

## Detailed Results

This document provides raw data and detailed breakdowns for the `@but212/atom-effect` performance suite. These measurements quantify internal engine throughput and latency across various operational scenarios.

**Last Updated**: 2026-06-20
**Version**: v0.34.0

- **Runtime**: Node.js v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

> [!NOTE]
> These metrics represent pure engine execution time in isolation. Performance in practical applications will be influenced by external factors, including DOM reconciliation, layout calculations, and browser-specific optimizations.

---

### 1. Micro-Benchmarks

#### Atom Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------- | :----------- | :-------- | :------- |
| baseline: plain object creation | 189,228.07 | 0.0054 | 0.0086 |
| creation: primitive atom | 169,257.26 | 0.0061 | 0.0091 |
| baseline: nested object creation | 187,270.14 | 0.0054 | 0.0071 |
| creation: object atom | 161,924.51 | 0.0064 | 0.0100 |
| baseline: plain object read/write | 4,227,187.14 | 0.0002 | 0.0003 |
| read/write performance: active | 226,720.57 | 0.0046 | 0.0085 |
| untracked read: active | 1,417,921.00 | 0.0007 | 0.0009 |
| baseline: plain object property read | 1,515,192.35 | 0.0007 | 0.0007 |
| atom.value read | 1,313,221.05 | 0.0008 | 0.0008 |
| atom.peek() read | 1,509,859.24 | 0.0007 | 0.0007 |

#### Computed Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw function creation | 172,263.82 | 0.0061 | 0.0144 |
| creation: flat computed | 86,481.08 | 0.0125 | 0.0299 |
| creation: chained computed (10 levels) | 611,899.88 | 0.0017 | 0.0028 |
| baseline: raw chained function evaluation | 107,115.13 | 0.0094 | 0.0158 |
| recomputation & cache | 9,319.54 | 0.1082 | 0.1855 |
| lazy evaluation overhead | 55,607.79 | 0.0188 | 0.0395 |
| baseline: plain function call | 1,548,884.88 | 0.0007 | 0.0010 |
| computed.value read (active) | 1,007,883.43 | 0.0010 | 0.0010 |
| computed.peek() read (active) | 1,502,171.09 | 0.0007 | 0.0008 |
| creation: async computed | 128,164.21 | 0.0083 | 0.0180 |
| read: resolved value & state | 106,663.97 | 0.0095 | 0.0176 |
| resolution: promise resolving lifecycle | 63,707.00 | 0.0159 | 0.0263 |

#### Effect Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------ | :----------- | :-------- | :------- |
| baseline: listener registration and removal | 116,597.76 | 0.0089 | 0.0177 |
| creation & disposal | 35,847.77 | 0.0317 | 0.0528 |
| baseline: raw callback propagation | 88,609.97 | 0.0115 | 0.0193 |
| propagation: atom → computed → effect | 191,296.37 | 0.0054 | 0.0087 |
| cleanup execution | 229,703.95 | 0.0047 | 0.0067 |
| baseline: Set add + delete | 118,869.80 | 0.0095 | 0.0245 |
| atom.subscribe + unsubscribe | 347,141.60 | 0.0031 | 0.0050 |
| computed.subscribe + unsubscribe | 348,209.40 | 0.0031 | 0.0050 |

#### Lenses (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw nested object read | 203,309.29 | 0.0050 | 0.0073 |
| read: lens | 123,772.01 | 0.0081 | 0.0155 |
| read: computed active | 201,643.90 | 0.0050 | 0.0057 |
| read: direct object access | 200,294.22 | 0.0050 | 0.0073 |
| baseline: raw nested object write | 1,592,328.22 | 0.0006 | 0.0007 |
| write: lens | 46,823.12 | 0.0216 | 0.0309 |
| write: manual spread | 186,535.55 | 0.0055 | 0.0084 |
| composition & scaling (100 active lenses) | 88,092.87 | 0.0116 | 0.0207 |
| pull: lens.value (early cutoff on sibling write) | 50,108.17 | 0.0202 | 0.0296 |
| pull: direct root.value.target (recomputes on sibling write) | 27,828.88 | 0.0363 | 0.0479 |

---

### 2. Scheduler and Context

Measurements for internal scheduling and execution context management.

#### aeNextTick / Microtasks

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------- | :----------- | :-------- | :------- |
| baseline: schedule 1 native microtask | 4,999,643.45 | 0.0002 | 0.0004 |
| schedule 1 microtask | 2,266,382.17 | 0.0005 | 0.0008 |
| baseline: schedule 100 native microtasks (parallel) | 165,664.10 | 0.0064 | 0.0140 |
| schedule 100 microtasks (parallel) | 126,938.51 | 0.0081 | 0.0135 |

#### Untracked Context (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------- | :----------- | :-------- | :------- |
| tracked read inside computed | 1,386,404.46 | 0.0007 | 0.0008 |
| untracked(() => read) | 2,582,841.39 | 0.0004 | 0.0007 |
| peek() read — no context | 6,231,751.34 | 0.0002 | 0.0002 |

#### Batch Nesting (100 writes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------ | :----------- | :-------- | :------- |
| unbatched 100 writes | 219,836.63 | 0.0046 | 0.0073 |
| flat batch | 454,469.63 | 0.0022 | 0.0029 |
| nested batch (3 levels) | 447,269.01 | 0.0022 | 0.0034 |
| batch update 100 atoms: active (x100) | 45,431.08 | 0.0225 | 0.0415 |
| batched computed chain update (x100) | 18,384.49 | 0.0550 | 0.0817 |

---

### 3. Propagation and Topology

#### Stress Tests (1000 nodes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------- | :----------- | :-------- | :------- |
| 1 to 1 propagation (Depth 1000) | 8,228.76 | 0.1227 | 0.1559 |
| 1 to N propagation (Fan Out 1000) | 7,193.75 | 0.1399 | 0.2362 |
| N to 1 propagation (Fan In 1000) | 62,975.45 | 0.0160 | 0.0241 |

---

### 4. Type Guards (x800)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------- | :----------- | :-------- | :------- |
| baseline: basic property check | 23,546.53 | 0.0428 | 0.0567 |
| isAtom checks | 22,257.93 | 0.0452 | 0.0590 |
| isComputed checks | 22,295.51 | 0.0451 | 0.0565 |

---

### 5. Macro and Realistic Workflows

#### Complex Graph Patterns

| Pattern | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------------------- | :----------- | :-------- | :------- |
| pyramid pattern (50 levels) | 154,348.22 | 0.0066 | 0.0126 |
| mixed dependencies (100 atoms → 200 computeds) | 639,392.97 | 0.0016 | 0.0021 |
| circular avoidance (x100) | 28,752.48 | 0.0354 | 0.0600 |
| batch update: 10 random cells | 566,982.11 | 0.0019 | 0.0030 |
| bulk update: replace full grid | 50,008.96 | 0.0275 | 0.1419 |
| read performance: 2500 lenses | 4,562.76 | 0.2200 | 0.2498 |
| read depth 100 lens chain (x100) | 9,151.52 | 0.1093 | 0.1214 |
| update depth 100 lens chain | 287,810.27 | 0.0036 | 0.0044 |

#### Data Grid Operations (1000 Rows)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] Toggle Sort | 4,747.48 | 0.2116 | 0.2665 |
| [Atom] Toggle Sort | 4,708.24 | 0.2138 | 0.3180 |
| [Vanilla] Switch Filter | 495,634.76 | 0.0021 | 0.0029 |
| [Atom] Switch Filter | 175,276.62 | 0.0058 | 0.0066 |
| [Vanilla] sort + filter + paginate | 4,535.97 | 0.2222 | 0.3461 |
| [Atom] sort + filter + paginate | 4,434.54 | 0.2286 | 0.3761 |
| [Manual] update single cell (x100) | 27,817.51 | 0.0418 | 0.1786 |
| [Lens] update single cell (x100) | 25,088.19 | 0.0455 | 0.1831 |

#### Memory and Lifecycle

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------------------- | :----------- | :-------- | :------- |
| heavy component lifecycle (mount→update→unmount) | 96,530.60 | 0.0116 | 0.0213 |
| subscription churn (1K cycles) | 80,181.81 | 0.0131 | 0.0676 |
| create and dispose 1000 units | 1,303.04 | 0.7674 | 1.4376 |
| circular reference cleanup (100 cycles) | 92,534.92 | 0.0119 | 0.0221 |
| 10K entity state tree management | 503,489.80 | 0.0024 | 0.0031 |

#### Efficiency: Batching vs Manual Propagation

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------ | :----------- | :-------- | :------- |
| [Batch] form reset (20 fields) | 375,347.84 | 0.0069 | 0.0134 |
| [Manual] form reset (20 fields) | 379,865.86 | 0.0058 | 0.0110 |

#### Realistic Scenarios (Workflow & Pipelines)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------------------ | :----------- | :-------- | :------- |
| [Vanilla] filter 1000 items on query change | 96,695.44 | 0.0146 | 0.0282 |
| [Atom] filter 1000 items (Fresh Computed each time) | 13,720.39 | 0.0788 | 0.1164 |
| [Atom] filter 1000 items (Cached/Subscription overhead) | 10,526.08 | 0.0967 | 0.1378 |
| [Vanilla] add items → apply coupon → total | 3,815,236.04 | 0.0003 | 0.0004 |
| [Atom] add items → apply coupon → total | 1,281,896.97 | 0.0008 | 0.0011 |
| [Vanilla] update source → recalc all KPIs | 9,218,719.76 | 0.0001 | 0.0002 |
| [Atom] update source → reactive KPI pipeline | 1,644,052.11 | 0.0006 | 0.0012 |

---

### 6. Cold / Warm State Operations (x100)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] object allocation (baseline) | 177,590.19 | 0.0061 | 0.0126 |
| [Atom] creation + first .value read | 172,861.57 | 0.0068 | 0.0481 |
| [Vanilla] function call (computed baseline) | 194,412.69 | 0.0053 | 0.0080 |
| [Atom] lazy computed creation + first eval | 54,169.08 | 0.0310 | 0.3526 |
| [Atom] eager computed creation + first eval | 56,708.16 | 0.0212 | 0.1163 |
| [Atom] effect creation + first run + dispose | 31,470.54 | 0.0613 | 0.4327 |
| [Vanilla] variable write + read | 196,667.16 | 0.0051 | 0.0071 |
| [Atom] atom write + computed propagation | 39,799.61 | 0.0256 | 0.0381 |
| [Atom] atom read only — warm cache | 189,671.00 | 0.0053 | 0.0073 |
| [Atom] computed read only — warm cache hit | 188,504.33 | 0.0054 | 0.0079 |
| [Cold] new computed each iteration | 60,402.16 | 0.0175 | 0.0303 |
| [Warm] reuse computed — cache hit (source unchanged) | 188,412.31 | 0.0054 | 0.0076 |
| [Warm] reuse computed — cache miss (source changed) | 52,862.94 | 0.0193 | 0.0336 |
| [Cold] effect create + first run + dispose | 47,383.09 | 0.0243 | 0.0409 |
| [Warm] effect repeated trigger | 280,888.98 | 0.0037 | 0.0058 |
