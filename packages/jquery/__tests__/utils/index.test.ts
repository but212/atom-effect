import { describe, expect, it } from 'vitest';
import { getSelector } from '@/utils';

describe('Utils', () => {
  describe('getSelector', () => {
    it('should generate correct selectors including SVG support', () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'foo bar');

      const cases = [
        {
          element: Object.assign(document.createElement('div'), { id: 'test-id' }),
          expected: 'div#test-id',
        },
        {
          element: Object.assign(document.createElement('div'), { className: 'foo bar' }),
          expected: 'div.foo.bar',
        },
        { element: document.createElement('span'), expected: 'span' },
        {
          element: Object.assign(document.createElement('div'), { className: '   ' }),
          expected: 'div',
        },
        { element: svg, expected: 'svg.foo.bar' },
      ];

      for (const { element, expected } of cases) {
        expect(getSelector(element)).toBe(expected);
      }
    });
  });
});
