# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-jquery` to measure DOM binding performance and detect regressions.

## Performance Summary

| Category | Key Metric | Value | Technical Context |
| -------------------- | -------------------------- | ------------- | ------------------------------------ |
| **Text Binding** | Update (100el × 50) | 1.5K ops/sec | Direct text node synchronization |
| **Class Binding** | Toggle (100el × 100) | 1.6K ops/sec | Class list manipulation |
| **List Render** | Reconciliation (100 items) | 2.8K ops/sec | Keyed 3-pass reconciliation |
| **Input (DOM→Atom)** | 100 events | 4.4K ops/sec | Direct event-to-atom synchronization |
| **Todo App** | Full workflow | 22.4K ops/sec | Batch-optimized workflow execution |

---

## Running Benchmarks

These commands can be executed either from the monorepo root (using workspace filters) or directly within the `packages/jquery` directory:

### From the Monorepo Root

```bash
# Run all jQuery benchmarks
pnpm --filter @but212/atom-effect-jquery bench

# Run only micro-benchmarks
pnpm --filter @but212/atom-effect-jquery bench:micro

# Run only macro-benchmarks
pnpm --filter @but212/atom-effect-jquery bench:macro
```

### From the `packages/jquery` Directory

```bash
# Run all jQuery benchmarks
pnpm bench

# Run only micro-benchmarks
pnpm bench:micro

# Run only macro-benchmarks
pnpm bench:macro
```

## Benchmark Categories

### Micro-Benchmarks

Located in `__benchmarks__/micro/`, these test individual binding operations in isolation:

- **Binding**: `atomText`, `atomHtml`, `atomClass`, `atomCss`, `atomShow`, `atomBind`.
- **List**: `atomList` initial render, append, removal, and bind callbacks.
- **Input**: `atomVal` and `atomChecked`.

### Macro-Benchmarks

Located in `__benchmarks__/macro/`, these test combined DOM scenarios:

- **Todo App**: Add, toggle, filter, and delete operations with full DOM rendering.
- **Dashboard**: Multi-widget updates, mount/unmount cycles, and computed-to-DOM chains.

## Interpreting Results

### Reading the Numbers

- **ops/sec (Hz)**: Operations per second.
- **Mean (ms)**: Average time per operation.
- **p99 (ms)**: 99th percentile latency (execution time for 99% of operations).

### Performance Metrics

| Metric                | Performance Target | Technical Significance                        |
| --------------------- | ------------------ | --------------------------------------------- |
| **Text propagation**  | >100 ops/sec       | Frequency exceeding 60fps refresh rate        |
| **List render (100)** | >150 ops/sec       | Update frequency for common list sizes        |
| **DOM→Atom events**   | >500 ops/sec       | Synchronous input processing frequency        |
| **Full workflow**     | >1K ops/sec        | Execution frequency for complex state changes |

### Performance Indicators

- **Binding creation <30 ops/sec**: Indicates high DOM manipulation overhead during binding initialization.
- **List render (100) <20 ops/sec**: Indicates potential reconciliation bottlenecks.
- **DOM→Atom <100 ops/sec**: Indicates event processing latency.
- **Mount/unmount <10 ops/sec**: Indicates potential resource management or cleanup overhead.

## Latest Results

**Version**: v0.35.0
**Last Updated**: 2026-06-20
**Environment**:

- **Node.js**: v22.x
- **Browser**: Chromium (via Vitest browser mode)
- **OS**: ubuntu-latest (GitHub Actions)

---

### Benchmark Highlights

| Benchmark | Result | Technical Context |
| ----------------------------------- | ------------- | -------------------------------------------------- |
| atomText update (100el × 50) | 1.5K ops/sec | Frequency for 5,000 total text node updates |
| atomClass toggle (100el × 100) | 1.6K ops/sec | Frequency for 10,000 total class list toggles |
| atomList reconciliation (100 items) | 2.8K ops/sec | Frequency for 100-item reconciliation cycles |
| atomVal DOM→Atom (100 events) | 4.4K ops/sec | Frequency for 100 sequential input events |
| Todo full workflow | 22.4K ops/sec | Frequency for combined CRUD operations |

