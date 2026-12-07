import $ from 'jquery';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { bindOn } from '@/bindings/chainable';
import { setupDOMCleanup } from '../utils/test-helpers';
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

    it('atomCss: supports units and value updates', async () => {
      const opacity = $.atom(0.5);
      const width = $.atom(100);
      const $element = appendToBody('<div>');

      $element.atomCss({ opacity, width: [width, 'px'] });

      await $.nextTick();
      expect($element.css('opacity')).toBe('0.5');
      expect($element.css('width')).toBe('100px');

      width.value = 200;
      await $.nextTick();
      expect($element.css('width')).toBe('200px');
    });

    it('atomCss: single property with unit option', async () => {
      const width = $.atom(120);
      const $element = appendToBody('<div>');

      $element.atomCss('width', width, 'px');
      await $.nextTick();
      expect($element.css('width')).toBe('120px');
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
      $div.atomBind({ html });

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

    it('unpacking handles null or undefined as second argument without crashing', async () => {
      const element = document.createElement('div');
      const val = $.atom(10);
      // Passing null to ensure the unpack logic respects the tuple shape.
      expect(() => {
        $(element).atomBind({
          val: [val, null],
        });
      }).not.toThrow();

      expect(() => {
        $(element).atomBind({
          val: [val, undefined],
        });
      }).not.toThrow();
    });

    it('unpacking handles null options on input val binding without crashing and syncs value', async () => {
      const val = $.atom('a');
      const $input = $('<input>');

      expect(() => {
        $input.atomBind({
          val: [val, null],
        });
      }).not.toThrow();

      await $.nextTick();
      expect($input.val()).toBe('a');

      val.value = 'b';
      await $.nextTick();
      expect($input.val()).toBe('b');

      $input.atomUnbind();
    });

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
    it('Security: blocks dangerous attributes and properties', async () => {
      const warnSpy = vi.spyOn(console, 'warn');
      const $element = $('<div>');

      $element.atomAttr('onclick', $.atom('alert(1)'));
      $element.atomProp('innerHTML', $.atom('<script>'));

      await $.nextTick();
      expect($element.attr('onclick')).toBeUndefined();
      expect($element.html()).toBe('');
      expect(warnSpy).toHaveBeenCalled();
    });

    it('Security: blocks srcdoc attribute regardless of case', async () => {
      const warnSpy = vi.spyOn(console, 'warn');
      const $iframe = $('<iframe>');

      $iframe.atomAttr('srcdoc', $.atom('<script>parent.x()</script>'));
      $iframe.atomAttr('SrcDoc', $.atom('<script>parent.x()</script>'));
      $iframe.atomAttr('title', $.atom('ok'));

      await $.nextTick();
      expect($iframe.attr('srcdoc')).toBeUndefined();
      expect($iframe.attr('title')).toBe('ok');
      expect(warnSpy).toHaveBeenCalled();
    });

    it('Guards: warns on invalid use cases', () => {
      const warnSpy = vi.spyOn(console, 'warn');
      const $div = $('<div>');
      const $input = $('<input>');

      // Non-input atomVal
      $div.atomVal($.atom(''));
      // @ts-expect-error
      $input.atomClass('active');

      expect(warnSpy).toHaveBeenCalledTimes(2);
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

    it('atomChecked: warns on non-input element', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const $div = $('<div>');
      $div.atomChecked($.atom(true));
      expect(warnSpy).toHaveBeenCalled();
    });

    it('atomProp: blocks dangerous URL properties', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const $element = $('<img>');
      $element.atomProp('src', $.atom('javascript:alert(1)'));
      await $.nextTick();
      expect(($element[0] as HTMLImageElement | undefined)?.src).toBe('');
      expect(warnSpy).toHaveBeenCalled();
    });

    it('resolveArgs: should handle null/falsy map gracefully', () => {
      const $element = $('<div>');
      // @ts-expect-error
      $element.atomClass(null);
      expect($element).toBeInstanceOf($);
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

      // 2. Reentrant remove inside val.setup leaves zero zombie effects
      const active = $.atom(true);
      const valAtom = $.atom('x');
      const $input = appendToBody('<input>');
      const previousChange = $.event.special.change;
      $.event.special.change = {
        setup() {
          $input.remove();
          return false;
        },
      };
      try {
        $input.atomBind({
          class: { active },
          val: [valAtom, { event: 'change' }],
        });
      } finally {
        if (previousChange) $.event.special.change = previousChange;
        else Reflect.deleteProperty($.event.special, 'change');
      }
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

    it('Security: atomAttr blocks dangerous style and srcset values', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const $div = appendToBody('<div>');
      const $img = appendToBody('<img>');

      $div.atomAttr('style', $.atom('background: url(javascript:alert(1))'));
      $img.atomAttr('srcset', $.atom('javascript:alert(1) 1x'));
      await $.nextTick();

      expect($div.attr('style')).toBeUndefined();
      expect($img.attr('srcset')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });

    it('Security: atomProp blocks non-string URL payloads, srcset, and dangerous style', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const $link1 = appendToBody('<a>');
      const $link2 = appendToBody('<a>');
      const $img = appendToBody('<img>');
      const $div = appendToBody('<div>');

      $link1.atomProp('href', $.atom(new URL('javascript:alert(1)')));
      $link2.atomProp('href', $.atom({ toString: () => 'javascript:alert(1)' }));
      $img.atomProp('srcset', $.atom('javascript:alert(1) 1x'));
      $div.atomProp('style', $.atom('background: url(javascript:alert(1))'));
      await $.nextTick();

      expect($link1.attr('href')).toBeUndefined();
      expect($link2.attr('href')).toBeUndefined();
      expect($img.prop('srcset')).toBe('');
      expect($div.attr('style')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(4);
      warnSpy.mockRestore();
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
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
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
      warnSpy.mockRestore();
    });

    it('atomMount: isolates default props across collections and runs teardown before host bindings dispose', () => {
      // 1. Default props are frozen and cannot leak across elements
      const $items = appendToBody('<div class="m"></div><div class="m"></div>');
      const receivedProps: unknown[] = [];
      $items.atomMount((_$el, props: Record<string, unknown>) => {
        receivedProps.push(props);
        expect(Object.isFrozen(props)).toBe(true);
      });
      expect(receivedProps).toHaveLength(2);

      // 2. Teardown runs before host bindings (atomOn) are disposed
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
      $host.atomUnmount();
      expect(order).toEqual(['teardown', 'handler']);
    });
  });
});
