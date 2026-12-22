/**
 * @module AEJRegistry
 *
 * Responsibility:
 * Orchestrates MutationObserver-backed automatic cleanup, synchronous removal
 * preservation transactions, and cleanup error isolation over the `task-store`
 * and `shadow-tree` boundaries.
 */

import { debug } from '@/debug';
import {
  getElementsByClassName,
  getNodeType,
  getParentNode,
  getRootNode,
  getSelector,
  isNodeConnected,
  nodeContains,
} from '@/dom-guard';
import {
  collectSubtreeMatches,
  containsIncludingShadow,
  getShadow,
  hasManagedShadowOrDescendant,
  isShadowRoot,
  MARK_SHADOW,
  pendingShadowMarkers,
  registerShadowChain,
} from '@/shadow-tree';
import {
  type CleanupTask,
  disposeNodeTasks,
  hasBind,
  MARK_BOUND,
  registerCleanupTask,
} from '@/task-store';

export { hasBind };

/**
 * Efficiently cleans up reactive bindings within a DOM subtree.
 */
function cleanupSubtreeDescendants(
  root: Element | DocumentFragment | ShadowRoot,
  onDisposeNode: (node: Node) => void
): void {
  const isElementRoot = getNodeType(root) === 1;
  let boundNodes: Element[];
  let shadowNodes: Element[];

  if (isElementRoot) {
    const element = root as Element;
    const boundCol = getElementsByClassName(element, MARK_BOUND);
    const shadowCol = getElementsByClassName(element, MARK_SHADOW);
    if (pendingShadowMarkers.size === 0 && boundCol.length === 0 && shadowCol.length === 0) {
      return;
    }
    boundNodes = boundCol.length > 0 ? Array.from(boundCol) : [];
    shadowNodes = shadowCol.length > 0 ? Array.from(shadowCol) : [];
  } else {
    if (pendingShadowMarkers.size === 0 && !root.querySelector(`.${MARK_BOUND}, .${MARK_SHADOW}`)) {
      return;
    }
    boundNodes = Array.from(root.querySelectorAll(`.${MARK_BOUND}`));
    shadowNodes = Array.from(root.querySelectorAll(`.${MARK_SHADOW}`));
  }

  for (let i = 0; i < boundNodes.length; i++) {
    const hostElement = boundNodes[i];
    if (hostElement) {
      onDisposeNode(hostElement);
    }
  }

  // Instead of a full-tree walk, we jump directly to hosts known to possess
  // managed ShadowRoots to perform recursive cleanup.
  let shadowHosts: Iterable<Element> = shadowNodes;
  if (pendingShadowMarkers.size > 0) {
    const hosts = new Set(shadowNodes);
    for (const host of pendingShadowMarkers) {
      if (host !== root && nodeContains(root, host)) hosts.add(host);
    }
    shadowHosts = hosts;
  }
  for (const host of shadowHosts) {
    const shadowRoot = getShadow(host);
    if (shadowRoot) {
      cleanupSubtree(shadowRoot, onDisposeNode);
    }
  }
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 */
function cleanupSubtree(node: Node, onDisposeNode: (node: Node) => void): void {
  const nodeType = getNodeType(node);
  if (nodeType === 1 || nodeType === 11) {
    const root = node as Element | DocumentFragment | ShadowRoot;
    cleanupSubtreeDescendants(root, onDisposeNode);

    // Shadow DOM trees must be cleaned recursively as they are
    // isolated from standard query selectors.
    if (nodeType === 1) {
      const shadowRoot = getShadow(node as Element);
      if (shadowRoot) {
        cleanupSubtree(shadowRoot, onDisposeNode);
      }
    }
  }
  onDisposeNode(node);
}

export type CleanupRoot = Element | ShadowRoot | DocumentFragment;

interface ObservedRoot {
  observer: MutationObserver | null;
  deliverySignal: Text | undefined;
  bufferedRecords: MutationRecord[] | undefined;
  activeRemovalDelivery: readonly MutationRecord[] | undefined;
}

interface RemovalCheckpoint {
  readonly root: Node;
  readonly entry: ObservedRoot;
  start: number;
}

interface BufferedRemovals {
  readonly byNode: Map<Node, MutationRecord[]>;
  indexed: number;
}

interface RemovalBatch {
  readonly journal: MutationObserver;
  readonly checkpoints: RemovalCheckpoint[];
  coverage?: { parent: Node; checkpoints: RemovalCheckpoint[] };
  active: boolean;
  invalid: boolean;
}

const autoCleanupRoots = new Map<Node, ObservedRoot>();
const preservedRemovals = new WeakMap<MutationRecord, Set<Node>>();
const bufferedRemovals = new WeakMap<readonly MutationRecord[], BufferedRemovals>();
let removalBatch: RemovalBatch | undefined;
let isAutoCleanupAllowed = true;
let isAutoCleanupScheduled = false;

function removesOnly(record: MutationRecord | undefined, parent: Node, target: Node): boolean {
  return (
    record?.target === parent &&
    record.removedNodes.length === 1 &&
    record.removedNodes[0] === target &&
    record.addedNodes.length === 0
  );
}

function collectPendingRecords(entry: ObservedRoot): readonly MutationRecord[] {
  const { observer } = entry;
  if (!observer) return [];

  const records = observer.takeRecords();
  if (records.length > 0) {
    let signal = entry.deliverySignal;
    entry.bufferedRecords ??= [];
    for (const record of records) {
      if (record.target !== signal) entry.bufferedRecords.push(record);
    }
    if (!signal) {
      signal = new Text();
      observer.observe(signal, { characterData: true });
      entry.deliverySignal = signal;
    }
    // Keep the already-queued native delivery alive after takeRecords() empties its queue.
    signal.data = '';
  }
  return entry.bufferedRecords ?? [];
}

function deliverRemovals(
  entry: ObservedRoot,
  records: MutationRecord[],
  onNodeRemoved: (node: Node, record: MutationRecord) => void
): void {
  const signal = entry.deliverySignal;
  const visible = signal ? records.filter((record) => record.target !== signal) : records;
  const mutations = entry.bufferedRecords?.concat(visible) ?? visible;
  entry.bufferedRecords = undefined;
  if (mutations.length === 0) return;
  entry.activeRemovalDelivery = mutations;
  try {
    for (const mutation of mutations) {
      if (mutation.type !== 'childList') continue;
      for (const node of mutation.removedNodes) {
        try {
          onNodeRemoved(node, mutation);
        } catch (error) {
          console.error('Error in onNodeRemoved callback:', error);
        }
      }
    }
  } finally {
    entry.activeRemovalDelivery = undefined;
  }
}

function disconnectObserver(entry: ObservedRoot): void {
  if (entry.observer) {
    entry.observer.disconnect();
    entry.observer = null;
  }
  entry.deliverySignal = undefined;
  entry.bufferedRecords = undefined;
}

function registerMovedShadowAncestors(element: Element): void {
  const root = getRootNode(element);
  if (!isShadowRoot(root)) return;
  if (hasManagedShadowOrDescendant(element, (node) => autoCleanupRoots.has(node))) {
    registerShadowChain(root);
  }
}

function preserveRemoval(record: MutationRecord, target: Node): void {
  let nodes = preservedRemovals.get(record);
  if (!nodes) {
    nodes = new Set();
    preservedRemovals.set(record, nodes);
  }
  nodes.add(target);
}

function preserveEarlierMoves(
  records: readonly MutationRecord[] | undefined,
  target: Node,
  preserveSubtree: boolean
): void {
  if (!records?.length) return;
  let index = bufferedRemovals.get(records);
  if (!index) {
    index = { byNode: new Map(), indexed: 0 };
    bufferedRemovals.set(records, index);
  }

  for (let i = index.indexed; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    for (const node of record.removedNodes) {
      if (getNodeType(node) !== 1 || preservedRemovals.get(record)?.has(node)) continue;
      const removals = index.byNode.get(node);
      if (removals) removals.push(record);
      else index.byNode.set(node, [record]);
    }
  }
  index.indexed = records.length;

  const { byNode } = index;
  const preserve = (node: Node) => {
    const removals = byNode.get(node);
    if (!removals) return;
    for (const record of removals) preserveRemoval(record, node);
    byNode.delete(node);
    // A moved subtree must still be reachable by cleanup after reattachment.
    if (preserveSubtree) registerMovedShadowAncestors(node as Element);
  };
  preserve(target);
  if (!preserveSubtree || byNode.size === 0 || getNodeType(target) !== 1) return;

  collectSubtreeMatches(target, byNode, preserve);
}

/** Amortizes observer snapshots for bulk removal of siblings from one parent. */
function withRemovalBatch(run: () => void): void {
  if (removalBatch || autoCleanupRoots.size < 2) {
    run();
    return;
  }

  const checkpoints: RemovalCheckpoint[] = [];
  for (const [root, entry] of autoCleanupRoots) {
    const records = collectPendingRecords(entry);
    if (entry.activeRemovalDelivery || records.some((record) => record.removedNodes.length > 0)) {
      run();
      return;
    }
    checkpoints.push({ root, entry, start: records.length });
  }

  const journal = new MutationObserver(() => {});
  for (const { root } of checkpoints) journal.observe(root, { childList: true, subtree: true });
  removalBatch = { journal, checkpoints, active: false, invalid: false };
  try {
    run();
  } finally {
    removalBatch = undefined;
    journal.disconnect();
  }
}

function preserveFromCheckpoints(
  checkpoints: RemovalCheckpoint[],
  parent: Node,
  target: Node
): void {
  for (const checkpoint of checkpoints) {
    const records = collectPendingRecords(checkpoint.entry);
    for (let i = checkpoint.start; i < records.length; i++) {
      const record = records[i];
      if (record && removesOnly(record, parent, target)) {
        preserveRemoval(record, target);
        break;
      }
    }
    checkpoint.start = records.length;
  }
}

function tryBatchedRemoval(parent: Node, target: Node, remove: () => void): boolean {
  const batch = removalBatch;
  if (!batch || batch.invalid) return false;
  if (
    batch.active ||
    (batch.coverage && batch.coverage.parent !== parent) ||
    batch.journal.takeRecords().length > 0
  ) {
    batch.invalid = true;
    return false;
  }
  batch.coverage ??= {
    parent,
    checkpoints: batch.checkpoints.filter(({ root }) => nodeContains(root, parent)),
  };

  batch.active = true;
  try {
    remove();
  } finally {
    batch.active = false;
    const records = batch.journal.takeRecords();
    if (records.length !== 1 || !removesOnly(records[0], parent, target)) batch.invalid = true;
    preserveFromCheckpoints(
      batch.invalid ? batch.checkpoints : batch.coverage.checkpoints,
      parent,
      target
    );
  }
  return true;
}

function preserveEntryMoves(
  entry: ObservedRoot,
  target: Node,
  preserveSubtree: boolean
): readonly MutationRecord[] {
  const records = collectPendingRecords(entry);
  preserveEarlierMoves(entry.activeRemovalDelivery, target, preserveSubtree);
  preserveEarlierMoves(records, target, preserveSubtree);
  return records;
}

/** Preserves pending removals of a target that was already parentless at detach entry. */
function preserveDetached(target: Node, preserveSubtree: boolean): void {
  if (getNodeType(target) !== 1) return;
  for (const entry of autoCleanupRoots.values()) {
    preserveEntryMoves(entry, target, preserveSubtree);
  }
}

/** Skips the jQuery removal, but not later native removals of the same node. */
function preserveDuringRemoval(target: Node, remove: () => void, preserveSubtree: boolean): void {
  const parent = getParentNode(target);
  if (!parent || autoCleanupRoots.size === 0) {
    remove();
    return;
  }
  if (tryBatchedRemoval(parent, target, remove)) return;

  const checkpoints = Array.from(autoCleanupRoots, ([root, entry]) => ({
    root,
    entry,
    start: preserveEntryMoves(entry, target, preserveSubtree).length,
  }));
  try {
    remove();
  } finally {
    preserveFromCheckpoints(checkpoints, parent, target);
  }
}

/** Disconnects an observed root when its node is explicitly cleaned up. */
function cleanupObservedRoot(node: Node): void {
  const observed = autoCleanupRoots.get(node);
  if (!observed) return;
  if (removalBatch) removalBatch.invalid = true;
  disconnectObserver(observed);
  autoCleanupRoots.delete(node);
}

/** Disposes both observer registration and reactive cleanup tasks for a node. */
function disposeObservedNode(node: Node): void {
  cleanupObservedRoot(node);
  disposeNodeTasks(node);
}

/**
 * Coordinates pending-removal preservation, optional teardown, and batched
 * observer checkpoints for jQuery `.remove()` / `.detach()` calls.
 * @internal
 */
export function runRemovalTransaction(
  targets: ArrayLike<Node>,
  shouldCleanup: boolean,
  removeTarget: (target: Node) => void
): void {
  // Account for pending removals before any teardown or disconnected callback can
  // remove a later target. An earlier removal must not dispose a replacement binding.
  for (let i = 0; ; i++) {
    const target = targets[i];
    if (target == null) break;
    if (!getParentNode(target)) preserveDetached(target, !shouldCleanup);
  }
  if (shouldCleanup && targets[1] != null) {
    // Tear down every target before a disconnected callback can reach a later target.
    for (let i = 0; ; i++) {
      const target = targets[i];
      if (target == null) break;
      cleanupTree(target);
    }
  }

  const remove = () => {
    // Match jQuery's indexed iteration: callbacks can change length during removal.
    for (let i = 0; ; i++) {
      const target = targets[i];
      if (target == null) break;
      // A callback may have installed new bindings since the initial pass.
      if (shouldCleanup) cleanupTree(target);
      preserveDuringRemoval(target, () => removeTarget(target), !shouldCleanup);
    }
  };
  if (targets.length > 1) withRemovalBatch(remove);
  else remove();
}

/** Configures auto-cleanup behavior during library initialization. @internal */
export function configureAutoCleanup(autoCleanup: boolean | { root: CleanupRoot }): void {
  disableAutoCleanup();
  isAutoCleanupAllowed = autoCleanup !== false;
  if (autoCleanup !== false) {
    const root = typeof autoCleanup === 'object' ? autoCleanup.root : document.body;
    if (root) {
      isAutoCleanupScheduled = true;
      enableAutoCleanup(root);
    }
  }
}

/** Disconnects all auto-cleanup observers without changing jQuery patches. */
export function disableAutoCleanup(): void {
  if (removalBatch) removalBatch.invalid = true;
  for (const entry of autoCleanupRoots.values()) disconnectObserver(entry);
  autoCleanupRoots.clear();
  isAutoCleanupScheduled = false;
}

function ensureAutoCleanupScheduled(): void {
  if (!isAutoCleanupAllowed || isAutoCleanupScheduled || typeof document === 'undefined') {
    return;
  }

  if (document.body) {
    isAutoCleanupScheduled = true;
    enableAutoCleanup(document.body);
    return;
  }

  const initCleanup = () => {
    if (document.body && !isAutoCleanupScheduled) {
      isAutoCleanupScheduled = true;
      enableAutoCleanup(document.body);
    }
    if (isAutoCleanupScheduled) {
      document.removeEventListener('DOMContentLoaded', initCleanup);
    }
  };
  document.addEventListener('DOMContentLoaded', initCleanup);
  queueMicrotask(initCleanup);
}

/** Adds an auto-cleanup observer without replacing existing roots. */
export function enableAutoCleanup(root: CleanupRoot): void {
  if (autoCleanupRoots.has(root)) return;
  if (removalBatch) removalBatch.invalid = true;

  registerShadowChain(getRootNode(root));
  const entry: ObservedRoot = {
    observer: null,
    deliverySignal: undefined,
    bufferedRecords: undefined,
    activeRemovalDelivery: undefined,
  };
  const onNodeRemoved = (node: Node, record: MutationRecord) => {
    if (getNodeType(node) !== 1) return;
    let inObservedTree = false;
    for (const observedRoot of autoCleanupRoots.keys()) {
      if (observedRoot !== node && containsIncludingShadow(observedRoot, node)) {
        inObservedTree = true;
        break;
      }
    }
    if (isNodeConnected(node) || inObservedTree) {
      registerMovedShadowAncestors(node as Element);
      return;
    }
    if (preservedRemovals.get(record)?.has(node)) return;
    cleanupSubtree(node, disposeObservedNode);
  };
  const observer = new MutationObserver((records) =>
    deliverRemovals(entry, records, onNodeRemoved)
  );
  observer.observe(root, { childList: true, subtree: true });
  entry.observer = observer;

  autoCleanupRoots.set(root, entry);
}

function registerWithErrorBoundary(
  element: Element,
  cleanupFunction: CleanupTask,
  prepend: boolean,
  errorPrefix: string,
  formatErrorMessage: (selector: string) => string
): () => void {
  ensureAutoCleanupScheduled();
  registerShadowChain(getRootNode(element));
  return registerCleanupTask(
    element,
    () => {
      try {
        cleanupFunction();
      } catch (error) {
        debug.error(errorPrefix, formatErrorMessage(getSelector(element)), error);
      }
    },
    prepend
  );
}

/**
 * Registers a generic cleanup callback for manual resource management.
 * @internal
 */
export function onCleanup(element: Element, cleanupFunction: CleanupTask): () => void {
  return registerWithErrorBoundary(element, cleanupFunction, false, '[atom-binding]', (sel) =>
    sel ? `Binding cleanup error: ${sel}` : 'Binding cleanup error'
  );
}

/**
 * Registers a component teardown callback that runs before element cleanup tasks.
 * @internal
 */
export function setTeardown(element: Element, teardown: () => void): void {
  registerWithErrorBoundary(element, teardown, true, '[atom-mount]', (sel) =>
    sel ? `Cleanup error in <${sel}>` : 'Cleanup error'
  );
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
  cleanupSubtreeDescendants(root, disposeObservedNode);
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 * @internal
 */
export function cleanupTree(node: Node): void {
  cleanupSubtree(node, disposeObservedNode);
}
