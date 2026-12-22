/**
 * @module AEJEffectRunner
 *
 * Responsibility:
 * Shared reactive effect execution boundary providing owner-scoped effect
 * batching, monotonic async race protection, disposal re-entrancy guards,
 * and consistent error isolation for all binding modules.
 */

import { effect, isAtom, isPromise, untracked } from '@but212/atom-effect';
import { debug } from '@/debug';
import { onCleanup } from '@/registry';
import type { AsyncReactiveValue } from '@/types';

interface BatchedTask {
  isReactive: boolean;
  run: () => void;
}

interface ActiveCollector {
  owner: Element;
  tasks: BatchedTask[];
}

let activeCollector: ActiveCollector | null = null;

/**
 * Resolves the current value of a source (atom, function, or static value).
 */
const getSourceValue = <T>(source: AsyncReactiveValue<T>): T | Promise<T> => {
  if (isAtom(source)) return source.value;
  if (typeof source === 'function') return (source as () => T | Promise<T>)();
  return source;
};

const isReactiveSource = (source: unknown): boolean =>
  isAtom(source) || typeof source === 'function';

/**
 * Logic: Monotonic Async Race Protection
 *
 * Strategy:
 * Assigns an incrementing ID to each update. If a promise resolves after a
 * newer update has started, the stale result is discarded to prevent UI flicker.
 *
 * @internal
 */
function createAsyncRunner<T>(element: Element, debugType: string, updater: (value: T) => void) {
  let activeVersion = 0;
  let isDisposed = false;
  let isCleanupRegistered = false;

  const runUpdate = (targetValue: T, isAsync: boolean) => {
    if (isDisposed) return;
    untracked(() => {
      try {
        updater(targetValue);
        debug.domUpdated(
          '[atom-binding]',
          element,
          isAsync ? `${debugType} (async)` : debugType,
          targetValue
        );
      } catch (error) {
        debug.error(
          '[atom-binding]',
          `Updater failed: "${debugType}"${isAsync ? '' : ' (static)'}`,
          error
        );
      }
    });
  };

  return (value: T | Promise<T>) => {
    const version = ++activeVersion;

    if (!isPromise(value)) {
      runUpdate(value, false);
      return;
    }

    if (!isCleanupRegistered) {
      onCleanup(element, () => {
        isDisposed = true;
      });
      isCleanupRegistered = true;
    }

    value.then(
      (resolved) => {
        if (version === activeVersion) {
          runUpdate(resolved, true);
        }
      },
      (error) => {
        if (version === activeVersion && !isDisposed) {
          debug.error('[atom-binding]', `Updater failed: "${debugType}"`, error);
        }
      }
    );
  };
}

function scheduleEffect(
  element: Element,
  hasReactive: boolean,
  name: string,
  run: () => void
): void {
  if (activeCollector && activeCollector.owner === element) {
    activeCollector.tasks.push({ isReactive: hasReactive, run });
    return;
  }
  if (hasReactive) {
    const fx = effect(run, { name });
    onCleanup(element, () => fx.dispose());
  } else {
    run();
  }
}

function registerEffect<T>(
  element: Element,
  hasReactive: boolean,
  collect: () => T | Promise<T>,
  updater: (value: T) => void,
  debugType: string
): void {
  const runner = createAsyncRunner(element, debugType, updater);
  scheduleEffect(element, hasReactive, debugType, () => runner(collect()));
}

/**
 * Establishes a reactive effect between a single source and a DOM element.
 * @internal
 */
export function registerReactiveEffect<T>(
  element: Element,
  source: AsyncReactiveValue<T>,
  updater: (value: T) => void,
  debugType: string
): void {
  registerEffect(
    element,
    isReactiveSource(source),
    () => getSourceValue(source),
    updater,
    debugType
  );
}

/**
 * Establishes a reactive effect between a map of sources and a DOM element.
 * @internal
 */
export function registerMapEffect<T>(
  element: Element,
  sourceMap: Record<string, AsyncReactiveValue<T>> | Map<string, AsyncReactiveValue<T>>,
  updater: (map: Map<string, T>) => void,
  debugType: string
): void {
  const entries =
    sourceMap instanceof Map ? Array.from(sourceMap.entries()) : Object.entries(sourceMap);

  const hasReactive = entries.some(([, source]) => isReactiveSource(source));

  const collect = () => {
    const resolvedMap = new Map<string, T>();
    const promises: Promise<void>[] = [];

    for (const [key, source] of entries) {
      const value = getSourceValue(source);

      if (isPromise(value)) {
        promises.push(
          (value as Promise<T>).then((resolvedValue) => {
            resolvedMap.set(key, resolvedValue);
          })
        );
      } else {
        resolvedMap.set(key, value as T);
      }
    }

    if (promises.length > 0) {
      return Promise.all(promises).then(() => resolvedMap);
    }
    return resolvedMap;
  };

  registerEffect(element, hasReactive, collect, updater, debugType);
}

/**
 * Batches reactive effects registered on the same `owner` element inside `collect`.
 * Effects registered on a different element (e.g., via a getter side-effect) are
 * NOT hijacked into the owner's batch.
 * @internal
 */
export function withBatchedEffects(element: Element, collect: () => void): void {
  const tasks: BatchedTask[] = [];
  const previousCollector = activeCollector;
  activeCollector = { owner: element, tasks };
  try {
    collect();
  } finally {
    activeCollector = previousCollector;
  }

  if (tasks.length === 0) return;

  const hasReactive = tasks.some((task) => task.isReactive);

  // Constraint: Binding Isolation
  // A source that throws while being read must not stop its siblings, matching
  // the behavior of chained bindings that each own a separate effect.
  const runAll = () => {
    for (let i = 0; i < tasks.length; i++) {
      try {
        tasks[i]?.run();
      } catch (error) {
        debug.error('[atom-binding]', 'Updater failed: "batch"', error);
      }
    }
  };

  scheduleEffect(element, hasReactive, 'batch', runAll);
}
