import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registry } from '@/core/registry';
import $, { cleanup, disableAutoCleanup, enableAutoCleanup } from '@/index';
import { setupDOMCleanup } from '../utils/test-helpers';

describe('Auto-Cleanup Observer Lifecycle', () => {
  const { appendToBody } = setupDOMCleanup();
  let root: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    $.initAEJ({ autoCleanup: false });
    root = document.createElement('div');
    appendToBody(root);
  });

  it('registers a single observer per root idempotently', () => {
    enableAutoCleanup(root);
    enableAutoCleanup(root);

    expect(registry.hasAutoCleanupRoot(root)).toBe(true);
  });

  it('disposes bindings when elements are removed from an observed root', async () => {
    enableAutoCleanup(root);
    const source = $.atom('initial');
    const child = document.createElement('div');
    root.appendChild(child);
    $(child).atomText(source);

    expect(source.subscriberCount()).toBe(1);

    child.remove();
    await vi.waitFor(() => {
      expect(source.subscriberCount()).toBe(0);
    });
  });

  it('disconnects and releases all roots on disableAutoCleanup', async () => {
    const secondRoot = document.createElement('section');
    appendToBody(secondRoot);

    enableAutoCleanup(root);
    enableAutoCleanup(secondRoot);
    expect(registry.hasAutoCleanupRoot(root)).toBe(true);
    expect(registry.hasAutoCleanupRoot(secondRoot)).toBe(true);

    disableAutoCleanup();
    expect(registry.hasAutoCleanupRoot(root)).toBe(false);
    expect(registry.hasAutoCleanupRoot(secondRoot)).toBe(false);

    const source = $.atom('active');
    const child = root.appendChild(document.createElement('span'));
    $(child).atomText(source);
    child.remove();
    await Promise.resolve();

    expect(source.subscriberCount()).toBe(1);
    $(child).atomUnbind();
  });

  it('releases an observed root when cleaned up manually', () => {
    enableAutoCleanup(root);
    expect(registry.hasAutoCleanupRoot(root)).toBe(true);

    cleanup(root);
    expect(registry.hasAutoCleanupRoot(root)).toBe(false);
  });

  it('isolates cleanup callback errors during observer-triggered removal', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    enableAutoCleanup(root);

    const executed: string[] = [];
    const child = root.appendChild(document.createElement('div'));
    registry.onCleanup(child, () => {
      throw new Error('first cleanup crash');
    });
    registry.onCleanup(child, () => {
      executed.push('second');
    });

    try {
      child.remove();
      await vi.waitFor(() => {
        expect(executed).toEqual(['second']);
      });
      expect(consoleSpy).toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
