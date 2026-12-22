/**
 * @module AEJSanitizationEngine
 *
 * Responsibility:
 * Provides a high-performance, fragment-based HTML sanitization engine to
 * mitigate XSS and DOM Clobbering vulnerabilities.
 *
 * Design Intent:
 * Uses prototype-bound DOM methods and multi-pass normalization to neutralize
 * malicious payloads while preserving safe UI structures.
 *
 * Security:
 * The engine is designed for re-entrancy, using isolated template elements for
 * each cycle to prevent state corruption during recursive sanitization (e.g., srcdoc).
 */

import { elementProto, getLocalName, getNodeType, getParentNode, nodeProto } from '@/utils';
import { debug } from '@/utils/debug';

const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'xlink:href',
  'data',
  'poster',
  'background',
  'cite',
  'longdesc',
  'profile',
  'usemap',
  'classid',
  'codebase',
  'fill',
  'filter',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-path',
]);

const BLACKLISTED_TAG_LIST = [
  'script',
  'iframe',
  'object',
  'embed',
  'base',
  'meta',
  'applet',
  'noscript',
  'form',
  'style',
  'link',
  'title',
  'isindex',
  'body',
] as const;

const BLACKLISTED_TAGS: ReadonlySet<string> = new Set(BLACKLISTED_TAG_LIST);
const BLACKLISTED_TEXT_TAG_REGEX = new RegExp(`<(?:${BLACKLISTED_TAG_LIST.join('|')})`, 'i');

