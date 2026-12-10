# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-jquery` to measure DOM binding performance and detect regressions.

## Performance Summary

| Category | Key Metric | Value | Technical Context |
| -------------------- | -------------------------- | ------------- | ------------------------------------ |
| **Text Binding** | Update (100el × 50) | 1.7K ops/sec | Direct text node synchronization |
| **Class Binding** | Toggle (100el × 100) | 1.8K ops/sec | Class list manipulation |
| **List Render** | Reconciliation (100 items) | 2.0K ops/sec | Keyed 3-pass reconciliation |
| **Input (DOM→Atom)** | 100 events | 4.2K ops/sec | Direct event-to-atom synchronization |
| **Todo App** | Full workflow | 35.5K ops/sec | Batch-optimized workflow execution |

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

- **Binding**: `atomText`, `atomHtml`, `atomClass`, `atomCss`, `atomAttr`, `atomProp`, `atomShow/Hide`, `atomBind`.
- **List**: `atomList` initial render, append, removal, shuffle, and bind callbacks.
- **Input**: `atomVal`, `atomChecked`, and debounced updates.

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

**Version**: v0.34.0
**Last Updated**: 2026-06-20
**Environment**:

- **Node.js**: v22.x
- **Browser**: Chromium (via Vitest browser mode)
- **OS**: ubuntu-latest (GitHub Actions)

---

### Benchmark Highlights

| Benchmark | Result | Technical Context |
| ----------------------------------- | ------------- | -------------------------------------------------- |
| atomText update (100el × 50) | 1.7K ops/sec | Frequency for 5,000 total text node updates |
| atomClass toggle (100el × 100) | 1.8K ops/sec | Frequency for 10,000 total class list toggles |
| atomList reconciliation (100 items) | 2.0K ops/sec | Frequency for 100-item reconciliation cycles |
| atomVal DOM→Atom (100 events) | 4.2K ops/sec | Frequency for 100 sequential input events |
| Todo full workflow | 35.5K ops/sec | Frequency for combined CRUD operations |

## Contributing Benchmarks

When adding new benchmarks:

1. **Micro**: Test a single DOM binding operation in isolation.
2. **Macro**: Test a combined DOM workflow with rendering.

Refer to [CONTRIBUTING.md](../../../CONTRIBUTING.md) for further details.

## Detailed Results

**Last Updated**: 2026-06-20
**Version**: v0.34.0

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
| Native: create 100 text nodes | 8,321.64 | 0.1264 | 0.3000 |
| jQuery: create 100 text elements | 2,337.36 | 0.4682 | 2.4550 |
| atom-effect: create 100 text bindings (atomText) | 1,733.20 | 0.6194 | 2.5000 |
| atom-effect: create 100 HTML bindings (atomHtml) | 1,076.49 | 0.9924 | 3.6000 |
| Native: update text (100 elements x 50 updates) | 215.73 | 4.8578 | 11.9650 |
| jQuery: update text (100 elements x 50 updates) | 94.68 | 11.0620 | 20.1120 |
| atom-effect: update text (100 elements x 50 updates) | 1,675.77 | 0.6695 | 2.8260 |
| atom-effect: update html (100 elements x 20 updates) | 1,060.28 | 1.0111 | 4.1360 |
| atom-effect: toggle class (100 elements x 100 toggles) | 1,760.91 | 0.6248 | 3.3800 |
| atom-effect: update CSS (100 elements x 50 updates) | 1,449.08 | 0.7527 | 3.2480 |
| atom-effect: toggle visibility (100 elements x 50 toggles) | 1,004.88 | 1.0518 | 3.9000 |

#### Bindings: Two-way (Input/Checked)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ----------------------------------------------------------- | ------------ | --------- | -------- |
| atom → DOM: input val (100 inputs x 100 updates) | 181.06 | 5.5230 | 11.3000 |
| checkbox toggle (100 elements x 100 toggles) | 778.40 | 1.4976 | 7.7660 |
| textarea val (100 textareas x 100 updates) | 198.49 | 5.0380 | 9.8000 |
| select single option (100 selects x 100 updates) | 248.72 | 4.1463 | 10.2000 |
| select multiple options (100 selects x 50 updates) | 201.56 | 5.1655 | 11.9030 |
| radio check toggle (100 radio groups x 100 updates) | 170.05 | 6.6530 | 27.3110 |
| sequential chain calls (text+class+css+show) x 100 elements | 546.35 | 1.9217 | 5.2600 |
| unified atomBind (text+class+css+show) x 100 elements | 603.18 | 1.7505 | 6.4290 |

