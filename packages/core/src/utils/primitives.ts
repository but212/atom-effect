/**
 * @module Primitives
 *
 * Responsibility:
 * Provides process-local numeric primitives for the reactive engine:
 * monotonic node ID generation and cyclic 31-bit SMI version/epoch arithmetic.
 */

import { SMI_MAX } from '@/constants';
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
