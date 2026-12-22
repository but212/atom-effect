# Benchmark Documentation

This document outlines the benchmarking suite for `@but212/atom-effect`. The suite is used to quantify performance characteristics and monitor the system for potential regressions.

## Performance Metrics Summary

| Category | Metric | Result | Context |
| :----------- | :----------------- | :------------- | :----------------------------------------- |
| **Atom** | Read (untracked) | 2.22M ops/sec | Performance of non-reactive reads (x100) |
| **Computed** | Recompute (cached) | 15.2K ops/sec | Cached re-evaluation performance (x100) |
| **Effect** | Propagation | 204.2K ops/sec | Full atom → computed → effect cycle (x100) |
| **Workflow** | Todo App | 181.1K ops/sec | Comprehensive workflow performance |
| **Latency** | 100 Atom updates | 0.0207 ms | Mean execution time for batched updates |
| **Lens** | Pull (early cutoff) | 80.1K ops/sec | Unrelated sibling write skipped in computed (x100) |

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

**Version**: v0.35.0
**Last Updated**: 2026-06-20
**Environment**:

- **Runtime**: Node.js v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

## Detailed Results

This document provides raw data and detailed breakdowns for the `@but212/atom-effect` performance suite. These measurements quantify internal engine throughput and latency across various operational scenarios.

**Last Updated**: 2026-06-20
**Version**: v0.35.0

- **Runtime**: Node.js v22.x
- **Infrastructure**: ubuntu-latest (GitHub Actions)

> [!NOTE]
> These metrics represent pure engine execution time in isolation. Performance in practical applications will be influenced by external factors, including DOM reconciliation, layout calculations, and browser-specific optimizations.

---

### 1. Micro-Benchmarks

#### Atom Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------- | :----------- | :-------- | :------- |
| baseline: plain object creation | 120,073.27 | 0.0084 | 0.0139 |
| creation: primitive atom | 92,668.49 | 0.0109 | 0.0165 |
| baseline: nested object creation | 118,785.34 | 0.0086 | 0.0140 |
| creation: object atom | 92,114.34 | 0.0111 | 0.0166 |
| baseline: plain object read/write | 5,037,112.67 | 0.0002 | 0.0003 |
| read/write performance: active | 559,241.53 | 0.0019 | 0.0025 |
| untracked read: active | 2,221,596.98 | 0.0005 | 0.0006 |
| baseline: plain object property read | 376,002.43 | 0.0027 | 0.0032 |
| atom.value read | 367,860.18 | 0.0027 | 0.0031 |
| atom.peek() read | 367,024.68 | 0.0028 | 0.0059 |

#### Computed Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw function creation | 99,716.84 | 0.0102 | 0.0161 |
| creation: flat computed | 52,393.69 | 0.0195 | 0.0311 |
| creation: chained computed (10 levels) | 909,471.02 | 0.0012 | 0.0018 |
| baseline: raw chained function evaluation | 74,091.35 | 0.0136 | 0.0191 |
| recomputation & cache | 15,233.95 | 0.0666 | 0.1360 |
| lazy evaluation overhead | 55,607.79 | 0.0188 | 0.0395 |
| baseline: plain function call | 296,552.87 | 0.0034 | 0.0048 |
| computed.value read (active) | 260,944.77 | 0.0039 | 0.0047 |
| computed.peek() read (active) | 296,313.29 | 0.0034 | 0.0043 |
| creation: async computed | 75,388.55 | 0.0138 | 0.0207 |
| read: resolved value & state | 77,205.49 | 0.0131 | 0.0187 |
| resolution: promise resolving lifecycle | 106,360.73 | 0.0098 | 0.0159 |

