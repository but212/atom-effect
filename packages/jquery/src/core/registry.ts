/**
 * @module AEJRegistry
 *
 * Responsibility:
 * Central engine for reactive resource tracking and deterministic memory
 * management. Coordinates the lifecycle of effects and component state
 * through a combination of WeakMap storage and MutationObserver safety nets.
 */

import {
  getLocalName,
  getNodeType,
  getParentNode,
  getRootNode,
  getSelector,
  isNodeConnected,
  nodeContains,
  queryElement,
} from '@/utils';
import { debug } from '@/utils/debug';

type CleanupRoot = Element | ShadowRoot | DocumentFragment;
type CleanupTask = () => void;

// HTML's built-in attachShadow() hosts; autonomous custom elements are also eligible.
const SHADOW_HOST_TAGS = new Set([
  'article',
  'aside',
  'blockquote',
  'body',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'main',
  'nav',
  'p',
  'section',
  'span',
]);

function isShadowRoot(node: Node): node is ShadowRoot {
  return getNodeType(node) === 11 && 'host' in node;
}

function containsIncludingShadow(ancestor: Node, node: Node): boolean {
  let current = node;
  while (!nodeContains(ancestor, current)) {
    const root = getRootNode(current);
    if (!isShadowRoot(root)) return false;
    current = root.host;
  }
  return true;
}

/** Marker class used to identify elements with active reactive bindings. @internal */
const MARK_BOUND = '_aes-bound';
/** Marker class used to identify elements hosting managed ShadowRoots. @internal */
const MARK_SHADOW = '_aes-has-shadow';

interface NodeState {
  shadowRoot?: ShadowRoot;
  tasks?: CleanupTask[] | undefined;
}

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

/** Internal WeakMap for Single Source of Truth */
const nodeStates = new WeakMap<Node, NodeState>();
const autoCleanupRoots = new Map<Node, ObservedRoot>();
const preservedRemovals = new WeakMap<MutationRecord, Set<Node>>();
const bufferedRemovals = new WeakMap<readonly MutationRecord[], BufferedRemovals>();
const pendingShadowMarkers = new Set<Element>();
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

function getState(node: Node): NodeState {
  let state = nodeStates.get(node);
  if (!state) {
    state = {};
    nodeStates.set(node, state);
  }
  return state;
}

/** Takes a snapshot for synchronous detach tracking, without dropping observer notifications. */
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
    // The signal is detached and its characterData record is not dispatched to subscribers.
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

  // Small subtrees can look up candidates directly; for a large subtree, cap the
  // walk at the number of candidates and use containment checks for the rest.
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

  // No cross-boundary candidate can belong to a tree with only known roots or non-hosts.
  if (!mayHideClosedRoot) return;
  // A candidate can enter an unregistered closed root without queuing another record.
  for (const candidate of byNode.keys()) {
    // Recheck parentage: a disconnected callback can move a pending removal into a closed root.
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
    // A pending or delivering removal may need per-target move reconciliation.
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
        // removeChild queues its record before any disconnected callbacks run.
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

  // The journal only selects a fast path. Extra DOM changes (including custom-element
  // callbacks) fall back to every original observer, using its exact pre-removal cursor.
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

  // Overlapping roots receive distinct records for the same DOM mutation.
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
      // A native move into a closed root must remain reachable when its host is removed.
      registerMovedShadowAncestors(node as Element);
      return;
    }
    if (preservedRemovals.get(record)?.has(node)) return;
    cleanupTree(node);
  };
  const observer = new MutationObserver((records) =>
    deliverRemovals(entry, records, onNodeRemoved)
  );
  observer.observe(root, { childList: true, subtree: true });
  entry.observer = observer;

  autoCleanupRoots.set(root, entry);
}

function registerMovedShadowAncestors(element: Element): void {
  const root = getRootNode(element);
  if (!isShadowRoot(root)) return;

  const state = nodeStates.get(element);
  let isManaged = Boolean(
    state?.tasks !== undefined ||
      state?.shadowRoot ||
      autoCleanupRoots.has(element) ||
      queryElement(element, `.${MARK_BOUND}, .${MARK_SHADOW}`)
  );
  if (!isManaged) {
    for (const host of pendingShadowMarkers) {
      if (nodeContains(element, host)) {
        isManaged = true;
        break;
      }
    }
  }
  if (isManaged) registerShadowChain(root);
}

function registerShadowChain(initialRoot: Node): void {
  for (let root = initialRoot; isShadowRoot(root); root = getRootNode(root.host)) {
    const host = root.host;
    if (getShadow(host) !== root || !host.classList.contains(MARK_SHADOW)) {
      getState(host).shadowRoot = root;
      markHost(host);
    }
  }
}

/**
 * Adds a CSS marker, retrying in a microtask if the class write throws.
 */
