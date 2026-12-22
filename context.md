# atom-effect Context

Non-obvious architectural and runtime invariants for `atom-effect` (`@but212/atom-effect` Core, `@but212/atom-effect-jquery` jQuery 4.0.0+), organized around four cross-cutting laws.

## 1. Monotonic Counters & Latest-Token Commits

### 1.1 Counter & Identity Roles

Each counter owns one distinct lifetime and rollover contract — never conflate them:

| Counter | Scope | Rollover | Purpose |
| :--- | :--- | :--- | :--- |
| `Epoch` (`#epoch`) | Scheduler | 31-bit SMI modulo | Queue deduplication per swap cycle. |
| `sessionEpoch` (`#sessionEpoch`) | Scheduler | Separate from `#epoch` | Flush-session identity for per-effect execution budget isolation so synchronous effect scopes cannot invalidate same-cycle dedupe. |
| `DependencyId` (`++nextNodeId`) | Process-local | None | Strictly monotonic node identity. |
| `Version` | Per-node | Monotonic on change | Increments only when output changes per equality check; drives **drift** detection (`cachedVersion !== dep.version`). |

### 1.2 Latest-Token Commit Rule

Only the most recent monotonic session token may commit state; superseded tokens are discarded (and stale cleanups run immediately):

- **Core — Async `computed()`**: Session-locked state machine; stale async results are discarded. `.value` throws `ComputedError` while pending unless `pendingValue` is set (which is returned instead).
- **Core — `effect()` async cleanups**: Starting an execution invalidates earlier async cleanup sessions. A cleanup resolved by an older or disposed session cannot overwrite the current cleanup; it runs immediately and is discarded. Async rejections after disposal are ignored.
- **jQuery — `createAsyncRunner` (`effect-runner.ts`)**: Monotonic `activeVersion` applies only the most recent Promise resolution; pending resolutions register cleanup hooks and are discarded after disposal. Patched `.detach()` preserves pending updates with the binding.

## 2. Push-Pull Graph, Batching & Execution Budgets

### 2.1 Propagation Lifecycle & Monomorphism

Deterministic push-pull graph of three node roles. Nodes are flat data records with fixed field layouts; transitions live in modular functions (`internal/subscription.ts`, `internal/tracking.ts`, `internal/primitives.ts`, `guards.ts`).

| Role | Factory | Input | Output | Characteristic |
| :--- | :--- | :--- | :--- | :--- |
| Source | `atom()` | Manual | State | Leaf, non-tracking |
| Transform | `computed()` | Reactive | State | Hybrid, lazy, cached |
| Sink | `effect()` | Reactive | Void | Terminal, side-effects |

1. **Push**: `atom` write increments its version and synchronously marks direct `computed` subscribers `DIRTY`; effects schedule without running side effects in default mode.
2. **Schedule**: Atom subscriber notifications and default effect executions coalesce into one microtask flush.
3. **Pull**: On access or effect execution, nodes validate dependencies and recompute only when an upstream version drifted; unchanged re-evaluations short-circuit.

### 2.2 Batching & Synchronous Delivery

- **`batch(fn)`**: Groups updates into one notification cycle; supports nesting (outermost flushes last). If `fn` throws, rolls back atom writes, computed state/dependencies, and derived lens state (atoms restore before dependency rebuilds; versions advance monotonically on rollback to prevent version ABA for effects created inside the batch; effect creation itself is not rolled back).
- **`sync: true`**: Option on `atom` and `effect` bypassing microtask batching (inside `batch()`, `{ sync: true }` effects defer to `scheduler.schedule()` until flush).

### 2.3 Lenses & State Composition (Core)

`atomLens(atom, path)` creates a writable first-class derived node with its own `version`, inheriting §2.1 pull/drift granularity so unrelated root writes do not re-run downstream computations or effects:

- **Structural sharing**: Clones only objects along the modified path; unrelated branches keep reference identity.
- **Paths**: Dot-notation, array indices (`users.0.name`), and `Map` keys. `Set` is terminal.
- **Prototype preservation**: Class instance updates preserve prototype and methods (`instanceof` intact). The `LENS_CLONE` symbol protocol lets classes with private fields/internal slots return a fresh clone; non-fresh objects or mismatched prototypes throw `TypeError`. Fallback uses `Object.create`/`Object.assign` (cannot preserve private state/internal slots).
- **Shared upstream subscription**: One upstream subscription serves all distinct downstream listeners; duplicate listeners do not allocate extra links. Upstream links release when all subscribers detach.
- **`mergeLenses`**: Object nodes only — merging primitive-valued lenses causes a type/runtime mismatch (static `string`, runtime index-keyed object). `merged.value = v` partitions updates by key ownership (last-object-wins per key, or source index for primitives) and writes only changed sources inside a single `batch`. Sub-path lenses over a merged root route writes through the merged root's key-ownership handler.

