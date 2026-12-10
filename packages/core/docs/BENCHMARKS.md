# Benchmark Documentation

This document outlines the benchmarking suite for `@but212/atom-effect`. The suite is used to quantify performance characteristics and monitor the system for potential regressions.

## Performance Metrics Summary

| Category | Metric | Result | Context |
| :----------- | :----------------- | :------------- | :----------------------------------------- |
| **Atom** | Read (untracked) | 1.83M ops/sec | Performance of non-reactive reads (x100) |
| **Computed** | Recompute (cached) | 11.8K ops/sec | Cached re-evaluation performance (x100) |
| **Effect** | Propagation | 241.3K ops/sec | Full atom → computed → effect cycle (x100) |
| **Workflow** | Todo App | 156.3K ops/sec | Comprehensive workflow performance |
| **Latency** | 100 Atom updates | 0.0169 ms | Mean execution time for batched updates |
| **Lens** | Pull (early cutoff) | 82.6K ops/sec | Unrelated sibling write skipped in computed (x100) |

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
| baseline: plain object creation | 225,335.17 | 0.0046 | 0.0070 |
| creation: primitive atom | 204,588.61 | 0.0051 | 0.0073 |
| baseline: nested object creation | 225,089.51 | 0.0045 | 0.0050 |
| creation: object atom | 188,961.57 | 0.0056 | 0.0084 |
| baseline: plain object read/write | 5,219,249.04 | 0.0002 | 0.0003 |
| read/write performance: active | 285,649.67 | 0.0037 | 0.0051 |
| untracked read: active | 1,831,804.59 | 0.0006 | 0.0007 |
| baseline: plain object property read | 1,848,044.29 | 0.0005 | 0.0006 |
| atom.value read | 1,615,062.69 | 0.0006 | 0.0008 |
| atom.peek() read | 1,833,657.41 | 0.0006 | 0.0007 |

#### Computed Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw function creation | 202,796.23 | 0.0052 | 0.0110 |
| creation: flat computed | 99,804.51 | 0.0108 | 0.0242 |
| creation: chained computed (10 levels) | 661,944.47 | 0.0017 | 0.0025 |
| baseline: raw chained function evaluation | 127,983.09 | 0.0079 | 0.0106 |
| recomputation & cache | 11,818.19 | 0.0868 | 0.1612 |
| lazy evaluation overhead | 55,607.79 | 0.0188 | 0.0395 |
| baseline: plain function call | 1,893,482.57 | 0.0005 | 0.0006 |
| computed.value read (active) | 1,200,748.17 | 0.0009 | 0.0015 |
| computed.peek() read (active) | 1,866,444.66 | 0.0005 | 0.0006 |
| creation: async computed | 147,030.56 | 0.0073 | 0.0164 |
| read: resolved value & state | 125,844.75 | 0.0081 | 0.0115 |
| resolution: promise resolving lifecycle | 82,133.49 | 0.0123 | 0.0194 |

#### Effect Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------ | :----------- | :-------- | :------- |
| baseline: listener registration and removal | 162,565.36 | 0.0065 | 0.0103 |
| creation & disposal | 48,081.17 | 0.0252 | 0.0416 |
| baseline: raw callback propagation | 109,312.01 | 0.0092 | 0.0152 |
| propagation: atom → computed → effect | 241,265.87 | 0.0043 | 0.0072 |
| cleanup execution | 291,287.96 | 0.0038 | 0.0047 |
| baseline: Set add + delete | 164,986.12 | 0.0073 | 0.0184 |
| atom.subscribe + unsubscribe | 405,725.67 | 0.0027 | 0.0039 |
| computed.subscribe + unsubscribe | 408,769.20 | 0.0027 | 0.0036 |

