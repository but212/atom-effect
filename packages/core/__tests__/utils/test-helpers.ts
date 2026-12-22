import { expect, vi } from 'vitest';
import { batch } from '@/internal/scheduler';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function flushPromiseHandlers(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

export const silenceConsoleError = () => vi.spyOn(console, 'error').mockImplementation(() => {});

export const silenceConsoleWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

export const expectBatchRollback = (fn: () => void, message = 'rollback') => {
  expect(() => {
    batch(() => {
      fn();
      throw new Error(message);
    });
  }).toThrow(message);
};
