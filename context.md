# atom-effect Context

Architectural and runtime invariants for `atom-effect` that are not obvious from public TypeScript signatures or `AGENTS.md`.

## 1. Core Engine — `@but212/atom-effect`

### 1.1 Propagation Lifecycle & Mechanics

Deterministic push-pull graph of three node roles:

| Role | Factory | Input | Output | Characteristic |
| :--- | :--- | :--- | :--- | :--- |
| Source | `atom()` | Manual | State | Leaf, non-tracking |
| Transform | `computed()` | Reactive | State | Hybrid, lazy, cached |
| Sink | `effect()` | Reactive | Void | Terminal, side-effects |

**Propagation lifecycle (push → schedule → pull):**

1. **Push**: `atom` write increments its version and synchronously marks direct `computed` subscribers `DIRTY`; effects are scheduled without running side effects in default mode.
2. **Schedule**: Atom subscriber notifications and default effect executions coalesce into one microtask flush.
3. **Pull**: On access or effect execution, nodes validate dependencies and recompute only if an upstream version incremented; unchanged re-evaluations (same version) short-circuit.

| Concept | Meaning & Behavior |
| :--- | :--- |
| **Epoch** | Process-local 31-bit SMI counter for job deduplication and session validation; increases monotonically until modulo rollover. |
| **Version** | Per-node counter incrementing only when output changes (per equality check). |
| **Drift** | Subscriber's cached version differs from its dependency's current version. |
| **Glitch** | Inconsistent intermediate or stale state during propagation; prevented by the push-pull engine. |
| **Dynamic graph** | Only branches executed in the current pass are tracked (e.g. `show ? a : b` with `show` true tracks `a` only). |
| **Monomorphism** | Reactive nodes are flat data records with fixed field layouts; behavioral transitions live in pure/modular functions (`base.ts`, `tracker.ts`). |

### 1.2 Async Computations & Effect Sessions

Async computeds operate as session-scoped state machines:

- **Session locking**: Only the _most recent_ async trigger resolves the node; stale session results are discarded.
- **Post-`await` reads**: Reads after the first `await` return current values without subscribing.
- **Pending read**: `.value` throws `ComputedError` while pending unless `pendingValue` is set (which is returned instead).
- **Effect cleanup sessions**: Starting an effect execution invalidates earlier async cleanup sessions. A cleanup resolved by an older or disposed session cannot overwrite the current cleanup; it runs immediately and is discarded. Async rejections after disposal are ignored.

### 1.3 Scheduling & Batching

- **Default**: Computed invalidation is synchronous; atom subscriber notifications and default effect executions defer to a microtask flush, coalescing multiple synchronous writes into one downstream pass.
- **`batch(fn)`**: Groups updates into one notification cycle; supports nesting (outermost flushes last) and rolls back atom writes, computed state/dependencies, and derived lens state if `fn` throws (atoms restore before derived/computed dependency rebuilds, versions advance monotonically on rollback so effects created inside the batch do not hit version ABA, and effect creation itself is not rolled back).
- **`sync: true`**: Option on `atom` and `effect` for synchronous delivery, bypassing microtask batching (inside `batch()`, `{ sync: true }` effects defer to `scheduler.schedule()` until the batch flushes).
- **Execution budget**: Effects enforce `maxExecutionsPerFlush` (default 100) independently and dispose on overflow. The scheduler separately enforces its aggregate per-flush limit: overflow calls `scheduler.onOverflow(droppedCount, droppedJobs)` without disposing effects, giving dropped jobs one retry. If the retry also overflows, recovery stays disabled until a clean drain, and unretried dropped jobs invoke optional `_onDrop()` (atoms clear queued-notification state) so later writes schedule normally.
- **Flush-session isolation**: Flush-session identity is tracked independently from the queue's deduplication epoch, so entering a synchronous effect scope cannot invalidate same-cycle scheduling.
- **Synchronous notification budget**: Self-writing `{ sync: true }` atom cascades cap at `scheduler.maxFlushIterations` rounds (default 1000); overflow clears the pending notification, reports `SchedulerError`, and invokes `scheduler.onOverflow(1, [atom])` without retry (with re-entrancy suppression so overflow writes cannot recurse into the hook).

