# Benchmark Documentation

This document outlines the benchmarking suite for `@but212/atom-effect`. The suite is used to quantify performance characteristics and monitor the system for potential regressions.

## Performance Metrics Summary

| Category | Metric | Result | Context |
| :----------- | :----------------- | :------------- | :----------------------------------------- |
| **Atom** | Read (untracked) | 2.57M ops/sec | Performance of non-reactive reads (x100) |
| **Computed** | Recompute (cached) | 16.6K ops/sec | Cached re-evaluation performance (x100) |
| **Effect** | Propagation | 383.3K ops/sec | Full atom → computed → effect cycle (x100) |
| **Workflow** | Todo App | 201.4K ops/sec | Comprehensive workflow performance |
| **Latency** | 100 Atom updates | 0.0129 ms | Mean execution time for batched updates |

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
| baseline: plain object creation | 250,626.73 | 0.0041 | 0.0053 |
| creation: primitive atom | 236,408.85 | 0.0043 | 0.0049 |
| baseline: nested object creation | 249,630.02 | 0.0040 | 0.0043 |
| creation: object atom | 236,205.20 | 0.0044 | 0.0051 |
| baseline: plain object read/write | 6,483,568.68 | 0.0002 | 0.0002 |
| read/write performance: active | 311,397.49 | 0.0034 | 0.0050 |
| untracked read: active | 2,570,799.17 | 0.0004 | 0.0004 |
| baseline: plain object property read | 2,335,119.93 | 0.0004 | 0.0004 |
| atom.value read | 2,129,239.86 | 0.0005 | 0.0005 |
| atom.peek() read | 2,299,250.20 | 0.0005 | 0.0006 |

#### Computed Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw function creation | 255,973.13 | 0.0040 | 0.0048 |
| creation: flat computed | 119,500.32 | 0.0087 | 0.0150 |
| creation: chained computed (10 levels) | 1,098,428.09 | 0.0010 | 0.0015 |
| baseline: raw chained function evaluation | 145,621.04 | 0.0069 | 0.0091 |
| recomputation & cache | 16,623.83 | 0.0606 | 0.0755 |
| lazy evaluation overhead | 55,607.79 | 0.0188 | 0.0395 |
| baseline: plain function call | 2,410,132.09 | 0.0004 | 0.0005 |
| computed.value read (active) | 1,598,635.97 | 0.0007 | 0.0009 |
| computed.peek() read (active) | 2,366,276.51 | 0.0004 | 0.0006 |
| creation: async computed | 192,385.06 | 0.0054 | 0.0079 |
| read: resolved value & state | 141,653.44 | 0.0071 | 0.0082 |
| resolution: promise resolving lifecycle | 112,569.91 | 0.0090 | 0.0147 |

#### Effect Operations (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------ | :----------- | :-------- | :------- |
| baseline: listener registration and removal | 237,283.88 | 0.0044 | 0.0074 |
| creation & disposal | 62,710.07 | 0.0177 | 0.0254 |
| baseline: raw callback propagation | 160,346.73 | 0.0063 | 0.0098 |
| propagation: atom → computed → effect | 383,343.96 | 0.0027 | 0.0031 |
| cleanup execution | 331,143.93 | 0.0032 | 0.0036 |
| baseline: Set add + delete | 243,355.29 | 0.0051 | 0.0131 |
| atom.subscribe + unsubscribe | 629,712.47 | 0.0017 | 0.0027 |
| computed.subscribe + unsubscribe | 614,008.46 | 0.0017 | 0.0026 |

#### Lenses (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :---------------------------------------- | :----------- | :-------- | :------- |
| baseline: raw nested object read | 271,262.77 | 0.0038 | 0.0049 |
| read: lens | 205,695.19 | 0.0049 | 0.0054 |
| read: computed active | 272,444.11 | 0.0038 | 0.0044 |
| read: direct object access | 276,054.01 | 0.0037 | 0.0042 |
| baseline: raw nested object write | 2,408,920.76 | 0.0004 | 0.0004 |
| write: lens | 105,149.95 | 0.0100 | 0.0162 |
| write: manual spread | 365,458.08 | 0.0029 | 0.0039 |
| composition & scaling (100 active lenses) | 1,822,156.56 | 0.0006 | 0.0009 |