#### Effect Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------ | :----------- | :-------- | :------- |
| baseline: listener registration and removal | 141,312.59 | 0.0074 | 0.0148 |
| creation & disposal | 39,259.17 | 0.0264 | 0.0475 |
| baseline: raw callback propagation | 105,938.21 | 0.0095 | 0.0151 |
| propagation: atom → computed → effect | 204,179.44 | 0.0050 | 0.0076 |
| cleanup execution | 238,553.68 | 0.0042 | 0.0059 |
| baseline: Set add + delete | 123,788.25 | 0.0096 | 0.0224 |
| atom.subscribe + unsubscribe | 233,255.77 | 0.0045 | 0.0061 |
| computed.subscribe + unsubscribe | 233,659.24 | 0.0045 | 0.0061 |

#### Lenses (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw nested object read | 128,070.71 | 0.0081 | 0.0138 |
| read: lens | 104,095.41 | 0.0097 | 0.0152 |
| read: computed active | 128,781.25 | 0.0078 | 0.0113 |
| read: direct object access | 129,152.72 | 0.0078 | 0.0113 |
| baseline: raw nested object write | 381,002.80 | 0.0027 | 0.0033 |
| write: lens | 89,884.15 | 0.0116 | 0.0178 |
| write: manual spread | 231,630.96 | 0.0044 | 0.0076 |
| composition & scaling (100 active lenses) | 105,756.33 | 0.0096 | 0.0155 |
| pull: lens.value (early cutoff on sibling write) | 80,127.57 | 0.0128 | 0.0197 |
| pull: direct root.value.target (recomputes on sibling write) | 56,733.86 | 0.0180 | 0.0276 |

---

### 2. Scheduler and Context

Measurements for internal scheduling and execution context management.

#### aeNextTick / Microtasks

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------- | :----------- | :-------- | :------- |
| baseline: schedule 100 native microtasks (parallel) | 150,213.91 | 0.0069 | 0.0138 |
| schedule 100 microtasks (parallel) | 113,741.04 | 0.0090 | 0.0158 |

#### Untracked Context (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------- | :----------- | :-------- | :------- |
| tracked read inside computed | 422,321.32 | 0.0024 | 0.0026 |
| untracked(() => read) | 441,206.53 | 0.0023 | 0.0036 |
| peek() read — no context | 449,376.59 | 0.0022 | 0.0032 |

#### Batch Nesting (100 writes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------ | :----------- | :-------- | :------- |
| unbatched 100 writes | 333,636.70 | 0.0031 | 0.0038 |
| flat batch | 454,469.63 | 0.0022 | 0.0029 |
| nested batch (3 levels) | 447,269.01 | 0.0022 | 0.0034 |
| batch update 100 atoms: active (x100) | 49,517.43 | 0.0207 | 0.0344 |
| batched computed chain update (x100) | 16,237.89 | 0.0653 | 0.1858 |

---

### 3. Propagation and Topology

#### Stress Tests (1000 nodes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------- | :----------- | :-------- | :------- |
| 1 to 1 propagation (Depth 1000) | 14,623.13 | 0.0695 | 0.1123 |
| 1 to N propagation (Fan Out 1000) | 10,526.07 | 0.0957 | 0.1138 |
| N to 1 propagation (Fan In 1000) | 102,222.66 | 0.0098 | 0.0156 |

---

### 4. Type Guards (x800)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------- | :----------- | :-------- | :------- |
| baseline: basic property check | 15,558.64 | 0.0646 | 0.0860 |
| isAtom checks | 19,332.75 | 0.0519 | 0.0604 |
| isComputed checks | 19,445.14 | 0.0522 | 0.0974 |

---

### 5. Macro and Realistic Workflows

#### Complex Graph Patterns

| Pattern | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------------------- | :----------- | :-------- | :------- |
| pyramid pattern (50 levels) | 140,428.01 | 0.0073 | 0.0098 |
| mixed dependencies (100 atoms → 200 computeds) | 664,450.67 | 0.0015 | 0.0024 |
| circular avoidance (x100) | 31,177.06 | 0.0353 | 0.0731 |
| batch update: 10 random cells | 449,393.18 | 0.0024 | 0.0035 |
| bulk update: replace full grid | 67,600.35 | 0.0214 | 0.1107 |
| read performance: 2500 lenses | 3,841.74 | 0.2613 | 0.2891 |
| read depth 100 lens chain (x100) | 10,659.68 | 0.0940 | 0.1080 |
| update depth 100 lens chain | 300,511.31 | 0.0034 | 0.0045 |

