# Benchmark Documentation

Benchmarking suite for `@but212/atom-effect-jquery` to measure DOM binding performance and detect regressions.

## Performance Summary

| Category | Key Metric | Value | Technical Context |
| -------------------- | -------------------------- | ------------- | ------------------------------------ |
| **Text Binding** | Update (100el × 50) | 1.7K ops/sec | Direct text node synchronization |
| **Class Binding** | Toggle (100el × 100) | 1.8K ops/sec | Class list manipulation |
| **List Render** | Reconciliation (100 items) | 3.0K ops/sec | Keyed 3-pass reconciliation |
| **Input (DOM→Atom)** | 100 events | 4.0K ops/sec | Direct event-to-atom synchronization |
| **Todo App** | Full workflow | 13.7K ops/sec | Batch-optimized workflow execution |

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
| atomList reconciliation (100 items) | 3.0K ops/sec | Frequency for 100-item reconciliation cycles |
| atomVal DOM→Atom (100 events) | 4.0K ops/sec | Frequency for 100 sequential input events |
| Todo full workflow | 13.7K ops/sec | Frequency for combined CRUD operations |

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
| Native: create 100 text nodes | 8,335.92 | 0.1266 | 0.3000 |
| jQuery: create 100 text elements | 2,290.65 | 0.4907 | 1.7000 |
| atom-effect: create 100 text bindings (atomText) | 1,676.28 | 0.6582 | 3.2000 |
| atom-effect: create 100 HTML bindings (atomHtml) | 1,022.82 | 1.0689 | 4.4300 |
| Native: update text (100 elements x 50 updates) | 209.08 | 5.1185 | 14.6000 |
| jQuery: update text (100 elements x 50 updates) | 94.06 | 11.1055 | 20.0120 |
| atom-effect: update text (100 elements x 50 updates) | 1,687.47 | 0.6530 | 2.1000 |
| atom-effect: update html (100 elements x 20 updates) | 1,011.52 | 1.0409 | 3.1000 |
| atom-effect: toggle class (100 elements x 100 toggles) | 1,782.25 | 0.6134 | 2.5000 |
| atom-effect: update CSS (100 elements x 50 updates) | 1,426.35 | 0.7611 | 4.1000 |
| atom-effect: toggle visibility (100 elements x 50 toggles) | 985.99 | 1.0680 | 2.6400 |

#### Bindings: Two-way (Input/Checked)

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ----------------------------------------------------------- | ------------ | --------- | -------- |
| atom → DOM: input val (100 inputs x 100 updates) | 181.06 | 5.5230 | 11.3000 |
| checkbox toggle (100 elements x 100 toggles) | 795.42 | 1.3727 | 8.6720 |
| textarea val (100 textareas x 100 updates) | 198.49 | 5.0380 | 9.8000 |
| select single option (100 selects x 100 updates) | 243.24 | 4.2756 | 11.4670 |
| select multiple options (100 selects x 50 updates) | 210.55 | 5.3835 | 23.7300 |
| radio check toggle (100 radio groups x 100 updates) | 164.18 | 6.4215 | 13.4900 |
| sequential chain calls (text+class+css+show) x 100 elements | 504.61 | 2.0733 | 6.3180 |
| unified atomBind (text+class+css+show) x 100 elements | 581.24 | 1.8354 | 7.5000 |

#### List Rendering: atomList

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------ | ------------ | --------- | -------- |
| jQuery: manual render 1000 items | 2,124.00 | 0.5137 | 1.4000 |
| atom-effect: atomList render 1000 items | 292.86 | 3.6813 | 11.7120 |
| atom-effect: atomList render 1000 items (with bind callback) | 92.53 | 11.2480 | 22.0100 |
| Reconciliation: append 10 items to 100 | 2,615.22 | 0.3824 | 0.8000 |
| Reconciliation: prepend 10 items to 100 | 2,653.00 | 0.3769 | 0.8000 |
| Reconciliation: full shuffle 100 items | 2,014.93 | 0.5392 | 1.2000 |
| Reconciliation: remove 50 items | 3,011.09 | 0.3848 | 0.8000 |