## Contributing Benchmarks

When adding new benchmarks:

1. **Micro**: Test a single DOM binding operation in isolation.
2. **Macro**: Test a combined DOM workflow with rendering.

Refer to [CONTRIBUTING.md](../../../CONTRIBUTING.md) for further details.

## Detailed Results

**Last Updated**: 2026-06-20
**Version**: v0.35.0

- **Node.js**: v22.x
- **Browser**: Chromium (via Vitest browser mode)
- **OS**: ubuntu-latest (GitHub Actions)

> [!NOTE]
> These benchmarks are executed in a Chromium browser environment. Results include DOM rendering costs such as layout, paint, and event processing.

---

### 1. Micro-Benchmarks

#### Bindings: One-way Propagation

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------------- | ------------ | --------- | -------- |
| Native: create 100 text nodes | 7,848.54 | 0.1430 | 0.4000 |
| jQuery: create 100 text elements | 2,116.10 | 0.5213 | 2.8560 |
| atom-effect: create 100 text bindings (atomText) | 1,530.45 | 0.7233 | 3.4000 |
| atom-effect: create 100 HTML bindings (atomHtml) | 888.91 | 1.2116 | 4.4250 |
| Native: update text (100 elements x 50 updates) | 189.58 | 5.6720 | 16.9070 |
| jQuery: update text (100 elements x 50 updates) | 85.68 | 12.3660 | 26.6020 |
| atom-effect: update text (100 elements x 50 updates) | 1,503.42 | 0.7296 | 3.4500 |
| atom-effect: update html (100 elements x 20 updates) | 906.98 | 1.1579 | 3.3000 |
| atom-effect: toggle class (100 elements x 100 toggles) | 1,584.88 | 0.6821 | 2.0750 |
| atom-effect: update CSS (100 elements x 50 updates) | 1,327.39 | 0.8212 | 4.3000 |
| atom-effect: toggle visibility (100 elements x 50 toggles) | 915.25 | 1.1419 | 3.5750 |

#### Bindings: Two-way (Input/Checked)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ----------------------------------------------------------- | ------------ | --------- | -------- |
| atom → DOM: input val (100 inputs x 100 updates) | 181.06 | 5.5230 | 11.3000 |
| checkbox toggle (100 elements x 100 toggles) | 734.89 | 1.4566 | 8.2280 |
| textarea val (100 textareas x 100 updates) | 198.49 | 5.0380 | 9.8000 |
| select single option (100 selects x 100 updates) | 221.20 | 4.6509 | 11.2000 |
| select multiple options (100 selects x 50 updates) | 187.86 | 5.9175 | 19.2270 |
| radio check toggle (100 radio groups x 100 updates) | 144.92 | 7.1000 | 13.2000 |
| sequential chain calls (text+class+css+show) x 100 elements | 490.73 | 2.1311 | 6.5310 |
| unified atomBind (text+class+css+show) x 100 elements | 543.97 | 1.9324 | 7.1000 |

#### List Rendering: atomList

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------ | ------------ | --------- | -------- |
| jQuery: manual render 1000 items | 1,854.80 | 0.5896 | 1.6080 |
| atom-effect: atomList render 1000 items | 259.87 | 4.0947 | 11.4680 |
| atom-effect: atomList render 1000 items (with bind callback) | 78.84 | 13.0625 | 24.6140 |
| Reconciliation: append 10 items to 100 | 2,615.22 | 0.3824 | 0.8000 |
| Reconciliation: prepend 10 items to 100 | 2,653.00 | 0.3769 | 0.8000 |
| Reconciliation: remove 50 items | 2,805.19 | 0.4024 | 1.1150 |

#### Mounting: Component Lifecycle

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------- | ------------ | --------- | -------- |
| atomMount initial setup (100 elements) | 1,253.80 | 0.8632 | 2.7100 |
| atomMount replacement (1 element x 100 re-mounts) | 2,455.35 | 0.4422 | 0.9000 |
| atomUnmount (100 elements) | 1,172.19 | 0.9171 | 3.2900 |

