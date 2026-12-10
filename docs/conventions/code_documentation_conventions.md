# Code Documentation Conventions

TSDoc and inline comment standards for `atom-effect`.

## Tone & Diction

Use concise, neutral, objective technical language (no promotional, subjective, or anthropomorphic wording):

| Avoid (Subjective/Informal) | Use (Neutral/Technical) |
| :--- | :--- |
| Easy, Simple, Magic | Deterministic, Automatic, Logic-driven |
| Fast, Speedy | Optimized, High-performance, Low-overhead |
| Remembers, Thinks | Persists, Caches, Tracks |
| Makes sure, Ensures | Enforces, Validates, Synchronizes |
| Great way to... | Recommended for..., When to use:... |

## Module-Level Documentation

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

## TSDoc Patterns (Public API)

All public-facing APIs **MUST** include TSDoc with a single-line summary, `When to use:`, `@example`, and non-obvious `@param` / `@returns` / `@throws`:

```typescript
/**
 * [One-line summary of role]
 *
 * When to use:
 * - [Required scenario]
 *
 * @param name [Required if type alone doesn't convey intent. No dash `-` separator.]
 * @returns [Required if non-obvious]
 * @throws {ErrorType} [Required if applicable]
 *
 * @example
 * const source = atom(0);
 * effect(() => console.log(source.value));
 */
```

- **No-dash `@param`**: Write `@param options Configuration...`, never `@param options - Configuration...`.
- **`@remarks`**: Place long-form explanations, side effects, and warnings here so the primary summary stays one line.
- **`@defaultValue`**: Specify fallback/default values on optional properties or parameters.
- **Polymorphic inputs**: Document accepted forms (e.g., `Logic: Polymorphic Input` for raw values, atoms, or getters).
- **`@public` vs `@internal`**: Use `@public` explicitly in type files (`types.ts`, `.d.ts`) for doc-generator entry points. Use `@internal` for cross-module contributor members (omits `@example`), but **never** on types referenced by `@public` members (breaks `.d.ts` bundling).
- **`@deprecated` (Reserved)**: Include `since` version, removal version, and replacement/migration path.

## Comment Prefixes (Contributors)

Place prefixes in `// Prefix: ...` (line-specific) or `* Prefix: ...` (block/API-level), ordered by safety priority when multiple apply:

$$\text{Security} \succ \text{Caution} \succ \text{Constraint} \succ \text{Logic} \succ \text{Optimization} \succ \text{Reason}$$

- **`Security:`**: XSS mitigation, DOM clobbering prevention, or sensitive data handling.
- **`Caution:`**: Fragile code prone to regressions, tricky side effects, or potential glitches.
- **`Constraint:`**: Hard requirements or limits (e.g., call ordering, max depth).
- **`Logic:`**: Intent or mechanics behind complex transitions, bitmasking, or non-linear branching.
- **`Optimization:`**: Performance complexity, monomorphic access, batching, or diffing strategies.
- **`Reason:`**: Rationale behind a non-obvious constant, value, or design choice.

## Lifecycle & Concurrency Standards

Async logic and DOM lifecycles must document:

1. **Cleanup Mechanism**: How timers, observers, and listeners are released.
2. **Concurrency Control**: How out-of-order resolutions or races are handled (e.g., session/epoch tracking).
3. **Teardown Order**: Any required destruction sequence.

## TODO & FIXME Standards (Reserved)

Every `TODO` or `FIXME` must reference an issue number or owner and state the exact resolution condition (e.g., `// TODO(#123): Remove fallback once Node 22+ is baseline.`).