#### Mounting: Component Lifecycle

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------- | ------------ | --------- | -------- |
| atomMount initial setup (100 elements) | 1,354.02 | 0.8161 | 5.2750 |
| atomMount replacement (1 element x 100 re-mounts) | 2,726.01 | 0.4064 | 0.8000 |
| atomUnmount (100 elements) | 1,327.55 | 0.8269 | 3.7830 |

#### Sanitize: Safe Content & Vulnerability checks

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| -------------------------------------------------------- | ------------- | --------- | -------- |
| sanitize medium safe HTML | 13,236,766.87 | 0.0001 | 0.0000 |
| scrub blacklisted tags (script, iframe) | 77,885.68 | 0.0116 | 0.1000 |
| scrub inline event attributes (onerror, onload, onclick) | 59,219.22 | 0.0152 | 0.1000 |
| scrub recursively nested srcdoc payloads | 57,025.48 | 0.0155 | 0.1000 |
| check safe vs unsafe URLs (100 runs) | 69,400.10 | 0.0128 | 0.1000 |
| check safe vs unsafe CSS values (100 runs) | 64,416.16 | 0.0137 | 0.1000 |
| mitigate complex DOM Clobbering payload | 70,008.77 | 0.0128 | 0.1000 |

#### Input Bindings: Event Propagation

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------ | ------------ | --------- | -------- |
| Standard input event propagation (100 events) | 4,006.47 | 0.2882 | 0.4000 |
| IME Composition input overhead (50 composition cycles) | 3,113.21 | 0.3971 | 0.5000 |
| Checkbox change event propagation (100 changes) | 7,190.85 | 0.1850 | 0.3000 |

#### Effect Factory: Binding Initialization

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------------------- | ------------ | --------- | -------- |
| Map reactive binding setup (atomClass with 5 keys x 20 elements) | 6,119.77 | 0.2275 | 0.7000 |
| Asynchronous path updates (10 elements x 50 updates) | 155.45 | 6.4359 | 6.7450 |

#### Patch: jQuery method overrides overhead

| Benchmark Case | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ---------------------------------------------------- | ------------ | --------- | -------- |
| text() - Patch disabled (Native jQuery, 1000 calls) | 1,689.65 | 0.6401 | 0.8380 |
| text() - Patch enabled (Reactive jQuery, 1000 calls) | 1,132.42 | 0.9739 | 2.2180 |
| html() - Patch disabled (Native jQuery, 1000 calls) | 626.51 | 2.2305 | 6.8840 |
| html() - Patch enabled (Reactive jQuery, 1000 calls) | 654.40 | 1.6018 | 6.0280 |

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
| cleanup() - non-reactive 1000 elements tree scan | 1,108.98 | 0.9753 | 2.9500 |
| cleanup() - reactive 1000 elements tree (mixed bindings) | 275.33 | 3.8573 | 10.1000 |

---

### 2. Macro-Benchmarks

#### Todo App Scenarios

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| ------------------------------------------------------------------------------------ | ------------ | --------- | -------- |
| Full Workflow (small): Add(20) → Toggle(10) → Filter(active) → Delete(5) → All | 13,743.44 | 0.0562 | 0.2000 |
| Full Workflow (large): Add(100) → Toggle(50) → Filter(active) → Delete(25) → All | 28,354.55 | 0.0290 | 0.1000 |
| Filter Toggling (500 items -> toggle active/completed/all 10 times) | 429.44 | 2.5447 | 8.7440 |

#### Dashboard & Reactive Topology

| Scenario | ops/sec (Hz) | Mean (ms) | p99 (ms) |
| --------------------------------------------------------------- | ------------ | --------- | -------- |
| 100 widgets batch update (50 rounds) | 57.24 | 17.8165 | 28.9480 |
| Mount/Unmount 100 components (10 cycles) | 32.23 | 31.9620 | 54.4100 |
| Deep Propagation: 10-level Chain → 100 DOM Widgets (50 updates) | 1,132.29 | 0.9454 | 4.1680 |
| Fan-out: 1 Atom → 100 Computed → 100 DOM Bindings | 1,046.26 | 1.0112 | 4.9130 |