### 1.4 Node Lifecycle & Disposal

- **Identity**: Each node gets a process-local strictly monotonic numeric `DependencyId` (`++nextNodeId`); no 31-bit SMI masking or rollover is applied.
- **Disposal**: `.dispose()` severs graph references (subscriber slot buffers, dep maps) for immediate GC. Atoms and computeds release their stored values (`undefined`); computeds also release computation, equality, `pendingValue`, `errorFallback`, and error-handler state. A computed disposed mid-execution ignores dependencies read later in that execution.
- **Effect cleanup**: Previous cleanup runs before each re-run and on disposal. A synchronous cleanup returned after self-disposal runs immediately; post-disposal reads do not subscribe. Stale async cleanups run immediately without overwriting newer sessions. Disposal releases effect and error-handler callbacks after any active execution finishes.
- **Post-disposal reads**: Atom and computed `.value` and `.peek()` return `undefined`; atom writes are no-ops.

### 1.5 Error Handling Model

Direct exception model at execution boundaries:

1. **Direct boundary throws**: Argument validation (`.subscribe()`, `scheduler.schedule()`, and `batch()` in `IS_DEV`) and budget/overflow checks (`validateEffectBudget()`, `scheduler.incrementFlushExecutionCount()`) throw `AtomError` / `EffectError` / `SchedulerError` (or `TypeError` in `batch()`) directly, while `Executable.execute()` is uniformly `void` across all nodes and scheduler jobs.
2. **Asynchronous scheduler isolation**: Failed flush jobs are wrapped in `SchedulerError` and logged — never unhandled rejections.
3. **`errorFallback` fallback**: Ordinary computation failures are caught internally, returning `errorFallback` (if set) and recording the error on `lastError` until a later successful recomputation. Circular-reference failures throw `ComputedError` unless `cyclePolicy: 'fallback'` is set. `RangeError`, `ReferenceError`, and `SyntaxError` escape unchanged.

- **Circularity**: `RECOMPUTING | CHECKING_DIRTY` flags detect self-referential derivation and throw `ComputedError`.
- **`serializeError(error)`**: Serializes `Error` values and recursively copies objects/arrays (including top-level non-`Error` objects/arrays), replacing active circular ancestor references with a `[Circular Reference]` marker; primitives, `null`, and `undefined` return unchanged.

### 1.6 Lenses & Structural Sharing

`atomLens(atom, path)` creates a writable virtual atom for a dot-path:

- **Structural sharing**: Clones only objects along the modified path; unrelated branches retain reference identity, suppressing redundant recomputes.
- **Paths**: Dot-notation, array indices (`users.0.name`), and `Map` keys. `Set` is terminal (no nested traversal).
- **Prototype preservation**: Class instance updates preserve prototype and methods (`instanceof` intact). The `LENS_CLONE` symbol protocol lets classes with private fields/internal slots provide a fresh clone; returning a non-fresh object or mismatched prototype throws `TypeError`. Without `LENS_CLONE`, fallback uses `Object.create`/`Object.assign` (cannot preserve private state/internal slots).
- **Notification & pull granularity**: Both `.subscribe()` and pull reads (`lens.value` inside `computed`/`effect`) register the lens itself as a first-class derived node with its own `version`, so unrelated root field writes do not re-run downstream computations or effects.
- **Lens disposal**: Post-`dispose()`, lens and merged-lens writes are no-ops; reads retain existing behavior. One shared upstream subscription serves all distinct downstream listeners; duplicate listeners do not allocate extra upstream links. When all subscribers detach, upstream subscriptions are released.

### 1.7 State Composition

- **Object nodes only**: Merging primitive-valued lenses via `mergeLenses` causes a type/runtime mismatch (static type `string`, runtime index-keyed object) — a type-only divergence, not a runtime safety guarantee.
- **Write propagation**: `merged.value = v` partitions updates by key ownership (last-object-wins per key, or source index for primitives) and writes only changed sources inside a single `batch`.
- **Sub-path writes over a merged root**: A lens rooted at a merged lens reads normally and routes sub-path writes through the merged root's key-ownership write handler to the owning source.

