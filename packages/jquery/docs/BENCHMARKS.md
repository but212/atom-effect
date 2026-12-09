# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-jquery` to measure DOM binding performance and detect regressions.

## Performance Summary

| Category | Key Metric | Value | Technical Context |
| -------------------- | -------------------------- | ------------- | ------------------------------------ |
| **Text Binding** | Update (100el × 50) | 1.6K ops/sec | Direct text node synchronization |
| **Class Binding** | Toggle (100el × 100) | 1.5K ops/sec | Class list manipulation |
| **List Render** | Reconciliation (100 items) | 2.0K ops/sec | Keyed 3-pass reconciliation |
| **Input (DOM→Atom)** | 100 events | 3.0K ops/sec | Direct event-to-atom synchronization |
| **Todo App** | Full workflow | 25.9K ops/sec | Batch-optimized workflow execution |
| **Dashboard** | Fan-in chain | 465.3 ops/sec | Multi-level propagation chain |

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
| atomText update (100el × 50) | 1.6K ops/sec | Frequency for 5,000 total text node updates |
| atomClass toggle (100el × 100) | 1.5K ops/sec | Frequency for 10,000 total class list toggles |
| atomList reconciliation (100 items) | 2.0K ops/sec | Frequency for 100-item reconciliation cycles |
| atomVal DOM→Atom (100 events) | 3.0K ops/sec | Frequency for 100 sequential input events |
| Todo full workflow | 25.9K ops/sec | Frequency for combined CRUD operations |
| Dashboard fan-in | 465.3 ops/sec | Frequency for multi-level fan-in propagation |

## Contributing Benchmarks

When adding new benchmarks:

1. **Micro**: Test a single DOM binding operation in isolation.
2. **Macro**: Test a combined DOM workflow with rendering.

