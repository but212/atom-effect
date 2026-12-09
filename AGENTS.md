# Agent Guide: atom-effect

Operational mandates for AI agents working on the `atom-effect` monorepo.

## 1. Project Mission & Core Architecture

`atom-effect` is a high-performance reactive state management library optimized for V8. It ensures glitch-free asynchronous propagation with minimal memory overhead.

## 2. Monorepo Structure

- **`packages/core`**: The core reactive engine (Atoms, Computeds, Effects).
- **`packages/jquery`**: jQuery bindings with automatic lifecycle management and security sanitization.
- **`packages/utils`**: Functional primitives (`Result`, `SlotBuffer`) and internal type guards.
- **`packages/configs`**: Shared build and test configurations.

## 3. Core Commands

Execute from the root directory:

- **Setup**: `pnpm install`
- **Build**: `pnpm build` (Turbo-powered)
- **Test**: `pnpm test` (Vitest)
- **Lint/Format**: `pnpm lint` (Biome)
- **Type Check**: `pnpm typecheck`

## 4. Validation Protocol

Before completing any task, ensure:

1. **Zero Regressions**: `pnpm test` passes for all packages.
2. **Type Safety**: `pnpm typecheck` returns no errors.
3. **Style Consistency**: `pnpm lint` (Biome) is clean.

## 5. Operational Constraints

- **Security**: All DOM mutations in `packages/jquery` MUST use `sanitizeHtml`.
- **Purity**: Formulas in `computed()` MUST be idempotent and side-effect free.
- **Skill Authoring**: When authoring or modifying `SKILL.md`, frontmatter uses only single-line scalar strings or inline JSON arrays; never multiline block scalars (`|`, `>`) or indented list items.

## 6. Documentation Index

- **Project Context (architecture, mental model, runtime behavior)**: [context.md](./context.md) — Core, jQuery, Utils
- **jQuery Security Architecture**: [context.md §2.4](./context.md#24-security--sanitization-architecture)
- **jQuery Patterns & API**: [packages/jquery/README.md](./packages/jquery/README.md)
- **Conventions**: [docs/conventions/](./docs/conventions/) — `code_documentation_conventions.md`, `git_conventions.md`, `markdown_conventions.md`, `naming_conventions.md`
