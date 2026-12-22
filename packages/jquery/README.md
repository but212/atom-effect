# @but212/atom-effect-jquery

[![npm version](https://img.shields.io/npm/v/@but212/atom-effect-jquery.svg)](https://www.npmjs.com/package/@but212/atom-effect-jquery)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
![ES2022+](https://img.shields.io/badge/target-ES2022%2B-blue)

Reactive DOM bindings and lifecycle layer for jQuery (`>= 4.0.0`), built on `@but212/atom-effect`.

## Installation

```bash
pnpm add @but212/atom-effect-jquery jquery
```

CDN (UMD):

```html
<script src="https://code.jquery.com/jquery-4.0.0.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@but212/atom-effect-jquery@0.36.0/dist/atom-effect-jquery.min.js"></script>
```

## Quick Start

```javascript
import $ from 'jquery';
import '@but212/atom-effect-jquery';

const count = $.atom(0);
const isWarningVisible = $.computed(() => count.value > 10);

$('#count-display').atomText(count);
$('#warning-msg').atomShow(isWarningVisible);
$('#btn-increment').on('click', () => count.value++);
```

## DOM Bindings

### Form Inputs (Two-Way)

Bind form controls bidirectionally via `.atomVal()` and `.atomChecked()`:

```javascript
const price = $.atom(9.99);

$('#price-input').atomVal(price, {
  parse: (str) => parseFloat(str) || 0,
  format: (value) => value.toFixed(2),
  debounce: 300,
});
```

### Grouped Bindings

Bind `text`, `html`, `class`, `css`, `attr`, `prop`, `show`, `hide`, `val`, `checked`, and `on` in one call via `.atomBind()`:

```javascript
$('#alert-box').atomBind({
  text: message,
  show: $.computed(() => message.value !== ''),
  class: { 'error-state': hasError },
});
```

### Reactive Lists

Reconcile array state with DOM nodes by key via `.atomList()`:

```javascript
const users = $.atom([
  { id: 1, name: 'Alice' },
  { id: 2, name: 'Bob' },
]);

$('ul').atomList(users, {
  key: (u) => u.id,
  render: (u) => `<li class="user-item"><span>${u.name}</span><button class="del">✕</button></li>`,
  bind: ($el, user) => $el.find('span').atomText(user.name),
  onAdd: ($el) => $el.hide().fadeIn(200),
  onRemove: ($el) => $el.fadeOut(200).promise(),
  events: {
    'click .del': (user) => removeUser(user.id),
  },
});
```

### Functional Components

Encapsulate DOM structure, local state, and teardown via `.atomMount()`:

```javascript
const UserCard = ($element, { userId }) => {
  const user = $.computed(async () => (await fetch(`/api/users/${userId}`)).json(), {
    pendingValue: null,
    errorFallback: null,
  });

  $element.atomBind({
    html: $.computed(() => `<h2>${user.value?.name ?? ''}</h2>`),
    class: { loading: $.computed(() => user.state === 'pending') },
  });

  return () => console.log('Component unmounted');
};

$('#card-root').atomMount(UserCard, { userId: 42 });
```

### Legacy Plugin Integration

Bridge plugins that lack standard `input` events using `$.effect()` and a change listener:

```javascript
const selectedTag = $.atom('react');
const $select = $('#tags').select2();

$.effect(() => {
  if ($select.val() !== selectedTag.value) {
    $select.val(selectedTag.value).trigger('change');
  }
});

$select.on('change', (e) => {
  selectedTag.value = e.target.value;
});
```

## Configuration and Debugging

Auto-initializes on `document.body` by default. Customize or disable with `$.initAEJ()` (subsequent calls replace the active configuration):

```javascript
$.initAEJ({
  patch: { lifecycle: true, events: false },
  autoCleanup: { root: myContainer },
});

// Manual mode
$.initAEJ({ patch: false, autoCleanup: false });
```

CDN builds expose the same entry points on the `AtomEffectJQuery` global (`initAEJ`, `enableAutoCleanup`, `disableAutoCleanup`, `enablejQueryOverrides`, `cleanup`).

Enable debug logging and element update highlighting via `$.debug.enabled = true`.

## Documentation

- [Architecture & Domain Context](../../context.md)
- [Core Engine README](../core/README.md)
- [Benchmarks](./docs/BENCHMARKS.md)

## License

MIT © [Jeongil Suk](https://github.com/but212)
