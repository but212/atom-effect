/**
 * @module AEJRemovalObserver
 *
 * Responsibility:
 * MutationObserver-backed automatic cleanup and synchronous jQuery removal
 * batch coordination.
 */

import {
  getLocalName,
  getNodeType,
  getParentNode,
  getRootNode,
  isNodeConnected,
  nodeContains,
} from '@/utils';
import { disposeNodeTasks } from './cleanup-store';
import {
  cleanupTree,
  containsIncludingShadow,
  getShadow,
  hasManagedShadowOrDescendant,
  isShadowRoot,
  registerShadowChain,
  SHADOW_HOST_TAGS,
} from './shadow-traversal';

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

  let budget = byNode.size;
  let mayHideClosedRoot = false;
  const roots = [target];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node: Node | null = root; node; node = walker.nextNode()) {
      if (getNodeType(node) !== 1) continue;
      if (node !== target) {
        if (budget-- === 0) {
          for (const candidate of byNode.keys()) {
            if (containsIncludingShadow(target, candidate)) preserve(candidate);
          }
          return;
        }
        preserve(node);
        if (byNode.size === 0) return;
      }
      const element = node as Element;
      const shadow = getShadow(element);
      if (shadow && isShadowRoot(shadow)) {
        roots.push(shadow);
      } else {
        const localName = getLocalName(element);
        if (localName.includes('-') || SHADOW_HOST_TAGS.has(localName)) {
          mayHideClosedRoot = true;
        }
      }
    }
  }

  if (!mayHideClosedRoot) return;
  for (const candidate of byNode.keys()) {
    if (getParentNode(candidate) === null) continue;
    const root = getRootNode(candidate);
    if (isShadowRoot(root) && containsIncludingShadow(target, root.host)) preserve(candidate);
  }
}

/** Amortizes observer snapshots for bulk removal of siblings from one parent. */
export function withRemovalBatch(run: () => void): void {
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
export function preserveDetached(target: Node, preserveSubtree: boolean): void {
  if (getNodeType(target) !== 1) return;
  for (const entry of autoCleanupRoots.values()) {
    preserveEntryMoves(entry, target, preserveSubtree);
  }
}

/** Skips the jQuery removal, but not later native removals of the same node. */
export function preserveDuringRemoval(
  target: Node,
  remove: () => void,
  preserveSubtree: boolean
): void {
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

/** @internal */
export function ensureAutoCleanupScheduled(): void {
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
    cleanupTree(node, disposeObservedNode);
  };
  const observer = new MutationObserver((records) =>
    deliverRemovals(entry, records, onNodeRemoved)
  );
  observer.observe(root, { childList: true, subtree: true });
  entry.observer = observer;

  autoCleanupRoots.set(root, entry);
}

/** Disconnects an observed root when its node is explicitly cleaned up. @internal */
export function cleanupObservedRoot(node: Node): void {
  const observed = autoCleanupRoots.get(node);
  if (!observed) return;
  if (removalBatch) removalBatch.invalid = true;
  disconnectObserver(observed);
  autoCleanupRoots.delete(node);
}

/** Disposes both observer registration and reactive cleanup tasks for a node. @internal */
export function disposeObservedNode(node: Node): void {
  cleanupObservedRoot(node);
  disposeNodeTasks(node);
}
