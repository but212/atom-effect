import $ from 'jquery';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { bindOn } from '@/chainable';
import { registerMapEffect, registerReactiveEffect, withBatchedEffects } from '@/effect-runner';
import * as registry from '@/registry';
import {
  createDeferred,
  setupDOMCleanup,
  silenceConsoleWarn,
  silenceDebugError,
} from './test-helpers';
import '@/index';

describe('Chainable Methods', () => {
  const { appendToBody } = setupDOMCleanup();

  describe('One-Way Bindings', () => {
    it('atomText & atomHtml: basic content binding', async () => {
      const text = $.atom('text');
      const html = $.atom('<b>html</b>');
      const $element = appendToBody('<div>');

      $element.atomText(text);
      await $.nextTick();
      expect($element.text()).toBe('text');

      $element.atomHtml(html);
      await $.nextTick();
      expect($element.html()).toBe('<b>html</b>');
    });

    it('atomClass: handles multiple classes with overlapping protection', async () => {
      const firstAtomClassState = $.atom(true);
      const secondAtomClassState = $.atom(true);
      const isActive = $.atom(false);
      const $element = appendToBody('<div>');

      // Initial state
      $element.atomClass(' bg-red-500  font-bold ', isActive);
      $element.atomClass({
        'active highlight': firstAtomClassState,
        'active large': secondAtomClassState,
      });

      await $.nextTick();
      expect($element.hasClass('bg-red-500')).toBe(false);
      expect($element.hasClass('active highlight large')).toBe(true);

      // bug prevention: if firstAtomClassState becomes false, 'active' should NOT be removed because secondAtomClassState still needs it
      firstAtomClassState.value = false;
      await $.nextTick();
      expect($element.hasClass('highlight')).toBe(false);
      expect($element.hasClass('active')).toBe(true);

      // Static toggle
      isActive.value = true;
      await $.nextTick();
      expect($element.hasClass('bg-red-500')).toBe(true);
    });

    it('atomCss: supports units, single-property form, and value updates', async () => {
      const opacity = $.atom(0.5);
      const width = $.atom(100);
      const singleWidth = $.atom(120);
      const $element = appendToBody('<div>');
      const $single = appendToBody('<div>');

      $element.atomCss({ opacity, width: [width, 'px'] });
      $single.atomCss('width', singleWidth, 'px');

      await $.nextTick();
      expect($element.css('opacity')).toBe('0.5');
      expect($element.css('width')).toBe('100px');
      expect($single.css('width')).toBe('120px');

      width.value = 200;
      await $.nextTick();
      expect($element.css('width')).toBe('200px');
    });

    it('atomAttr: attribute lifecycle and ARIA boolean handling', async () => {
      const expanded = $.atom(true);
      const disabled = $.atom(false);
      const title = $.atom<string | null>('initial');
      const $element = appendToBody('<button>');

      $element.atomAttr({ 'aria-expanded': expanded, disabled, title });

      await $.nextTick();
      expect($element.attr('aria-expanded')).toBe('true');
      expect($element.attr('disabled')).toBeUndefined();
      expect($element.attr('title')).toBe('initial');

      expanded.value = false;
      title.value = null;
      await $.nextTick();
      expect($element.attr('aria-expanded')).toBe('false');
      expect($element.attr('title')).toBeUndefined();
    });

    it('atomProp: basic property binding', async () => {
      const id = $.atom('my-id');
      const $element = appendToBody('<div>');

      $element.atomProp('id', id);
      await $.nextTick();
      expect($element[0]?.id).toBe('my-id');
    });

    it('atomShow/Hide: preserves original style and supports subsequent changes', async () => {
      const isVisible = $.atom(true);
      const isHidden = $.atom(false);
      const $element = appendToBody('<div style="display: block;">');

      $element.atomShow(isVisible).atomHide(isHidden);
      await $.nextTick();
      expect($element.css('display')).toBe('block');

      // Manually change base style to flex
      $element.css('display', 'flex');

      isVisible.value = false;
      await $.nextTick();
      expect($element[0]?.style.display).toBe('none');

      isVisible.value = true;
      await $.nextTick();
      // Should revert to 'flex', not 'block'
      expect($element.css('display')).toBe('flex');
    });

    it('atomShow/Hide: reveals elements hidden via CSS stylesheet rules', async () => {
      const style = document.createElement('style');
      style.textContent = '.aej-test-hidden { display: none; }';
      document.head.appendChild(style);

      try {
        const isVisible = $.atom(false);
        const $element = appendToBody('<div class="aej-test-hidden">Hidden</div>');

        $element.atomShow(isVisible);
        await $.nextTick();
        expect($element.css('display')).toBe('none');

        isVisible.value = true;
        await $.nextTick();
        expect($element.css('display')).not.toBe('none');
      } finally {
        style.remove();
      }
    });
  });

  describe('Two-Way Bindings', () => {
    it('atomVal: two-way sync for input elements', async () => {
      const val = $.atom('test');
      const $element = appendToBody('<input>');

      $element.atomVal(val);
      await $.nextTick();
      expect($element.val()).toBe('test');

      $element.val('new').trigger('input');
      expect(val.value).toBe('new');
    });

    it('atomChecked: syncs checkbox and radio (User & Programmatic Sync)', async () => {
      const check = $.atom(true);
      const stateAtomA = $.atom(true);
      const stateAtomB = $.atom(false);
      // Guardrail: special characters in radio name (\, ")
      const radioName = 'user[\\"role\\"]';

      const $form = appendToBody('<form>');
      const $check = $('<input type="checkbox">').appendTo($form);
      const $rA = $(`<input type="radio" name='${radioName}' value="A">`).appendTo($form);
      const $rB = $(`<input type="radio" name='${radioName}' value="B">`).appendTo($form);

      $check.atomChecked(check);
      $rA.atomChecked(stateAtomA);
      $rB.atomChecked(stateAtomB);

      await $.nextTick();
      expect($check.prop('checked')).toBe(true);

      // 1. Checkbox toggle
      $check.prop('checked', false).trigger('change');
      expect(check.value).toBe(false);

      // 2. Radio interaction (stateAtomB checked -> stateAtomA becomes false)
      $rB.prop('checked', true).trigger('change');
      await $.nextTick();
      expect(stateAtomB.value).toBe(true);
      expect(stateAtomA.value).toBe(false);

      // 3. Programmatic update (stateAtomA atom = true -> stateAtomB atom must become false)
      stateAtomA.value = true;
      await $.nextTick();
      expect($rA.prop('checked')).toBe(true);
      expect($rB.prop('checked')).toBe(false);
      expect(stateAtomB.value).toBe(false);
    });

    it('atomChecked: radio unregistration handles detached elements correctly without memory leaks', async () => {
      const stateAtom1 = $.atom(true);
      const stateAtom2 = $.atom(false);
      const $form = appendToBody('<form>');
      const $radio1 = $('<input type="radio" name="leak-test" value="A">').appendTo($form);
      const $radio2 = $('<input type="radio" name="leak-test" value="B">').appendTo($form);

      $radio1.atomChecked(stateAtom1);
      $radio2.atomChecked(stateAtom2);
      await $.nextTick();

      // Detach the element from the form/DOM before unbinding
      $radio1.detach();

      // Perform unbind (which triggers cleanup)
      $radio1.atomUnbind();
      await $.nextTick();

      // Attach a spy event handler to the detached element after unbinding
      const spy = vi.fn();
      $radio1.on('change.atomRadioSync', spy);

      // Trigger changes on the peer radio button (which triggers syncRadios internally)
      const radio2El = $radio2[0] as HTMLInputElement;
      radio2El.checked = true;
      $radio2.trigger('change');
      await $.nextTick();

      // If unregistration was successful and there is no memory leak,
      // the detached radio1 should NOT receive event synchronization.
      expect(spy).not.toHaveBeenCalled();
    });

    it('atomChecked: respects Shadow DOM encapsulation for radio buttons without enclosing form', async () => {
      // Create two host elements for Shadow DOM
      const $hostA = appendToBody('<div id="host-a"></div>');
      const $hostB = appendToBody('<div id="host-b"></div>');

      const hostA = $hostA[0];
      const hostB = $hostB[0];
      if (!hostA || !hostB) throw new Error('Host elements not found');

      const shadowA = hostA.attachShadow({ mode: 'open' });
      const shadowB = hostB.attachShadow({ mode: 'open' });

      // Inside shadowA (no form)
      const $divA = $(`
        <div>
          <input type="radio" name="option" value="A1" id="r-a1">
          <input type="radio" name="option" value="A2" id="r-a2">
        </div>
      `).appendTo(shadowA);

      // Inside shadowB (no form)
      const $divB = $(`
        <div>
          <input type="radio" name="option" value="B1" id="r-b1">
          <input type="radio" name="option" value="B2" id="r-b2">
        </div>
      `).appendTo(shadowB);

      const stateAtomA1 = $.atom(true);
      const stateAtomA2 = $.atom(false);
      const stateAtomB1 = $.atom(true);
      const stateAtomB2 = $.atom(false);

      $divA.find('#r-a1').atomChecked(stateAtomA1);
      $divA.find('#r-a2').atomChecked(stateAtomA2);
      $divB.find('#r-b1').atomChecked(stateAtomB1);
      $divB.find('#r-b2').atomChecked(stateAtomB2);

      await $.nextTick();

      // Verify initial states
      expect($divA.find('#r-a1').prop('checked')).toBe(true);
      expect($divA.find('#r-a2').prop('checked')).toBe(false);
      expect($divB.find('#r-b1').prop('checked')).toBe(true);
      expect($divB.find('#r-b2').prop('checked')).toBe(false);

      // Act: Check rA2 (should uncheck rA1, but NOT affect shadowB radio buttons!)
      $divA.find('#r-a2').prop('checked', true).trigger('change');
      await $.nextTick();

      expect(stateAtomA2.value).toBe(true);
      expect(stateAtomA1.value).toBe(false);

      // Verify shadowB is completely unaffected
      expect(stateAtomB1.value).toBe(true);
      expect(stateAtomB2.value).toBe(false);
      expect($divB.find('#r-b1').prop('checked')).toBe(true);
      expect($divB.find('#r-b2').prop('checked')).toBe(false);

      // Cleanup reactivity
      $divA.find('#r-a1').atomUnbind();
      $divA.find('#r-a2').atomUnbind();
      $divB.find('#r-b1').atomUnbind();
      $divB.find('#r-b2').atomUnbind();
    });
  });

  describe('atomBind: Integrated Binding', () => {
    it('combines multiple behaviors and supports tuples', async () => {
      const text = $.atom(1);
      const val = $.atom('init');
      const $element = appendToBody('<input>');

      $element.atomBind({
        text: [text, (v: number) => `V:${v}`],
        val,
        attr: { 'data-bound': $.atom(true) },
      });

      await $.nextTick();
      expect($element.text()).toBe('V:1');
      expect($element.val()).toBe('init');
      expect($element.attr('data-bound')).toBe('data-bound');

      text.value = 2;
      await $.nextTick();
      expect($element.text()).toBe('V:2');

      const $singleTuple = appendToBody('<span>');
      $singleTuple.atomBind({ text: [text] });
      await $.nextTick();
      expect($singleTuple.text()).toBe('2');
    });

    it('should cover all option tasks in atomBind (html, show, hide, checked, val, on, class, css, prop)', async () => {
      const html = $.atom('<b>html</b>');
      const show = $.atom(true);
      const hide = $.atom(false);
      const checked = $.atom(true);
      const val = $.atom('test');
      const clicked = vi.fn();
      const active = $.atom(true);
      const opacity = $.atom(0.8);
      const id = $.atom('my-id');

      const $div = appendToBody('<div>');
      $div.atomBind({ html, css: { color: 'red' } });

      const $form = appendToBody('<form><input name="name"><input type="checkbox" id="cb"></form>');
      const $cb = $form.find('#cb');
      const $name = $form.find('input[name="name"]');
      $cb.atomBind({ checked });
      $name.atomBind({ val });
      $form.atomBind({
        show,
        hide,
        on: { click: clicked },
        class: { active },
        css: { opacity },
        prop: { id },
      });

      await $.nextTick();
      expect($div.html()).toContain('<b>html</b>');
      expect($div.css('color')).toBe('rgb(255, 0, 0)');
      expect($form.css('display')).not.toBe('none');
      expect($cb.prop('checked')).toBe(true);
      expect($name.val()).toBe('test');
      expect($form.hasClass('active')).toBe(true);
      expect($form.css('opacity')).toBe('0.8');
      expect($form.prop('id')).toBe('my-id');

      $form.trigger('click');
      expect(clicked).toHaveBeenCalled();
    });
  });

  describe('Events & Lifecycle', () => {
    it('atomOn: binds event and cleans up on atomUnbind', () => {
      const $element = appendToBody('<button>');
      const handler = vi.fn();

      $element.atomOn('click', handler);
      $element.trigger('click');
      expect(handler).toHaveBeenCalledTimes(1);

      $element.atomUnbind();
      $element.trigger('click');
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('atomOn: supports the false handler and removes only that binding on atomUnbind', () => {
      const $element = appendToBody('<button>');
      const otherHandler = vi.fn();
      $element.on('custom', otherHandler);
      $element.atomOn('custom', false);

      const beforeUnbind = $.Event('custom');
      $element.trigger(beforeUnbind);
      expect(beforeUnbind.isDefaultPrevented()).toBe(true);
      expect(beforeUnbind.isPropagationStopped()).toBe(true);

      $element.atomUnbind();
      const afterUnbind = $.Event('custom');
      $element.trigger(afterUnbind);
      expect(afterUnbind.isDefaultPrevented()).toBe(false);
      expect(afterUnbind.isPropagationStopped()).toBe(false);
      expect(otherHandler).toHaveBeenCalledTimes(2);
    });

    it.each([
      { bindPatched: false, unbindPatched: false },
      { bindPatched: true, unbindPatched: true },
      { bindPatched: true, unbindPatched: false },
    ])(
      'atomOn: preserves native false listeners (bind patched: $bindPatched, unbind patched: $unbindPatched)',
      ({ bindPatched, unbindPatched }) => {
        $.initAEJ({ patch: { events: bindPatched } });
        try {
          const $element = appendToBody('<button>');
          $element.on('custom', false).atomOn('custom', false);

          if (bindPatched !== unbindPatched) $.initAEJ({ patch: { events: unbindPatched } });
          $element.atomUnbind();

          const withNativeListener = $.Event('custom');
          $element.trigger(withNativeListener);
          expect(withNativeListener.isDefaultPrevented()).toBe(true);
          expect(withNativeListener.isPropagationStopped()).toBe(true);

          $element.off('custom', false);
          const withoutListeners = $.Event('custom');
          $element.trigger(withoutListeners);
          expect(withoutListeners.isDefaultPrevented()).toBe(false);
          expect(withoutListeners.isPropagationStopped()).toBe(false);
        } finally {
          $.initAEJ();
        }
      }
    );

    it('bindOn: requires a handler for an event name and rejects it for an event map', () => {
      expectTypeOf((element: HTMLElement, handler: (event: JQuery.Event) => void) => {
        // @ts-expect-error An event name requires a handler.
        bindOn(element, 'custom');
        // @ts-expect-error An event map cannot take an additional handler.
        bindOn(element, { custom: handler }, handler);
      }).returns.toBeVoid();
    });

    it.each([null, undefined] as const)(
      'unpacking handles %s options on input val binding without crashing and syncs value',
      async (option) => {
        const val = $.atom('a');
        const $input = $('<input>');

        expect(() => {
          $input.atomBind({
            val: [val, option],
          });
        }).not.toThrow();

        await $.nextTick();
        expect($input.val()).toBe('a');

        val.value = 'b';
        await $.nextTick();
        expect($input.val()).toBe('b');

        $input.atomUnbind();
      }
    );

    it('atomUnbind: recursively stops reactivity for root and descendants', async () => {
      const outer = $.atom('O');
      const inner = $.atom('I');
      const $outer = appendToBody('<div>');
      const $inner = $('<span>').appendTo($outer);

      $outer.atomAttr('data-val', outer);
      $inner.atomText(inner);

      await $.nextTick();
      $outer.atomUnbind();

      outer.value = 'X';
      inner.value = 'Y';
      await $.nextTick();

      expect($outer.attr('data-val')).toBe('O');
      expect($inner.text()).toBe('I');
    });
  });

  describe('Safety & Robustness', () => {
    it('Security: atomAttr blocks dangerous attributes, srcdoc, style, and srcset', async () => {
      const warnSpy = silenceConsoleWarn();
      const $div = appendToBody('<div>');
      const $iframe = appendToBody('<iframe>');
      const $img = appendToBody('<img>');

      $div.atomAttr('onclick', $.atom('alert(1)'));
      $div.atomAttr('style', $.atom('background: url(javascript:alert(1))'));
      $iframe.atomAttr('srcdoc', $.atom('<script>parent.x()</script>'));
      $iframe.atomAttr('SrcDoc', $.atom('<script>parent.x()</script>'));
      $iframe.atomAttr('title', $.atom('ok'));
      $img.atomAttr('srcset', $.atom('javascript:alert(1) 1x'));

      await $.nextTick();
      expect($div.attr('onclick')).toBeUndefined();
      expect($div.attr('style')).toBeUndefined();
      expect($iframe.attr('srcdoc')).toBeUndefined();
      expect($iframe.attr('title')).toBe('ok');
      expect($img.attr('srcset')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(5);
    });

    it('Security: atomProp blocks dangerous properties, URLs, srcset, and style', async () => {
      const warnSpy = silenceConsoleWarn();
      const $div = appendToBody('<div>');
      const $img = appendToBody('<img>');
      const $link1 = appendToBody('<a>');
      const $link2 = appendToBody('<a>');

      $div.atomProp('innerHTML', $.atom('<script>'));
      $div.atomProp('style', $.atom('background: url(javascript:alert(1))'));
      $img.atomProp('src', $.atom('javascript:alert(1)'));
      $img.atomProp('srcset', $.atom('javascript:alert(1) 1x'));
      $link1.atomProp('href', $.atom(new URL('javascript:alert(1)')));
      $link2.atomProp('href', $.atom({ toString: () => 'javascript:alert(1)' }));

      await $.nextTick();
      expect($div.html()).toBe('');
      expect($div.attr('style')).toBeUndefined();
      expect(($img[0] as HTMLImageElement | undefined)?.src).toBe('');
      expect($img.prop('srcset')).toBe('');
      expect($link1.attr('href')).toBeUndefined();
      expect($link2.attr('href')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(6);
    });

    it('Guards & invalid arguments: warns on invalid usage and ignores null maps', () => {
      const warnSpy = silenceConsoleWarn();
      const $div = $('<div>');
      const $input = $('<input>');

      $div.atomVal($.atom(''));
      $div.atomChecked($.atom(true));
      // @ts-expect-error
      $input.atomClass('active');
      // @ts-expect-error
      $div.atomClass(null);

      expect(warnSpy).toHaveBeenCalledTimes(4);
      expect($div).toBeInstanceOf($);
    });

    it('Robustness: multi-element sets and static arrays', async () => {
      const text = $.atom('hi');
      const $els = appendToBody('<span></span><span></span>');
      const $mixed = $els.add(document.createTextNode('skip'));

      $mixed.atomText(text);
      await $.nextTick();
      expect($els.eq(0).text()).toBe('hi');
      expect($els.eq(1).text()).toBe('hi');

      // Should not confuse static array with a tuple in atomText
      const staticArray = ['a', 'b'];
      $els.eq(0).atomText(staticArray);
      await $.nextTick();
      expect($els.eq(0).text()).toMatch(/a,?b/);
    });

    it('atomBind: flushes effect binders before imperative binders (select html + val, reentrant remove, no cross-element hijack)', async () => {
      // 1. Order: html populates <select> options before val sets selected value
      const selected = $.atom('b');
      const $select = appendToBody('<select>');
      $select.atomBind({
        html: '<option value="a">A</option><option value="b">B</option>',
        val: selected,
      });
      expect($select.val()).toBe('b');

      // 2. Reentrant remove inside val.format leaves zero zombie effects
      const active = $.atom(true);
      const valAtom = $.atom('x');
      const $input = appendToBody('<input>');
      $input.atomBind({
        class: { active },
        val: [
          valAtom,
          {
            format: (v) => {
              $input.remove();
              return String(v);
            },
          },
        ],
      });
      expect(active.subscriberCount()).toBe(0);
      expect(valAtom.subscriberCount()).toBe(0);

      // 3. Cross-element binding inside val.format is not hijacked by host element
      const textAtom = $.atom('hello');
      const formatSource = $.atom('init');
      const $host = appendToBody('<input>');
      const $other = appendToBody('<span>');
      $host.atomBind({
        attr: { 'data-x': textAtom },
        val: [
          formatSource,
          {
            format: (v) => {
              $other.atomText(textAtom);
              return String(v);
            },
          },
        ],
      });
      await $.nextTick();
      expect($other.text()).toBe('hello');
      $other.remove();
      textAtom.value = 'updated';
      await $.nextTick();
      expect($other.text()).toBe('hello');
      expect($host.attr('data-x')).toBe('updated');
    });

    it('atomProp: preserves sibling properties when a getter-only property is present', async () => {
      const $div = appendToBody('<div>');
      $div.atomProp({
        tagName: $.atom('SPAN'),
        id: $.atom('kept-id'),
      });
      await $.nextTick();

      expect($div[0]?.tagName).toBe('DIV');
      expect($div[0]?.id).toBe('kept-id');
    });

    it('atomAttr: filterSafeMap isolates caller mutations and handles __proto__ safely', async () => {
      silenceConsoleWarn();
      const a = $.atom('first');
      const b = $.atom('second');
      const attrs: Record<string, unknown> = { title: a };
      const $div = appendToBody('<div>');

      $div.atomAttr(attrs as Record<string, typeof a>);
      attrs.title = b;
      a.value = 'updated-a';
      await $.nextTick();
      expect($div.attr('title')).toBe('updated-a');

      const protoPayload = JSON.parse('{"onclick":"alert(1)","__proto__":"safe-val"}') as Record<
        string,
        string
      >;
      const $div2 = appendToBody('<div>');
      $div2.atomAttr(protoPayload);
      await $.nextTick();
      expect($div2.attr('onclick')).toBeUndefined();
      expect($div2.attr('__proto__')).toBe('safe-val');
    });
  });
});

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
      const errorSpy = silenceDebugError();

      $(document.createElement('div')).atomText(rej);

      await $.nextTick();
      expect(errorSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), error);
    });

    it('handles updater error gracefully by logging error', () => {
      const errorSpy = silenceDebugError();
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
      const errorSpy = silenceDebugError();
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
