/**
 * @module AEJRegistry
 *
 * Responsibility:
 * Central engine for reactive resource tracking and deterministic memory
 * management. Coordinates the lifecycle of effects and component state
 * through a combination of WeakMap storage and MutationObserver safety nets.
 */

import type { EffectObject } from '@but212/atom-effect';
import { SlotBuffer } from '@but212/atom-effect-utils';
import { SYSTEM_BINDING } from '@/constants';
import { getLocalName, getNodeType, getParentNode, getSelector, isNodeConnected } from '@/utils';
import { debug } from '@/utils/debug';

class AutoCleanupObserver {
  #observer: MutationObserver | null;
  #deliverySignal: Text | undefined;
  #bufferedRecords: MutationRecord[] | undefined;
  #activeRemovalDelivery: readonly MutationRecord[] | undefined;
  readonly #onNodeRemoved: (node: Node, record: MutationRecord) => void;

  constructor(root: Node, onNodeRemoved: (node: Node, record: MutationRecord) => void) {
    this.#onNodeRemoved = onNodeRemoved;
    this.#observer = new MutationObserver((records) => this.#deliver(records));
    this.#observer.observe(root, { childList: true, subtree: true });
  }

  /** Records already in delivery and therefore absent from takeRecords(). */
  get activeRemovalDelivery(): readonly MutationRecord[] | undefined {
    return this.#activeRemovalDelivery;
  }

  /** Takes a snapshot for synchronous detach tracking, without dropping observer notifications. */
  collectPendingRecords(): readonly MutationRecord[] {
    const observer = this.#observer;
    if (!observer) return [];

    const records = observer.takeRecords();
    if (records.length > 0) {
      let signal = this.#deliverySignal;
      this.#bufferedRecords ??= [];
      for (const record of records) {
        if (record.target !== signal) this.#bufferedRecords.push(record);
      }
      if (!signal) {
        signal = new Text();
        observer.observe(signal, { characterData: true });
        this.#deliverySignal = signal;
      }
      // Keep the already-queued native delivery alive after takeRecords() empties its queue.
      // The signal is detached and its characterData record is not dispatched to subscribers.
      signal.data = '';
    }
    return this.#bufferedRecords ?? [];
  }

  #deliver(records: MutationRecord[]): void {
    const signal = this.#deliverySignal;
    const visible = signal ? records.filter((record) => record.target !== signal) : records;
    const mutations = this.#bufferedRecords?.concat(visible) ?? visible;
    this.#bufferedRecords = undefined;
    if (mutations.length === 0) return;
    this.#activeRemovalDelivery = mutations;
    try {
      for (const mutation of mutations) {
        if (mutation.type !== 'childList') continue;
        for (const node of mutation.removedNodes) {
          try {
            this.#onNodeRemoved(node, mutation);
          } catch (error) {
            console.error('Error in onNodeRemoved callback:', error);
          }
        }
      }
    } finally {
      this.#activeRemovalDelivery = undefined;
    }
  }

  /** Disconnects the MutationObserver. */
  disconnect(): void {
    if (this.#observer) {
      this.#observer.disconnect();
      this.#observer = null;
    }
    this.#deliverySignal = undefined;
    this.#bufferedRecords = undefined;
  }
}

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
  const { contains, getRootNode } = Node.prototype;
  let current = node;
  while (!contains.call(ancestor, current)) {
    const root = getRootNode.call(current);
    if (!isShadowRoot(root)) return false;
    current = root.host;
  }
  return true;
}

/** Marker class used to identify elements with active reactive bindings. @internal */
const MARK_BOUND = '_aes-bound';
/** Marker class used to identify elements hosting managed ShadowRoots. @internal */
const MARK_SHADOW = '_aes-has-shadow';

/**
 * Logic: Lifecycle Metadata Contract
 * Represents the internal metadata for a bound element's reactive resources.
 * @internal
 */