const DANGEROUS_PROPS: ReadonlySet<string> = new Set([
  'innerHTML',
  'outerHTML',
  'srcdoc',
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Map of safe replacements for common HTML entities.
 * @internal
 */
const ENTITIES: Record<string, string> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

/** Values targeted for DOM Clobbering prevention. @internal */
const CLOBBER_ATTRS = new Set(['id', 'name']);
const CLOBBER_VALUES = new Set([
  'attributes',
  'tagname',
  'nodename',
  'innerhtml',
  'parentnode',
  'childnodes',
  'lastchild',
  'firstchild',
  'nextsibling',
  'previoussibling',
]);

/** SVG/SMIL attributes that can be used for XSS via animation. @internal */
const SENSITIVE_ATTRS = new Set(['attributename', 'from', 'to', 'values']);

/**
 * Logic: Security Pattern Library
 * Consolidated regex patterns for neutralizing common XSS vectors,
 * control characters, and protocol obfuscation techniques.
 * @internal
 */
const REGEX = {
  /**
   * Security: Normalization
   * Captures numeric entities to normalize obfuscated character references.
   */
  NUMERIC_ENTITY: /&#x([0-9a-f]+);?|&#([0-9]+);?/gi,
  /**
   * Security: Normalization
   * Captures named HTML entities defined in ENTITIES to reveal hidden tags/protocols.
   */
  NAMED_ENTITY: new RegExp(`&(${Object.keys(ENTITIES).join('|')});?`, 'gi'),
  /**
   * Security: Filter Evasion
   * Captures control characters often used to break regex-based filters.
   */
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Intentional security filter stripping control characters
  CONTROL_CHARS: /[\x00-\x1f\x7f\ufffd]/g,
  /** Detects malicious data-URIs with active content types. */
  DATA_URI:
    /data\s*:\s*(?:text\/(?:html|javascript|vbscript|xml)|application\/(?:javascript|xhtml\+xml|xml|x-shockwave-flash)|image\/svg\+xml)/i,
  /** Detects dangerous protocols including obfuscated variations. */
  PROTOCOL: /(?:^|url\s*\(\s*["']?)\s*(?:javascript|vbscript)\s*:/i,
  /** Strips CSS comments to prevent bypasses hidden within them. */
  CSS_CLEAN: /\/\*[\s\S]*?\*\//g,
} as const;

interface NativeDom {
  docCreateElement: (this: Document, tagName: string) => HTMLElement;
  docCreateTreeWalker: (this: Document, root: Node, whatToShow: number) => TreeWalker;
  elAttributesGet: (this: Element) => NamedNodeMap;
  elInnerHtmlGet: (this: Element) => string;
  elInnerHtmlSet: (this: Element, html: string) => void;
  elSetAttribute: (this: Element, name: string, value: string) => void;
  elRemoveAttribute: (this: Element, name: string) => void;
  nodeAppendChild: <T extends Node>(this: Node, node: T) => T;
  nodeFirstChildGet: (this: Node) => Node | null;
  nodeReplaceChild: <T extends Node>(this: Node, node: Node, child: T) => T;
  nodeTextContentGet: (this: Node) => string | null;
  nodeTextContentSet: (this: Node, value: string | null) => void;
  templateContentGet: (this: HTMLTemplateElement) => DocumentFragment;
  walkerNextNode: (this: TreeWalker) => Node | null;
}

const validatedNativeDom: NativeDom | null = (() => {
  const docProto = typeof Document === 'undefined' ? undefined : Document.prototype;
  const templateProto =
    typeof HTMLTemplateElement === 'undefined' ? undefined : HTMLTemplateElement.prototype;
  const walkerProto = typeof TreeWalker === 'undefined' ? undefined : TreeWalker.prototype;

  const elInnerHtml = elementProto
    ? Object.getOwnPropertyDescriptor(elementProto, 'innerHTML')
    : undefined;
  const nodeTextContent = nodeProto
    ? Object.getOwnPropertyDescriptor(nodeProto, 'textContent')
    : undefined;
  const elAttributesGet = elementProto
    ? Object.getOwnPropertyDescriptor(elementProto, 'attributes')?.get
    : undefined;
  const nodeFirstChildGet = nodeProto
    ? Object.getOwnPropertyDescriptor(nodeProto, 'firstChild')?.get
    : undefined;
  const templateContentGet = templateProto
    ? Object.getOwnPropertyDescriptor(templateProto, 'content')?.get
    : undefined;

  if (
    docProto?.createElement &&
    docProto.createTreeWalker &&
    elAttributesGet &&
    elInnerHtml?.get &&
    elInnerHtml.set &&
    elementProto?.setAttribute &&
    elementProto.removeAttribute &&
    nodeProto?.appendChild &&
    nodeFirstChildGet &&
    nodeProto.replaceChild &&
    nodeTextContent?.get &&
    nodeTextContent.set &&
    templateContentGet &&
    walkerProto?.nextNode
  ) {
    return {
      docCreateElement: docProto.createElement,
      docCreateTreeWalker: docProto.createTreeWalker,
      elAttributesGet,
      elInnerHtmlGet: elInnerHtml.get,
      elInnerHtmlSet: elInnerHtml.set,
      elSetAttribute: elementProto.setAttribute,
      elRemoveAttribute: elementProto.removeAttribute,
      nodeAppendChild: nodeProto.appendChild,
      nodeFirstChildGet,
      nodeReplaceChild: nodeProto.replaceChild,
      nodeTextContentGet: nodeTextContent.get,
      nodeTextContentSet: nodeTextContent.set,
      templateContentGet,
      walkerNextNode: walkerProto.nextNode,
    };
  }
  return null;
})();

function requireNativeDom(): NativeDom {
  if (!validatedNativeDom) {
    throw new TypeError('Native DOM operations unavailable for sanitization.');
  }
  return validatedNativeDom;
}

const getAttributes = (dom: NativeDom, element: Element): { name: string; value: string }[] =>
  Array.from(dom.elAttributesGet.call(element), ({ name, value }) => ({ name, value }));

/** Resolves HTML entities to their literal characters. */
function decodeEntities(textToDecode: string): string {
  if (!textToDecode.includes('&')) return textToDecode;
  return textToDecode
    .replace(REGEX.NUMERIC_ENTITY, (_, hex, decimal) => {
      const codePoint = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
      return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '';
    })
    .replace(REGEX.NAMED_ENTITY, (_, name) => ENTITIES[name.toLowerCase()] ?? '');
}

/**
 * Normalizes a string by decoding entities twice (to catch double-encoding)
 * and stripping non-printable/control characters.
 */
function normalize(value: string): string {
  if (typeof value !== 'string') return '';
  if (!value.includes('&') && !REGEX.CONTROL_CHARS.test(value)) return value;
  return decodeEntities(decodeEntities(value)).replace(REGEX.CONTROL_CHARS, '');
}

/** Validates if a URI contains dangerous protocols or data types. */
function isDangerousUri(value: string): boolean {
  if (!value.includes(':') && !value.includes('&')) return false;
  const normalizedUri = normalize(value).replace(/\s+/g, '');
  return REGEX.PROTOCOL.test(normalizedUri) || REGEX.DATA_URI.test(normalizedUri);
}

/**
 * Validates if a CSS value contains dangerous patterns (e.g., expression, url(javascript)).
 *
 * @param cssValue The CSS property value to check.
 * @returns True if dangerous patterns are detected.
 */
export const isDangerousCssValue = (cssValue: unknown): boolean => {
  if (typeof cssValue !== 'string') return false;
  const clean = normalize(cssValue).replace(REGEX.CSS_CLEAN, '').toLowerCase();
  if (
    clean.includes('javascript:') ||
    clean.includes('-moz-binding') ||
    /expression\s*\(/i.test(clean)
  ) {
    return true;
  }
  const urlMatches = clean.matchAll(/url\s*\(\s*["']?([^"')]*)["']?\s*\)/gi);
  for (const match of urlMatches) {
    const url = match[1];
    if (url && isDangerousUri(url)) return true;
  }
  return false;
};

/**
 * @internal
 * Logic: Core Sanitization Engine
 * Implementation for recursive and fragment-based sanitization.
 *
 * Security: Re-entrancy
 * Does not use global singletons for parser/serializer to ensure that
 * recursive calls (e.g., for srcdoc) do not corrupt the state of
 * outer sanitization cycles.
 */
function _sanitize(html: string): string {
  const dom = requireNativeDom();
  const parser = dom.docCreateElement.call(document, 'template') as HTMLTemplateElement;
  const serializer = dom.docCreateElement.call(document, 'div');
  const content = dom.templateContentGet.call(parser);

  dom.elInnerHtmlSet.call(parser, html);
  walkTree(dom, content);

  dom.nodeAppendChild.call(serializer, content);
  return dom.elInnerHtmlGet.call(serializer) ?? '';
}

const parseSrcsetPart = (part: string): [url: string, ...metadata: string[]] | null => {
  const trimmed = part.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  return parts[0] === undefined ? null : (parts as [string, ...string[]]);
};

function splitCssDeclarations(value: string): string[] {
  const declarations: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth--;
    } else if (ch === ';' && parenDepth === 0) {
      declarations.push(value.slice(start, i));
      start = i + 1;
    }
  }
  declarations.push(value.slice(start));
  return declarations;
}

/**
 * @internal
 * Logic: Special attribute handlers for style, srcdoc, and srcset.
 */
const SPECIAL_ATTRIBUTES: Record<
  string,
  (dom: NativeDom, element: HTMLElement, name: string, value: string) => void
> = Object.assign(Object.create(null), {
  style(dom: NativeDom, element: HTMLElement, name: string, value: string) {
    const safeStyles = splitCssDeclarations(value)
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration && !isDangerousCssValue(declaration));
    dom.elSetAttribute.call(
      element,
      name,
      safeStyles.length ? `${safeStyles.join('; ')};` : 'data-unsafe-css:'
    );
  },
  srcdoc(dom: NativeDom, element: HTMLElement, name: string, value: string) {
    dom.elSetAttribute.call(element, name, _sanitize(value));
  },
  srcset(dom: NativeDom, element: HTMLElement, name: string, value: string) {
    const parts = value.split(',').map((part) => {
      const parsed = parseSrcsetPart(part);
      if (!parsed) return part;
      const [url, ...metadata] = parsed;
      return isDangerousUri(url)
        ? ['data-unsafe-protocol:', ...metadata].join(' ')
        : [normalize(url), ...metadata].join(' ');
    });
    dom.elSetAttribute.call(element, name, parts.join(', '));
  },
});

/**
 * @internal
 * Logic: Attribute Scrubbing
 * Iterates through all attributes of an element and applies defense rules.
 */
function scrubElement(dom: NativeDom, elementToScrub: HTMLElement): void {
  const attrs = getAttributes(dom, elementToScrub);
  let detectedEvents: string[] | null = null;

  for (const { name, value } of attrs) {
    const key = name.toLowerCase();
    const lowerCaseValue = value.toLowerCase();

    // 1. Event Handlers
    if (key.startsWith('on')) {
      if (!detectedEvents) detectedEvents = [];
      detectedEvents.push(name);
      dom.elRemoveAttribute.call(elementToScrub, name);
      continue;
    }

    // 2. Special attributes (style, srcdoc, srcset)
    const specialHandler = SPECIAL_ATTRIBUTES[key];
    if (specialHandler) {
      specialHandler(dom, elementToScrub, name, value);
      continue;
    }

    // 3. Registered URL attributes
    if (URL_ATTRIBUTES.has(key)) {
      if (isDangerousUri(value)) {
        dom.elSetAttribute.call(elementToScrub, name, 'data-unsafe-protocol:');
      }
      continue;
    }

    // 4. Security Blocks (DOM Clobbering, SVG Injection, & general dangerous patterns)
    const isClobbered = CLOBBER_ATTRS.has(key) && CLOBBER_VALUES.has(lowerCaseValue);
    const isSensitiveSvg =
      SENSITIVE_ATTRS.has(key) &&
      (lowerCaseValue.trim().startsWith('on') || isDangerousUri(lowerCaseValue.trim()));
    const isDangerousContent =
      key.includes('javascript') ||
      key.includes('expression') ||
      lowerCaseValue.includes('javascript') ||
      lowerCaseValue.includes('expression') ||
      isDangerousUri(value);

    if (isClobbered || isSensitiveSvg || isDangerousContent) {
      dom.elRemoveAttribute.call(elementToScrub, name);
    }
  }

  if (detectedEvents?.length) {
    dom.elSetAttribute.call(elementToScrub, 'data-unsafe-attr', detectedEvents.join(','));
  }
}

/**
 * @internal
 * Logic: Node Processing
 * Analyzes and transforms a node into its safe representation.
 */
function processNode(dom: NativeDom, node: Node): void {
  // 1. Logic: Text Node Sanitization
  // Detects and neutralizes encoded tags hidden within text content to prevent bypasses.
  if (getNodeType(node) === Node.TEXT_NODE) {
    const content = dom.nodeTextContentGet.call(node) ?? '';
    if (BLACKLISTED_TEXT_TAG_REGEX.test(normalize(content))) {
      const span = dom.docCreateElement.call(document, 'span');
      /**
       * Logic: Structural Neutralization
       * Replaces tag delimiters (<, >) with safe brackets ([, ]).
       * This approach ensures the content remains inert across all parsing contexts
       * without relying on complex HTML entity encoding/decoding cycles,
       * which are subject to browser-specific interpretation quirks.
       */
      dom.nodeTextContentSet.call(span, content.replace(/</g, '[').replace(/>/g, ']'));
      const parent = getParentNode(node);
      if (!parent) return;
      dom.nodeReplaceChild.call(parent, span, node);
    }
    return;
  }

  // 2. Logic: Element Processing
  if (getNodeType(node) !== Node.ELEMENT_NODE) return;
  const element = node as HTMLElement;
  const tag = getLocalName(element);

  // 3. Logic: Blacklist Neutralization
  // Replaces forbidden elements with <span> while preserving attributes and children.
  if (BLACKLISTED_TAGS.has(tag)) {
    const span = dom.docCreateElement.call(document, 'span');
    // Simplified attribute mirroring.
    for (const attribute of getAttributes(dom, element)) {
      dom.elSetAttribute.call(span, attribute.name, attribute.value);
    }
    scrubElement(dom, span);

    // Security: Recursive Style Protection
    if (tag === 'style' && isDangerousCssValue(dom.nodeTextContentGet.call(element) ?? '')) {
      dom.nodeTextContentSet.call(span, '/* blocked */');
    } else {
      let child = dom.nodeFirstChildGet.call(element);
      while (child) {
        dom.nodeAppendChild.call(span, child);
        child = dom.nodeFirstChildGet.call(element);
      }
    }

    const parent = getParentNode(element);
    if (!parent) {
      scrubElement(dom, element);
      return;
    }
    dom.nodeReplaceChild.call(parent, span, element);
    return;
  }

  scrubElement(dom, element);
}

/**
 * @internal
 * Logic: DOM Tree Traversal using native TreeWalker.
 */
function walkTree(dom: NativeDom, root: Node): void {
  // Use native TreeWalker for efficient, non-recursive traversal.
  const walker = dom.docCreateTreeWalker.call(
    document,
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );

  let node: Node | null = root;
  while (node) {
    const nextNode = dom.walkerNextNode.call(walker);
    processNode(dom, node);

    // Template content must be handled separately as they are inert fragments.
    if (getNodeType(node) === Node.ELEMENT_NODE && getLocalName(node as Element) === 'template') {
      walkTree(dom, dom.templateContentGet.call(node as HTMLTemplateElement));
    }
    node = nextNode;
  }
}

const SANITIZE_CACHE_LIMIT = 1000;
const defaultPolicyCache = new Map<string, string>();

/** @internal Cache inspection and reset for tests; writes go through sanitizeHtml. */
export const sanitizeCache: Pick<typeof defaultPolicyCache, 'clear' | 'has' | 'size'> =
  defaultPolicyCache;

/**
 * Sanitizes an HTML string based on the default security policy.
 *
 * When to use:
 * - Mandatory before injecting untrusted content via `atomHtml` or jQuery's `html()`.
 * - Establishing a security boundary between reactive state and the DOM.
 *
 * Caution:
 * Sanitization is performed in the context of a detached `<template>`,
 * ensuring that active scripts are never executed during the process.
 *
 * @param html The raw HTML string to be sanitized.
 *
 * @returns A safe HTML string with dangerous elements neutralized and attributes scrubbed.
 *
 * @example
 * const safeHtml = sanitizeHtml('<img src=x onerror=alert(1)>');
 * // Returns: '<img src="x" data-unsafe-attr="onerror">'
 */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';
  const rawHtml = String(html);

  const cached = defaultPolicyCache.get(rawHtml);
  if (cached !== undefined) return cached;

  const sanitized = _sanitize(rawHtml);
  if (defaultPolicyCache.size >= SANITIZE_CACHE_LIMIT) {
    const oldestKey = defaultPolicyCache.keys().next().value;
    if (oldestKey !== undefined) defaultPolicyCache.delete(oldestKey);
  }
  defaultPolicyCache.set(rawHtml, sanitized);
  return sanitized;
}

/**
 * Validates if a specific attribute/value pair is considered dangerous.
 *
 * When to use:
 * - Performing ad-hoc validation on individual attributes (e.g., in a custom `attr` binding).
 * - Early rejection of malicious URIs before they reach the DOM.
 */
export const isDangerousUrl = (attr: string, urlValue: string): boolean => {
  const key = attr.toLowerCase();
  if (key === 'srcset') {
    return urlValue.split(',').some((part) => {
      const parsed = parseSrcsetPart(part);
      return parsed !== null && isDangerousUri(parsed[0]);
    });
  }
  return (key === 'srcdoc' || URL_ATTRIBUTES.has(key)) && isDangerousUri(urlValue);
};

/**
 * Filters unsafe keys (`on*` handlers, `srcdoc`, and dangerous DOM properties)
 * from a reactive binding map.
 * @internal
 */
export function filterSafeBindingMap<T>(
  map: Record<string, T>,
  isProperty: boolean
): Map<string, T> {
  const safeMap = new Map<string, T>();

  for (const [name, value] of Object.entries(map)) {
    const lowerCaseName = name.toLowerCase();

    if (lowerCaseName.startsWith('on')) {
      debug.warn('[atom-binding]', `Blocked handler: "${name}".`);
      continue;
    }
    if (lowerCaseName === 'srcdoc' || (isProperty && DANGEROUS_PROPS.has(name))) {
      debug.warn('[atom-binding]', `Blocked prop: "${name}".`);
      continue;
    }

    safeMap.set(name, value);
  }

  return safeMap;
}

/**
 * Checks whether a reactive attribute or property value violates URL or CSS policies.
 * @internal
 */
export function isUnsafeBindingValue(
  name: string,
  value: unknown,
  caseInsensitiveStyle: boolean
): boolean {
  let inspectable: string;
  if (typeof value === 'string') {
    inspectable = value;
  } else if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return false;
  } else {
    try {
      inspectable = String(value);
    } catch {
      return false;
    }
  }

  if (isDangerousUrl(name, inspectable)) {
    debug.warn('[atom-binding]', `Blocked protocol: "${name}".`);
    return true;
  }
  const isStyle = caseInsensitiveStyle ? name.toLowerCase() === 'style' : name === 'style';
  if (isStyle && isDangerousCssValue(inspectable)) {
    debug.warn('[atom-binding]', `Blocked prop: "${name}".`);
    return true;
  }
  return false;
}
