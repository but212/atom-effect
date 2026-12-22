# Repository Conventions

Conventions for `atom-effect`.

- [1. Git Commit, Branch, and PR](#1-git-commit-branch-and-pr)
- [2. Naming](#2-naming)
- [3. Code Documentation](#3-code-documentation)
- [4. Markdown](#4-markdown)

## 1. Git Commit, Branch, and PR

`<type>`: `feat`, `fix`, `refactor`, `test`, `docs`, `ci`, `chore`, `style`.

- **Commits**: Conventional Commits 1.0.0 (`<type>(<scope>): <subject>`).
  - **Scope**: optional `packages/*` name or `root` (omit if project-wide).
  - **Subject**: <72 chars, imperative, lowercase start, no trailing period (e.g., `fix(core): prevent duplicate dependency registration`).
- **Branches**: `<type>/<kebab-case-summary>` (no generic names like `patch-1`, `dev`).
- **Merge**: **Squash and Merge** on `main`; PR titles = squash commit headers, so follow **Commits**.

## 2. Naming

### Core Principles

- **Specificity**: Nouns for variables/properties; verbs for functions/methods (except factories like `atom()`, `computed()`, and boolean guards). Avoid generic placeholders (`data`, `obj`, `temp`, `result`, `doThing()`, `manager`, `util`).
- **Length & Scope**: Exported/global APIs descriptive and collision-free (`defineVitestBenchConfig`, not `defineConfig`); short local scopes may use `item`, `index`, `i`. Avoid verbose chains (`baseCoverageExclude`, not `baseCoverageExclusionPatterns`) and cryptic abbreviations (`usr`, `cfg`, `msg`, `arr`, `fn`); allow `id`, `url`, `uri`, `env`, `cli`, `ref`, and catch `err`.
- **Private Members**: ES `#camelCase`.

### Patterns by Role

- **Booleans**: Prefix `is`, `has`, `can`, `should` (e.g., `isSessionActive`, `hasError`, `canSchedule`, `shouldFlushSync`).
- **Numbers & Metrics**: Unit or boundary suffix:

| Domain / Unit | Suffix | Example |
| :--- | :--- | :--- |
| Time | `Ms`, `Seconds` | `timeoutMs`, `delaySeconds` |
| Size / Capacity | `Count`, `Limit`, `Size` | `activeJobsCount`, `iterationsLimit`, `queueSize` |
| Monotonic Progress | `Epoch`, `Depth` | `currentEpoch`, `batchDepth` |

- **Collections & Stages**: Plurals for arrays/iterables (`activeJobs`, `listeners`), `Buffer` for buffers/queues (`activeJobBuffer`), stage prefixes (`rawOptions`, `sanitizedHtml`, `normalizedPath`, `filteredItems`).
- **Functions & Callbacks**: `node[Action]` for internal `SubscribableNode` functions (`nodeSubscribe()`, `nodeNotifySubscribers()`); `[Action]Callback` for callback vars/params (`effectCallback`, `onErrorCallback`, `onOverflowCallback`).

## 3. Code Documentation

### Tone & Rationale Placement

Use neutral, objective technical language—no promotional, subjective, or anthropomorphic wording (`Deterministic`/`Automatic`, not `Easy`/`Magic`; `Optimized`/`Low-overhead`, not `Fast`; `Caches`/`Tracks`, not `Remembers`/`Thinks`; `Enforces`/`Validates`, not `Makes sure`).

Rationale placement by scope:

- **File**: `Design Intent:` in `@module` header.
- **API**: `@remarks` in TSDoc.
- **Line**: `// Reason:` comment.

### Module-Level Header

Every file **MUST** start with a `@module` header:

```typescript
/**
 * @module [Module_Name]
 *
 * Responsibility:
 * [1-2 sentences describing the module's core purpose and scope.]
 *
 * Design Intent:
 * [Optional: High-level architectural reasoning.]
 */
```

### TSDoc (Public API)

Follow the TSDoc standard. All public-facing APIs **MUST** add a one-line summary, `When to use:`, and `@example`:

```typescript
/**
 * [One-line summary of role]
 *
 * When to use:
 * - [Required scenario]
 *
 * @param name [No dash `-` separator.]
 * @returns [If non-obvious]
 * @throws {ErrorType} [If applicable]
 *
 * @example
 * const source = atom(0);
 * effect(() => console.log(source.value));
 */
```

- **No-dash `@param`**: `@param options Configuration...`, never `@param options - Configuration...`.
- **Polymorphic inputs**: Document accepted forms (e.g., `Logic: Polymorphic Input` for raw values, atoms, or getters).
- **`@public` vs. `@internal`**: Mark doc-generator entry points in `types.ts`/`.d.ts` with `@public`. Use `@internal` for cross-module contributor members (omits `@example`), **never** on types referenced by `@public` members (breaks `.d.ts` bundling).

### Comment Prefixes (Contributors)

Use `// Prefix: ...` (line) or `* Prefix: ...` (block/API), ordered by safety priority:

$$\text{Security} \succ \text{Caution} \succ \text{Constraint} \succ \text{Logic} \succ \text{Optimization} \succ \text{Reason}$$

- **`Security:`**: XSS mitigation, DOM clobbering prevention, sensitive data.
- **`Caution:`**: Regression-prone code, tricky side effects, glitches.
- **`Constraint:`**: Hard requirements/limits (e.g., call order, max depth).
- **`Logic:`**: Complex transitions, bitmasking, non-linear branching.
- **`Optimization:`**: Complexity, monomorphic access, batching, diffing.
- **`Reason:`**: Rationale for non-obvious constants, values, or choices.

### Lifecycle & Concurrency

Document for async logic and DOM lifecycles:

1. **Cleanup Mechanism**: Timer/observer/listener release.
2. **Concurrency Control**: Race and out-of-order handling (e.g., session/epoch tracking).
3. **Teardown Order**: Required destruction sequence.

## 4. Markdown

Follow default `markdownlint` rules with `.markdownlint.json` overrides (`MD013` disabled, `MD024` `siblings_only`; not enforced by CI).

- **Tables**: Align GFM delimiter rows (`:---`, `---:`, `:---:`).
- **Alerts**: Use GitHub alerts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`), not `> **Note**: ...`.
- **Internal File Links**: Relative paths, no backticks around link text (e.g., `[README.md](../README.md)`, not `` [`README.md`](../README.md) ``).