#### Data Grid Operations (1000 Rows)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] Toggle Sort | 6,496.43 | 0.1552 | 0.2316 |
| [Atom] Toggle Sort | 6,402.82 | 0.1576 | 0.2205 |
| [Vanilla] Switch Filter | 422,894.98 | 0.0025 | 0.0030 |
| [Atom] Switch Filter | 220,418.43 | 0.0046 | 0.0056 |
| [Vanilla] sort + filter + paginate | 6,331.80 | 0.1588 | 0.1905 |
| [Atom] sort + filter + paginate | 6,002.11 | 0.1679 | 0.2047 |
| [Manual] update single cell (x100) | 21,076.44 | 0.0528 | 0.1701 |
| [Lens] update single cell (x100) | 14,685.84 | 0.0724 | 0.1907 |

#### Memory and Lifecycle

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------------------- | :----------- | :-------- | :------- |
| heavy component lifecycle (mount→update→unmount) | 105,542.74 | 0.0099 | 0.0179 |
| create and dispose 1000 units | 1,303.04 | 0.7674 | 1.4376 |
| circular reference cleanup (100 cycles) | 77,713.42 | 0.0133 | 0.0220 |
| 10K entity state tree management | 402,570.57 | 0.0027 | 0.0034 |

#### Efficiency: Batching vs Manual Propagation

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------ | :----------- | :-------- | :------- |
| [Batch] form reset (20 fields) | 240,923.58 | 0.0043 | 0.0064 |
| [Manual] form reset (20 fields) | 453,097.71 | 0.0049 | 0.0093 |

#### Realistic Scenarios (Workflow & Pipelines)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------------------ | :----------- | :-------- | :------- |
| [Vanilla] filter 1000 items on query change | 102,005.91 | 0.0121 | 0.0246 |
| [Atom] filter 1000 items (Fresh Computed each time) | 10,806.30 | 0.1000 | 0.1726 |
| [Atom] filter 1000 items (Cached/Subscription overhead) | 7,721.54 | 0.1304 | 0.1531 |
| [Vanilla] add items → apply coupon → total | 3,852,603.12 | 0.0003 | 0.0004 |
| [Atom] add items → apply coupon → total | 1,228,286.16 | 0.0009 | 0.0013 |
| [Vanilla] update source → recalc all KPIs | 8,043,788.88 | 0.0001 | 0.0002 |
| [Atom] update source → reactive KPI pipeline | 1,602,217.71 | 0.0007 | 0.0010 |

---

### 6. Cold / Warm State Operations (x100)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] object allocation (baseline) | 94,681.49 | 0.0120 | 0.0271 |
| [Atom] creation + first .value read | 71,557.26 | 0.0155 | 0.0565 |
| [Vanilla] function call (computed baseline) | 94,816.36 | 0.0111 | 0.0276 |
| [Atom] lazy computed creation + first eval | 28,586.42 | 0.0538 | 0.3377 |
| [Atom] eager computed creation + first eval | 30,719.76 | 0.0390 | 0.1698 |
| [Atom] effect creation + first run + dispose | 25,979.05 | 0.0552 | 0.2952 |
| [Vanilla] variable write + read | 106,735.58 | 0.0095 | 0.0159 |
| [Atom] atom write + computed propagation | 39,872.01 | 0.0256 | 0.0433 |
| [Atom] atom read only — warm cache | 104,799.54 | 0.0096 | 0.0160 |
| [Atom] computed read only — warm cache hit | 103,210.65 | 0.0097 | 0.0161 |
| [Warm] reuse computed — cache hit (source unchanged) | 102,492.41 | 0.0099 | 0.0163 |
| [Warm] reuse computed — cache miss (source changed) | 54,251.79 | 0.0189 | 0.0323 |
| [Warm] effect repeated trigger | 261,532.63 | 0.0039 | 0.0062 |
