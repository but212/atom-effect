/**
 * @module DebugDiagnostics
 *
 * Responsibility:
 * Provides diagnostic utilities for development, including graph visualization,
 * infinite loop detection, and node identification.
 *
 * Design Intent:
 * Decouples diagnostic state from reactive nodes to prevent de-optimization of
 * the reactive hot-path.
 *
 * Memory Strategy:
 * Uses `FinalizationRegistry` and `WeakRef` to ensure that debug metadata does
 * not prevent the garbage collection of reactive nodes.
 */

import { BRAND, BrandFlags, DEBUG_CONFIG, IS_DEV, LOG_PREFIX } from '@/constants';
import type { DependencyId, IdentifiableNode } from '@/types';

/**
 * Internal metadata container for reactive nodes.
 * @internal
 */
export interface NodeMetadata {
  name: string;
  type: string;
  ref?: WeakRef<object>;
  custom?: boolean;
}

/**
 * Internal interface for engine instrumentation and diagnostic hooks.
 * @internal
 */
export interface DebugConfig {
  isEnabled: boolean;
  shouldWarnInfiniteLoop: boolean;
  shouldTrackGraph: boolean;
  attachDebugInfo(obj: IdentifiableNode, type: string, id: DependencyId, customName?: string): void;
  getDebugName(obj: object | null | undefined): string | undefined;
  getDebugType(obj: object | null | undefined): string | undefined;
  trackUpdate(id: DependencyId, name?: string): void;
  registerNode(node: IdentifiableNode): void;
  trackEvaluationFailure(id: DependencyId): void;
  dumpGraph(): Record<string, unknown>[];
}

const BRAND_MASK =
  BrandFlags.Atom | BrandFlags.Computed | BrandFlags.Effect | BrandFlags.Lens | BrandFlags.Merged;

const BRAND_TYPE_MAP: Record<number, string> = {
  [BrandFlags.Atom]: 'atom',
  [BrandFlags.Atom | BrandFlags.Computed]: 'computed',
  [BrandFlags.Effect]: 'effect',
  [BrandFlags.Atom | BrandFlags.Lens]: 'lens',
  [BrandFlags.Atom | BrandFlags.Merged]: 'merged-lens',
};

const TYPE_PREFIX_MAP: Record<string, string> = {
  atom: 'atom_',
  computed: 'calc_',
  effect: 'fx_',
  lens: 'lens_',
  'merged-lens': 'merged-lens_',
};

const formatDefaultName = (type: string, id: DependencyId): string =>
  `${TYPE_PREFIX_MAP[type] ?? `${type}_`}${id}`;

const isValidIdentifiable = (obj: unknown): obj is IdentifiableNode =>
  obj !== null && typeof obj === 'object' && (obj as Partial<IdentifiableNode>).id !== undefined;

/** Shared no-op function to reduce memory pressure in production. @internal */
const noopCallback = () => {};

const getFallbackIdentity = (
  targetObject: Partial<IdentifiableNode>,
  id: DependencyId
): NodeMetadata => {
  const brand = targetObject[BRAND];
  const type = brand === undefined ? 'unknown' : (BRAND_TYPE_MAP[brand & BRAND_MASK] ?? 'unknown');
  return { name: formatDefaultName(type, id), type };
};

/**
 * Role: Diagnostic Engine (Development)
 * Encapsulates development-only diagnostic state and provides high-performance
 * tracking using ES2022 private class fields.
 * @internal
 */
class DevDebugEngine implements DebugConfig {
  #updateCounts = new Map<DependencyId, number>();
  #registry = new Map<DependencyId, NodeMetadata>();
  #failedEvaluations = new Set<DependencyId>();
  #isResetScheduled = false;

