/**
 * @module List Reconciliation
 *
 * Responsibility:
 * Implements the core reconciliation algorithm to determine minimal DOM changes
 * between list states.
 *
 * Design Intent:
 * Employs a multi-pass O(N) diffing strategy (Fast-Forward Head/Tail) to
 * generate an atomic mutation plan while minimizing memory pressure.
 */

import { shallowEqual } from '@but212/atom-effect-utils';
import { SYSTEM_LIST } from '@/constants';
import type { ListKey, ListKeyFn, ListOptions } from '@/types';
import { debug } from '@/utils/debug';

export interface ListSnapshot<T> {
  key: ListKey;
  item: T;
  /** The actual raw DOM nodes representing this item. */
  node: Node[];
}

export const ItemState = {
  Unchanged: 0,
  Existing: 1,
  New: 2,
  ForceReplace: 3,
} as const;

export type ItemState = (typeof ItemState)[keyof typeof ItemState];

export interface DiffSlot<T> {
  key: ListKey;
  item: T;
  state: ItemState;
  oldIndex: number;
  targetIndex: number;
  nodes: Node[] | undefined;
  oldNodes?: Node[] | undefined;
}

export interface PreparedDiff<T> {
  slots: DiffSlot<T>[];
  toRender: DiffSlot<T>[];
}

/**
 * Generates a reconciliation plan between the previous and next state of a list.
 *
 * When to use:
 * - Internal orchestration of DOM mutations for the `atomList` binding.
 *
 * Optimization: Multi-pass O(N)
 * Uses head/tail fast-forward passes to achieve O(1) performance for common
 * append/prepend operations.
 *
 * @param snapshots Sequential snapshot of the previous render state.
 * @param removingNodes Rendered node groups undergoing asynchronous exit animations.
 * @param oldIndexMap Inverse lookup for O(1) index retrieval from a key.
 * @param items The new data array from the source atom.
 *
 * @internal
 */
export function buildIndices<T>(
  snapshots: ListSnapshot<T>[],
  removingNodes: ReadonlySet<Node[]>,
  oldIndexMap: Map<ListKey, number>,
  items: T[],
  itemCount: number,
  getKey: ListKeyFn<T>,
  update: ListOptions<T>['update'],
  isEqual: ListOptions<T>['isEqual']
): PreparedDiff<T> {
  const previousLength = snapshots.length;
  const seenKeys = new Set<ListKey>();
  const isEqualFunction = isEqual || shallowEqual;

  let startIndex = 0;
  let oldEndIndex = previousLength - 1;
  let newEndIndex = itemCount - 1;

  const slots: DiffSlot<T>[] = new Array(itemCount);
  const toRender: DiffSlot<T>[] = [];

  // Logic: PASS 1 — Head Fast-Forward
  while (startIndex <= oldEndIndex && startIndex <= newEndIndex) {
    const item = items[startIndex];
    if (item === undefined) break;
    const itemKey = getKey(item, startIndex);
    if (seenKeys.has(itemKey)) break;
    const previousSnapshot = snapshots[startIndex];
    if (
      !previousSnapshot ||
      previousSnapshot.key !== itemKey ||
      !isEqualFunction(previousSnapshot.item, item)
    )
      break;

    slots[startIndex] = {
      key: itemKey,
      item,
      state: ItemState.Unchanged,
      oldIndex: startIndex,
      targetIndex: startIndex,
      nodes: previousSnapshot.node,
    };
    seenKeys.add(itemKey);
    startIndex++;
  }

  // Logic: PASS 2 — Tail Fast-Forward
  while (oldEndIndex >= startIndex && newEndIndex >= startIndex) {
    const item = items[newEndIndex];
    if (item === undefined) break;
    const itemKey = getKey(item, newEndIndex);
    if (seenKeys.has(itemKey)) break;
    const previousSnapshot = snapshots[oldEndIndex];
    if (
      !previousSnapshot ||
      previousSnapshot.key !== itemKey ||
      !isEqualFunction(previousSnapshot.item, item)
    )
      break;

    slots[newEndIndex] = {
      key: itemKey,
      item,
      state: ItemState.Unchanged,
      oldIndex: oldEndIndex,
      targetIndex: newEndIndex,
      nodes: previousSnapshot.node,
    };
    seenKeys.add(itemKey);
    newEndIndex--;
    oldEndIndex--;
  }

  // Logic: PASS 3 — Middle-Range Reconciliation
  const hasRemoving = removingNodes.size > 0;
  for (let i = startIndex; i <= newEndIndex; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const itemKey = getKey(item, i);

    // A duplicate renders fresh without claiming the key or a previous snapshot.
    let previousIndex: number | undefined;
    if (seenKeys.has(itemKey)) {
      debug.warn(SYSTEM_LIST.PREFIX, `Duplicate key "${itemKey}" at index ${i}.`);
    } else {
      seenKeys.add(itemKey);
      previousIndex = oldIndexMap.get(itemKey);
    }

    const previousSnapshot = previousIndex === undefined ? undefined : snapshots[previousIndex];
    // A live sibling sharing a key with pending nodes can still be reused.
    if (
      previousIndex === undefined ||
      (hasRemoving && previousSnapshot && removingNodes.has(previousSnapshot.node))
    ) {
      const slot: DiffSlot<T> = {
        key: itemKey,
        item,
        state: ItemState.New,
        oldIndex: -1,
        targetIndex: i,
        nodes: undefined,
      };
      slots[i] = slot;
      toRender.push(slot);
    } else {
      if (!previousSnapshot) continue;
      const shouldForceReplace = !update && !isEqualFunction(previousSnapshot.item, item);
      const slot: DiffSlot<T> = {
        key: itemKey,
        item,
        state: shouldForceReplace ? ItemState.ForceReplace : ItemState.Existing,
        oldIndex: previousIndex,
        targetIndex: i,
        nodes: previousSnapshot.node,
      };
      slots[i] = slot;
      if (shouldForceReplace) toRender.push(slot);
    }
  }

  return { slots, toRender };
}