### 2.4 Execution Budgets & Overflow Contracts

Scheduler overflow paths share `console.error` + suppressed `onOverflow` dispatch (`scheduler.#notifyOverflow`), while per-effect overflow disposes and throws directly:

| Mechanism | Limit | Action on Overflow | Retry / Recovery |
| :--- | :--- | :--- | :--- |
| Effect budget (`validateEffectBudget`) | `maxExecutionsPerFlush` (default `100`) | Disposes the effect and throws `EffectError`. | None (permanent disposal). |
| Scheduler aggregate / flush loop | `scheduler` per-flush limit / `maxFlushIterations` | Clears both queues, invokes `onOverflow(droppedCount, droppedJobs)` without disposing effects. | One retry; if retry also overflows, recovery disables until a clean drain. Unretried dropped jobs invoke `_onDrop()` (atoms clear queued-notification state). |
| Sync atom notification (`flushAtomNotifications`) | `scheduler.maxFlushIterations` (default `1000`) | Clears pending notification, reports `SchedulerError`, calls `onOverflow(1, [atom])`. | None; `#inSyncOverflow` suppresses re-entrancy into `onOverflow`. |

### 2.5 `SlotBuffer<T>` Contract (Core)

Ordered collection (`packages/core/src/internal/slot-buffer.ts`) for reactive dependency tracking:

- **Lock-deferred compaction**: Unlocked `remove()` compacts immediately (`length === size`); removals during locked iteration mask slots as `null` and defer `compact()` until lock count reaches zero.
- **Iteration safety**: Traversal is not snapshot-isolated; callbacks must not rely on items added/removed mid-pass being visited.

## 3. Absorbing Lifecycle & Deferred Cancellation

### 3.1 Absorbing Disposal State

`DISPOSED` / `DESTROYED` is an absorbing, idempotent state across both packages — redundant cleanup/dispose calls are no-ops, no re-initialization or re-subscription occurs, and pending async results are discarded:

- **Core nodes**: `.dispose()` severs graph references (slot buffers, dep maps) for GC. Atoms and computeds release stored values (`undefined`); computeds also release computation, equality, `pendingValue`, `errorFallback`, and error-handler state. A computed disposed mid-execution ignores dependencies read later in that execution. Post-disposal `.value`/`.peek()` return `undefined`; atom writes are no-ops.
- **Core effects**: Previous cleanup runs before each re-run and on disposal. A synchronous cleanup returned after self-disposal runs immediately; post-disposal reads do not subscribe. Disposal releases effect and error-handler callbacks after any active execution finishes.
- **Core lenses (`atomLens`, `mergeLenses`)**: Post-`dispose()`, writes are no-ops; **exception:** reads retain existing behavior.
- **jQuery DOM lifecycle**: `ATTACHED ⇄ DETACHED → DESTROYED` (synchronous moves and `.detach()` preserve bindings in `DETACHED` without suppressing subsequent native removals; `DESTROYED` finalizes only when a node is outside document and observed roots when the microtask runs, or on `.remove()`/`.empty()`/`.atomUnmount()`).

### 3.2 Deferred Teardown & Reconciliation (jQuery)

Pending removals cancel if ownership or connectivity is restored before teardown finalizes:

- **`atomList` async removal (`commitRemoval`)**: Tracks **node identity, not key**. Entering `onRemove` strips `data-atom-key`; if any pending node is re-bound live carrying `data-atom-key` before resolution, `commitRemoval` aborts teardown. Applies to persistent `Element`/`jQuery`/`DocumentFragment` renders only (string `render` rebuilds via `replaceChildren` each cycle).
- **`atomList` reconciliation**: 3-pass pipeline — (1) head/tail fast-forward, (2) middle-range diff via persistent key map, (3) reverse-order `insertBefore`; cold start concatenates sanitized HTML, parses with a detached `<template>` (falling back to per-item `$.parseHTML()`), and inserts via `replaceChildren`. Duplicate keys log a warning and render fresh nodes without dropping data (superseded nodes tear down via `onRemove`). Disposing/replacing a list synchronously cleans snapshot and pending-removal nodes.
- **DOM registry & `MutationObserver` (`registry.ts`, `task-store.ts`, `shadow-tree.ts`)**: `nodeTasks` (`WeakMap<Element, CleanupTask[]>`, `task-store.ts`) stores per-element cleanup tasks; `shadowRoots` (`WeakMap<Element, ShadowRoot>`, `shadow-tree.ts`) independently tracks managed Shadow hosts. Bound elements carry `_aes-bound` / `_aes-has-shadow` (`getElementsByClassName` O(1) early exit). Global observer on configured `root` (default `document.body`) defers `cleanupTree()` to a microtask; re-insertion before delivery aborts cleanup. Owners can idempotently unregister their cleanup task without affecting a newer manager. `cleanupTree()` traverses both open and closed `ShadowRoot`s.

