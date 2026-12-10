# Naming Conventions

Identifier naming rules for variables, functions, classes, and properties in `atom-effect`.

## Core Principles

- **Nouns vs. Verbs**: Use nouns/noun phrases for variables and properties; verbs/verb phrases for functions and methods (except factories like `atom()`, `computed()`, and boolean guards).
- **Balanced Length & Scope**:
  - Exported/global APIs must be descriptive and collision-free (`defineVitestBenchConfig`, not `defineConfig`); short local scopes may use standard names (`item`, `index`, `i`).
  - Avoid over-verbose qualifier chains (`baseCoverageExclude`, not `baseCoverageExclusionPatterns`).
- **Private Members**: Class-private fields and methods use ES `#camelCase` syntax.

## Patterns by Role

### 1. Booleans

Prefix boolean variables, properties, and predicates with `is`, `has`, `can`, or `should` (e.g., `isSessionActive`, `hasError`, `canSchedule`, `shouldFlushSync`).

### 2. Numbers & Metrics

Include units or boundary roles in numeric names:

| Domain / Unit | Suffix | Example |
| :--- | :--- | :--- |
| Time | `Ms`, `Seconds` | `timeoutMs`, `delaySeconds` |
| Size / Capacity | `Count`, `Limit`, `Size` | `activeJobsCount`, `iterationsLimit`, `queueSize` |
| Monotonic Progress | `Epoch`, `Depth` | `currentEpoch`, `batchDepth` |

### 3. Collections & Processing Stages

- **Collections**: Use plural nouns for arrays/iterables (`activeJobs`, `listeners`) and `Buffer` for buffer/queue structures (`activeJobBuffer`).
- **Processing Stages**: Reflect transformation state (`rawOptions`, `sanitizedHtml`, `normalizedPath`, `filteredItems`).

### 4. Functions & Callbacks

- **`node[Action]`**: Internal engine functions operating directly on `SubscribableNode` (e.g., `nodeSubscribe()`, `nodeNotifySubscribers()`).
- **`[Action]Callback`**: Variables or parameters holding executable callbacks (e.g., `effectCallback`, `onErrorCallback`, `onOverflowCallback`).

## Prohibited Patterns

Avoid unless justified by context:

| Category | Avoid | Prefer |
| :--- | :--- | :--- |
| **Generic Nouns** | `data`, `obj`, `temp`, `tmp`, `result` (unqualified) | `schedulerJob`, `executionResult` |
| **Ambiguous Verbs** | `doThing()`, `handleStuff()`, `processData()` | `drainQueue()`, `processQueue()` |
| **Vague Roles** | `flag`, `check`, `manager`, `util` | `isSyncFlushing`, `trackingContext` |
| **Cryptic Abbreviations** | `usr`, `cfg`, `msg`, `arr`, `fn` | `user`, `config`, `message`, `array`, `callback` (standard `id`, `url`, `uri`, `env`, `cli`, `ref`, and catch-block `err` are allowed) |
