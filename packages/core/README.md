# @but212/atom-effect

[![npm version](https://img.shields.io/npm/v/@but212/atom-effect.svg)](https://www.npmjs.com/package/@but212/atom-effect)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
![ES2022+](https://img.shields.io/badge/target-ES2022%2B-blue)

The core reactive engine for `atom-effect`, implementing an epoch-based push-pull propagation graph with asynchronous orchestration.

## Installation

```bash
pnpm add @but212/atom-effect
```

> [!IMPORTANT]
> **Do not install `@but212/atom-effect@0.35.0`.** It depends on `@but212/atom-effect-utils@0.35.0`, which is not published to the npm registry, so `npm install` fails with a 404.
> **Downgrade to `0.34.1`** instead. It installs cleanly with no dependencies:
>
> ```bash
> npm install @but212/atom-effect@0.34.1
> ```

## Quick Start

```typescript
import { atom, computed, effect } from '@but212/atom-effect';

const count = atom(0);
const double = computed(() => count.value * 2); // lazy & cached

const handle = effect(() => {
  console.log(`Count: ${count.value}, Double: ${double.value}`);
  return () => console.log('Cleaning up...'); // optional cleanup before re-run or disposal
});

count.value++; // Triggers cleanup -> "Count: 1, Double: 2"
console.log(count.peek()); // Read without tracking

handle.dispose();
```

## Utilities & Control Flow

### `untracked(fn)`

Reads reactive values without subscribing:

```typescript
import { atom, effect, untracked } from '@but212/atom-effect';

const formData = atom({ name: 'Alice' });
const submitTrigger = atom(0);

effect(() => {
  submitTrigger.value;
  const data = untracked(() => formData.value);
  api.submit(data);
});
```

### `batch(fn)`

Groups synchronous updates into one notification cycle:

```typescript
import { atom, batch } from '@but212/atom-effect';

const x = atom(0);
const y = atom(0);

batch(() => {
  x.value = 1;
  y.value = 2;
});
```

## Async Computeds

`computed` supports `async` functions with `pendingValue` as a synchronous fallback while pending and `errorFallback` for errors:

```typescript
import { atom, computed, effect } from '@but212/atom-effect';

const userId = atom(1);

const userProfile = computed(
  async () => {
    const currentId = userId.value;
    const res = await fetch(`/api/user/${currentId}`);
    if (!res.ok) throw new Error('Fetch failed');
    return res.json();
  },
  { pendingValue: { loading: true }, errorFallback: { loading: false, name: 'Unknown' } }
);

effect(() => {
  if (userProfile.lastError) {
    console.error(userProfile.lastError);
    return;
  }

  console.log(userProfile.value.loading ? 'Loading...' : `Hello ${userProfile.value.name}`);
});
```

## Lenses and State Composition

### `atomLens`

Creates two-way reactive path views with structural sharing:

```typescript
import { atom, atomLens } from '@but212/atom-effect';

const appState = atom({
  user: { name: 'Alice', theme: 'dark' },
  ui: { sidebarOpen: false },
});

const themeLens = atomLens(appState, 'user.theme');
themeLens.value = 'light';
```

#### Cloning Class Instances with `[LENS_CLONE]`

```typescript
import { atom, atomLens, LENS_CLONE } from '@but212/atom-effect';

class Counter {
  #count: number;
  label: string;

  constructor(count: number, label: string) {
    this.#count = count;
    this.label = label;
  }

  [LENS_CLONE]() {
    return new Counter(this.#count, this.label);
  }
}

const state = atom({ counter: new Counter(0, 'items') });
atomLens(state, 'counter.label').value = 'records';
```

### `mergeLenses`

- `mergeLenses(...lenses)`: Unified writable lens updated in one `batch`.

```typescript
import { atom, atomLens, mergeLenses } from '@but212/atom-effect';

const user = atom({ profile: { name: 'Alice' } });
const settings = atom({ config: { theme: 'dark' } });

const combined = mergeLenses(atomLens(user, 'profile'), atomLens(settings, 'config'));
combined.value = { name: 'Bob', theme: 'light' };
```

## Documentation

- [Architecture & Domain Context](../../context.md)
- [Benchmarks](./docs/BENCHMARKS.md)

## License

MIT © [Jeongil Suk](https://github.com/but212)
