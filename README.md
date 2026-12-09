# atom-effect

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/but212/atom-effect)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
![ES2022+](https://img.shields.io/badge/target-ES2022%2B-blue)

A high-performance monorepo for reactive state management with asynchronous orchestration.

## Packages

| Package | Version | Role | Description |
| :--- | :--- | :--- | :--- |
| [@but212/atom-effect](./packages/core/README.md) | `0.35.0` | Core Engine | Core reactive primitives: `atom`, `computed`, and `effect`. |
| [@but212/atom-effect-jquery](./packages/jquery/README.md) | `0.35.0` | Adapter | Reactive DOM bindings and form synchronization for jQuery. |

## Development

See [Agent Guidelines](./AGENTS.md) for core workspace commands (`install`, `build`, `test`, `typecheck`, `lint`). Additional maintenance scripts:

```bash
# Run benchmarks to detect performance regressions
pnpm run bench

# Clean build artifacts and caches
pnpm run clean:build

# Remove all node_modules across the workspace
pnpm clean
```

## Documentation & Resources

- **Architecture & Context**: [Domain Context](./context.md)
- **Agent Guidelines**: [AGENTS.md](./AGENTS.md)
- **Contribution**: [Development Guidelines](./CONTRIBUTING.md)
- **Release History**: [Changelog](./CHANGELOG.md)

## License

MIT © [Jeongil Suk](https://github.com/but212)
