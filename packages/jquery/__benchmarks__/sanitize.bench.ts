/**
 * @fileoverview Micro-benchmarks for HTML/URL/CSS sanitization helpers.
 */

import { describe, test } from 'vitest';
// Internal module import: sanitize helpers and sanitizeCache are not re-exported from ../dist.
import { isDangerousCssValue, isDangerousUrl, sanitizeCache, sanitizeHtml } from '../src/sanitize';
import { microBenchOptions } from './utils';

describe('Sanitize: Safe Content & Vulnerability checks', () => {
  const mediumSafeHtml =
    '<div class="card"><h3>Card Title</h3><p>This is a paragraph with <strong>bold</strong> and <em>italic</em> text.</p><span>Some item list:</span><ul><li>Item A</li><li>Item B</li></ul></div>';

  const uncachedCases = [
    { name: 'sanitize medium safe HTML (cache miss)', html: mediumSafeHtml },
    {
      name: 'scrub blacklisted tags (script, iframe)',
      html: '<div><script>alert(1)</script><iframe src="javascript:alert(2)"></iframe></div>',
    },
    {
      name: 'scrub inline event attributes (onerror, onload, onclick)',
      html: '<img src="x" onerror="alert(1)" onload="alert(2)" onclick="alert(3)">',
    },
    {
      name: 'scrub recursively nested srcdoc payloads',
      html: '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    },
    {
      name: 'mitigate complex DOM Clobbering payload',
      html: '<form id="attributes"><input name="id"><input id="parentNode"></form>',
    },
  ];

  test('sanitize safe and vulnerable HTML comparison', async ({ bench }) => {
    await bench.compare(
      bench('sanitize medium safe HTML (cache hit)', () => {
        sanitizeHtml(mediumSafeHtml);
      }),
      ...uncachedCases.map(({ name, html }) =>
        bench(name, () => {
          sanitizeCache.clear();
          sanitizeHtml(html);
        })
      ),
      bench('check safe vs unsafe URLs (100 runs)', () => {
        for (let i = 0; i < 50; i++) {
          isDangerousUrl('href', 'https://example.com/path');
          isDangerousUrl('src', 'javascript:alert(1)');
        }
      }),
      bench('check safe vs unsafe CSS values (100 runs)', () => {
        for (let i = 0; i < 50; i++) {
          isDangerousCssValue('color: red');
          isDangerousCssValue('width: expression(alert(1))');
        }
      }),
      microBenchOptions
    );
  });
});