interface BindingRecord {
  /**
   * A collection of individual cleanup tasks (e.g., effect disposals).
   * Optimization: Uses SlotBuffer to minimize heap allocations for small
   * collections (1-4 items), which represents the vast majority of use cases.
   */
  tasks?: SlotBuffer<CleanupTask>;
  /** Optional component-level teardown executed before element cleanup tasks. */
  teardown?: () => void;
}

/** Internal WeakMap for Single Source of Truth */
const nodeStates = new WeakMap<Node, NodeState>();

interface NodeState {
  shadowRoot?: ShadowRoot;
  record?: BindingRecord | undefined;
}

interface RemovalCheckpoint {
  readonly root: Node;
  readonly observer: AutoCleanupObserver;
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

function removesOnly(record: MutationRecord | undefined, parent: Node, target: Node): boolean {
  return (
    record?.target === parent &&
    record.removedNodes.length === 1 &&
    record.removedNodes[0] === target &&
    record.addedNodes.length === 0
  );
}

/**
 * Logic: Central Lifecycle Engine
 * Manages the mapping between DOM elements and their reactive resources.
 *
 * Logic: Memory Management
 * - WeakMap Storage: Avoids holding strong references to DOM elements.
 * - Mutation records scope cleanup suppression to a single observer delivery.
 * - Scoped Traversal: Employs CSS markers for high-speed tree disposal.
 *
 * @internal
 */
class BindingRegistry {
  readonly #autoCleanupRoots = new Map<Node, AutoCleanupObserver>();
  readonly #preservedRemovals = new WeakMap<MutationRecord, Set<Node>>();
  readonly #bufferedRemovals = new WeakMap<readonly MutationRecord[], BufferedRemovals>();
  readonly #pendingShadowMarkers = new Set<Element>();
  #removalBatch: RemovalBatch | undefined;
  #isAutoCleanupAllowed = true;
  #isAutoCleanupScheduled = false;

  #getState(node: Node): NodeState {
    let state = nodeStates.get(node);
    if (!state) {
      state = {};
      nodeStates.set(node, state);
    }
    return state;
  }