### 1.8 `SlotBuffer<T>`

Ordered collection in `packages/core/src/utils/slot-buffer.ts` with V8 hidden-class stability for reactive dependency tracking:

- **Fast lane**: `#fastSlot0`–`#fastSlot3` inline slots (indices 0–3) avoid array allocation; indices ≥ 4 overflow to an array.
- **Lock-deferred compaction**: Unlocked `remove()` compacts immediately (`length === size`); locked removals (during `forEach`/`some`) mask slots as `null` and defer `compact()` until lock count reaches zero.
- **Iteration safety**: Traversal is not snapshot-isolated; callbacks should not rely on added/removed items being visited in the current pass.

## 2. jQuery Bindings — `@but212/atom-effect-jquery`

Requires **jQuery 4.0.0+** (modern browser security primitives, avoids legacy XSS vectors).

### 2.1 Binding Mechanics (`.atomBind` & Forms)

- **Batched effect collection**: `.atomBind()` collects effect-based bindings (`text`, `html`, `class`, `css`, `attr`, `prop`, `show`, `hide`) into a shared effect per element before applying imperative bindings (`val`, `checked`, `on`).
- **Select-mode specialization**: Detects `<select multiple>` once at binding creation (`isMultipleSelect`) to handle array read/write and equality checks.
- **Local caching**: Caches the last written DOM value to avoid layout thrashing.
- **Scoped radio synchronization**: `.atomChecked()` finds radio peers sharing `name` via scoped `querySelectorAll` on the form or root container (no persistent `WeakMap` cache).
- **Attribute/visibility nuances**: `.atomAttr()` removes boolean attrs when `false` and coerces WAI-ARIA booleans to `"true"`/`"false"`; `.atomShow()` / `.atomHide()` capture and restore original `display` (e.g. `flex`, `grid`).
- **Form & component isolation**: `.atomVal()` preserves cursor/focus across IME composition; `.atomOn()` runs handlers in `batch()`; `.atomMount()` runs in `batch()` + `untracked()`. Call `.atomUnmount()` before programmatically removing or replacing a mounted container.

### 2.2 `atomList` Reconciliation

3-pass pipeline minimizing DOM churn:

1. **Head/tail fast-forwarding**: Skip diffing for stable bounds.
2. **Middle-range diffing**: Diff dirty middle via persistent key map → insert/delete/move instructions.
3. **Greedy placement**: Reverse-order `insertBefore` for cross-browser predictability.
4. **Cold start**: Concatenates sanitized HTML, parses with `$.parseHTML()`, and inserts via `replaceChildren`, bypassing jQuery instantiation.

**Async removal & node identity:**

- Pending `onRemove` transitions track **node identity, not key**. Entering removal strips `data-atom-key`; if re-bound live before async removal resolves, `commitRemoval` sees the re-bound key and aborts teardown.
- A re-bind backstop guarantees a pending node carrying `data-atom-key` is never physically removed.
- **Node-identity tracking applies to `Element`/`jQuery`/`DocumentFragment` renders** (persistent nodes). String `render` rebuilds via `replaceChildren` each cycle, so identity cannot span pending removal.
- **Duplicate keys**: Logs warning; renders both items as fresh DOM nodes without dropping data; superseded nodes tear down via `onRemove`.
- **Context disposal**: Disposing or replacing a list binding synchronously cleans snapshot and pending-removal nodes (including registry bindings) before clearing list state.

### 2.3 DOM Lifecycle & Memory Management

#### States

| State | Description | Triggers |
| :--- | :--- | :--- |
| `ATTACHED` | Connected; reactive effects/bindings active. | `.atomMount()`, insertion |
| `DETACHED` | Disconnected; retains reactive state. | `.detach()`, synchronous relocation |
| `DESTROYED` | Permanently removed; all resources released. | `.remove()`, `.empty()`, `.atomUnmount()` |

#### Scenario Matrix