#### Lenses (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw nested object read | 240,222.22 | 0.0042 | 0.0058 |
| read: lens | 166,374.51 | 0.0061 | 0.0100 |
| read: computed active | 238,914.48 | 0.0042 | 0.0057 |
| read: direct object access | 237,834.73 | 0.0042 | 0.0052 |
| baseline: raw nested object write | 1,951,515.97 | 0.0005 | 0.0007 |
| write: lens | 74,127.66 | 0.0139 | 0.0227 |
| write: manual spread | 234,786.77 | 0.0045 | 0.0076 |
| composition & scaling (100 active lenses) | 116,607.30 | 0.0089 | 0.0168 |
| pull: lens.value (early cutoff on sibling write) | 82,601.40 | 0.0125 | 0.0212 |
| pull: direct root.value.target (recomputes on sibling write) | 42,561.71 | 0.0241 | 0.0396 |

---

### 2. Scheduler and Context

Measurements for internal scheduling and execution context management.

#### aeNextTick / Microtasks

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------- | :----------- | :-------- | :------- |
| baseline: schedule 1 native microtask | 4,999,643.45 | 0.0002 | 0.0004 |
| schedule 1 microtask | 2,266,382.17 | 0.0005 | 0.0008 |
| baseline: schedule 100 native microtasks (parallel) | 200,696.38 | 0.0053 | 0.0113 |
| schedule 100 microtasks (parallel) | 186,633.30 | 0.0057 | 0.0096 |

#### Untracked Context (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------- | :----------- | :-------- | :------- |
| tracked read inside computed | 1,851,749.13 | 0.0006 | 0.0008 |
| untracked(() => read) | 3,406,514.89 | 0.0003 | 0.0003 |
| peek() read — no context | 8,010,822.28 | 0.0001 | 0.0002 |

#### Batch Nesting (100 writes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------ | :----------- | :-------- | :------- |
| unbatched 100 writes | 282,556.61 | 0.0036 | 0.0061 |
| flat batch | 454,469.63 | 0.0022 | 0.0029 |
| nested batch (3 levels) | 447,269.01 | 0.0022 | 0.0034 |
| batch update 100 atoms: active (x100) | 60,814.29 | 0.0169 | 0.0279 |
| batched computed chain update (x100) | 28,793.02 | 0.0359 | 0.0977 |

---

### 3. Propagation and Topology

#### Stress Tests (1000 nodes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------- | :----------- | :-------- | :------- |
| 1 to 1 propagation (Depth 1000) | 10,977.73 | 0.0938 | 0.2649 |
| 1 to N propagation (Fan Out 1000) | 9,565.78 | 0.1059 | 0.2425 |
| N to 1 propagation (Fan In 1000) | 77,534.78 | 0.0130 | 0.0197 |

---

### 4. Type Guards (x800)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------- | :----------- | :-------- | :------- |
| baseline: basic property check | 28,435.84 | 0.0355 | 0.0452 |
| isAtom checks | 27,386.61 | 0.0369 | 0.0469 |
| isComputed checks | 27,411.98 | 0.0368 | 0.0460 |

---

### 5. Macro and Realistic Workflows

#### Complex Graph Patterns

| Pattern | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------------------- | :----------- | :-------- | :------- |
| pyramid pattern (50 levels) | 150,114.14 | 0.0069 | 0.0115 |
| mixed dependencies (100 atoms → 200 computeds) | 616,152.07 | 0.0017 | 0.0026 |
| circular avoidance (x100) | 28,189.06 | 0.0364 | 0.0634 |
| batch update: 10 random cells | 421,319.29 | 0.0026 | 0.0041 |
| bulk update: replace full grid | 48,002.46 | 0.0291 | 0.1628 |
| read performance: 2500 lenses | 4,562.77 | 0.2205 | 0.2874 |
| read depth 100 lens chain (x100) | 8,935.17 | 0.1122 | 0.1391 |
| update depth 100 lens chain | 286,173.07 | 0.0037 | 0.0049 |