---

### 2. Scheduler and Context

Measurements for internal scheduling and execution context management.

#### aeNextTick / Microtasks

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------------------------- | :----------- | :-------- | :------- |
| baseline: schedule 1 native microtask | 4,999,643.45 | 0.0002 | 0.0004 |
| schedule 1 microtask | 2,266,382.17 | 0.0005 | 0.0008 |
| baseline: schedule 100 native microtasks (parallel) | 287,292.81 | 0.0037 | 0.0080 |
| schedule 100 microtasks (parallel) | 272,122.45 | 0.0038 | 0.0048 |

#### Untracked Context (x100)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------- | :----------- | :-------- | :------- |
| tracked read inside computed | 2,272,251.35 | 0.0004 | 0.0006 |
| untracked(() => read) | 4,752,739.55 | 0.0002 | 0.0003 |
| peek() read — no context | 10,515,017.11 | 0.0001 | 0.0001 |

#### Batch Nesting (100 writes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------ | :----------- | :-------- | :------- |
| unbatched 100 writes | 322,692.23 | 0.0033 | 0.0049 |
| flat batch | 454,469.63 | 0.0022 | 0.0029 |
| nested batch (3 levels) | 447,269.01 | 0.0022 | 0.0034 |
| batch update 100 atoms: active (x100) | 78,762.24 | 0.0129 | 0.0200 |
| batched computed chain update (x100) | 39,579.14 | 0.0256 | 0.0418 |

---

### 3. Propagation and Topology

#### Stress Tests (1000 nodes)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :-------------------------------- | :----------- | :-------- | :------- |
| 1 to 1 propagation (Depth 1000) | 13,424.19 | 0.0754 | 0.1217 |
| 1 to N propagation (Fan Out 1000) | 12,866.26 | 0.0784 | 0.1150 |
| N to 1 propagation (Fan In 1000) | 90,255.32 | 0.0111 | 0.0166 |

---

### 4. Type Guards (x800)

| Test Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------- | :----------- | :-------- | :------- |
| baseline: basic property check | 32,194.09 | 0.0316 | 0.0550 |
| isAtom checks | 31,730.48 | 0.0317 | 0.0381 |
| isComputed checks | 31,808.55 | 0.0316 | 0.0381 |

---

### 5. Macro and Realistic Workflows

#### Complex Graph Patterns

| Pattern | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------------------- | :----------- | :-------- | :------- |
| deep chain (100 levels) | 121,035.17 | 0.0084 | 0.0138 |
| diamond pattern (1 → 10 → 10 → 1) | 694,319.67 | 0.0015 | 0.0025 |
| pyramid pattern (50 levels) | 184,852.29 | 0.0055 | 0.0078 |
| mixed dependencies (100 atoms → 200 computeds) | 967,839.01 | 0.0010 | 0.0011 |
| circular avoidance (x100) | 28,612.63 | 0.0353 | 0.0461 |
| conditional dependencies (x100) | 36,541.24 | 0.0290 | 0.0493 |
| array-based selection (x100) | 38,363.57 | 0.0264 | 0.0385 |
| batch update: 10 random cells | 767,570.69 | 0.0014 | 0.0023 |
| bulk update: replace full grid | 80,351.92 | 0.0192 | 0.1082 |
| read performance: 2500 lenses | 6,006.56 | 0.1668 | 0.1851 |
| read depth 100 lens chain (x100) | 10,584.67 | 0.0946 | 0.1094 |
| update depth 100 lens chain | 347,137.47 | 0.0030 | 0.0034 |

#### Data Grid Operations (1000 Rows)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] Toggle Sort | 5,593.68 | 0.1793 | 0.2100 |
| [Atom] Toggle Sort | 5,132.84 | 0.2015 | 0.3038 |
| [Vanilla] Switch Filter | 631,729.18 | 0.0016 | 0.0018 |
| [Atom] Switch Filter | 206,355.80 | 0.0049 | 0.0075 |
| [Vanilla] sort + filter + paginate | 5,388.75 | 0.1860 | 0.2113 |
| [Atom] sort + filter + paginate | 5,365.52 | 0.1870 | 0.2160 |
| [Manual] update single cell (x100) | 31,370.96 | 0.0365 | 0.1528 |
| [Lens] update single cell (x100) | 27,997.38 | 0.0404 | 0.1567 |
| select/deselect rows (Set-based) | 27,716.86 | 0.0382 | 0.1301 |