  #preserveRemoval(record: MutationRecord, target: Node): void {
    let nodes = this.#preservedRemovals.get(record);
    if (!nodes) {
      nodes = new Set();
      this.#preservedRemovals.set(record, nodes);
    }
    nodes.add(target);
  }

  #preserveEarlierMoves(
    records: readonly MutationRecord[] | undefined,
    target: Node,
    preserveSubtree: boolean
  ): void {
    if (!records?.length) return;
    let index = this.#bufferedRemovals.get(records);
    if (!index) {
      index = { byNode: new Map(), indexed: 0 };
      this.#bufferedRemovals.set(records, index);
    }

    for (let i = index.indexed; i < records.length; i++) {
      const record = records[i];
      if (!record) continue;
      for (const node of record.removedNodes) {
        if (getNodeType(node) !== 1 || this.#preservedRemovals.get(record)?.has(node)) continue;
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
      for (const record of removals) this.#preserveRemoval(record, node);
      byNode.delete(node);
      // A moved subtree must still be reachable by cleanup after reattachment.
      if (preserveSubtree) this.#registerMovedShadowAncestors(node as Element);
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
        const shadow = this.getShadow(element);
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
    const { getRootNode } = Node.prototype;
    for (const candidate of byNode.keys()) {
      // Recheck parentage: a disconnected callback can move a pending removal into a closed root.
      if (getParentNode(candidate) === null) continue;
      const root = getRootNode.call(candidate);
      if (isShadowRoot(root) && containsIncludingShadow(target, root.host)) preserve(candidate);
    }
  }

  /** Whether a cleanup observer covers this node as a descendant. @internal */
  isInObservedTree(node: Node): boolean {
    for (const root of this.#autoCleanupRoots.keys()) {
      if (root !== node && containsIncludingShadow(root, node)) return true;
    }
    return false;
  }

  /** Amortizes observer snapshots for bulk removal of siblings from one parent. */
  withRemovalBatch(run: () => void): void {
    if (this.#removalBatch || this.#autoCleanupRoots.size < 2) {
      run();
      return;
    }

    const checkpoints: RemovalCheckpoint[] = [];
    for (const [root, observer] of this.#autoCleanupRoots) {
      const records = observer.collectPendingRecords();
      // A pending or delivering removal may need per-target move reconciliation.
      if (
        observer.activeRemovalDelivery ||
        records.some((record) => record.removedNodes.length > 0)
      ) {
        run();
        return;
      }
      checkpoints.push({ root, observer, start: records.length });
    }

    const journal = new MutationObserver(() => {});
    for (const { root } of checkpoints) journal.observe(root, { childList: true, subtree: true });
    this.#removalBatch = { journal, checkpoints, active: false, invalid: false };
    try {
      run();
    } finally {
      this.#removalBatch = undefined;
      journal.disconnect();
    }
  }

  #preserveFromCheckpoints(checkpoints: RemovalCheckpoint[], parent: Node, target: Node): void {
    for (const checkpoint of checkpoints) {
      const records = checkpoint.observer.collectPendingRecords();
      for (let i = checkpoint.start; i < records.length; i++) {
        const record = records[i];
        if (record && removesOnly(record, parent, target)) {
          // removeChild queues its record before any disconnected callbacks run.
          this.#preserveRemoval(record, target);
          break;
        }
      }
      checkpoint.start = records.length;
    }
  }

  #tryBatchedRemoval(parent: Node, target: Node, remove: () => void): boolean {
    const batch = this.#removalBatch;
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
      checkpoints: batch.checkpoints.filter(({ root }) =>
        Node.prototype.contains.call(root, parent)
      ),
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
      this.#preserveFromCheckpoints(
        batch.invalid ? batch.checkpoints : batch.coverage.checkpoints,
        parent,
        target
      );
    }
    return true;
  }

  /** Preserves pending removals of a target that was already parentless at detach entry. */
  preserveDetached(target: Node, preserveSubtree: boolean): void {
    if (getNodeType(target) !== 1) return;
    for (const observer of this.#autoCleanupRoots.values()) {
      this.#preserveEarlierMoves(observer.activeRemovalDelivery, target, preserveSubtree);
      this.#preserveEarlierMoves(observer.collectPendingRecords(), target, preserveSubtree);
    }
  }

  isPreservedRemoval(node: Node, record: MutationRecord): boolean {
    return this.#preservedRemovals.get(record)?.has(node) ?? false;
  }

  /** Skips the jQuery removal, but not later native removals of the same node. */
  preserveDuringRemoval(target: Node, remove: () => void, preserveSubtree: boolean): void {
    const parent = getParentNode(target);
    if (!parent || this.#autoCleanupRoots.size === 0) {
      remove();
      return;
    }
    if (this.#tryBatchedRemoval(parent, target, remove)) return;

    // Overlapping roots receive distinct records for the same DOM mutation.
    const checkpoints = Array.from(this.#autoCleanupRoots, ([root, observer]) => {
      const records = observer.collectPendingRecords();
      this.#preserveEarlierMoves(observer.activeRemovalDelivery, target, preserveSubtree);
      this.#preserveEarlierMoves(records, target, preserveSubtree);
      return { root, observer, start: records.length };
    });
    try {
      remove();
    } finally {
      this.#preserveFromCheckpoints(checkpoints, parent, target);
    }
  }

  /** @internal */
  isAutoCleanupScheduled(): boolean {
    return this.#isAutoCleanupScheduled;
  }

  /** @internal */
  hasAutoCleanupRoot(root: Node): boolean {
    return this.#autoCleanupRoots.has(root);
  }

  /** @internal */
  allowAutoCleanup(allowed: boolean): void {
    this.#isAutoCleanupAllowed = allowed;
  }

  /** @internal */
  startAutoCleanup(root: CleanupRoot): void {
    this.#isAutoCleanupScheduled = true;
    this.enableAutoCleanup(root);
  }

  /** @internal */
  disableAutoCleanup(): void {
    if (this.#removalBatch) this.#removalBatch.invalid = true;
    for (const observer of this.#autoCleanupRoots.values()) observer.disconnect();
    this.#autoCleanupRoots.clear();
    this.#isAutoCleanupScheduled = false;
  }

  #ensureAutoCleanupScheduled(): void {
    if (
      !this.#isAutoCleanupAllowed ||
      this.#isAutoCleanupScheduled ||
      typeof document === 'undefined'
    ) {
      return;
    }

    if (document.body) {
      this.startAutoCleanup(document.body);
      return;
    }

    const initCleanup = () => {
      if (document.body && !this.#isAutoCleanupScheduled) this.startAutoCleanup(document.body);
      if (this.#isAutoCleanupScheduled) {
        document.removeEventListener('DOMContentLoaded', initCleanup);
      }
    };
    document.addEventListener('DOMContentLoaded', initCleanup);
    queueMicrotask(initCleanup);
  }

  /** @internal */
  enableAutoCleanup(root: CleanupRoot): void {
    if (this.#autoCleanupRoots.has(root)) return;
    if (this.#removalBatch) this.#removalBatch.invalid = true;

    this.registerShadowAncestors(root);
    const observer = new AutoCleanupObserver(root, (node, record) => {
      if (getNodeType(node) !== 1) return;
      if (isNodeConnected(node) || this.isInObservedTree(node)) {
        // A native move into a closed root must remain reachable when its host is removed.
        this.#registerMovedShadowAncestors(node as Element);
        return;
      }
      if (this.isPreservedRemoval(node, record)) return;
      this.cleanupTree(node);
    });

    this.#autoCleanupRoots.set(root, observer);
  }

  #disableAutoCleanupFor(root: Node): void {
    const observer = this.#autoCleanupRoots.get(root);
    if (observer) {
      if (this.#removalBatch) this.#removalBatch.invalid = true;
      observer.disconnect();
      this.#autoCleanupRoots.delete(root);
    }
  }

  /**
   * Registers a ShadowRoot to a host element for AEJ lifecycle tracking.
   *
   * @param host The host element.
   * @param shadowRoot The ShadowRoot (can be 'open' or 'closed').
   * @internal
   */
  registerShadow(host: Element, shadowRoot: ShadowRoot): void {
    this.#getState(host).shadowRoot = shadowRoot;
  }

  #hasManagedSubtree(element: Element): boolean {
    const state = nodeStates.get(element);
    if (
      state?.record ||
      state?.shadowRoot ||
      this.#autoCleanupRoots.has(element) ||
      Element.prototype.querySelector.call(element, `.${MARK_BOUND}, .${MARK_SHADOW}`)
    ) {
      return true;
    }
    for (const host of this.#pendingShadowMarkers) {
      if (Node.prototype.contains.call(element, host)) return true;
    }
    return false;
  }

  #registerMovedShadowAncestors(element: Element): void {
    const root = Node.prototype.getRootNode.call(element);
    if (isShadowRoot(root) && this.#hasManagedSubtree(element)) this.#registerShadowChain(root);
  }

  /** Makes a managed node reachable through its containing shadow hosts. @internal */
  registerShadowAncestors(node: Node): void {
    this.#registerShadowChain(Node.prototype.getRootNode.call(node));
  }

  #registerShadowChain(initialRoot: Node): void {
    const { getRootNode } = Node.prototype;
    for (let root = initialRoot; isShadowRoot(root); root = getRootNode.call(root.host)) {
      const host = root.host;
      if (this.getShadow(host) !== root || !host.classList.contains(MARK_SHADOW)) {
        this.registerShadow(host, root);
        this.markHost(host);
      }
    }
  }

  /**
   * Adds a CSS marker, retrying in a microtask if the class write throws.
   */
  #safeMark(element: Element, className: string): void {
    try {
      element.classList.add(className);
    } catch {
      queueMicrotask(() => {
        if (this.hasBind(element) || this.getShadow(element)) {
          element.classList.add(className);
        }
      });
    }
  }

  /**
   * Marks a host element to indicate it possesses a managed ShadowRoot.
   *
   * Optimization: This adds a CSS marker used by `cleanupDescendants` to
   * locate isolated Shadow DOM trees efficiently without full-tree traversal.
   *
   * @param host The host element to mark.
   * @internal
   */
  markHost(host: Element): void {
    if (this.#pendingShadowMarkers.has(host)) return;
    if (isNodeConnected(host)) {
      this.#safeMark(host, MARK_SHADOW);
      return;
    }

    // The browser rejects attributes on a newly constructed custom element after its constructor returns.
    this.#pendingShadowMarkers.add(host);
    queueMicrotask(() => {
      this.#pendingShadowMarkers.delete(host);
      this.#safeMark(host, MARK_SHADOW);
    });
  }

  /**
   * Retrieves the ShadowRoot for a host element, including tracked 'closed' roots.
   * @internal
   */
  getShadow(host: Element): ShadowRoot | null {
    return host.shadowRoot ?? nodeStates.get(host)?.shadowRoot ?? null;
  }

  /**
   * Logic: Record Resolution
   * Retrieves or initializes the metadata record for an element, ensuring
   * the auto-cleanup safety net is active before the first binding is applied.
   */
  #getOrCreateRecord(element: Element): { record: BindingRecord; isNew: boolean } {
    this.#ensureAutoCleanupScheduled();
    this.registerShadowAncestors(element);

    const state = this.#getState(element);
    let record = state.record;
    const isNew = !record;
    if (!record) {
      record = {};
      state.record = record;
    }
    return { record, isNew };
  }

  /** Logic: Task Aggregation @internal */
  #addCleanup(element: Element, task: CleanupTask): () => void {
    const { record, isNew } = this.#getOrCreateRecord(element);
    record.tasks ??= new SlotBuffer<CleanupTask>();
    record.tasks.push(task);
    if (isNew) this.#safeMark(element, MARK_BOUND);
    return () => {
      if (!record.tasks?.remove(task)) return;
      if (record.tasks.size !== 0 || record.teardown) return;
      const state = nodeStates.get(element);
      if (state?.record !== record) return;
      if (state.shadowRoot) state.record = undefined;
      else nodeStates.delete(element);
      if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);
    };
  }

  /**
   * Registers a component teardown callback that runs before element cleanup tasks.
   * @internal
   */
  setTeardown(element: Element, teardown: () => void): void {
    const { record, isNew } = this.#getOrCreateRecord(element);
    record.teardown = teardown;
    if (isNew) this.#safeMark(element, MARK_BOUND);
  }

  /**
   * Logic: Reactive Effect Tracking
   * Binds an effect to an element's lifecycle for deterministic disposal.
   *
   * Constraint: Deterministic Disposal
   * Ensures effects are released synchronously when the host is unmounted.
   */
  trackEffect(element: Element, effect: EffectObject): void {
    const selector = getSelector(element);
    this.#addCleanup(element, () => {
      try {
        effect.dispose();
      } catch (error) {
        debug.error(
          SYSTEM_BINDING.PREFIX,
          selector ? `Dispose error: ${selector}` : 'Dispose error',
          error
        );
      }
    });
  }

  /**
   * Logic: Lifecycle Hook
   * Registers a generic cleanup callback for manual resource management.
   * @internal
   */
  onCleanup(element: Element, cleanupFunction: CleanupTask): () => void {
    const selector = getSelector(element);
    return this.#addCleanup(element, () => {
      try {
        cleanupFunction();
      } catch (error) {
        debug.error(
          SYSTEM_BINDING.PREFIX,
          selector ? `Binding cleanup error: ${selector}` : 'Binding cleanup error',
          error
        );
      }
    });
  }

  /** Determines if an element has any active bindings. */
  hasBind(element: Element): boolean {
    return !!nodeStates.get(element)?.record;
  }

  /**
   * Disposes of all reactive resources associated with a single node.
   *
   * @param node The node to clean up.
   */
  cleanup(node: Node): void {
    const state = nodeStates.get(node);
    this.#disableAutoCleanupFor(node);

    if (getNodeType(node) !== 1) {
      if (state && !state.shadowRoot) {
        nodeStates.delete(node);
      }
      return;
    }
    const element = node as Element;

    const record = state?.record;

    if (state && !state.shadowRoot) {
      nodeStates.delete(node);
    } else if (state) {
      state.record = undefined;
    }

    if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);

    if (record) {
      if (record.teardown) {
        try {
          record.teardown();
        } catch (error) {
          const selector = getSelector(element);
          debug.error(
            '[atom-mount]',
            selector ? `Cleanup error in <${selector}>` : 'Cleanup error',
            error
          );
        }
      }

      if (record.tasks) {
        record.tasks.forEach((cleanupFunction) => cleanupFunction());
        record.tasks.clear();
      }
    }
  }

  /**
   * Optimization: Scoped Tree Disposal
   * Efficiently cleans up reactive bindings within a DOM subtree.
   *
   * Logic: Snapshot Stability
   * Uses `querySelectorAll` to obtain a static snapshot, preventing missed
   * nodes if the DOM structure shifts during the iteration cycle.
   */
  cleanupDescendants(root: Element | DocumentFragment | ShadowRoot): void {
    // Markers alone cannot rule out descendants while a host marker is pending.
    if (this.#pendingShadowMarkers.size === 0) {
      if (getNodeType(root) === 1) {
        const element = root as Element;
        const hasBound = element.getElementsByClassName(MARK_BOUND).length > 0;
        const hasShadow = element.getElementsByClassName(MARK_SHADOW).length > 0;
        if (!hasBound && !hasShadow) return;
      } else if (!root.querySelector(`.${MARK_BOUND}, .${MARK_SHADOW}`)) {
        return;
      }
    }

    const nodes = root.querySelectorAll(`.${MARK_BOUND}`);

    for (const hostElement of nodes) {
      if (hostElement) {
        this.cleanup(hostElement);
      }
    }

    // Optimization: Marker-based traversal
    // Instead of a full-tree walk, we jump directly to hosts known to possess
    // managed ShadowRoots to perform recursive cleanup.
    let shadowHosts: Iterable<Element> = root.querySelectorAll(`.${MARK_SHADOW}`);
    if (this.#pendingShadowMarkers.size > 0) {
      const hosts = new Set(shadowHosts);
      for (const host of this.#pendingShadowMarkers) {
        if (host !== root && Node.prototype.contains.call(root, host)) hosts.add(host);
      }
      shadowHosts = hosts;
    }
    for (const host of shadowHosts) {
      const shadowRoot = this.getShadow(host);
      if (shadowRoot) {
        this.cleanupTree(shadowRoot);
      }
    }
  }

  /**
   * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
   * @internal
   */
  cleanupTree(node: Node): void {
    const nodeType = getNodeType(node);
    if (nodeType === 1 || nodeType === 11) {
      const root = node as Element | DocumentFragment | ShadowRoot;
      this.cleanupDescendants(root);

      // Constraint: Shadow DOM trees must be cleaned recursively as they are
      // isolated from standard query selectors.
      if (nodeType === 1) {
        const shadowRoot = this.getShadow(node as Element);
        if (shadowRoot) {
          this.cleanupTree(shadowRoot);
        }
      }
    }
    this.cleanup(node);
  }
}

/** The global instance of the BindingRegistry. */
export const registry = new BindingRegistry();

/** Adds an auto-cleanup observer without replacing existing roots. */
export const enableAutoCleanup = (root: CleanupRoot): void => registry.enableAutoCleanup(root);

/** Disconnects all auto-cleanup observers without changing jQuery patches. */
export const disableAutoCleanup = (): void => registry.disableAutoCleanup();
