import { describe, expect, it, vi } from 'vitest';
import {
  registerMapEffect,
  registerReactiveEffect,
  withBatchedEffects,
} from '@/core/effect-factory';
import * as registry from '@/core/registry';
import $ from '@/index';
import { debug } from '@/utils/debug';
import { createDeferred, setupDOMCleanup } from '../utils/test-helpers';

describe('Effect Factory', () => {
  const { appendToBody } = setupDOMCleanup();
  /**
   * 1. Basic Synchronization & Reactive Path
   */
  it('Consistency: handles immediate sync and reactive updates for both single and map effects', async () => {
    const element = document.createElement('div');
    const atomValue = $.atom('initial');
    const atomMap = $.atom(10);

    // Single source via public API
    $(element).atomText(atomValue);
    expect(element.textContent).toBe('initial');
    atomValue.value = 'updated';
    await $.nextTick();
    expect(element.textContent).toBe('updated');

    // Map source via public API
    $(element).atomBind({
      text: $.computed(() => `Count: ${atomMap.value}, Static: value`),
    });
    expect(element.textContent).toBe('Count: 10, Static: value');
    atomMap.value = 20;
    await $.nextTick();
    expect(element.textContent).toBe('Count: 20, Static: value');
  });

  /**
   * 2. Asynchronous Operations
   */
  describe('Asynchronous Operations', () => {
    it('resolves a direct Promise passed to atomText', async () => {
      const $element = $('<div>');
      const promise = Promise.resolve('Hello Async');

      $element.atomText(promise);

      expect($element.text()).toBe('');

      await promise;
      await $.nextTick();

      expect($element.text()).toBe('Hello Async');
    });

    it('verifies Promise resolution and prevents stale instance updates', async () => {
      const element = document.createElement('div');
      const p1 = Promise.resolve('old');
      const atom = $.atom<Promise<string> | string>(p1);

      $(element).atomText(atom);

      // Initial resolution
      await vi.waitFor(() => expect(element.textContent).toBe('old'));

      // New Promise instance
      const p2 = Promise.resolve('new');
      atom.value = p2;
      await vi.waitFor(() => expect(element.textContent).toBe('new'));
    });

    it('handles map effects with Promise values', async () => {
      const element = document.createElement('div');
      const p1 = Promise.resolve('async-value');
      const value = $.atom('sync-value');
      const updater = vi.fn();

      registerMapEffect(element, { p: p1, s: value }, updater, 'test');

      await vi.waitFor(() => {
        expect(updater).toHaveBeenCalledWith(
          new Map([
            ['s', 'sync-value'],
            ['p', 'async-value'],
          ])
        );
      });
    });

    it('Race Conditions: discards values from outdated promises when a newer update starts', async () => {
      const element = document.createElement('div');
      const { promise: p1, resolve: resolve1 } = createDeferred<string>();
      const { promise: p2, resolve: resolve2 } = createDeferred<string>();

      const atom = $.atom<Promise<string> | string>(p1);
      $(element).atomText(atom);

      // Trigger newer p2 update
      atom.value = p2;
      await $.nextTick();

      // Newer resolves first
      resolve2('newest-value');
      await vi.waitFor(() => expect(element.textContent).toBe('newest-value'));

      // Older resolves later
      resolve1('stale-value');
      await $.nextTick();

      // Outdated value must be discarded, newest-value preserved
      expect(element.textContent).toBe('newest-value');
    });
  });

  /**
   * 3. Lifecycle Safety & Diagnostics
   */
  describe('Diagnostics & Lifecycle Safety', () => {
    it('Memory Safety: prevents zombie updates for both reactive and static async sources', async () => {
      const element = appendToBody('<div>')[0] as HTMLElement;

      // Case A: Reactive Source
      const atom = $.atom('initial');
      $(element).atomText(atom);

      document.body.removeChild(element); // Immediate disconnect
      await $.nextTick();

      atom.value = 'discarded';
      await $.nextTick();
      expect(element.textContent).not.toBe('discarded');

      // Case B: Static Promise Source
      const { promise, resolve } = createDeferred<string>();

      const el2 = appendToBody('<div>')[0] as HTMLElement;
      $(el2).atomText(promise);
      document.body.removeChild(el2); // Disconnect before resolution

      resolve('resolved');
      await $.nextTick();
      expect(el2.textContent).not.toBe('resolved');
    });

    it('Error Handling: reports promise rejections to the debug module', async () => {
      const error = new Error('async-fail');
      const rej = Promise.reject(error);
      const errorSpy = vi.spyOn($.debug, 'error').mockImplementation(() => {});

      $(document.createElement('div')).atomText(rej);

      await $.nextTick();
      expect(errorSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), error);
    });

    it('handles updater error gracefully by logging error', () => {
      const errorSpy = vi.spyOn($.debug, 'error').mockImplementation(() => {});
      $.debug.enabled = true;
      const element = document.createElement('div');
      registerReactiveEffect(
        element,
        'test',
        () => {
          throw new Error('sync-fail');
        },
        'text'
      );
      expect(errorSpy).toHaveBeenCalled();
    });

    it('handles falsy static values correctly in batched effects', async () => {
      const element = document.createElement('div');
      const el2 = document.createElement('div');

      try {
        $(element).atomBind({
          show: false,
        });
        expect(element.style.display).toBe('none');

        $(el2).atomBind({
          class: {
            active: false,
          },
        });
        expect($(el2).hasClass('active')).toBe(false);
      } finally {
        registry.cleanup(element);
        registry.cleanup(el2);
      }
    });

    it('Isolation: a throwing source in atomBind does not block sibling bindings', async () => {
      const errorSpy = vi.spyOn(debug, 'error').mockImplementation(() => {});
      const element = document.createElement('div');
      const shouldFail = $.atom(true);
      const title = $.atom('t1');
      const label = $.computed(() => {
        if (shouldFail.value) throw new Error('boom');
        return 'ok';
      });

      try {
        $(element).atomBind({ text: label, attr: { title } });
        await $.nextTick();
        expect(element.getAttribute('title')).toBe('t1');
        expect(errorSpy).toHaveBeenCalled();

        title.value = 't2';
        await $.nextTick();
        expect(element.getAttribute('title')).toBe('t2');

        shouldFail.value = false;
        await $.nextTick();
        expect(element.textContent).toBe('ok');
      } finally {
        $(element).atomUnbind();
      }
    });

    it('collects tasks only inside withBatchedEffects scope', () => {
      const target = appendToBody('<div>')[0] as HTMLElement;
      const other = appendToBody('<div>')[0] as HTMLElement;
      const source = $.atom('v1');
      const targetUpdates: string[] = [];
      const otherUpdates: string[] = [];

      withBatchedEffects(target, () => {
        registerReactiveEffect(target, source, (v) => targetUpdates.push(v), 'text');
      });
      registerReactiveEffect(other, source, (v) => otherUpdates.push(v), 'text');

      expect(registry.hasBind(target)).toBe(true);
      expect(registry.hasBind(other)).toBe(true);
      expect(targetUpdates).toEqual(['v1']);
      expect(otherUpdates).toEqual(['v1']);

      registry.cleanup(target);
      registry.cleanup(other);
      expect(source.subscriberCount()).toBe(0);
    });

    it('preserves own __proto__ keys in registerMapEffect resolvedMap', () => {
      const el = appendToBody('<div>')[0] as HTMLElement;
      const source = $.atom('safe-val');
      const protoKey = '__proto__';
      const map: Record<string, typeof source> = Object.create(null);
      map[protoKey] = source;
      let captured: string | undefined;

      registerMapEffect(
        el,
        map,
        (resolved) => {
          captured = resolved.get(protoKey);
        },
        'attr'
      );

      expect(captured).toBe('safe-val');
      registry.cleanup(el);
    });
  });
});
