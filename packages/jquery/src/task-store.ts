/**
 * @module AEJTaskStore
 *
 * Responsibility:
 * Pure WeakMap-backed per-element cleanup task storage with prepend/append
 * teardown ordering and DOM-clobbering-safe class markers. Contains zero
 * MutationObserver or Shadow DOM side effects.
 */

import { getNodeType, hasClass, removeClass, safeAddClass } from '@/dom-guard';

/** @internal */
export type CleanupTask = () => void;

/** Marker class used to identify elements with active reactive bindings. @internal */
export const MARK_BOUND = '_aes-bound';

const nodeTasks = new WeakMap<Element, CleanupTask[]>();

/** Removes all tasks and the bound marker class from an element. */
function clearNodeTasks(element: Element): void {
  nodeTasks.delete(element);
  if (hasClass(element, MARK_BOUND)) removeClass(element, MARK_BOUND);
}

/**
 * Registers a cleanup task on an element's WeakMap storage without triggering
 * observer scheduling, shadow-chain registration, or error formatting.
 * @internal
 */
export function registerCleanupTask(
  element: Element,
  task: CleanupTask,
  prepend = false
): () => void {
  let tasks = nodeTasks.get(element);
  const isNew = tasks === undefined;
  if (!tasks) {
    tasks = [];
    nodeTasks.set(element, tasks);
  }
  if (prepend) {
    tasks.unshift(task);
  } else {
    tasks.push(task);
  }
  if (isNew) {
    safeAddClass(element, MARK_BOUND, () => nodeTasks.has(element));
  }
  return () => {
    if (nodeTasks.get(element) !== tasks) return;
    const index = tasks.indexOf(task);
    if (index === -1) return;
    tasks.splice(index, 1);
    if (tasks.length !== 0) return;
    clearNodeTasks(element);
  };
}

/** Determines if an element has any active bindings. @internal */
export function hasBind(element: Element): boolean {
  return nodeTasks.has(element);
}

/**
 * Disposes all cleanup tasks stored on a single node without detaching
 * MutationObserver roots.
 * @internal
 */
export function disposeNodeTasks(node: Node): void {
  if (getNodeType(node) !== 1) return;
  const element = node as Element;
  const tasks = nodeTasks.get(element);

  clearNodeTasks(element);

  if (tasks) {
    for (let i = 0; i < tasks.length; i++) {
      tasks[i]?.();
    }
    tasks.length = 0;
  }
}
