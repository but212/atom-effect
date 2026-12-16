import $ from 'jquery';
import { describe, expect, it, vi } from 'vitest';
import '@/index';
import { setupDOMCleanup } from '../utils/test-helpers';

describe('Atom Mount (Component Lifecycle)', () => {
  const { appendToBody } = setupDOMCleanup();

  it('should handle full lifecycle: mount, remount, and unmount', () => {
    const $element = appendToBody('<div>');
    const cleanup1 = vi.fn();
    const cleanup2 = vi.fn();

    // 1. Mount
    $element.atomMount(() => {
      $element.text('v1');
      return cleanup1;
    });
    expect($element.text()).toBe('v1');

    // 2. Remount (Should trigger cleanup of v1)
    $element.atomMount(() => {
      $element.text('v2');
      return cleanup2;
    });
    expect(cleanup1).toHaveBeenCalled();
    expect($element.text()).toBe('v2');

    // 3. Unmount
    $element.atomUnbind();
    expect(cleanup2).toHaveBeenCalled();
  });

  it('should support mounting components that return a teardown object ({ unmount })', () => {
    const $element = appendToBody('<div>');
    const cleanup = vi.fn();

    $element.atomMount(() => {
      return { unmount: cleanup };
    });

    $element.atomUnbind();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('should recursively cleanup descendants', () => {
    const $parent = appendToBody('<div>');
    const $child = $('<div>').appendTo($parent);
    const cleanup = vi.fn();

    $child.atomMount(() => cleanup);
    $parent.atomUnbind();

    expect(cleanup).toHaveBeenCalled();
  });

  it('should cleanup automatically via jQuery methods (remove/empty)', () => {
    const cleanup1 = vi.fn();
    const cleanup2 = vi.fn();

    // Test remove()
    const $el1 = appendToBody('<div>').atomMount(() => cleanup1);
    $el1.remove();
    expect(cleanup1).toHaveBeenCalled();

    // Test empty()
    const $parent = appendToBody('<div>');
    $('<div>')
      .appendTo($parent)
      .atomMount(() => cleanup2);
    $parent.empty();
    expect(cleanup2).toHaveBeenCalled();
  });

  it('should throw error during mount', () => {
    const $element = appendToBody('<div>');
    expect(() => {
      $element.atomMount(() => {
        throw new Error('mount fail');
      });
    }).toThrow('mount fail');
  });

  it('should log cleanup errors during unmount', () => {
    const $element = appendToBody('<div>');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Cleanup errors are logged to ensure all resources are disposed
    // even if one part of the cleanup fails.
    $element.atomMount(() => () => {
      throw new Error('cleanup fail');
    });
    $element.atomUnbind();
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('[atom-mount] Cleanup error'),
      expect.any(Error)
    );

    spy.mockRestore();
  });

  it('should batch updates and be idempotent', () => {
    const $element = appendToBody('<div>');
    const count = $.atom(0);
    const cleanup = vi.fn().mockReturnValue(undefined);
    let effectCount = 0;

    const batchingEffect = $.effect(() => {
      count.value;
      effectCount++;
      return undefined;
    });

    // Batching check: Initial execution (1) + Batched update (1) = 2
    // Without batching, it would be 1 (initial) + 2 (two updates) = 3
    $element.atomMount(() => {
      count.value = 1;
      count.value = 2;
      return cleanup;
    });
    expect(effectCount).toBe(2);

    // Idempotency check: multiple unmounts should only run cleanup once
    $element.atomUnbind();
    $element.atomUnbind();
    expect(cleanup).toHaveBeenCalledTimes(1);
    batchingEffect.dispose();
  });

  it('should skip and log when mounting on non-Element nodes', () => {
    const textNode = document.createTextNode('txt');
    const mountFn = vi.fn().mockReturnValue(undefined);

    $(textNode).atomMount(mountFn);
    expect(mountFn).not.toHaveBeenCalled();
  });

  it('isolates default props across collections and runs teardown before host bindings dispose', () => {
    const $items = appendToBody('<div class="m"></div><div class="m"></div>');
    const receivedProps: unknown[] = [];
    $items.atomMount((_$el, props: Record<string, unknown>) => {
      receivedProps.push(props);
      expect(Object.isFrozen(props)).toBe(true);
    });
    expect(receivedProps).toHaveLength(2);

    const $host = appendToBody('<div>');
    const order: string[] = [];
    $host.atomMount(($el) => {
      $el.atomOn('custom:unmount', () => {
        order.push('handler');
      });
      return () => {
        order.push('teardown');
        $el.trigger('custom:unmount');
      };
    });
    $host.atomUnbind();
    expect(order).toEqual(['teardown', 'handler']);
  });

  it('supports atomUnmount as an alias for atomUnbind', () => {
    const $host = appendToBody('<div>');
    const cleanup = vi.fn();
    $host.atomMount(() => cleanup);
    $host.atomUnmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
