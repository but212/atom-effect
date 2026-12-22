# Contributing Guide

Contributions to `@but212/atom-effect` are welcome. To avoid duplicating repository configuration, this guide delegates technical setup, architecture, and style rules to their single sources of truth.

## Getting Started & Scripts

Runtime requirements (`engines`, `packageManager`) and all workspace commands (`pnpm install`, `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm bench`) are defined in [package.json](./package.json).

Pull requests must pass all checks enforced by [ci.yml](./.github/workflows/ci.yml).

## Architecture & Conventions

- **Monorepo Structure & Validation Protocol**: [AGENTS.md](./AGENTS.md)
- **Core Runtime & V8 Invariants**: [context.md](./context.md)
- **Git, Naming, Documentation & Markdown Rules**: [docs/convention.md](./docs/convention.md)

## Contribution Policy

- **API Stability**: Discuss public API changes in an issue before opening a pull request.
- **Releases**: Automated via [publish.yml](./.github/workflows/publish.yml).
