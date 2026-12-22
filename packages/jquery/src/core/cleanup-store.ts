/**
 * @module AEJCleanupStore
 *
 * Responsibility:
 * WeakMap-backed per-node cleanup task and shadow-root state storage.
 * Provides deterministic disposal without coupling to MutationObserver
 * scheduling or Shadow DOM traversal policies.
 */

import { getNodeType, getSelector } from '@/utils';
import { debug } from '@/utils/debug';

export type CleanupTask = () => void;

/** Marker class used to identify elements with active reactive bindings. @internal */
export const MARK_BOUND = '_aes-bound';
/** Marker class used to identify elements hosting managed ShadowRoots. @internal */
export const MARK_SHADOW = '_aes-has-shadow';

export interface NodeState {
  shadowRoot?: ShadowRoot;
  tasks?: CleanupTask[] | undefined;
}

export interface CleanupOptions {
  prepend?: boolean;
  errorPrefix?: string;
  formatErrorMessage?: (selector: string) => string;
}

const nodeStates = new WeakMap<Node, NodeState>();

/** @internal */
export function getNodeState(node: Node): NodeState | undefined {
  return nodeStates.get(node);
}

/** @internal */
export function ensureNodeState(node: Node): NodeState {
  let state = nodeStates.get(node);
  if (!state) {
    state = {};
    nodeStates.set(node, state);
  }
  return state;
}

/**
 * Adds a CSS marker, retrying in a microtask if the class write throws.
 * @internal
 */
export function safeMark(element: Element, className: string, shouldKeep: () => boolean): void {
  try {
    element.classList.add(className);
  } catch {
    queueMicrotask(() => {
      if (shouldKeep()) {
        element.classList.add(className);
      }
    });
  }
}

function clearNodeTasks(element: Element, state: NodeState | undefined): void {
  if (state) {
    if (state.shadowRoot) state.tasks = undefined;
    else nodeStates.delete(element);
  }
  if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);
}

/**
 * Registers a cleanup callback on an element's WeakMap state without
 * triggering observer scheduling or shadow-chain registration.
 * @internal
 */
export function registerCleanupTask(
  element: Element,
  cleanupFunction: CleanupTask,
  options?: CleanupOptions
): () => void {
  const selector = getSelector(element);
  const errorPrefix = options?.errorPrefix ?? '[atom-binding]';
  const formatErrorMessage =
    options?.formatErrorMessage ??
    ((sel: string) => (sel ? `Binding cleanup error: ${sel}` : 'Binding cleanup error'));

  const task: CleanupTask = () => {
    try {
      cleanupFunction();
    } catch (error) {
      debug.error(errorPrefix, formatErrorMessage(selector), error);
    }
  };

  const state = ensureNodeState(element);
  const isNew = state.tasks === undefined;
  let tasks = state.tasks;
  if (!tasks) {
    tasks = [];
    state.tasks = tasks;
  }
  if (options?.prepend) {
    tasks.unshift(task);
  } else {
    tasks.push(task);
  }
  if (isNew) {
    safeMark(element, MARK_BOUND, () => {
      const current = nodeStates.get(element);
      return Boolean(current && current.tasks !== undefined);
    });
  }
  return () => {
    const index = tasks.indexOf(task);
    if (index === -1) return;
    tasks.splice(index, 1);
    const current = nodeStates.get(element);
    if (current?.tasks !== tasks || tasks.length !== 0) return;
    clearNodeTasks(element, current);
  };
}

/** Determines if an element has any active bindings. */
export function hasBind(element: Element): boolean {
  const state = nodeStates.get(element);
  return Boolean(state && state.tasks !== undefined);
}

/**
 * Disposes all reactive resources stored on a single node without
 * detaching MutationObserver roots.
 * @internal
 */
export function disposeNodeTasks(node: Node): void {
  const state = nodeStates.get(node);

  if (getNodeType(node) !== 1) {
    if (state && !state.shadowRoot) {
      nodeStates.delete(node);
    }
    return;
  }
  const element = node as Element;
  const tasks = state?.tasks;

  clearNodeTasks(element, state);

  if (tasks) {
    for (let i = 0; i < tasks.length; i++) {
      tasks[i]?.();
    }
    tasks.length = 0;
  }
}
