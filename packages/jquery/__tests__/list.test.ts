import { beforeEach, describe, expect, it, vi } from 'vitest';
import $ from '@/index';
import { disablejQueryOverrides, enablejQueryOverrides } from '@/jquery-patch';
import { injectKeyToHtml, type ListContext, resolveEventTarget } from '@/list';
import * as registry from '@/registry';
import { createDeferred, setupDOMCleanup, silenceConsoleWarn } from './test-helpers';

describe('$.atomList (Integration)', () => {
  const EXPANDO = 'data-test-expando';
  const { appendToBody } = setupDOMCleanup();
  let $container: JQuery;

  beforeEach(() => {
    $container = appendToBody('<div>');
  });

  function getTexts($root: JQuery, selector = 'span'): string[] {
    return $root
      .find(selector)
      .map((_, element) => $(element).text())
      .get();
  }

  describe('Core Rendering & Reconciliation', () => {
    it('removes obsolete items while the list is detached', async () => {
      const items = $.atom(['a', 'b']);
      $container.atomList(items, { key: (item) => item, render: (item) => `<span>${item}</span>` });
      await $.nextTick();
      $container.detach();
      await $.nextTick();

      items.value = ['b'];
      await $.nextTick();
      expect($container.find('span')).toHaveLength(1);
      expect($container.find('span').text()).toBe('b');
      $container.appendTo(document.body);
      expect($container.text()).toBe('b');
    });

    it('should handle empty state transitions', async () => {
      const itemsList = $.atom<string[]>(['a']);

      $container.atomList(itemsList, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        empty: '<p>Empty</p>',
      });

      await $.nextTick();
      expect($container.find('span').length).toBe(1);
      expect($container.find('p').length).toBe(0);

      itemsList.value = [];
      await $.nextTick();
      expect($container.find('span').length).toBe(0);
      expect($container.find('p').text()).toBe('Empty');

      itemsList.value = ['b'];
      await $.nextTick();
      expect($container.find('p').length).toBe(0);
      expect($container.find('span').text()).toBe('b');

      // [Stability] Releasing empty list multiple times should not corrupt internal state
      itemsList.value = [];
      itemsList.value = [];
      itemsList.value = ['c'];
      await $.nextTick();
      expect($container.find('span').text()).toBe('c');
    });

    it.each([
      ['without onRemove', undefined],
      ['with onRemove', () => {}],
    ] as const)('should keep the empty placeholder on [] -> [] (%s)', async (_, onRemove) => {
      const itemsList = $.atom<string[]>([]);

      $container.atomList(itemsList, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        empty: '<p>Empty</p>',
        ...(onRemove ? { onRemove } : {}),
      });

      await $.nextTick();
      expect($container.find('p').length).toBe(1);

      itemsList.value = [];
      await $.nextTick();
      expect($container.find('p').length).toBe(1);
    });

    it('should correctly handle empty DocumentFragment across [] -> [a] -> [] cycles', async () => {
      const itemsList = $.atom<string[]>([]);
      const frag = document.createDocumentFragment();
      const p = document.createElement('p');
      p.className = 'empty-doc-frag';
      p.textContent = 'Empty Fragment';
      frag.appendChild(p);

      $container.atomList(itemsList, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        empty: frag,
      });

      await $.nextTick();
      expect($container.find('.empty-doc-frag').length).toBe(1);

      // Transition to non-empty: empty placeholder should be removed
      itemsList.value = ['item1'];
      await $.nextTick();
      expect($container.find('.empty-doc-frag').length).toBe(0);
      expect($container.find('span').text()).toBe('item1');

      // Transition back to empty: empty placeholder should be restored
      itemsList.value = [];
      await $.nextTick();
      expect($container.find('span').length).toBe(0);
      expect($container.find('.empty-doc-frag').length).toBe(1);
      expect($container.find('.empty-doc-frag').text()).toBe('Empty Fragment');
    });

    it('should safely ignore non-element nodes in collection when calling atomList', () => {
      const textNode = document.createTextNode('text');
      const elementNode = document.createElement('div');
      const mixed = $([textNode, elementNode] as unknown as HTMLElement[]);

      const items = $.atom(['hello']);
      expect(() => {
        mixed.atomList(items, {
          key: (item) => item,
          render: (item) => `<span>${item}</span>`,
        });
      }).not.toThrow();
    });

    it('should support items with multiple root elements and correct key mapping', async () => {
      const items = $.atom([{ id: 1 }, { id: 2 }]);

      $container.atomList(items, {
        key: 'id',
        // One item renders 2 elements
        render: (item) => `<i class="prefix">${item.id}</i><b class="content">${item.id}</b>`,
      });

      await $.nextTick();

      const $children = $container.children();
      expect($children.length).toBe(4); // 2 elements * 2 items

      // Ensure all root elements belonging to the same item share the same key
      expect($children.eq(0).attr('data-atom-key')).toBe('1');
      expect($children.eq(1).attr('data-atom-key')).toBe('1');
      expect($children.eq(2).attr('data-atom-key')).toBe('2');
      expect($children.eq(3).attr('data-atom-key')).toBe('2');
    });

    it('should reuse existing DOM elements and handle reconciliation', async () => {
      const items = $.atom([
        { id: 1, text: 'A' },
        { id: 2, text: 'B' },
        { id: 3, text: 'C' },
      ]);
      const $ul = appendToBody('<ul>');

      $ul.atomList(items, {
        key: 'id',
        render: (item) => `<li id="item-${item.id}">${item.text}</li>`,
        update: ($element, item) => $element.text(item.text),
      });

      await $.nextTick();

      const $elA = $ul.find('#item-1');
      $elA.attr(EXPANDO, 'A');
      $ul.find('#item-2').attr(EXPANDO, 'B');
      $ul.find('#item-3').attr(EXPANDO, 'C');

      items.value = [
        { id: 3, text: 'C' },
        { id: 1, text: 'A-updated' },
        { id: 2, text: 'B' },
      ];
      await $.nextTick();

      const $children = $ul.children();
      expect($children.eq(0).attr('id')).toBe('item-3');
      expect($children.eq(1).attr('id')).toBe('item-1');
      expect($children.eq(2).attr('id')).toBe('item-2');
      expect($children.eq(1).attr(EXPANDO)).toBe('A');
      expect($children.eq(1).text()).toBe('A-updated');
      expect($children[1] === $elA[0]).toBe(true);
    });

    it('should handle middle insertion and reverse order efficiently', async () => {
      const items = $.atom([1, 3, 5]);
      const $ul = appendToBody('<ul>');

      $ul.atomList(items, {
        key: (item: number) => item,
        render: (item) => `<li>${item}</li>`,
      });

      await $.nextTick();
      const el1 = $ul.children()[0];
      const el3 = $ul.children()[1];

      items.value = [1, 2, 3, 4, 5];
      await $.nextTick();
      expect($ul.children().length).toBe(5);
      expect($ul.children()[0] === el1).toBe(true);
      expect($ul.children()[2] === el3).toBe(true);

      items.value = [5, 4, 3, 2, 1];
      await $.nextTick();
      const reversed = $ul
        .children()
        .map((_, element) => $(element).text())
        .get();
      expect(reversed).toEqual(['5', '4', '3', '2', '1']);
    });

    it('should not use innerHTML optimization if item contains text nodes', async () => {
      const list = $.atom(['A']);

      $container.atomList(list, {
        key: (i: string) => i,
        render: (i: string) => ` ${i} <span>X</span>`, // Leading space and span
      });

      await $.nextTick();
      list.value = ['B'];
      await $.nextTick();

      expect($container.text().includes('B')).toBe(true);
      expect($container.find('span').length).toBe(1);
    });

    it('should not duplicate elements when replacing multi-root items', async () => {
      const list = $.atom([{ id: 1, text: 'A' }]);

      $container.atomList(list, {
        key: 'id',
        render: (item) => `<b class="root1">${item.id}</b><i class="root2">${item.text}</i>`,
      });

      await $.nextTick();
      expect($container.children().length).toBe(2);

      // Update item (force replacement by changing content without update fn)
      list.value = [{ id: 1, text: 'B' }];
      await $.nextTick();

      expect($container.children().length).toBe(2);
      expect($container.find('.root2').text()).toBe('B');
    });

    it('should re-render when an item is shallow-copied after deep mutation (isEqual: false)', async () => {
      const items = $.atom([{ id: 1, nested: { value: 1 } }]);
      const $ul = appendToBody('<ul>');

      $ul.atomList(items, {
        key: 'id',
        render: (item) => `<li id="item-${item.id}">${item.nested.value}</li>`,
        isEqual: () => false,
      });

      await $.nextTick();
      expect($ul.find('li').text()).toBe('1');

      const item = items.value[0];
      if (!item) throw new Error('Expected item to be defined');
      item.nested.value = 2;
      items.value = [{ ...item }];
      await $.nextTick();

      expect($ul.find('li').text()).toBe('2');
    });

    it('should support rendering fallback to standard path on text nodes and placeItems with callbacks/events', async () => {
      // 1. renderItems returning a text node -> allElements = false
      const list = $.atom(['A']);
      const $container1 = appendToBody('<div>');
      $container1.atomList(list, {
        key: (item) => item,
        render: (item) => `some text ${item}`, // text node
      });
      await $.nextTick();
      expect($container1.text()).toBe('some text A');

      // 2. placeItems fast-path (htmlFragments) with onAdd callback
      const list2 = $.atom(['A']);
      const $container2 = appendToBody('<div>');
      const onAdd = vi.fn();
      $container2.atomList(list2, {
        key: (item) => item,
        render: (item) => `<span>${item}</span>`,
        onAdd,
      });
      await $.nextTick();
      expect(onAdd).toHaveBeenCalled();

      // 3. placeItems standard path with events and onAdd callback
      const list3 = $.atom(['A']);
      const $container3 = appendToBody('<div>');
      const onAdd3 = vi.fn();
      $container3.atomList(list3, {
        key: (item) => item,
        render: (item) => `<span>${item}</span>`,
        events: {
          'click span': () => {},
        },
        onAdd: onAdd3,
      });
      await $.nextTick();
      expect(onAdd3).toHaveBeenCalled();
    });

    it('should escape key attribute to prevent XSS breakout', async () => {
      const items = $.atom([{ name: '" onmouseover="alert(1)', value: 'x' }]);

      $container.atomList(items, {
        key: 'name',
        render: (item) => `<span>${item.value}</span>`,
      });

      await $.nextTick();
      const child = $container.find('span');
      expect(child.attr('onmouseover')).toBeUndefined();
    });
  });

  describe('Lifecycle & Cleanup', () => {
    it('should dispose effect on re-render without relying on internal classes', async () => {
      let runCount = 0;
      const items = $.atom([{ id: 1, value: 'a' }]);
      const trigger = $.atom(0);

      $container.atomList(items, {
        key: 'id',
        render: () => `<span></span>`,
        bind: ($element) => {
          $element.atomText(
            $.computed(() => {
              trigger.value; // Dependency
              runCount++;
              return '';
            })
          );
        },
      });

      await $.nextTick();
      expect(runCount).toBe(1);

      // Force re-render of item 1 (new object, same key)
      items.value = [{ id: 1, value: 'b' }];
      await $.nextTick();

      // Trigger change should only run the NEW effect once
      runCount = 0;
      trigger.value++;
      await $.nextTick();

      expect(runCount).toBe(1); // If > 1, old effect wasn't disposed
    });

    it('should clean up previous binding, child node bindings, and registry callbacks when re-bound', async () => {
      const list1 = $.atom(['item1']);
      const list2 = $.atom(['item2']);
      const childAtom = $.atom('initial');
      let render1Count = 0;

      $container.atomList(list1, {
        key: (item: string) => item,
        render: (item) => {
          render1Count++;
          return `<span class="item">${item}</span>`;
        },
      });
      await $.nextTick();
      expect(render1Count).toBe(1);
      expect(list1.subscriberCount()).toBe(1);

      const $item = $container.find('.item');
      const itemEl = $item[0] as HTMLElement;
      $item.atomText(childAtom);
      await $.nextTick();
      expect(registry.hasBind(itemEl)).toBe(true);

      // Re-bind with a new list
      $container.atomList(list2, {
        key: (item: string) => item,
        render: (item) => `<span class="item">${item}</span>`,
      });
      await $.nextTick();

      expect($container.children().length).toBe(1);
      expect($container.children().eq(0).text()).toBe('item2');
      expect(registry.hasBind(itemEl)).toBe(false);
      expect(list1.subscriberCount()).toBe(0);
      expect(list2.subscriberCount()).toBe(1);

      render1Count = 0;
      list1.value = ['item1', 'extra'];
      await $.nextTick();
      expect(render1Count).toBe(0);

      $container.atomUnbind();
      expect(list2.subscriberCount()).toBe(0);
      if ($container[0]) expect(registry.hasBind($container[0])).toBe(false);
    });

    it('should prevent element removal when re-bound during async removal', async () => {
      // Test commitRemoval re-bound check: set data-atom-key on the element during the async removal hook
      const list = $.atom([{ id: 1 }]);
      $container.atomList(list, {
        key: 'id',
        render: (item) => `<span class="item-${item.id}"></span>`,
        onRemove: ($element) => {
          // Manually add the key back to trigger re-bound check in commitRemoval
          $element.attr('data-atom-key', '1');
          return Promise.resolve();
        },
      });
      await $.nextTick();

      list.value = [];
      await $.nextTick();

      // The span should STILL be there because we manually set data-atom-key back
      expect($container.find('.item-1').length).toBe(1);
    });

    it('should call onRemove once per removed item', async () => {
      const list = $.atom([{ id: 1 }, { id: 2 }, { id: 3 }]);
      const onRemove = vi.fn();
      $container.atomList(list, {
        key: 'id',
        render: (item) => `<span class="item-${item.id}"></span>`,
        onRemove,
      });
      await $.nextTick();

      list.value = [{ id: 1 }, { id: 3 }];
      await $.nextTick();

      expect(onRemove).toHaveBeenCalledTimes(1);
      expect($container.find('.item-2').length).toBe(0);
    });

    it('should clean up child node bindings when list becomes empty without onRemove hook', async () => {
      const list = $.atom(['item1']);

      $container.atomList(list, {
        key: (item) => item,
        render: (item) => `<span class="item">${item}</span>`,
      });
      await $.nextTick();

      const $item = $container.find('.item');
      const itemEl = $item[0] as HTMLElement;

      const atom = $.atom('initial');
      $item.atomText(atom);
      await $.nextTick();

      expect(registry.hasBind(itemEl)).toBe(true);

      list.value = [];
      await $.nextTick();

      expect(registry.hasBind(itemEl)).toBe(false);
    });

    it('should clean up child node bindings on empty without onRemove even when jQuery overrides are disabled', async () => {
      disablejQueryOverrides();
      try {
        const list = $.atom(['item1']);

        $container.atomList(list, {
          key: (item) => item,
          render: (item) => `<span class="item">${item}</span>`,
        });
        await $.nextTick();

        const $item = $container.find('.item');
        const itemEl = $item[0] as HTMLElement;
        $item.atomText($.atom('initial'));
        await $.nextTick();
        expect(registry.hasBind(itemEl)).toBe(true);

        list.value = [];
        await $.nextTick();

        expect(registry.hasBind(itemEl)).toBe(false);
      } finally {
        enablejQueryOverrides();
      }
    });

    it('should remove trailing sibling nodes on ForceReplace when the first node was already detached', async () => {
      const list = $.atom([{ id: 1, text: 'a' }]);

      $container.atomList(list, {
        key: (item) => item.id,
        render: (item) =>
          `<span class="first">${item.text}</span><em class="second">${item.text}</em>`,
      });
      await $.nextTick();

      $container.find('.first')[0]?.remove();
      expect($container.find('.second').length).toBe(1);

      list.value = [{ id: 1, text: 'b' }];
      await $.nextTick();

      expect($container.find('.first').text()).toBe('b');
      expect($container.find('.second').length).toBe(1);
      expect($container.find('.second').text()).toBe('b');
    });

    it('should replace element with native DOM and invoke onAdd when ForceReplace occurs', async () => {
      const list = $.atom([{ id: 1, value: 'A' }]);
      const onAdd = vi.fn();

      $container.atomList(list, {
        key: (item) => item.id,
        render: (item) => `<span>${item.value}</span>`,
        onAdd,
      });
      await $.nextTick();
      const firstEl = $container.find('span')[0];
      expect(firstEl?.textContent).toBe('A');
      expect(onAdd).toHaveBeenCalledTimes(1);

      onAdd.mockClear();

      list.value = [{ id: 1, value: 'B' }];
      await $.nextTick();

      const secondEl = $container.find('span')[0];
      expect(secondEl?.textContent).toBe('B');
      expect(secondEl).not.toBe(firstEl);
      expect(firstEl?.parentNode).toBeNull();
      expect(onAdd).toHaveBeenCalledTimes(1);
    });

    it('should preserve focus when reordering elements synchronously', async () => {
      const items = $.atom([{ id: 1 }, { id: 2 }, { id: 3 }]);
      $container.atomList(items, {
        key: 'id',
        render: (item) => `<div><input id="input-${item.id}" /></div>`,
      });
      await $.nextTick();

      const input1 = document.getElementById('input-1') as HTMLInputElement;
      input1.focus();
      expect(document.activeElement).toBe(input1);

      items.value = [{ id: 3 }, { id: 1 }, { id: 2 }];
      await $.nextTick();

      const children = $container.children();
      expect(children.eq(0).find('input').attr('id')).toBe('input-3');
      expect(children.eq(1).find('input').attr('id')).toBe('input-1');
      expect(children.eq(2).find('input').attr('id')).toBe('input-2');
      expect(document.activeElement).toBe(input1);
    });
  });

  describe('Events Delegation', () => {
    it('should delegate events with correct context and handle lifecycle', async () => {
      const items = $.atom([{ id: 1 }, { id: 2 }]);
      const handler = vi.fn();

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<div class="row"><button class="btn">${item.id}</button></div>`,
        events: {
          'click .btn': handler,
          click: handler,
        },
      });

      await $.nextTick();

      // 1. Child selector delegation and context (item, index, event)
      const $btn = $container.find('.btn').eq(1);
      const btnEl = $btn[0];
      if (!btnEl) throw new Error('Expected button element to be defined');
      $(btnEl).trigger('click');
      expect(handler).toHaveBeenCalledTimes(2); // btn click + row bubble
      const call = handler.mock.calls[0];
      if (!call) throw new Error('Expected call to be defined');
      const [item, index, event] = call;
      expect(item).toEqual({ id: 2 });
      expect(index).toBe(1);
      expect(event).toBeDefined();

      // 2. Index reporting after reorder
      items.value = [{ id: 2 }, { id: 1 }];
      await $.nextTick();
      handler.mockClear();
      const btnEl2 = $container.find('.btn').eq(0)[0];
      if (!btnEl2) throw new Error('Expected button element to be defined');
      $(btnEl2).trigger('click'); // Item 2 is now at index 0
      expect(handler.mock.calls[0]?.[1]).toBe(0);

      // 3. Child selector scoping (must not escape item root)
      appendToBody('<div class="outside-btn">');
      const handler2 = vi.fn();
      $container.atomList(items, {
        key: 'id',
        render: () => `<div class="row">text</div>`,
        events: { 'click .outside-btn': handler2 },
      });
      await $.nextTick();
      const rowEl = $container.find('.row')[0];
      if (!rowEl) throw new Error('Expected row element to be defined');
      $(rowEl).trigger('click');
      expect(handler2).not.toHaveBeenCalled();

      // 4. Unbind cleanup
      $container.atomUnbind();
      handler.mockClear();
      const btnEl3 = $container.find('.btn').eq(0)[0];
      if (btnEl3) $(btnEl3).trigger('click');
      expect(handler).not.toHaveBeenCalled();
    });

    it('should ignore events from removed or async-removing items', async () => {
      const { promise: removePromise, resolve: resolveRemove } = createDeferred();
      const items = $.atom([{ id: 1 }, { id: 2 }]);
      const handler = vi.fn();

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<button class="btn">${item.id}</button>`,
        onRemove: () => removePromise,
        events: { 'click .btn': handler },
      });

      await $.nextTick();
      const $btn1 = $container.find('.btn').eq(0);

      // Remove item 1, but it stays in DOM due to async onRemove
      items.value = [{ id: 2 }];
      await $.nextTick();

      const btnEl4 = $btn1[0];
      if (!btnEl4) throw new Error('Expected button element to be defined');
      $(btnEl4).trigger('click');
      expect(handler).not.toHaveBeenCalled();

      resolveRemove();
    });

    it('should correctly trigger parent events even if triggered from within a nested list', async () => {
      const parentItems = $.atom([{ id: 'p1', children: ['c1', 'c2'] }]);
      const parentHandler = vi.fn();
      const childHandler = vi.fn();

      $container.atomList(parentItems, {
        key: 'id',
        render: (pItem) =>
          `<div class="parent-item" id="${pItem.id}"><div class="child-list"></div></div>`,
        bind: ($parentEl, pItem) => {
          const childItems = $.atom(pItem.children);
          $parentEl.find('.child-list').atomList(childItems, {
            key: (cItem) => cItem,
            render: (cItem) => `<button class="child-btn" id="${cItem}">${cItem}</button>`,
            events: {
              'click .child-btn': childHandler,
            },
          });
        },
        events: {
          'click .child-btn': parentHandler,
        },
      });

      await $.nextTick();

      const $btn = $container.find('.child-btn').eq(0);
      const btnEl5 = $btn[0];
      if (!btnEl5) throw new Error('Expected button element to be defined');
      $(btnEl5).trigger('click');

      expect(childHandler).toHaveBeenCalledTimes(1);
      expect(parentHandler).toHaveBeenCalledTimes(1);
    });
  });

  describe('Async & Race Conditions', () => {
    it('should manage DOM integrity during async removals and re-entries', async () => {
      const { promise: removePromise, resolve: resolveRemove } = createDeferred();
      const items = $.atom([{ id: 1 }, { id: 2 }, { id: 3 }]);

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<span data-id="${item.id}"></span>`,
        onRemove: () => removePromise,
      });

      await $.nextTick();

      // 1. Reorder and removal simultaneously
      items.value = [{ id: 3 }, { id: 1 }];
      await $.nextTick();

      // 2. Re-add an item while it is still being removed
      items.value = [{ id: 3 }, { id: 2 }, { id: 1 }];
      await $.nextTick();

      resolveRemove();
      await $.nextTick();

      const order = $container
        .find('span')
        .map((_, element) => $(element).attr('data-id'))
        .get();

      expect(order).toEqual(['3', '2', '1']);
      expect($container.find('span').length).toBe(3); // No duplicate for '2'
    });
  });

  describe('Edge Cases & Robustness', () => {
    it('renders duplicate keys introduced by an update and reconciles the next update', async () => {
      const items = $.atom([{ id: 1 }, { id: 2 }]);

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<span>${item.id}</span>`,
      });
      await $.nextTick();

      items.value = [{ id: 1 }, { id: 3 }, { id: 3 }, { id: 2 }];
      await $.nextTick();
      expect(getTexts($container)).toEqual(['1', '3', '3', '2']);

      items.value = [{ id: 1 }, { id: 3 }, { id: 4 }, { id: 2 }];
      await $.nextTick();
      expect(getTexts($container)).toEqual(['1', '3', '4', '2']);
    });

    it('should render duplicates on initial render and stay fresh on later updates', async () => {
      const list = $.atom([{ id: 1 }, { id: 2 }, { id: 2 }]);

      $container.atomList(list, {
        key: 'id',
        render: (i: { id: number }) => `<span>${i.id}</span>`,
        update: ($element, i: { id: number }) => $element.text(`u${i.id}`),
      });

      await $.nextTick();
      expect($container.find('span').length).toBe(3);

      // Resolve the duplicate; every rendered item must reflect current data
      list.value = [{ id: 1 }, { id: 3 }, { id: 2 }];
      await $.nextTick();

      expect(getTexts($container)).toEqual(['1', '3', '2']);
    });

    it('should not re-render a live duplicate sibling while its superseded twin is pending async removal', async () => {
      const { promise: removePromise, resolve: resolveRemove } = createDeferred();
      const list = $.atom([
        { id: 1, v: 0 },
        { id: 2, v: 1 },
        { id: 2, v: 2 },
      ]);
      const onAdd = vi.fn();

      $container.atomList(list, {
        key: 'id',
        render: (i: { id: number; v: number }) => `<span>${i.id}-${i.v}</span>`,
        update: ($element, i: { id: number; v: number }) => $element.text(`u${i.id}-${i.v}`),
        onAdd,
        onRemove: () => removePromise,
      });

      await $.nextTick();
      // Initial render: 3 items added (the third is the fresh duplicate).
      expect(onAdd).toHaveBeenCalledTimes(3);

      // Resolve the duplicate: the superseded occurrence starts an async removal.
      list.value = [
        { id: 1, v: 0 },
        { id: 2, v: 1 },
      ];
      await $.nextTick();

      // Capture the live key-2 element before the next update.
      const liveElement = $container.find('span').get()[1];
      expect(liveElement?.textContent).toBe('2-1');

      // While the twin's removal is pending, update data: the live key-2 item
      // must be patched IN PLACE (same node, update callback), NOT re-added.
      list.value = [
        { id: 1, v: 0 },
        { id: 3, v: 5 },
        { id: 2, v: 9 },
      ];
      await $.nextTick();

      expect(onAdd).toHaveBeenCalledTimes(4); // only id:3 is new
      const spans = $container.find('span').get();
      const patchedLive = spans.find((el) => el === liveElement);
      expect(patchedLive?.textContent).toBe('u2-9');
      const texts = $(spans)
        .map((_, element) => element.textContent)
        .get();
      expect(texts).toEqual(['1-0', '3-5', 'u2-9', '2-2']); // last = pending twin

      resolveRemove();
    });

    it('handles lists with sparse, undefined, and null entries across updates, reordering, and string key selectors', async () => {
      const list = $.atom<({ id: number } | undefined)[]>([{ id: 1 }, undefined, { id: 2 }]);

      $container.atomList(list, {
        key: (item) => item?.id ?? 'empty',
        render: (item) => `<span>${item?.id ?? 'empty'}</span>`,
      });
      await $.nextTick();
      expect($container.find('span').length).toBe(2);
      expect($container.text()).toContain('1');
      expect($container.text()).not.toContain('empty');
      expect($container.text()).toContain('2');

      list.value = [undefined, { id: 1 }, { id: 2 }];
      await $.nextTick();
      expect($container.find('span').length).toBe(2);

      list.value = [{ id: 2 }, { id: 1 }];
      await $.nextTick();
      expect(getTexts($container)).toEqual(['2', '1']);

      const $nullishContainer = appendToBody('<div>');
      const nullishList = $.atom<({ id: number } | null | undefined)[]>([
        { id: 1 },
        null,
        undefined,
        { id: 2 },
      ]);
      $nullishContainer.atomList(nullishList, {
        key: 'id' as keyof ({ id: number } | null | undefined),
        render: (item) => `<span>${item ? item.id : 'nullish'}</span>`,
      });
      await $.nextTick();
      expect($nullishContainer.find('span').length).toBe(3);
    });

    it('routes delegated events to the right item when list contains undefined entries', async () => {
      const list = $.atom<({ id: number } | undefined)[]>([undefined, { id: 1 }, { id: 2 }]);
      const handler = vi.fn();

      $container.atomList(list, {
        key: (item) => item?.id ?? 'empty',
        render: (item) => `<button class="btn">${item?.id ?? 'empty'}</button>`,
        events: { 'click .btn': handler },
      });
      await $.nextTick();

      const buttons = $container.find('.btn').get();
      expect(buttons).toHaveLength(2);
      const firstBtn = buttons[0];
      const secondBtn = buttons[1];
      if (!firstBtn || !secondBtn) throw new Error('Expected both buttons to exist');

      $(firstBtn).trigger('click');
      $(secondBtn).trigger('click');

      expect(handler).toHaveBeenCalledTimes(2);
      expect(handler.mock.calls[0]?.[0]).toEqual({ id: 1 });
      expect(handler.mock.calls[0]?.[1]).toBe(0);
      expect(handler.mock.calls[1]?.[0]).toEqual({ id: 2 });
      expect(handler.mock.calls[1]?.[1]).toBe(1);
    });

    it('inserts nodes when ForceReplace transitions an item from empty output to non-empty DOM', async () => {
      const list = $.atom([
        { id: 1, text: 'a' },
        { id: 2, text: '' },
      ]);

      $container.atomList(list, {
        key: 'id',
        render: (item) => (item.text ? `<span>${item.text}</span>` : ''),
      });
      await $.nextTick();
      expect($container.find('span').length).toBe(1);

      list.value = [
        { id: 3, text: 'new' },
        { id: 2, text: 'shown' },
      ];
      await $.nextTick();

      expect(getTexts($container)).toEqual(['new', 'shown']);

      // Single-item empty -> non-empty ForceReplace without preceding inserts
      const single = $.atom([{ id: 10, text: '' }]);
      const $single = appendToBody('<div>');
      $single.atomList(single, {
        key: 'id',
        render: (item) => (item.text ? `<span>${item.text}</span>` : ''),
      });
      await $.nextTick();
      expect($single.find('span').length).toBe(0);

      single.value = [{ id: 10, text: 'visible' }];
      await $.nextTick();
      expect($single.find('span').text()).toBe('visible');
    });

    it('does not misalign nodes in cold-start fast path when empty and multi-root items share total count', async () => {
      const list = $.atom([
        { id: 1, html: '' },
        { id: 2, html: '<i>x</i><b>y</b>' },
      ]);

      $container.atomList(list, {
        key: 'id',
        render: (item) => item.html,
      });
      await $.nextTick();

      const $initial = $container.children();
      expect($initial.length).toBe(2);
      expect($initial.eq(0).attr('data-atom-key')).toBe('2');
      expect($initial.eq(1).attr('data-atom-key')).toBe('2');

      // Removing empty item 1 must not delete item 2's <i>x</i> node
      list.value = [{ id: 2, html: '<i>x</i><b>y</b>' }];
      await $.nextTick();

      expect($container.children().length).toBe(2);
      expect($container.text()).toBe('xy');
    });

    it('should not clobber head item event routing when duplicate keys are present at boundary during reconciliation', async () => {
      const warnSpy = silenceConsoleWarn();
      const handler = vi.fn();
      const items = $.atom([
        { id: 'a', val: 'head' },
        { id: 'b', val: 'mid' },
        { id: 'a', val: 'tail' },
      ]);

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<button class="btn" data-val="${item.val}">${item.val}</button>`,
        events: {
          'click .btn': handler,
        },
      });
      await $.nextTick();

      // Trigger re-render with same boundary-duplicate items to exercise PASS 1 and PASS 2 fast-forwarding
      items.value = [
        { id: 'a', val: 'head' },
        { id: 'b', val: 'mid' },
        { id: 'a', val: 'tail' },
      ];
      await $.nextTick();

      const $buttons = $container.find('.btn');
      const firstBtn = $buttons[0];
      if (!firstBtn) throw new Error('Expected first button to exist');

      $(firstBtn).trigger('click');

      expect(handler).toHaveBeenCalledTimes(1);
      // Handler signature: (item, index, event)
      // Must receive item 0 (head) with index 0, NOT item 2 (tail) with index 2
      expect(handler.mock.calls[0]?.[0]).toEqual({ id: 'a', val: 'head' });
      expect(handler.mock.calls[0]?.[1]).toBe(0);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate key "a" at index 2'));
    });
  });

  describe('Reconciliation Invariants', () => {
    it('keeps rendered keys in sync with source keys across random mutations', async () => {
      // Deterministic PRNG (mulberry32) for reproducible sequences.
      let seed = 42;
      const random = () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const items = $.atom<{ id: number }[]>([]);
      $container.atomList(items, {
        key: (item) => item.id,
        render: (item) => `<span data-id="${item.id}"></span>`,
      });
      await $.nextTick();

      let nextId = 0;
      let current: { id: number }[] = [];
      for (let step = 0; step < 60; step++) {
        const roll = random();
        if ((roll < 0.3 || current.length === 0) && nextId < 30) {
          current = [...current, { id: nextId++ }];
        } else if (roll < 0.6) {
          current = current.slice(1); // remove head
        } else if (roll < 0.85) {
          const tail = current[current.length - 1];
          if (tail) current = [{ id: tail.id }, ...current.slice(0, -1)]; // move tail to head
        } else {
          current = [...current].reverse();
        }

        items.value = current;
        await $.nextTick();

        const domIds = $container
          .find('span')
          .map((_, element) => Number($(element).attr('data-id')))
          .get();
        expect(domIds).toEqual(current.map((item) => item.id));
      }
    });
  });

  describe('Internal Reconciliation Utilities', () => {
    it('ListContext resolveEventTarget out of bounds', () => {
      const $container = $('<div>');
      const ctx: ListContext<unknown> = {
        snapshots: [],
        removingNodes: new Set(),
        keyToIndex: new Map([['1', 0]]),
        $emptyElement: null,
        reactiveEffect: undefined,
        $container,
        onRemove: undefined,
      };

      const element = document.createElement('div');
      element.setAttribute('data-atom-key', '1');

      const result = resolveEventTarget(ctx, element, $container[0] as HTMLElement);
      // Should be null because snapshots[0] is undefined
      expect(result).toBeNull();
    });

    it('ListContext resolveEventTarget does not coerce non-canonical keys to numeric keys', () => {
      const $container = $('<div>');
      const ctx: ListContext<string> = {
        snapshots: [
          { key: 0, item: 'zero', node: [] },
          { key: 1, item: 'one', node: [] },
        ],
        removingNodes: new Set(),
        keyToIndex: new Map<string | number, number>([
          [0, 0],
          [1, 1],
        ]),
        $emptyElement: null,
        reactiveEffect: undefined,
        $container,
        onRemove: undefined,
      };

      const element = document.createElement('div');
      for (const badKey of ['', '   ', '01']) {
        element.setAttribute('data-atom-key', badKey);
        expect(resolveEventTarget(ctx, element, $container[0] as HTMLElement)).toBeNull();
      }

      element.setAttribute('data-atom-key', '0');
      expect(resolveEventTarget(ctx, element, $container[0] as HTMLElement)?.item).toBe('zero');
    });

    it('ListContext resolveEventTarget should work with SVGElement', () => {
      const $container = $(
        document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      ) as unknown as JQuery<HTMLElement>;
      const ctx: ListContext<string> = {
        snapshots: [{ key: 'key1', item: 'item1', node: [] }],
        removingNodes: new Set(),
        keyToIndex: new Map([['key1', 0]]),
        $emptyElement: null,
        reactiveEffect: undefined,
        $container,
        onRemove: undefined,
      };

      const element = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      element.setAttribute('data-atom-key', 'key1');

      const result = resolveEventTarget(ctx, element, $container[0] as Element);
      expect(result).not.toBeNull();
      expect(result?.item).toBe('item1');
    });

    describe('injectKeyToHtml', () => {
      it.each([
        {
          desc: 'leading whitespace or newline',
          input: '\n  <div class="item"></div>',
          expected: 'data-atom-key="my-key"',
          exact: false,
        },
        {
          desc: 'plain text without element tag',
          input: 'some text',
          expected: 'some text',
          exact: true,
        },
        {
          desc: 'comment tag',
          input: '<!-- comment --><div></div>',
          expected: '<!-- comment --><div></div>',
          exact: true,
        },
        {
          desc: 'doctype tag',
          input: '<!DOCTYPE html><div></div>',
          expected: '<!DOCTYPE html><div></div>',
          exact: true,
        },
        {
          desc: 'self-closing boolean data-atom-key attribute',
          input: '<div data-atom-key/>',
          expected: '<div data-atom-key/>',
          exact: true,
        },
        {
          desc: 'data-atom-key immediately after quoted attribute value',
          input: '<div id="a"data-atom-key="existing"></div>',
          expected: '<div id="a"data-atom-key="existing"></div>',
          exact: true,
        },
      ])('handles $desc', ({ input, expected, exact }) => {
        const result = injectKeyToHtml(input, 'my-key');
        if (exact) {
          expect(result).toBe(expected);
        } else {
          expect(result).toContain(expected);
        }
      });
    });
  });

  describe('Refactoring Guardrails', () => {
    it('should abort pending async removal if atomUnbind disposes the list before removal resolves', async () => {
      const list = $.atom(['item1']);
      const { promise: removePromise, resolve: resolveRemovePromise } = createDeferred();

      $container.atomList(list, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        onRemove: () => removePromise,
      });

      await $.nextTick();
      expect($container.find('span').length).toBe(1);

      // Trigger async removal of item1
      list.value = [];
      await $.nextTick();
      expect($container.find('span').length).toBe(1);

      // Unbind before removal resolves
      $container.atomUnbind();

      resolveRemovePromise();
      await $.nextTick();

      expect($container.find('span').length).toBe(0);
    });

    it('should inject data-atom-key correctly into namespaced html tags', async () => {
      const items = $.atom([{ id: 1 }]);

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<fb:like>test${item.id}</fb:like>`,
      });
      await $.nextTick();
      const child = $container.children().first();
      expect(child.attr('data-atom-key')).toBe('1');
      expect(child.prop('tagName').toLowerCase()).toBe('fb:like');
    });
  });
});