Refer to [CONTRIBUTING.md](../../../CONTRIBUTING.md#benchmarks) for further details.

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
| Native: create 100 text nodes | 8,160.25 | 0.1324 | 0.3000 |
| jQuery: create 100 text elements | 2,290.87 | 0.4825 | 2.2480 |
| atom-effect: create 100 text bindings (atomText) | 1,718.35 | 0.6245 | 2.6990 |
| atom-effect: create 100 HTML bindings (atomHtml) | 1,040.93 | 1.0274 | 3.8000 |
| Native: update text (100 elements x 50 updates) | 213.26 | 4.8863 | 12.2920 |
| jQuery: update text (100 elements x 50 updates) | 89.19 | 11.8410 | 24.0070 |
| atom-effect: update text (100 elements x 50 updates) | 1,560.57 | 0.7253 | 4.6440 |
| atom-effect: update html (100 elements x 20 updates) | 949.28 | 1.1414 | 4.8480 |
| atom-effect: toggle class (100 elements x 100 toggles) | 1,506.05 | 0.7292 | 3.7060 |
| atom-effect: update CSS (100 elements x 50 updates) | 1,226.74 | 0.8874 | 4.7220 |
| atom-effect: toggle visibility (100 elements x 50 toggles) | 834.57 | 1.2647 | 3.7000 |

#### Bindings: Two-way (Input/Checked)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ----------------------------------------------------------- | ------------ | --------- | -------- |
| atom → DOM: input val (100 inputs x 100 updates) | 181.06 | 5.5230 | 11.3000 |
| checkbox toggle (100 elements x 100 toggles) | 609.72 | 1.7754 | 11.0740 |
| textarea val (100 textareas x 100 updates) | 198.49 | 5.0380 | 9.8000 |
| select single option (100 selects x 100 updates) | 206.99 | 4.9856 | 13.0000 |
| select multiple options (100 selects x 50 updates) | 183.38 | 6.1305 | 22.0960 |
| radio check toggle (100 radio groups x 100 updates) | 136.43 | 7.5865 | 14.5030 |
| sequential chain calls (text+class+css+show) x 100 elements | 441.22 | 2.7393 | 11.4990 |
| unified atomBind (text+class+css+show) x 100 elements | 544.72 | 1.9128 | 6.0780 |

#### List Rendering: atomList

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------ | ------------ | --------- | -------- |
| jQuery: manual render 1000 items | 1,733.02 | 0.6333 | 2.4000 |
| atom-effect: atomList render 1000 items | 251.94 | 4.2744 | 13.9680 |
| atom-effect: atomList render 1000 items (with bind callback) | 94.64 | 10.9455 | 20.4010 |
| Reconciliation: append 10 items to 100 | 2,615.22 | 0.3824 | 0.8000 |
| Reconciliation: prepend 10 items to 100 | 2,653.00 | 0.3769 | 0.8000 |
| Reconciliation: full shuffle 100 items | 2,014.93 | 0.5392 | 1.2000 |
| Reconciliation: remove 50 items | 2,478.06 | 0.4538 | 1.0970 |

#### Mounting: Component Lifecycle

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------- | ------------ | --------- | -------- |
| atomMount initial setup (100 elements) | 1,167.14 | 0.9437 | 4.3250 |
| atomMount replacement (1 element x 100 re-mounts) | 2,318.31 | 0.4653 | 0.7000 |
| atomUnmount (100 elements) | 1,146.86 | 0.9510 | 4.2350 |
| mount and deep unmount (depth 4, breadth 3 ~ 120 nodes) | 8,655.85 | 0.1151 | 0.3000 |

#### Sanitize: Safe Content & Vulnerability checks

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------- | --------- | -------- |
| sanitize small safe HTML | 12,653,819.90 | 0.0001 | 0.0000 |
| sanitize medium safe HTML | 13,236,766.87 | 0.0001 | 0.0000 |
| scrub blacklisted tags (script, iframe) | 56,915.00 | 0.0157 | 0.1000 |
| scrub inline event attributes (onerror, onload, onclick) | 71,528.87 | 0.0126 | 0.1000 |
| scrub recursively nested srcdoc payloads | 37,457.14 | 0.0226 | 0.1000 |
| check safe vs unsafe URLs (100 runs) | 61,726.18 | 0.0142 | 0.1000 |
| check safe vs unsafe CSS values (100 runs) | 60,038.41 | 0.0146 | 0.1000 |
| mitigate complex DOM Clobbering payload | 63,248.41 | 0.0141 | 0.1000 |

#### Input Bindings: Event Propagation

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------ | ------------ | --------- | -------- |
| Standard input event propagation (100 events) | 3,042.27 | 0.3699 | 0.6000 |
| IME Composition input overhead (50 composition cycles) | 2,494.94 | 0.4668 | 0.7000 |
| Checkbox change event propagation (100 changes) | 5,606.47 | 0.2573 | 0.5000 |

#### Effect Factory: Binding Initialization

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------------------- | ------------ | --------- | -------- |
| Map reactive binding setup (atomClass with 5 keys x 20 elements) | 5,048.04 | 0.2400 | 0.5000 |
| Asynchronous path updates (10 elements x 50 updates) | 155.45 | 6.4359 | 6.7450 |

#### Patch: jQuery method overrides overhead

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------- | ------------ | --------- | -------- |
| text() - Patch disabled (Native jQuery, 1000 calls) | 1,574.32 | 0.6756 | 1.0200 |
| text() - Patch enabled (Reactive jQuery, 1000 calls) | 1,077.39 | 0.9791 | 2.4950 |
| html() - Patch disabled (Native jQuery, 1000 calls) | 624.68 | 1.6813 | 8.5120 |
| html() - Patch enabled (Reactive jQuery, 1000 calls) | 640.04 | 1.6550 | 8.2000 |

#### List Diffing: Reconciliation computation overhead (1000 items)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------- | ------------ | --------- | -------- |
| No-op (Same reference, no diffing) | 189.87 | 6.1990 | 17.4020 |
| Append 100 items (Tail insertion) | 185.58 | 6.5270 | 22.3140 |
| Prepend 100 items (Head insertion) | 188.42 | 6.2745 | 20.7100 |
| Reverse list (1000 items diff & swap) | 183.76 | 6.5675 | 19.9050 |
| Filter/Remove 500 items | 189.57 | 6.3115 | 23.8030 |
| Clear all items | 189.61 | 6.2785 | 21.2000 |

#### Registry: Deep Tree Cleanup

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------ | --------- | -------- |
| cleanup() - non-reactive 1000 elements tree scan | 1,010.23 | 1.1011 | 7.3600 |
| cleanup() - reactive 1000 elements tree (mixed bindings) | 246.17 | 4.3895 | 13.1920 |

---

### 2. Macro-Benchmarks

#### Todo App Scenarios

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------------------------------ | ------------ | --------- | -------- |
| Full Workflow (small): Add(20) → Toggle(10) → Filter(active) → Delete(5) → All | 25,900.42 | 0.0312 | 0.1000 |
| Full Workflow (large): Add(100) → Toggle(50) → Filter(active) → Delete(25) → All | 28,354.55 | 0.0290 | 0.1000 |
| Full Workflow (massive): Add(500) → Toggle(250) → Filter(active) → Delete(125) → All | 15,735.54 | 0.0495 | 0.2000 |
| Batch Deletion (500 items -> delete 250 items at once) | 570.12 | 1.9167 | 7.8000 |
| Filter Toggling (500 items -> toggle active/completed/all 10 times) | 605.47 | 1.7947 | 8.4950 |

#### Dashboard & Reactive Topology

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| --------------------------------------------------------------- | ------------ | --------- | -------- |
| 100 widgets batch update (50 rounds) | 75.34 | 13.5468 | 23.2900 |
| Mount/Unmount 100 components (10 cycles) | 48.41 | 21.2423 | 35.9000 |
| Deep Propagation: 10-level Chain → 100 DOM Widgets (50 updates) | 1,533.57 | 0.7231 | 3.5780 |
| Fan-out: 1 Atom → 100 Computed → 100 DOM Bindings | 1,411.85 | 0.7623 | 2.3330 |
| Fan-in: 100 Atoms → 1 Computed → 1 DOM Binding | 465.29 | 2.1682 | 3.7000 |