#### Data Grid Operations (1000 Rows)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] Toggle Sort | 4,644.76 | 0.2165 | 0.2757 |
| [Atom] Toggle Sort | 4,662.25 | 0.2154 | 0.2454 |
| [Vanilla] Switch Filter | 474,862.26 | 0.0021 | 0.0030 |
| [Atom] Switch Filter | 170,438.01 | 0.0060 | 0.0076 |
| [Vanilla] sort + filter + paginate | 4,502.85 | 0.2229 | 0.2519 |
| [Atom] sort + filter + paginate | 4,436.95 | 0.2274 | 0.3530 |
| [Manual] update single cell (x100) | 22,553.83 | 0.0508 | 0.1985 |
| [Lens] update single cell (x100) | 18,904.70 | 0.0596 | 0.2115 |

#### Memory and Lifecycle

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------------------- | :----------- | :-------- | :------- |
| heavy component lifecycle (mount→update→unmount) | 75,350.06 | 0.0244 | 0.0365 |
| subscription churn (1K cycles) | 80,181.81 | 0.0131 | 0.0676 |
| create and dispose 1000 units | 1,303.04 | 0.7674 | 1.4376 |
| circular reference cleanup (100 cycles) | 91,401.01 | 0.0126 | 0.0236 |
| 10K entity state tree management | 318,144.88 | 0.0042 | 0.0058 |

#### Efficiency: Batching vs Manual Propagation

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------ | :----------- | :-------- | :------- |
| [Batch] form reset (20 fields) | 340,911.93 | 0.0084 | 0.0211 |
| [Manual] form reset (20 fields) | 346,266.27 | 0.0074 | 0.0202 |

#### Realistic Scenarios (Workflow & Pipelines)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------------------ | :----------- | :-------- | :------- |
| [Vanilla] filter 1000 items on query change | 91,655.23 | 0.0153 | 0.0296 |
| [Atom] filter 1000 items (Fresh Computed each time) | 13,508.08 | 0.0813 | 0.1579 |
| [Atom] filter 1000 items (Cached/Subscription overhead) | 10,505.42 | 0.0968 | 0.1196 |
| [Vanilla] add items → apply coupon → total | 3,447,070.18 | 0.0003 | 0.0006 |
| [Atom] add items → apply coupon → total | 1,239,337.40 | 0.0009 | 0.0014 |
| [Vanilla] update source → recalc all KPIs | 8,501,342.76 | 0.0001 | 0.0004 |
| [Atom] update source → reactive KPI pipeline | 1,605,343.09 | 0.0007 | 0.0012 |

---

### 6. Cold / Warm State Operations (x100)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] object allocation (baseline) | 201,166.62 | 0.0053 | 0.0123 |
| [Atom] creation + first .value read | 196,114.40 | 0.0062 | 0.0520 |
| [Vanilla] function call (computed baseline) | 220,915.85 | 0.0047 | 0.0097 |
| [Atom] lazy computed creation + first eval | 58,937.95 | 0.0316 | 0.2734 |
| [Atom] eager computed creation + first eval | 64,649.35 | 0.0180 | 0.1226 |
| [Atom] effect creation + first run + dispose | 33,644.29 | 0.0532 | 0.4120 |
| [Vanilla] variable write + read | 228,051.74 | 0.0044 | 0.0059 |
| [Atom] atom write + computed propagation | 42,998.44 | 0.0237 | 0.0366 |
| [Atom] atom read only — warm cache | 224,604.58 | 0.0045 | 0.0054 |
| [Atom] computed read only — warm cache hit | 224,839.25 | 0.0045 | 0.0056 |
| [Cold] new computed each iteration | 60,402.16 | 0.0175 | 0.0303 |
| [Warm] reuse computed — cache hit (source unchanged) | 223,802.94 | 0.0045 | 0.0061 |
| [Warm] reuse computed — cache miss (source changed) | 51,308.41 | 0.0199 | 0.0351 |
| [Cold] effect create + first run + dispose | 47,383.09 | 0.0243 | 0.0409 |
| [Warm] effect repeated trigger | 470,059.79 | 0.0022 | 0.0030 |
