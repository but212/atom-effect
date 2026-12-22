/**
 * @module AEJRegistry
 *
 * Responsibility:
 * Coordinates reactive lifecycle boundaries by wiring `cleanup-store`,
 * `shadow-traversal`, and `removal-observer` behind a unified acyclic facade.
 */

import { getRootNode } from '@/utils';
import {
  type CleanupOptions,
  type CleanupTask,
  hasBind,
  registerCleanupTask,
} from './cleanup-store';
import {
  configureAutoCleanup,
  disableAutoCleanup,
  disposeObservedNode,
  enableAutoCleanup,
  ensureAutoCleanupScheduled,
  preserveDetached,
  preserveDuringRemoval,
  withRemovalBatch,
} from './removal-observer';
import {
  cleanupDescendants as cleanupShadowDescendants,
  cleanupTree as cleanupShadowTree,
  registerShadowChain,
} from './shadow-traversal';

export {
  configureAutoCleanup,
  disableAutoCleanup,
  enableAutoCleanup,
  hasBind,
  preserveDetached,
  preserveDuringRemoval,
  withRemovalBatch,
};

/**
 * Registers a generic cleanup callback for manual resource management.
 * @internal
 */
export function onCleanup(
  element: Element,
  cleanupFunction: CleanupTask,
  options?: CleanupOptions
): () => void {
  ensureAutoCleanupScheduled();
  registerShadowChain(getRootNode(element));
  return registerCleanupTask(element, cleanupFunction, options);
}

/**
 * Registers a component teardown callback that runs before element cleanup tasks.
 * @internal
 */
export function setTeardown(element: Element, teardown: () => void): void {
  onCleanup(element, teardown, {
    prepend: true,
    errorPrefix: '[atom-mount]',
    formatErrorMessage: (selector) =>
      selector ? `Cleanup error in <${selector}>` : 'Cleanup error',
  });
}

/**
 * Disposes of all reactive resources associated with a single node.
 *
 * @param node The node to clean up.
 */
export function cleanup(node: Node): void {
  disposeObservedNode(node);
}

/**
 * Efficiently cleans up reactive bindings within a DOM subtree.
 */
export function cleanupDescendants(root: Element | DocumentFragment | ShadowRoot): void {
  cleanupShadowDescendants(root, disposeObservedNode);
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 * @internal
 */
export function cleanupTree(node: Node): void {
  cleanupShadowTree(node, disposeObservedNode);
}