#### Sanitize: Safe Content & Vulnerability checks

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------- | --------- | -------- |
| sanitize medium safe HTML | 13,236,766.87 | 0.0001 | 0.0000 |
| scrub blacklisted tags (script, iframe) | 58,627.03 | 0.0152 | 0.1000 |
| scrub inline event attributes (onerror, onload, onclick) | 63,278.90 | 0.0141 | 0.1000 |
| scrub recursively nested srcdoc payloads | 50,936.51 | 0.0172 | 0.1000 |
| check safe vs unsafe URLs (100 runs) | 61,034.85 | 0.0144 | 0.1000 |
| check safe vs unsafe CSS values (100 runs) | 51,942.78 | 0.0166 | 0.1000 |
| mitigate complex DOM Clobbering payload | 61,655.13 | 0.0143 | 0.1000 |

#### Input Bindings: Event Propagation

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------ | ------------ | --------- | -------- |
| Standard input event propagation (100 events) | 4,442.26 | 0.2597 | 0.4000 |
| IME Composition input overhead (50 composition cycles) | 3,127.21 | 0.3895 | 0.6330 |
| Checkbox change event propagation (100 changes) | 7,186.17 | 0.1943 | 0.3000 |

#### Effect Factory: Binding Initialization

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------------------- | ------------ | --------- | -------- |
| Map reactive binding setup (atomClass with 5 keys x 20 elements) | 5,318.16 | 0.2553 | 1.0000 |
| Asynchronous path updates (10 elements x 50 updates) | 155.45 | 6.4359 | 6.7450 |

#### Patch: jQuery method overrides overhead

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------- | ------------ | --------- | -------- |
| text() - Patch disabled (Native jQuery, 1000 calls) | 1,730.78 | 0.6373 | 0.8000 |
| text() - Patch enabled (Reactive jQuery, 1000 calls) | 1,076.24 | 1.2990 | 2.3100 |
| html() - Patch disabled (Native jQuery, 1000 calls) | 585.98 | 1.7817 | 6.1170 |
| html() - Patch enabled (Reactive jQuery, 1000 calls) | 598.94 | 1.7372 | 6.1250 |

#### List Diffing: Reconciliation computation overhead (1000 items)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------- | ------------ | --------- | -------- |
| No-op (Same reference, no diffing) | 189.87 | 6.1990 | 17.4020 |
| Append 100 items (Tail insertion) | 185.58 | 6.5270 | 22.3140 |
| Prepend 100 items (Head insertion) | 188.42 | 6.2745 | 20.7100 |
| Reverse list (1000 items diff & swap) | 183.76 | 6.5675 | 19.9050 |
| Filter/Remove 500 items | 189.57 | 6.3115 | 23.8030 |

#### Registry: Deep Tree Cleanup

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------ | --------- | -------- |
| cleanup() - non-reactive 1000 elements tree scan | 1,106.77 | 0.9791 | 3.3790 |
| cleanup() - reactive 1000 elements tree (mixed bindings) | 242.48 | 4.3860 | 11.6440 |

---

### 2. Macro-Benchmarks

#### Todo App Scenarios

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------------------------------ | ------------ | --------- | -------- |
| Full Workflow (small): Add(20) → Toggle(10) → Filter(active) → Delete(5) → All | 22,411.74 | 0.0355 | 0.1000 |
| Full Workflow (large): Add(100) → Toggle(50) → Filter(active) → Delete(25) → All | 28,354.55 | 0.0290 | 0.1000 |
| Filter Toggling (500 items -> toggle active/completed/all 10 times) | 475.97 | 2.2674 | 8.8780 |

#### Dashboard & Reactive Topology

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| --------------------------------------------------------------- | ------------ | --------- | -------- |
| 100 widgets batch update (50 rounds) | 65.27 | 15.6917 | 29.7600 |
| Mount/Unmount 100 components (10 cycles) | 39.06 | 26.6158 | 50.2000 |
| Deep Propagation: 10-level Chain → 100 DOM Widgets (50 updates) | 1,289.41 | 0.8529 | 2.1680 |
| Fan-out: 1 Atom → 100 Computed → 100 DOM Bindings | 1,174.85 | 0.9026 | 3.5460 |
