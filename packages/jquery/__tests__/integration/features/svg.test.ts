import { describe, expect, it } from 'vitest';
import $ from '@/index';
import { setupDOMCleanup } from '../../utils/test-helpers';

describe('SVG Support', () => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const { appendToBody } = setupDOMCleanup();

  function createSvgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
    return document.createElementNS(SVG_NS, tag);
  }

  function mountSvgChild<K extends keyof SVGElementTagNameMap>(
    tag: K
  ): { element: SVGElementTagNameMap[K]; $element: JQuery<SVGElementTagNameMap[K]> } {
    const svg = createSvgElement('svg');
    const element = createSvgElement(tag);
    svg.appendChild(element);
    appendToBody(svg);
    return { element, $element: $(element) };
  }

  it('should handle SVG attributes correctly', async () => {
    const svg = createSvgElement('svg');
    const $svg = appendToBody(svg);

    const viewBox = $.atom('0 0 100 100');
    $svg.atomAttr('viewBox', viewBox);

    await $.nextTick();

    expect($svg.attr('viewBox')).toBe('0 0 100 100');
    // also check nativegetAttribute because jQuery .attr might sometimes be smart
    expect(svg.getAttribute('viewBox')).toBe('0 0 100 100');

    viewBox.value = '0 0 200 200';
    await $.nextTick();
    expect($svg.attr('viewBox')).toBe('0 0 200 200');
  });

  it('should handle namespaced attributes (xlink:href)', async () => {
    const { element: use, $element: $use } = mountSvgChild('use');

    const href = $.atom('#icon-1');

    // jQuery .attr usually handles direct names better, but strictly speaking
    // xlink:href needs setAttributeNS. Let's see if plain atomAttr works
    $use.atomAttr('xlink:href', href);

    await $.nextTick();

    expect($use.attr('xlink:href')).toBe('#icon-1');
    // Check standard DOM
    // Note: Modern browsers support 'href' directly, but checking if legacy xlink works
    expect(use.getAttribute('xlink:href')).toBe('#icon-1');

    href.value = '#icon-2';
    await $.nextTick();
    expect($use.attr('xlink:href')).toBe('#icon-2');
  });

  it('should toggle classes on SVG elements', async () => {
    const { element: circle, $element: $circle } = mountSvgChild('circle');

    const isActive = $.atom(false);
    $circle.atomClass('active', isActive);

    await $.nextTick();
    expect($circle.hasClass('active')).toBe(false);

    isActive.value = true;
    await $.nextTick();

    // jQuery has historically struggled with SVG classes.
    // Let's verify our wrapper works.
    expect($circle.hasClass('active')).toBe(true);
    expect(circle.getAttribute('class')).toContain('active');
  });

  it('should render SVG lists correctly', async () => {
    const { $element: $g } = mountSvgChild('g');

    const items = $.atom([1, 2, 3]);

    $g.atomList(items, {
      key: (item: number) => item,
      render: (item) => {
        const element = createSvgElement('circle');
        element.setAttribute('cx', String(item * 10));
        element.setAttribute('cy', '10');
        element.setAttribute('r', '5');
        return element;
      },
    });

    await $.nextTick();

    // Check if created elements are actually SVG elements
    const children = $g.children();
    expect(children.length).toBe(3);

    // Check namespace of first child
    expect(children[0]?.namespaceURI).toBe(SVG_NS);
    expect(children[0]?.tagName).toMatch(/circle/i);
  });
});
