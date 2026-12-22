import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSelector } from '@/dom-guard';
import $ from '@/index';
import { setupDOMCleanup } from './test-helpers';

describe('Debug Module (Black-box)', () => {
  const { appendToBody } = setupDOMCleanup();
  const logSpy = vi.fn();
  const warnSpy = vi.fn();
  const errorSpy = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(logSpy);
    vi.spyOn(console, 'warn').mockImplementation(warnSpy);
    vi.spyOn(console, 'error').mockImplementation(errorSpy);
    for (const spy of [logSpy, warnSpy, errorSpy]) {
      spy.mockClear();
    }

    // Ensure we start with a clean state
    $.debug.enabled = false;
  });

  afterEach(() => {
    $.debug.enabled = false;
  });

  describe('Visibility & Gating', () => {
    it('should suppress instrumentation logs when disabled', () => {
      $.debug.enabled = false;
      const element = appendToBody('<div>')[0] as HTMLElement;

      $.debug.domUpdated('[TEST]', element, 'text', 'new value');

      expect(logSpy).not.toHaveBeenCalled();
      expect(element.hasAttribute('data-atom-debug')).toBe(false);
    });

    it('should always log critical messages (warn/error) regardless of enabled state', () => {
      $.debug.enabled = false;
      const error = new Error('critical failure');

      $.debug.warn('[WARN]', 'something is wrong');
      $.debug.error('[ERROR]', 'failed', error);

      expect(warnSpy).toHaveBeenCalledWith('[WARN] something is wrong');
      expect(errorSpy).toHaveBeenCalledWith('[ERROR] failed', error);
    });
  });

  describe('DOM Feedback Behavior', () => {
    it('should identify and highlight diverse targets (HTML, SVG, JQuery)', async () => {
      $.debug.enabled = true;

      const htmlEl = appendToBody(Object.assign(document.createElement('div'), { id: 'app' }))[0];
      const svgEl = appendToBody(document.createElementNS('http://www.w3.org/2000/svg', 'svg'))[0];
      const jqEl = appendToBody('<span>');

      const jqElement = jqEl[0];
      if (!htmlEl || !svgEl || !jqElement) throw new Error('Expected elements to be defined');

      // 1. Verify HTML Identification & Logging
      $.debug.domUpdated('[UI]', htmlEl, 'text', 'v1');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('div#app.text'), 'v1');
      expect(htmlEl.hasAttribute('data-atom-debug')).toBe(true);

      // 2. Verify SVG Identification
      $.debug.domUpdated('[SVG]', svgEl, 'attr', 'v2');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('svg.attr'), 'v2');
      expect(svgEl.hasAttribute('data-atom-debug')).toBe(true);

      // 3. Verify JQuery Identification
      $.debug.domUpdated('[JQ]', jqEl, 'prop', 'v3');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('span.prop'), 'v3');
      expect(jqElement.hasAttribute('data-atom-debug')).toBe(true);

      // 4. Verify visual side-effect (Animation presence)
      // Note: We don't check duration (implementation detail), just that an animation started.
      expect(htmlEl.getAnimations().length).toBeGreaterThan(0);
    });

    it('should ignore disconnected elements and non-element nodes', () => {
      $.debug.enabled = true;

      const disconnected = document.createElement('div');
      const textNode = document.createTextNode('text node');

      $.debug.domUpdated('[SKIP]', disconnected, 'text', 'v1');
      $.debug.domUpdated('[SKIP]', textNode as unknown as Element, 'text', 'v2');

      expect(logSpy).not.toHaveBeenCalled();
      expect(disconnected.hasAttribute('data-atom-debug')).toBe(false);
    });
  });

  describe('Environment Resilience', () => {
    it('should handle malformed or missing targets gracefully without crashing', () => {
      $.debug.enabled = true;

      // Passing invalid types should not throw ReferenceErrors or crash the system
      expect(() =>
        $.debug.domUpdated('[UI]', null as unknown as Element, 'test', 'value')
      ).not.toThrow();
      expect(() =>
        $.debug.domUpdated('[UI]', {} as unknown as Element, 'test', 'value')
      ).not.toThrow();
      expect(logSpy).not.toHaveBeenCalled();
    });
  });

  describe('getSelector', () => {
    it.each([
      {
        label: 'div with id',
        create: () => Object.assign(document.createElement('div'), { id: 'test-id' }),
        expected: 'div#test-id',
      },
      {
        label: 'div with classes',
        create: () => Object.assign(document.createElement('div'), { className: 'foo bar' }),
        expected: 'div.foo.bar',
      },
      {
        label: 'plain span',
        create: () => document.createElement('span'),
        expected: 'span',
      },
      {
        label: 'div with whitespace-only class',
        create: () => Object.assign(document.createElement('div'), { className: '   ' }),
        expected: 'div',
      },
      {
        label: 'SVG element with class',
        create: () => {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'foo bar');
          return svg;
        },
        expected: 'svg.foo.bar',
      },
    ])('generates selector for $label', ({ create, expected }) => {
      expect(getSelector(create())).toBe(expected);
    });
  });
});