#### List Rendering: atomList

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------ | ------------ | --------- | -------- |
| jQuery: manual render 1000 items | 2,117.73 | 0.5134 | 1.9480 |
| atom-effect: atomList render 1000 items | 307.60 | 3.5215 | 13.0340 |
| atom-effect: atomList render 1000 items (with bind callback) | 98.46 | 10.5360 | 20.6020 |
| Reconciliation: append 10 items to 100 | 2,615.22 | 0.3824 | 0.8000 |
| Reconciliation: prepend 10 items to 100 | 2,653.00 | 0.3769 | 0.8000 |
| Reconciliation: full shuffle 100 items | 2,014.93 | 0.5392 | 1.2000 |
| Reconciliation: remove 50 items | 3,127.58 | 0.3640 | 0.7000 |

#### Mounting: Component Lifecycle

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------- | ------------ | --------- | -------- |
| atomMount initial setup (100 elements) | 1,398.11 | 0.8033 | 5.5560 |
| atomMount replacement (1 element x 100 re-mounts) | 2,766.53 | 0.3964 | 0.7000 |
| atomUnmount (100 elements) | 1,367.55 | 0.8202 | 4.3720 |

#### Sanitize: Safe Content & Vulnerability checks

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------- | --------- | -------- |
| sanitize medium safe HTML | 13,236,766.87 | 0.0001 | 0.0000 |
| scrub blacklisted tags (script, iframe) | 78,371.15 | 0.0115 | 0.1000 |
| scrub inline event attributes (onerror, onload, onclick) | 50,873.55 | 0.0176 | 0.1000 |
| scrub recursively nested srcdoc payloads | 61,886.39 | 0.0144 | 0.1000 |
| check safe vs unsafe URLs (100 runs) | 62,815.27 | 0.0140 | 0.1000 |
| check safe vs unsafe CSS values (100 runs) | 61,754.84 | 0.0142 | 0.1000 |
| mitigate complex DOM Clobbering payload | 68,432.19 | 0.0131 | 0.1000 |

#### Input Bindings: Event Propagation

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------ | ------------ | --------- | -------- |
| Standard input event propagation (100 events) | 4,191.19 | 0.2869 | 0.4000 |
| IME Composition input overhead (50 composition cycles) | 3,444.80 | 0.3718 | 0.5000 |
| Checkbox change event propagation (100 changes) | 7,237.65 | 0.1720 | 0.3000 |

#### Effect Factory: Binding Initialization

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------------------- | ------------ | --------- | -------- |
| Map reactive binding setup (atomClass with 5 keys x 20 elements) | 6,106.50 | 0.2005 | 0.3000 |
| Asynchronous path updates (10 elements x 50 updates) | 155.45 | 6.4359 | 6.7450 |

#### Patch: jQuery method overrides overhead

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------- | ------------ | --------- | -------- |
| text() - Patch disabled (Native jQuery, 1000 calls) | 1,616.60 | 0.6637 | 1.1940 |
| text() - Patch enabled (Reactive jQuery, 1000 calls) | 1,105.23 | 0.9528 | 2.2550 |
| html() - Patch disabled (Native jQuery, 1000 calls) | 637.60 | 1.6276 | 3.5740 |
| html() - Patch enabled (Reactive jQuery, 1000 calls) | 644.85 | 1.6435 | 6.0000 |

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
| cleanup() - non-reactive 1000 elements tree scan | 1,120.60 | 0.9889 | 6.0670 |
| cleanup() - reactive 1000 elements tree (mixed bindings) | 283.31 | 3.7558 | 11.0740 |

---

### 2. Macro-Benchmarks

#### Todo App Scenarios

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------------------------------ | ------------ | --------- | -------- |
| Full Workflow (small): Add(20) → Toggle(10) → Filter(active) → Delete(5) → All | 35,485.60 | 0.0237 | 0.1000 |
| Full Workflow (large): Add(100) → Toggle(50) → Filter(active) → Delete(25) → All | 28,354.55 | 0.0290 | 0.1000 |
| Filter Toggling (500 items -> toggle active/completed/all 10 times) | 761.60 | 1.4595 | 7.8730 |

#### Dashboard & Reactive Topology

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| --------------------------------------------------------------- | ------------ | --------- | -------- |
| 100 widgets batch update (50 rounds) | 94.86 | 10.9290 | 20.8780 |
| Mount/Unmount 100 components (10 cycles) | 61.75 | 16.9416 | 32.8440 |
| Deep Propagation: 10-level Chain → 100 DOM Widgets (50 updates) | 2,058.95 | 0.5511 | 1.8790 |
| Fan-out: 1 Atom → 100 Computed → 100 DOM Bindings | 1,913.23 | 0.5764 | 3.9000 |
