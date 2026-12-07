import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { injectKeyToHtml } from '@/bindings/list/dom';
import {
  applyListBinding,
  commitRemoval,
  createListContext,
  removeNode,
  resolveEventTarget,
} from '@/bindings/list/index';
import { registry } from '@/core/registry';
import $ from '@/index';
import { castTo, setupDOMCleanup } from '../utils/test-helpers';

describe('$.atomList (Integration)', () => {
  const EXPANDO = 'data-test-expando';
  const { appendToBody } = setupDOMCleanup();
  let $container: JQuery;

  beforeEach(() => {
    document.body.innerHTML = '';
    $container = appendToBody('<div>');
  });

  /** Simulate a click on `element`, bubbling up through jQuery's event system. */
  function click(element: HTMLElement): void {
    $(element).trigger('click');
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

    it('should keep the empty placeholder when an empty list is replaced by a new empty array', async () => {
      const itemsList = $.atom<string[]>([]);

      $container.atomList(itemsList, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        empty: '<p>Empty</p>',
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

    it('should keep the empty placeholder on []->[] when onRemove is set', async () => {
      const itemsList = $.atom<string[]>([]);

      $container.atomList(itemsList, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        empty: '<p>Empty</p>',
        onRemove: () => {},
      });

      await $.nextTick();
      itemsList.value = [];
      await $.nextTick();
      expect($container.find('p').length).toBe(1);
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

      $ul.remove();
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

      $ul.remove();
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
      $ul.remove();
    });

    it('should support rendering fallback to standard path on text nodes and placeItems with callbacks/events', async () => {
      // 1. renderItems returning a text node -> allElements = false
      const list = $.atom(['A']);
      const $container = appendToBody('<div>');
      $container.atomList(list, {
        key: (item) => item,
        render: (item) => `some text ${item}`, // text node
      });
      await $.nextTick();
      expect($container.text()).toBe('some text A');
      $container.remove();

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
      $container2.remove();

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
      $container3.remove();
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

    it('should clean up previous instance when atomList is called multiple times on the same element', async () => {
      const list1 = $.atom([1, 2]);
      const list2 = $.atom(['A', 'B']);
      const $container = appendToBody('<ul>');
      let render1Count = 0;

      $container.atomList(list1, {
        key: (item: number) => item,
        render: (item) => {
          render1Count++;
          return `<li>${item}</li>`;
        },
      });

      await $.nextTick();
      expect(render1Count).toBe(2);

      $container.atomList(list2, {
        key: (item: string) => item,
        render: (item) => `<li>${item}</li>`,
      });

      await $.nextTick();
      expect($container.children().length).toBe(2);
      expect($container.children().eq(0).text()).toBe('A');

      render1Count = 0;
      list1.value = [1, 2, 3];
      await $.nextTick();
      expect(render1Count).toBe(0);
      $container.remove();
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

    it('should invoke onAdd callback when ForceReplace occurs', async () => {
      const list = $.atom([{ id: 1, value: 'A' }]);
      const onAdd = vi.fn();

      $container.atomList(list, {
        key: (item) => item.id,
        render: (item) => `<span>${item.value}</span>`,
        onAdd,
      });
      await $.nextTick();
      expect(onAdd).toHaveBeenCalledTimes(1);

      onAdd.mockClear();

      list.value = [{ id: 1, value: 'B' }];
      await $.nextTick();

      expect(onAdd).toHaveBeenCalledTimes(1);
    });

    it('should clean up reactive resources of child nodes when context is disposed', async () => {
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

      const list2 = $.atom(['item2']);
      $container.atomList(list2, {
        key: (item) => item,
        render: (item) => `<span class="item">${item}</span>`,
      });
      await $.nextTick();

      expect(registry.hasBind(itemEl)).toBe(false);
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
      click(btnEl);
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
      click(btnEl2); // Item 2 is now at index 0
      expect(handler.mock.calls[0]?.[1]).toBe(0);

      // 3. Child selector scoping (must not escape item root)
      const $outer = appendToBody('<div class="outside-btn">');
      const handler2 = vi.fn();
      $container.atomList(items, {
        key: 'id',
        render: () => `<div class="row">text</div>`,
        events: { 'click .outside-btn': handler2 },
      });
      await $.nextTick();
      const rowEl = $container.find('.row')[0];
      if (!rowEl) throw new Error('Expected row element to be defined');
      click(rowEl);
      expect(handler2).not.toHaveBeenCalled();

      // 4. Unbind cleanup
      $container.atomUnbind();
      handler.mockClear();
      const btnEl3 = $container.find('.btn').eq(0)[0];
      if (btnEl3) click(btnEl3);
      expect(handler).not.toHaveBeenCalled();

      $outer.remove();
    });

    it('should ignore events from removed or async-removing items', async () => {
      let resolveRemove!: () => void;
      const items = $.atom([{ id: 1 }, { id: 2 }]);
      const handler = vi.fn();

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<button class="btn">${item.id}</button>`,
        onRemove: () =>
          new Promise<void>((r) => {
            resolveRemove = r;
          }),
        events: { 'click .btn': handler },
      });

      await $.nextTick();
      const $btn1 = $container.find('.btn').eq(0);

      // Remove item 1, but it stays in DOM due to async onRemove
      items.value = [{ id: 2 }];
      await $.nextTick();

      const btnEl4 = $btn1[0];
      if (!btnEl4) throw new Error('Expected button element to be defined');
      click(btnEl4);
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
      click(btnEl5);

      expect(childHandler).toHaveBeenCalledTimes(1);
      expect(parentHandler).toHaveBeenCalledTimes(1);
    });
  });

  describe('Async & Race Conditions', () => {
    it('should manage DOM integrity during async removals and re-entries', async () => {
      let resolveRemove!: () => void;
      const items = $.atom([{ id: 1 }, { id: 2 }, { id: 3 }]);

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<span data-id="${item.id}"></span>`,
        onRemove: () =>
          new Promise<void>((resolve) => {
            resolveRemove = resolve;
          }),
      });

      await $.nextTick();

      // 1. Reorder and removal simultaneously
      items.value = [{ id: 3 }, { id: 1 }];
      await $.nextTick();

      // 2. Re-add an item while it is still being removed
      items.value = [{ id: 3 }, { id: 2 }, { id: 1 }];
      await $.nextTick();

      resolveRemove();
      await new Promise((r) => setTimeout(r, 20));

      const order = $container
        .find('span')
        .map((_, element) => $(element).attr('data-id'))
        .get();

      expect(order).toEqual(['3', '2', '1']);
      expect($container.find('span').length).toBe(3); // No duplicate for '2'
    });

    it('should not remove item if it was re-added before async removal finishes (race condition)', async () => {
      let resolveRemove!: () => void;
      const items = $.atom([{ id: 1 }]);

      $container.atomList(items, {
        key: 'id',
        render: (i: { id: number }) => `<span class="item-${i.id}"></span>`,
        onRemove: () =>
          new Promise<void>((r) => {
            resolveRemove = r;
          }),
      });

      await $.nextTick();

      // Remove item
      items.value = [];
      await $.nextTick();
      expect($container.find('.item-1').length).toBe(1); // Still there (async)

      // Re-add item (same key)
      items.value = [{ id: 1 }];
      await $.nextTick();

      // Complete the old removal
      resolveRemove();
      await $.nextTick();

      // The item should STILL be there because it was re-added
      expect($container.find('.item-1').length).toBe(1);
    });

    it('does not tear down a pending-removal node that was re-bound live before removal resolves', async () => {
      let resolveRemove!: () => void;
      const ctx = createListContext<{ id: number }>(
        $container,
        () =>
          new Promise<void>((r) => {
            resolveRemove = r;
          })
      );

      const nodes = $.parseHTML('<span></span>');
      $container.append(nodes);

      // Seal ownership: node enters the removal lifecycle (key stripped).
      removeNode(ctx, nodes);

      // Simulate the node being re-bound live (re-carrying its atom key)
      // while its async removal is still pending.
      for (const el of nodes) {
        if (el instanceof Element) el.setAttribute('data-atom-key', '1');
      }

      resolveRemove();
      await new Promise<void>((r) => setTimeout(r, 0));

      // The re-bound node must survive: not removed from the DOM, not cleaned up.
      expect($container.find('span').length).toBe(1);
    });
  });

  describe('Edge Cases & Robustness', () => {
    it('renders duplicate keys introduced by an update and reconciles the next update', async () => {
      const items = $.atom([{ id: 1 }, { id: 2 }]);
      const renderedIds = () =>
        $container
          .find('span')
          .map((_, element) => $(element).text())
          .get();

      $container.atomList(items, {
        key: 'id',
        render: (item) => `<span>${item.id}</span>`,
      });
      await $.nextTick();

      items.value = [{ id: 1 }, { id: 3 }, { id: 3 }, { id: 2 }];
      await $.nextTick();
      expect(renderedIds()).toEqual(['1', '3', '3', '2']);

      items.value = [{ id: 1 }, { id: 3 }, { id: 4 }, { id: 2 }];
      await $.nextTick();
      expect(renderedIds()).toEqual(['1', '3', '4', '2']);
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

      const text = $container
        .find('span')
        .map((_, element) => $(element).text())
        .get();
      expect(text).toEqual(['1', '3', '2']);
    });

    it('should not re-render a live duplicate sibling while its superseded twin is pending async removal', async () => {
      let resolveRemove!: () => void;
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
        onRemove: () =>
          new Promise<void>((r) => {
            resolveRemove = r;
          }),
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

    it('should correctly handle trimming logic when old item was ignored due to duplicate keys', async () => {
      const list = $.atom([{ id: 1 }, { id: 2 }, { id: 2 }]); // Initial with duplicate

      $container.atomList(list, {
        key: 'id',
        render: (i: { id: number }) => `<span>${i.id}</span>`,
      });

      await $.nextTick();

      // Shift items so the duplicate-hole is now matched during suffix trimming
      list.value = [{ id: 1 }, { id: 3 }, { id: 2 }];
      await $.nextTick();

      expect($container.find('span').length).toBe(3);
    });

    it('should handle lists with sparse/undefined elements and trigger head/tail/middle checks', async () => {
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

      // Update the list with head/tail changes containing undefined
      list.value = [undefined, { id: 1 }, { id: 2 }];
      await $.nextTick();
      expect($container.find('span').length).toBe(2);
    });

    it('preserves all items when reordering a list that previously contained undefined entries', async () => {
      const list = $.atom<({ id: number } | undefined)[]>([{ id: 1 }, undefined, { id: 2 }]);

      $container.atomList(list, {
        key: (item) => item?.id ?? 'empty',
        render: (item) => `<span>${item?.id ?? 'empty'}</span>`,
      });
      await $.nextTick();

      list.value = [{ id: 2 }, { id: 1 }];
      await $.nextTick();

      const texts = $container
        .find('span')
        .map((_, element) => $(element).text())
        .get();
      expect(texts).toEqual(['2', '1']);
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

      click(firstBtn);
      click(secondBtn);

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

      const texts = $container
        .find('span')
        .map((_, element) => $(element).text())
        .get();
      expect(texts).toEqual(['new', 'shown']);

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
      $single.remove();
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

    it('should handle list with null or undefined items when key is a string property selector', async () => {
      const list = $.atom<({ id: number } | null | undefined)[]>([
        { id: 1 },
        null,
        undefined,
        { id: 2 },
      ]);

      $container.atomList(list, {
        key: castTo<keyof ({ id: number } | null | undefined)>('id'),
        render: (item) => `<span>${item ? item.id : 'nullish'}</span>`,
      });

      await $.nextTick();
      expect($container.find('span').length).toBe(3);
    });

    it('atomList delegation and text node container checking', () => {
      // Call atomList on a mock JQuery-like object that has a null/undefined element to cover element falsy branch in index.ts:138
      const list = $.atom(['A']);
      const mockJq = castTo<JQuery>({
        length: 1,
        0: null,
      });
      $.fn.atomList.call(mockJq, list, {
        key: (item: unknown) => String(item),
        render: (item: unknown) => `<span>${String(item)}</span>`,
      });
    });

    it('should not accumulate cleanup callbacks in registry on multiple bindings', async () => {
      const list1 = $.atom(['A']);
      const list2 = $.atom(['B']);

      const spy = vi.spyOn(registry, 'onCleanup');

      $container.atomList(list1, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
      });
      await $.nextTick();

      const initialCallCount = spy.mock.calls.length;
      expect(initialCallCount).toBeGreaterThanOrEqual(1);

      $container.atomList(list2, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
      });
      await $.nextTick();

      expect(spy.mock.calls.length).toBe(initialCallCount);

      spy.mockRestore();
    });

    it('should not clobber head item event routing when duplicate keys are present at boundary during reconciliation', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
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

      click(firstBtn);

      expect(handler).toHaveBeenCalledTimes(1);
      // Handler signature: (item, index, event)
      // Must receive item 0 (head) with index 0, NOT item 2 (tail) with index 2
      expect(handler.mock.calls[0]?.[0]).toEqual({ id: 'a', val: 'head' });
      expect(handler.mock.calls[0]?.[1]).toBe(0);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate key "a" at index 2'));

      warnSpy.mockRestore();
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
      const ctx = createListContext($container, undefined);
      // snapshots is empty, keyToIndex has key '1' pointing to index 0
      ctx.keyToIndex.set('1', 0);

      const element = document.createElement('div');
      element.setAttribute('data-atom-key', '1');

      const result = resolveEventTarget(ctx, element, $container[0] as HTMLElement);
      // Should be null because snapshots[0] is undefined
      expect(result).toBeNull();
    });

    it('ListContext resolveEventTarget should work with SVGElement', () => {
      const $container = castTo<JQuery<HTMLElement>>(
        $(document.createElementNS('http://www.w3.org/2000/svg', 'svg'))
      );
      const ctx = createListContext<string>($container, undefined);
      ctx.keyToIndex.set('key1', 0);
      ctx.snapshots = [{ key: 'key1', item: 'item1', node: [] }];

      const element = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      element.setAttribute('data-atom-key', 'key1');

      const result = resolveEventTarget(ctx, element, $container[0] as Element);
      expect(result).not.toBeNull();
      expect(result?.item).toBe('item1');
    });

    describe('injectKeyToHtml', () => {
      it('should inject data-atom-key even when there is leading whitespace or newline', () => {
        const result = injectKeyToHtml('\n  <div class="item"></div>', 'my-key');
        expect(result).toContain('data-atom-key="my-key"');
      });

      it('should not inject key if HTML string does not start with an element tag', () => {
        const result = injectKeyToHtml('some text', 'my-key');
        expect(result).toBe('some text');
      });

      it('should skip comment and doctype tags and return unchanged', () => {
        const commentResult = injectKeyToHtml('<!-- comment --><div></div>', 'my-key');
        expect(commentResult).toBe('<!-- comment --><div></div>');

        const doctypeResult = injectKeyToHtml('<!DOCTYPE html><div></div>', 'my-key');
        expect(doctypeResult).toBe('<!DOCTYPE html><div></div>');
      });
    });
  });

  describe('Refactoring Guardrails', () => {
    it('should abort commitRemoval if the context/effect is disposed during async removal', async () => {
      const list = $.atom(['item1']);

      let resolveRemovePromise!: () => void;
      const removePromise = new Promise<void>((resolve) => {
        resolveRemovePromise = resolve;
      });

      const ctx = applyListBinding($container[0] as HTMLElement, list, {
        key: (item: string) => item,
        render: (item) => `<span>${item}</span>`,
        onRemove: () => removePromise,
      });
      const fx = ctx.reactiveEffect;
      assert.isDefined(fx);

      await $.nextTick();
      expect($container.find('span').length).toBe(1);
      const item = $container.find('span').get(0);

      // Trigger removal of item1
      list.value = [];
      await $.nextTick();

      // Elements should still be in the DOM because the removePromise hasn't resolved
      expect($container.find('span').length).toBe(1);
      expect(ctx.removingNodes.size).toBe(1);
      expect(ctx.removingNodes.values().next().value?.[0]).toBe(item);

      // Now dispose the list binding
      fx.dispose();
      expect(fx.isDisposed).toBe(true);

      // Resolve the removal promise
      resolveRemovePromise();
      await $.nextTick();

      // Since the binding was disposed, commitRemoval should have returned early
      expect($container.find('span').length).toBe(1);
      expect(ctx.removingNodes.size).toBe(0);
    });

    it('should correctly replace element on ForceReplace state using native DOM', async () => {
      const list = $.atom([{ id: 1, value: 'A' }]);

      $container.atomList(list, {
        key: (item) => item.id,
        render: (item) => `<span>${item.value}</span>`,
      });
      await $.nextTick();
      const firstEl = $container.find('span')[0];
      expect(firstEl?.textContent).toBe('A');

      // Change the value to trigger ForceReplace
      list.value = [{ id: 1, value: 'B' }];
      await $.nextTick();

      const secondEl = $container.find('span')[0];
      expect(secondEl?.textContent).toBe('B');
      expect(secondEl).not.toBe(firstEl); // Must be a brand new DOM element
      expect(firstEl?.parentNode).toBeNull(); // Old element must be detached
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

    it('should call cleanupNodes on commitRemoval to prevent memory leaks', async () => {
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

      expect($container.find('.item').length).toBe(0);
      expect(registry.hasBind(itemEl)).toBe(false);
    });

    it('should clear pending removal even when the re-bind backstop triggers', () => {
      const ctx = createListContext($container, undefined);
      const el = document.createElement('div');
      el.setAttribute('data-atom-key', '1');
      const nodes = [el];
      ctx.removingNodes.add(nodes);

      expect(ctx.removingNodes.has(nodes)).toBe(true);

      commitRemoval(ctx, nodes);

      expect(ctx.removingNodes.has(nodes)).toBe(false);
      expect(ctx.removingNodes.size).toBe(0);
    });
  });
});