function safeMark(element: Element, className: string): void {
  try {
    element.classList.add(className);
  } catch {
    queueMicrotask(() => {
      if (hasBind(element) || getShadow(element)) {
        element.classList.add(className);
      }
    });
  }
}

function markHost(host: Element): void {
  if (pendingShadowMarkers.has(host)) return;
  if (isNodeConnected(host)) {
    safeMark(host, MARK_SHADOW);
    return;
  }

  // The browser rejects attributes on a newly constructed custom element after its constructor returns.
  pendingShadowMarkers.add(host);
  queueMicrotask(() => {
    pendingShadowMarkers.delete(host);
    safeMark(host, MARK_SHADOW);
  });
}

function getShadow(host: Element): ShadowRoot | null {
  return host.shadowRoot ?? nodeStates.get(host)?.shadowRoot ?? null;
}

function prepareBinding(element: Element): { state: NodeState; isNew: boolean } {
  ensureAutoCleanupScheduled();
  registerShadowChain(getRootNode(element));

  const state = getState(element);
  const isNew = state.tasks === undefined;
  return { state, isNew };
}

/**
 * Registers a component teardown callback that runs before element cleanup tasks.
 * @internal
 */
export function setTeardown(element: Element, teardown: () => void): void {
  onCleanup(element, teardown, { prepend: true, errorPrefix: '[atom-mount]' });
}

/**
 * Registers a generic cleanup callback for manual resource management.
 * @internal
 */
export function onCleanup(
  element: Element,
  cleanupFunction: CleanupTask,
  options?: { prepend?: boolean; errorPrefix?: string }
): () => void {
  const selector = getSelector(element);
  const errorPrefix = options?.errorPrefix ?? '[atom-binding]';
  const task: CleanupTask = () => {
    try {
      cleanupFunction();
    } catch (error) {
      const errorMessage =
        errorPrefix === '[atom-mount]'
          ? selector
            ? `Cleanup error in <${selector}>`
            : 'Cleanup error'
          : selector
            ? `Binding cleanup error: ${selector}`
            : 'Binding cleanup error';
      debug.error(errorPrefix, errorMessage, error);
    }
  };
  const { state, isNew } = prepareBinding(element);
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
  if (isNew) safeMark(element, MARK_BOUND);
  return () => {
    const index = tasks.indexOf(task);
    if (index === -1) return;
    tasks.splice(index, 1);
    const current = nodeStates.get(element);
    if (current?.tasks !== tasks || tasks.length !== 0) return;
    if (current.shadowRoot) current.tasks = undefined;
    else nodeStates.delete(element);
    if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);
  };
}

/** Determines if an element has any active bindings. */
export function hasBind(element: Element): boolean {
  const state = nodeStates.get(element);
  return Boolean(state && state.tasks !== undefined);
}

/**
 * Disposes of all reactive resources associated with a single node.
 *
 * @param node The node to clean up.
 */
export function cleanup(node: Node): void {
  const state = nodeStates.get(node);
  const observed = autoCleanupRoots.get(node);
  if (observed) {
    if (removalBatch) removalBatch.invalid = true;
    disconnectObserver(observed);
    autoCleanupRoots.delete(node);
  }

  if (getNodeType(node) !== 1) {
    if (state && !state.shadowRoot) {
      nodeStates.delete(node);
    }
    return;
  }
  const element = node as Element;

  const tasks = state?.tasks;

  if (state && !state.shadowRoot) {
    nodeStates.delete(node);
  } else if (state) {
    state.tasks = undefined;
  }

  if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);

  if (tasks) {
    for (let i = 0; i < tasks.length; i++) {
      tasks[i]?.();
    }
    tasks.length = 0;
  }
}

/**
 * Efficiently cleans up reactive bindings within a DOM subtree.
 */
export function cleanupDescendants(root: Element | DocumentFragment | ShadowRoot): void {
  const isElementRoot = getNodeType(root) === 1;
  let boundNodes: Element[];
  let shadowNodes: Element[];

  if (isElementRoot) {
    const element = root as Element;
    const boundCol = element.getElementsByClassName(MARK_BOUND);
    const shadowCol = element.getElementsByClassName(MARK_SHADOW);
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
      cleanup(hostElement);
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
      cleanupTree(shadowRoot);
    }
  }
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 * @internal
 */
export function cleanupTree(node: Node): void {
  const nodeType = getNodeType(node);
  if (nodeType === 1 || nodeType === 11) {
    const root = node as Element | DocumentFragment | ShadowRoot;
    cleanupDescendants(root);

    // Shadow DOM trees must be cleaned recursively as they are
    // isolated from standard query selectors.
    if (nodeType === 1) {
      const shadowRoot = getShadow(node as Element);
      if (shadowRoot) {
        cleanupTree(shadowRoot);
      }
    }
  }
  cleanup(node);
}
