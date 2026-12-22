/**
 * @module Primitives
 *
 * Responsibility:
 * Provides low-level runtime node identifiers and SMI-safe modular arithmetic
 * for version counters. Zero dependencies on debugging, errors, or graph storage.
 */

import { SMI_MAX } from '@/internal/constants';
import type { DependencyId } from '@/types';

let nextNodeId = 0;

/**
 * Generates a process-local monotonic numeric ID for each reactive node.
 * @internal
 */
export const generateId = (): DependencyId => ++nextNodeId;

/**
 * Wraps integers within V8's 31-bit signed range (SMI) as a cyclic successor
 * in Z / 2^30 Z.
 * @internal
 */
export const nextSmi = (value: number): number => (value + 1) & SMI_MAX;

/**
 * Advances a node's version counter monotonically within SMI range.
 * @internal
 */
export function bumpVersion(node: { version: number }): number {
  const next = nextSmi(node.version);
  node.version = next;
  return next;
}
