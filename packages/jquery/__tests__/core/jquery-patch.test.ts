import { beforeEach, describe, expect, it } from 'vitest';
import { disablejQueryOverrides, enablejQueryOverrides } from '@/core/jquery-patch';
import $ from '@/index';
import { setupDOMCleanup } from '../utils/test-helpers';

describe('jQuery Patch (Lifecycle & Events)', () => {
  const { appendToBody } = setupDOMCleanup();

  beforeEach(() => {
    document.body.innerHTML = '';
    $.initAEJ({ patch: true, autoCleanup: true });
  });

  describe('DOM Lifecycle Overrides', () => {
    it('should correctly manage lifecycle during removal and detachment', async () => {
      const $root = $('<div id="root"><span class="target"></span></div>').appendTo(document.body);
      const $target = $root.find('.target');
      const atom = $.atom('initial');
      $target.atomText(atom);

      // 1. Detach: binding state preserved
      $target.detach();
      atom.value = 'detached';
      await $.nextTick();
      expect($target.text()).toBe('detached');

      // 2. Re-append and Remove: binding state cleaned up
      $target.appendTo($root).remove();
      atom.value = 'removed';
      await $.nextTick();
      expect($target.text()).not.toBe('removed');
    });

    it('visits subsequent indices even when a disconnected callback changes collection length', () => {
      const first = document.body.appendChild(document.createElement('aej-shrink-detach-targets'));
      const second = document.body.appendChild(document.createElement('span'));
      const targets = $([first, second]);
      customElements.define(
        'aej-shrink-detach-targets',
        class extends HTMLElement {
          disconnectedCallback(): void {
            targets.length = 1;
          }
        }
      );

      expect(targets.detach()).toBe(targets);
      expect(first.isConnected).toBe(false);
      expect(second.isConnected).toBe(false);
    });

    it('cleans subsequent removal targets even if an earlier teardown changes collection length', async () => {
      const first = document.body.appendChild(document.createElement('div'));
      const second = document.body.appendChild(document.createElement('span'));
      const targets = $([first, second]);
      const source = $.atom('active');
      $(second).atomText(source);
      $(first).atomMount(() => () => {
        targets.length = 1;
      });
      await $.nextTick();

      targets.remove();
      expect(second.isConnected).toBe(false);
      expect(source.subscriberCount()).toBe(0);
    });

    it('unbinds every removal target before disconnecting the first', () => {
      const second = document.body.appendChild(document.createElement('button'));
      let handlerCalls = 0;
      const $second = $(second).atomOn('custom', () => {
        handlerCalls++;
      });
      customElements.define(
        'aej-observe-bulk-removal',
        class extends HTMLElement {
          disconnectedCallback(): void {
            $second.trigger('custom');
          }
        }
      );
      const first = document.body.appendChild(document.createElement('aej-observe-bulk-removal'));

      $([first, second]).remove();
      expect(first.isConnected).toBe(false);
      expect(second.isConnected).toBe(false);
      expect(handlerCalls).toBe(0);
    });

    it('cleans bindings created on a later removal target by a disconnected callback', async () => {
      const second = document.body.appendChild(document.createElement('span'));
      const source = $.atom('active');
      customElements.define(
        'aej-rebind-later-removal-target',
        class extends HTMLElement {
          disconnectedCallback(): void {
            $(second).atomText(source);
          }
        }
      );
      const first = document.body.appendChild(
        document.createElement('aej-rebind-later-removal-target')
      );

      try {
        $([first, second]).remove();
        await $.nextTick();
        expect(second.isConnected).toBe(false);
        expect(source.subscriberCount()).toBe(0);
      } finally {
        $(second).atomUnbind();
      }
    });

    it('does not create bindings by rewriting an unchanged class during bulk cleanup', async () => {
      const original = $.atom('original');
      const rebound = $.atom('rebound');
      customElements.define(
        'aej-bulk-cleanup-class',
        class extends HTMLElement {
          static observedAttributes = ['class'];

          attributeChangedCallback(_name: string, previous: string, current: string): void {
            if (previous === '' && current === '') $(this).atomText(rebound);
          }
        }
      );
      const first = document.body.appendChild(document.createElement('aej-bulk-cleanup-class'));
      const second = document.body.appendChild(document.createElement('span'));
      const $targets = $([first, second]).atomText(original);

      try {
        $targets.remove();
        await $.nextTick();
        expect(first.isConnected).toBe(false);
        expect(original.subscriberCount()).toBe(0);
        expect(rebound.subscriberCount()).toBe(0);
      } finally {
        $targets.atomUnbind();
      }
    });

    it('does not detach elements inside a nested jQuery collection', async () => {
      const child = document.body.appendChild(document.createElement('span'));
      const source = $.atom('active');
      const $child = $(child).atomText(source);

      try {
        $([$child]).detach();
        await Promise.resolve();

        expect(child.isConnected).toBe(true);
        expect(source.subscriberCount()).toBe(1);
      } finally {
        $child.remove();
      }
    });

    it('should support remove and detach with custom jQuery selector arguments', async () => {
      const $root = $(
        '<div id="root"><span class="target filter-me"></span><span class="target keep-me"></span></div>'
      ).appendTo(document.body);
      const $targets = $root.find('.target');
      const atom1 = $.atom('v1');
      const atom2 = $.atom('v2');

      $targets.eq(0).atomText(atom1);
      $targets.eq(1).atomText(atom2);
      await $.nextTick();

      // 1. detach with selector filter
      $targets.detach('.filter-me');
      atom1.value = 'detached1';
      atom2.value = 'updated2';
      await $.nextTick();

      // target 0 is kept, target 1 is not detached so it's updated normally
      expect($targets.eq(0).text()).toBe('detached1');
      expect($targets.eq(1).text()).toBe('updated2');

      // 2. remove with selector filter
      $targets.eq(0).appendTo($root);
      $targets.remove('.filter-me');
      atom1.value = 'removed1';
      await $.nextTick();
      expect($targets.eq(0).text()).not.toBe('removed1');

      $root.remove();
    });
  });

  describe('Reactive Event Integration', () => {
    it.each([
      {
        name: 'Standard .on()',
        setup: ($btn: JQuery, increment: () => void) =>
          $btn.on('click', increment).trigger('click'),
      },
      {
        name: 'One-time .one()',
        setup: ($btn: JQuery, increment: () => void) =>
          $btn.one('dblclick', increment).trigger('dblclick'),
      },
      {
        name: 'Event Map',
        setup: ($btn: JQuery, increment: () => void) =>
          $btn.on({ mouseenter: increment }).trigger('mouseenter'),
      },
      {
        name: 'Robust positioning (handler not last)',
        setup: ($btn: JQuery, increment: () => void) => {
          const $span = $('<span>').appendTo($btn);
          ($btn.on as (t: string, s: string, d: unknown, h: unknown, e: string) => JQuery)(
            'keydown',
            'span',
            { d: 1 },
            increment,
            'extra'
          );
          $span.trigger('keydown');
        },
      },
    ])('should apply reactive batching for $name', async ({ name, setup }) => {
      const count = $.atom(0);
      let computeCount = 0;
      const batchingEffect = $.effect(() => {
        count.value;
        computeCount++;
        return undefined;
      });

      const $btn = appendToBody('<button>');
      const increment = () => {
        count.value++;
        count.value++;
      };

      computeCount = 0;
      setup($btn, increment);
      await $.nextTick();
      expect(computeCount, `Batching failed for: ${name}`).toBe(1);
      batchingEffect.dispose();
    });

    it('should ensure handler identification and unbinding works correctly', () => {
      const $element = appendToBody('<div>');
      let count = 0;
      const handler = () => {
        count++;
      };

      // 1. Verify unbinding with ORIGINAL handler works
      $element.on('click', handler);
      $element.trigger('click');
      expect(count).toBe(1);

      $element.off('click', handler);
      $element.trigger('click');
      expect(count).toBe(1); // Should not increase

      // Verify unbinding with event map containing ORIGINAL handler works
      let mapCount = 0;
      const mapHandler = () => {
        mapCount++;
      };
      $element.on({ click: mapHandler });
      $element.trigger('click');
      expect(mapCount).toBe(1);

      $element.off({ click: mapHandler });
      $element.trigger('click');
      expect(mapCount).toBe(1); // Should not increase

      // 2. Special handler (boolean false) compatibility
      let submitCount = 0;
      const form = appendToBody('<form>').on('submit', () => {
        submitCount++;
        return false;
      });

      form.trigger('submit');
      expect(submitCount).toBe(1);

      form.off('submit');
      // Do not trigger submit again as it will cause a real navigation in the browser.
    });

    it('defers DOM updates until batched event handler completes', () => {
      const count = $.atom(0);
      const $count = appendToBody('<div>0</div>').atomText(count);
      const $btn = appendToBody('<button></button>');
      let domValueInside = '';

      $btn.on('click', () => {
        count.value = 1;
        domValueInside = $count.text();
      });

      $btn.trigger('click');

      expect(domValueInside).toBe('0');
      expect($count.text()).toBe('1');
    });
  });

  describe('Configuration Overrides & Edge Cases', () => {
    it('should exit early on double initialization of jQuery overrides (idempotence)', () => {
      const onAfterFirst = $.fn.on;
      const removeAfterFirst = $.fn.remove;

      // Calling enablejQueryOverrides() when already active should not re-wrap methods
      enablejQueryOverrides();
      expect($.fn.on).toBe(onAfterFirst);
      expect($.fn.remove).toBe(removeAfterFirst);

      disablejQueryOverrides();
      expect($.fn.on).not.toBe(onAfterFirst);
      expect($.fn.remove).not.toBe(removeAfterFirst);

      enablejQueryOverrides();
      expect($.fn.on).not.toBe(onAfterFirst);
    });

    it('should handle lifecycle = false options gracefully without override', async () => {
      // Re-initialize AEJ with patch lifecycle disabled and autoCleanup disabled
      disablejQueryOverrides();

      $.initAEJ({
        patch: { lifecycle: false },
        autoCleanup: false,
      });

      const $root = $('<div id="root"><span class="target"></span></div>').appendTo(document.body);
      const $target = $root.find('.target');
      const atom = $.atom('initial');
      $target.atomText(atom);
      await $.nextTick();

      // Because lifecycle overrides are disabled, removing the element should NOT clean up registry bindings
      $target.remove();
      atom.value = 'updated-post-remove';
      await $.nextTick();

      // Binding registry should still sync because cleanup did not occur on remove
      expect($target.text()).toBe('updated-post-remove');

      // Restore state
      disablejQueryOverrides();
      $.initAEJ({ patch: true, autoCleanup: true });
    });

    it('should handle null/undefined nodes in target collections during remove/detach without throwing', () => {
      const $element = appendToBody('<span>');
      const $mixed = $element.add(null as unknown as Element);

      expect(() => $mixed.remove()).not.toThrow();

      const $el2 = appendToBody('<span>');
      const $mixed2 = $el2.add(undefined as unknown as Element);
      expect(() => $mixed2.detach()).not.toThrow();
    });
  });

  describe('jQuery Namespace Surface', () => {
    it.each(['atom', 'computed', 'effect', 'batch', 'nextTick', 'isAtom', 'isPromise', 'debug'])(
      'exposes $.%s',
      (name) => {
        expect(($ as unknown as Record<string, unknown>)[name]).toBeDefined();
      }
    );

    it.each([
      'atomLens',
      'lensFor',
      'mergeLenses',
      'mergeAtoms',
      'isComputed',
      'isEffect',
      'untracked',
      'route',
      'atomFetch',
      'provideAtom',
      'injectAtom',
      'useAtomComponent',
    ])('does not expose $.%s', (name) => {
      expect(($ as unknown as Record<string, unknown>)[name]).toBeUndefined();
    });
  });
});