## 4. Execution & Security Boundaries

### 4.1 Error Boundary Model (Core)

- **Synchronous boundaries**: Argument validation (`.subscribe()`, `scheduler.schedule()`, `batch()` in `IS_DEV`) and budget checks (`validateEffectBudget()`, `scheduler.incrementFlushExecutionCount()`) throw `AtomError` / `EffectError` / `SchedulerError` (or `TypeError` in `batch()`) directly. `Executable.execute()` is uniformly `void`.
- **`errorFallback` & circularity**: Ordinary computation failures are caught internally, returning `errorFallback` (if set) and recording `lastError` until the next successful recomputation. Circular derivations (`RECOMPUTING | CHECKING_DIRTY`) throw `ComputedError` unless `cyclePolicy: 'fallback'` is set (which returns `errorFallback` directly on re-entry as a base case without entering `REJECTED`, recording `lastError`, or tracking the cyclic back-edge). `RangeError`, `ReferenceError`, and `SyntaxError` escape unchanged synchronously; inside async settlement (`deferIfStale()`), they converge to `REJECTED` wrapped in `ComputedError` (`cause` preserved) to avoid unhandled rejections.
- **Asynchronous scheduler isolation**: Failed flush jobs wrap in `SchedulerError` and log — never unhandled rejections.
- **`serializeError(error)`**: Serializes `Error` values and recursively copies objects/arrays (including top-level non-`Error` objects/arrays), replacing active circular ancestor references with `[Circular Reference]`; primitives, `null`, and `undefined` return unchanged.

### 4.2 Tracking Isolation & jQuery 4.0.0+ Bindings

- **`untracked` / `batch()` boundaries**: Post-`await` reads inside async `computed()`, jQuery async updaters, and `.atomMount()` run without tracking secondary dependencies; `.atomOn()` and `.atomMount()` wrap execution in `batch()`. Call `.atomUnmount()` before programmatically removing or replacing a mounted container.
- **Batched effect collection & binding isolation**: `.atomBind()` collects effect bindings (`text`, `html`, `class`, `css`, `attr`, `prop`, `show`, `hide`) into one shared effect per element before imperative bindings (`val`, `checked`, `on`). Each source reads and applies independently; a throwing source logs via `debug.error` without blocking siblings.
- **Non-obvious DOM nuances**: `<select multiple>` mode is detected once at bind time (`isMultipleSelect`); last written DOM value is cached locally to avoid layout thrashing; `.atomChecked()` finds radio peers via scoped `querySelectorAll` (no persistent `WeakMap`); `.atomAttr()` removes boolean attrs when `false` and coerces WAI-ARIA booleans to `"true"`/`"false"`; `.atomShow()`/`.atomHide()` restore original `display` (e.g. `flex`, `grid`); `.atomVal()` preserves cursor/focus across IME composition.

### 4.3 Security & Sanitization Architecture

Requires **jQuery 4.0.0+** (modern browser security primitives, avoids legacy XSS vectors). **CSP compliant**: no `eval()`, `new Function()`, or inline event registration.

1. **Prototype-bound bridge (clobbering protection)**: Parser, serializer, traversal, node replacement, text/child access, and attribute operations use captured native prototype methods/accessors for `Document`, `Element`, `Node`, `HTMLTemplateElement`, and `TreeWalker` (pre-module prototype tampering is out of scope).
2. **Inert template parsing (`sanitizeHtml`)**: Parses inside detached `HTMLTemplateElement` contexts (no script execution or external resource requests), with a fresh parser/serializer per call for recursive isolation (e.g. `srcdoc`).
3. **Rule enforcement** (after recursive double entity decoding and stripping null bytes, control chars `\x00-\x1f`, and `\ufffd`):

| Vector | Defense |
| :--- | :--- |
| Executable tags (`script`, `iframe`, `object`, `embed`, `applet`) | Neutralized to `<span>` wrappers (attributes scrubbed). |
| Structural/state tags (`base`, `meta`, `link`, `style`, `title`, `noscript`, `form`, `isindex`), fragment `body` | Neutralized. |
| Event handlers (`on*`) | Stripped; logged to `data-unsafe-attr`. |
| URI protocols (`javascript:`, `vbscript:`) | `atomHtml`: replaced with `data-unsafe-protocol:`. `atomAttr`/`atomProp`: update aborted (target unchanged) + warning. |
| SVG/SMIL (`attributeName`, `from`, `to`, `values`) | Scrubbed if containing handlers or dangerous URIs. |
| DOM clobbering (`id`/`name` matching `attributes`, `tagName`, `parentNode`, …) | Blocked. |
| CSS injection | Filtered by `isDangerousCssValue` (strips comments; blocks `expression()`, `-moz-binding`, dangerous `url()`). |