#### Memory and Lifecycle

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :----------------------------------------------- | :----------- | :-------- | :------- |
| heavy component lifecycle (mount→update→unmount) | 110,412.64 | 0.0159 | 0.0308 |
| subscription churn (1K cycles) | 80,181.81 | 0.0131 | 0.0676 |
| create and dispose 1000 units | 1,303.04 | 0.7674 | 1.4376 |
| circular reference cleanup (100 cycles) | 115,070.64 | 0.0095 | 0.0192 |
| 10K entity state tree management | 632,179.45 | 0.0023 | 0.0034 |
| heap monitoring (1000 large atoms) | 6,089.84 | 0.1671 | 0.2670 |

#### Efficiency: Batching vs Manual Propagation

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------ | :----------- | :-------- | :------- |
| [Batch] form reset (20 fields) | 379,302.85 | 0.0072 | 0.0204 |
| [Manual] form reset (20 fields) | 415,824.31 | 0.0057 | 0.0154 |
| [Batch] state sync (100 atoms) | 27,108.16 | 0.0370 | 0.0434 |
| [Manual] state sync (100 atoms) | 230,838.63 | 0.0044 | 0.0051 |

#### Realistic Scenarios (Workflow & Pipelines)

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :------------------------------------------------------ | :----------- | :-------- | :------- |
| [Vanilla] filter 1000 items on query change | 143,315.84 | 0.0118 | 0.0253 |
| [Atom] filter 1000 items (Fresh Computed each time) | 16,579.68 | 0.0665 | 0.1022 |
| [Atom] filter 1000 items (Cached/Subscription overhead) | 12,749.43 | 0.0802 | 0.1402 |
| [Vanilla] add items → apply coupon → total | 4,451,006.91 | 0.0002 | 0.0003 |
| [Atom] add items → apply coupon → total | 1,526,271.32 | 0.0007 | 0.0008 |
| [Vanilla] update source → recalc all KPIs | 10,752,199.02 | 0.0001 | 0.0001 |
| [Atom] update source → reactive KPI pipeline | 1,977,774.82 | 0.0005 | 0.0008 |

---

### 6. Cold / Warm State Operations

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| :--------------------------------------------------- | :----------- | :-------- | :------- |
| [Vanilla] object allocation (baseline) | 225,024.03 | 0.0048 | 0.0108 |
| [Atom] creation + first .value read | 228,427.27 | 0.0049 | 0.0239 |
| [Vanilla] function call (computed baseline) | 251,426.10 | 0.0041 | 0.0063 |
| [Atom] lazy computed creation + first eval | 73,543.56 | 0.0234 | 0.2411 |
| [Atom] eager computed creation + first eval | 68,411.33 | 0.0165 | 0.0777 |
| [Atom] effect creation + first run + dispose | 38,857.68 | 0.0380 | 0.2954 |
| [Vanilla] variable write + read | 252,438.01 | 0.0040 | 0.0056 |
| [Atom] atom write + computed propagation | 53,003.73 | 0.0191 | 0.0296 |
| [Atom] atom read only — warm cache | 244,356.64 | 0.0041 | 0.0054 |
| [Atom] computed read only — warm cache hit | 252,734.72 | 0.0040 | 0.0044 |
| [Cold] new computed each iteration | 60,402.16 | 0.0175 | 0.0303 |
| [Warm] reuse computed — cache hit (source unchanged) | 251,921.03 | 0.0040 | 0.0053 |
| [Warm] reuse computed — cache miss (source changed) | 64,579.39 | 0.0157 | 0.0245 |
| [Cold] effect create + first run + dispose | 47,383.09 | 0.0243 | 0.0409 |
| [Warm] effect repeated trigger (x100) | 355,969.29 | 0.0029 | 0.0051 |