  #pruneNode(id: DependencyId): void {
    this.#registry.delete(id);
    this.#updateCounts.delete(id);
    this.#failedEvaluations.delete(id);
  }

  /**
   * Logic: Automatic Metadata Cleanup
   * Monitors node lifecycle to prune internal registries when reactive nodes
   * are garbage collected, preventing memory leaks in long-running dev sessions.
   */
  #finalizer = new FinalizationRegistry((held: { id: DependencyId; meta: NodeMetadata }) => {
    if (this.#registry.get(held.id) === held.meta) {
      this.#pruneNode(held.id);
    }
  });

  isEnabled = true;
  shouldWarnInfiniteLoop = DEBUG_CONFIG.WARN_INFINITE_LOOP;
  shouldTrackGraph = false;

  /**
   * Logic: Structural Identity Resolution
   * Discovers the name and type of a node by inspecting its internal ID and
   * BRAND discriminator. Falls back to structural probing if the node is not
   * yet registered.
   */
  #resolveIdentity(targetObject: unknown): { name: string; type: string } | undefined {
    if (!isValidIdentifiable(targetObject)) {
      return undefined;
    }

    return (
      this.#registry.get(targetObject.id) ?? getFallbackIdentity(targetObject, targetObject.id)
    );
  }

  #getOrCreateMetadata(targetObject: Partial<IdentifiableNode>, id: DependencyId): NodeMetadata {
    let nodeMetadata = this.#registry.get(id);
    if (!nodeMetadata) {
      nodeMetadata = getFallbackIdentity(targetObject, id);
      this.#registry.set(id, nodeMetadata);
    }
    return nodeMetadata;
  }

  #resetMicrotaskState = (): void => {
    this.#updateCounts.clear();
    this.#failedEvaluations.clear();
    this.#isResetScheduled = false;
  };

  #scheduleMicrotaskReset(): void {
    if (!this.#isResetScheduled) {
      this.#isResetScheduled = true;
      queueMicrotask(this.#resetMicrotaskState);
    }
  }

  registerNode(node: IdentifiableNode): void {
    if (!this.isEnabled || !isValidIdentifiable(node)) {
      return;
    }
    const id = node.id;
    const entry = this.#getOrCreateMetadata(node, id);

    if (entry.ref?.deref() !== node) {
      entry.ref = new WeakRef(node);
      this.#finalizer.register(node, { id, meta: entry }, node);
    }
  }

  attachDebugInfo(
    targetObject: IdentifiableNode,
    type: string,
    id: DependencyId,
    customName?: string
  ): void {
    if (!this.isEnabled) return;
    let nodeMetadata = this.#registry.get(id);
    if (!nodeMetadata && customName === undefined && !this.shouldTrackGraph) return;
    if (!isValidIdentifiable(targetObject) || id === undefined) return;

    if (nodeMetadata) {
      if (customName !== undefined) {
        nodeMetadata.name = customName;
        nodeMetadata.custom = true;
      } else if (!nodeMetadata.custom) {
        nodeMetadata.name = formatDefaultName(type, id);
      }
      nodeMetadata.type = type;
    } else {
      nodeMetadata = {
        name: customName ?? formatDefaultName(type, id),
        type,
        custom: customName !== undefined,
      };
      this.#registry.set(id, nodeMetadata);
    }

    this.registerNode(targetObject);
  }

  /**
   * Logic: Infinite Loop Detection
   * Tracks update frequency per-node within a single microtask scope.
   * If updates exceed the threshold, a warning is emitted.
   *
   * Why: Microtask Scoping
   * Resets counts using `queueMicrotask` to isolate the detection logic to a
   * single reactive flush cycle, avoiding false positives across user interactions.
   */
  trackUpdate(id: DependencyId, name?: string): void {
    if (!this.isEnabled || !this.shouldWarnInfiniteLoop) return;

    const updateCount = (this.#updateCounts.get(id) || 0) + 1;
    this.#updateCounts.set(id, updateCount);

    const threshold = DEBUG_CONFIG.LOOP_THRESHOLD;
    if (updateCount === threshold + 1) {
      const resolvedName = name ?? this.#registry.get(id)?.name ?? `dependency ${id}`;
      console.warn(
        `${LOG_PREFIX} Infinite loop detected for ${resolvedName}. ` +
          `Detected ${updateCount} updates within a single execution scope, exceeding the threshold of ${threshold}.`
      );
    }

    this.#scheduleMicrotaskReset();
  }

  trackEvaluationFailure(id: DependencyId): void {
    if (!this.isEnabled || this.#failedEvaluations.has(id)) return;

    this.#failedEvaluations.add(id);
    console.warn(`${LOG_PREFIX} Dependency #${id} evaluation failed during dirty check.`);

    this.#scheduleMicrotaskReset();
  }

  getDebugName(targetObject: object | null | undefined): string | undefined {
    if (!this.isEnabled || !targetObject) return undefined;
    return this.#resolveIdentity(targetObject)?.name;
  }

  getDebugType(targetObject: object | null | undefined): string | undefined {
    if (!this.isEnabled || !targetObject) return undefined;
    return this.#resolveIdentity(targetObject)?.type;
  }

  dumpGraph(): Record<string, unknown>[] {
    if (!this.isEnabled || this.#registry.size === 0) return [];

    const graphMetadataList: Record<string, unknown>[] = [];
    for (const [id, meta] of this.#registry) {
      if (meta.ref?.deref() === undefined) {
        this.#pruneNode(id);
        continue;
      }
      graphMetadataList.push({
        id,
        name: meta.name,
        type: meta.type,
        updateCount: this.#updateCounts.get(id) ?? 0,
      });
    }
    return graphMetadataList;
  }
}

/**
 * Role: Production No-op Stub
 * Provides a compliant but zero-overhead implementation for production bundles.
 * All methods are optimized away as no-ops.
 * @internal
 */
const ProdDebugController: DebugConfig = {
  isEnabled: false,
  shouldWarnInfiniteLoop: false,
  shouldTrackGraph: false,
  registerNode: noopCallback,
  attachDebugInfo: noopCallback,
  trackUpdate: noopCallback,
  dumpGraph: () => [],
  getDebugName: () => undefined,
  getDebugType: () => undefined,
  trackEvaluationFailure: noopCallback,
};

/**
 * Role: Global Diagnostic Hub
 * The primary entry point for all diagnostic and debugging operations.
 * Resolves to a no-op controller in production to ensure zero performance impact.
 */
export const debug: DebugConfig = IS_DEV ? new DevDebugEngine() : ProdDebugController;