| Scenario | Transition | Cleanup | Mechanism |
| :--- | :--- | :--- | :--- |
| DOM relocation | `ATTACHED` → `DETACHED` → `ATTACHED` | None | Synchronous moves preserve bindings if connected or inside an observed root at delivery. |
| `.detach()` | `ATTACHED` → `DETACHED` | None | Lifecycle patch preserves bindings without suppressing subsequent native removals. |
| Native removal | `ATTACHED` → `DESTROYED` | Deferred | Observer runs `cleanupTree()` in a microtask for nodes outside document and observed roots. |

#### Registry, Auto-Teardown & Shadow DOM

- **WeakMap storage (`nodeStates`)**: Maps DOM elements to active `EffectObject`s; GC reclaims externally removed elements.
- **Static snapshotting & early exit**: Bound elements carry `_aes-bound` / `_aes-has-shadow`; teardown checks via `getElementsByClassName` (O(1) index) to skip `querySelectorAll` on clean trees.
- **Owned cleanup cancellation**: Owners can idempotently unregister their cleanup task before teardown without removing a newer manager for the same target.
- **Deferred `MutationObserver` cleanup**: Global observer on configured `root` (default `document.body`) marks removed nodes and queues cleanup in a microtask; re-insertion before the microtask runs (e.g. sorting) aborts cleanup.
- **Shadow DOM traversal**: Hosts with open/closed Shadow DOMs are tagged `_aes-has-shadow`; `cleanupTree()` traverses both open and closed `ShadowRoot` objects.
- **Idempotency**: Redundant `cleanup()` calls are no-ops; once `DESTROYED`, no re-initialization occurs.

### 2.4 Security & Sanitization Architecture

**Layered defense** isolating untrusted data via native browser primitives.

#### Prototype-Bound Bridge (Clobbering Protection)

- Sanitizer parser, serializer, traversal, node replacement, text/child access, and attribute operations use captured native prototype methods/accessors for `Document`, `Element`, `Node`, `HTMLTemplateElement`, and `TreeWalker`.
- Guarantees native behavior even if host-document or created-instance properties are shadowed (pre-module prototype tampering is out of scope).

#### Inert Template Parsing (`sanitizeHtml`)

- Parses inside detached `HTMLTemplateElement` contexts — strictly inert (no script execution or external resource requests).
- Fresh parser/serializer per call for recursive isolation (e.g. `srcdoc`).

#### Sanitization Rules

| Vector | Defense |
| :--- | :--- |
| Executable tags (`script`, `iframe`, `object`, `embed`, `applet`) | Neutralized to `<span>` wrappers (attributes scrubbed). |
| Structural/state tags (`base`, `meta`, `link`, `style`, `title`, `noscript`, `form`, `isindex`) | Neutralized. |
| Global fragment `body` | Neutralized. |
| Event handlers (`on*`) | Stripped; logged to `data-unsafe-attr`. |
| URI protocols (`javascript:`, `vbscript:`) | `atomHtml`: replaced with `data-unsafe-protocol:`. `atomAttr`/`atomProp`: update aborted (target unchanged) + warning. |
| DOM clobbering (`id`/`name` matching `attributes`, `tagName`, `parentNode`, …) | Blocked. |
| CSS injection | Filtered by `isDangerousCss` (strips comments; blocks `expression()`, `-moz-binding`, dangerous `url()`). |
| SVG/SMIL (`attributeName`, `from`, `to`, `values`) | Scrubbed if containing handlers or dangerous URIs. |
| Encoded bypasses | Recursive double entity decoding; strips null bytes, control chars (`\x00-\x1f`), and `\ufffd`. |

**CSP compliance:** No `eval()`, `new Function()`, or inline event registration.

### 2.5 Effect Orchestration

- **Race protection**: Monotonic `latestId` applies only the most recent Promise resolution.
- **Disposal tracking**: Pending async resolutions register cleanup hooks with the lifecycle registry and discard after disposal; patched `.detach()` preserves pending updates with the binding.
- **Execution isolation**: Updaters run in `untracked` to avoid capturing secondary dependencies during DOM writes.
- **Binding isolation**: Bindings in `atomBind` share one effect, but each source reads and applies independently; a throwing source logs via `debug.error` without blocking sibling bindings.
