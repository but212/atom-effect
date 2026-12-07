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

import { SYSTEM_SECURITY } from '@/constants';
import { getLocalName, getNodeType, getParentNode } from '@/utils';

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

const BLACKLISTED_TAGS = new Set([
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
]);

const BLACKLISTED_TEXT_TAG_REGEX =
  /<(?:script|iframe|object|embed|base|meta|applet|noscript|form|style|link|title|isindex|body)/i;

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

const CONTROL_CHARS_PATTERN = '[\\x00-\\x1f\\x7f\\ufffd\\u0000]';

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
  CONTROL_CHARS: new RegExp(CONTROL_CHARS_PATTERN, 'g'),
  /** Detects malicious data-URIs with active content types. */
  DATA_URI:
    /data\s*:\s*(?:text\/(?:html|javascript|vbscript|xml)|application\/(?:javascript|xhtml\+xml|xml|x-shockwave-flash)|image\/svg\+xml)/i,
  /** Detects dangerous protocols including obfuscated variations. */
  PROTOCOL: new RegExp(
    `(?:^|url\\s*\\(\\s*["']?)\\s*${SYSTEM_SECURITY.DANGEROUS_PROTOCOL_PATTERN}\\s*:`,
    'i'
  ),
  /** Strips CSS comments to prevent bypasses hidden within them. */
  CSS_CLEAN: /\/\*[\s\S]*?\*\//g,
} as const;

/**
 * @internal
 * Low-level DOM bridge using proto-bound methods to bypass potential DOM Clobbering.
 *
 * Security: Prototype Hardening
 * Uses Function.prototype.call to invoke methods directly from the prototype,
 * preventing attackers from shadowing these methods on the instance.
 */
const getAccessor = <T extends object>(proto: T | undefined, prop: string) =>
  proto ? Object.getOwnPropertyDescriptor(proto, prop) : undefined;

const docProto = typeof Document === 'undefined' ? undefined : Document.prototype;
const elProto = typeof Element === 'undefined' ? undefined : Element.prototype;
const nodeProto = typeof Node === 'undefined' ? undefined : Node.prototype;
const templateProto =
  typeof HTMLTemplateElement === 'undefined' ? undefined : HTMLTemplateElement.prototype;
const walkerProto = typeof TreeWalker === 'undefined' ? undefined : TreeWalker.prototype;

const docCreateElement = docProto?.createElement;
const docCreateTreeWalker = docProto?.createTreeWalker;
const elAttributesGet = getAccessor(elProto, 'attributes')?.get;
const elInnerHtml = getAccessor(elProto, 'innerHTML');
const elSetAttribute = elProto?.setAttribute;
const elRemoveAttribute = elProto?.removeAttribute;
const nodeAppendChild = nodeProto?.appendChild;
const nodeFirstChildGet = getAccessor(nodeProto, 'firstChild')?.get;
const nodeReplaceChild = nodeProto?.replaceChild;
const nodeTextContent = getAccessor(nodeProto, 'textContent');
const templateContentGet = getAccessor(templateProto, 'content')?.get;
const walkerNextNode = walkerProto?.nextNode;
const hasNativeDom = Boolean(
  docCreateElement &&
    docCreateTreeWalker &&
    elAttributesGet &&
    elInnerHtml?.get &&
    elInnerHtml?.set &&
    elSetAttribute &&
    elRemoveAttribute &&
    nodeAppendChild &&
    nodeFirstChildGet &&
    nodeReplaceChild &&
    nodeTextContent?.get &&
    nodeTextContent?.set &&
    templateContentGet &&
    walkerNextNode
);

const getAttributes = (element: Element): { name: string; value: string }[] => {
  const attrs = elAttributesGet?.call(element) as NamedNodeMap | undefined;
  return attrs ? Array.from(attrs, ({ name, value }) => ({ name, value })) : [];
};

const replaceNode = (oldNode: Node, newNode: Node): boolean => {
  const parent = getParentNode(oldNode);
  if (!parent || !nodeReplaceChild) return false;
  nodeReplaceChild.call(parent, newNode, oldNode);
  return true;
};

/**
 * @internal
 * Logic: Multi-pass Normalization
 * Performs recursive decoding and filtering to expose hidden payloads.
 */
const Guard = {
  /** Resolves HTML entities to their literal characters. */
  decodeEntities(textToDecode: string): string {
    if (!textToDecode.includes('&')) return textToDecode;
    return textToDecode
      .replace(REGEX.NUMERIC_ENTITY, (_, hex, decimal) => {
        const codePoint = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
        return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '';
      })
      .replace(REGEX.NAMED_ENTITY, (_, name) => ENTITIES[name.toLowerCase()] ?? '');
  },

  /**
   * Security: Normalization
   * Normalizes a string by decoding entities twice (to catch double-encoding)
   * and stripping non-printable/control characters.
   */
  normalize(value: string): string {
    if (typeof value !== 'string') return '';
    if (!value.includes('&') && !REGEX.CONTROL_CHARS.test(value)) return value;
    return this.decodeEntities(this.decodeEntities(value)).replace(REGEX.CONTROL_CHARS, '');
  },

  /** Validates if a URI contains dangerous protocols or data types. */
  isDangerousUri(value: string): boolean {
    if (!value.includes(':') && !value.includes('&')) return false;
    const normalizedUri = this.normalize(value).replace(/\s+/g, '');
    return REGEX.PROTOCOL.test(normalizedUri) || REGEX.DATA_URI.test(normalizedUri);
  },

  /**
   * Security: CSS Filtering
   * Detects script injection patterns in CSS declarations (e.g., expression, url(javascript)).
   */
  isDangerousCss(value: string): boolean {
    const clean = this.normalize(value).replace(REGEX.CSS_CLEAN, '').toLowerCase();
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
      if (url && this.isDangerousUri(url)) return true;
    }
    return false;
  },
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
  if (!hasNativeDom) {
    throw new TypeError('Native DOM operations unavailable for sanitization.');
  }
  const parser = docCreateElement?.call(document, 'template') as HTMLTemplateElement;
  const serializer = docCreateElement?.call(document, 'div') as HTMLDivElement;
  const content = templateContentGet?.call(parser) as DocumentFragment;

  elInnerHtml?.set?.call(parser, html);
  walkTree(content);

  elInnerHtml?.set?.call(serializer, '');
  nodeAppendChild?.call(serializer, content);
  return (elInnerHtml?.get?.call(serializer) as string) ?? '';
}

const parseSrcsetPart = (part: string): [url: string, ...metadata: string[]] | null => {
  const trimmed = part.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  return parts[0] === undefined ? null : (parts as [string, ...string[]]);
};

/**
 * @internal
 * Logic: Special attribute handlers for style, srcdoc, and srcset.
 */
const SPECIAL_ATTRIBUTES: Record<
  string,
  (element: HTMLElement, name: string, value: string) => void
> = Object.assign(Object.create(null), {
  style(element: HTMLElement, name: string, value: string) {
    const safeStyles = value
      .split(';')
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration && !Guard.isDangerousCss(declaration));
    elSetAttribute?.call(
      element,
      name,
      safeStyles.length ? `${safeStyles.join('; ')};` : 'data-unsafe-css:'
    );
  },
  srcdoc(element: HTMLElement, name: string, value: string) {
    elSetAttribute?.call(element, name, _sanitize(value));
  },
  srcset(element: HTMLElement, name: string, value: string) {
    const parts = value.split(',').map((part) => {
      const parsed = parseSrcsetPart(part);
      if (!parsed) return part;
      const [url, ...metadata] = parsed;
      return Guard.isDangerousUri(url)
        ? ['data-unsafe-protocol:', ...metadata].join(' ')
        : [Guard.normalize(url), ...metadata].join(' ');
    });
    elSetAttribute?.call(element, name, parts.join(', '));
  },
});

/**
 * @internal
 * Predicates to identify dangerous attributes and values.
 */
const isClobbered = (key: string, lowerCaseValue: string) =>
  CLOBBER_ATTRS.has(key) && CLOBBER_VALUES.has(lowerCaseValue);

const isSensitiveSvg = (key: string, attributeValue: string) => {
  if (!SENSITIVE_ATTRS.has(key)) return false;
  const normalizedVal = attributeValue.trim().toLowerCase();
  return normalizedVal.startsWith('on') || Guard.isDangerousUri(normalizedVal);
};

const isDangerousContent = (key: string, value: string, lowerCaseValue: string) =>
  key.includes('javascript') ||
  key.includes('expression') ||
  lowerCaseValue.includes('javascript') ||
  lowerCaseValue.includes('expression') ||
  Guard.isDangerousUri(value);

/**
 * @internal
 * Logic: Attribute Scrubbing
 * Iterates through all attributes of an element and applies defense rules.
 */
function scrubElement(elementToScrub: HTMLElement): void {
  const attrs = getAttributes(elementToScrub);
  let detectedEvents: string[] | null = null;

  for (const { name, value } of attrs) {
    const key = name.toLowerCase();
    const lowerCaseValue = value.toLowerCase();

    // 1. Event Handlers
    if (key.startsWith('on')) {
      if (!detectedEvents) detectedEvents = [];
      detectedEvents.push(name);
      elRemoveAttribute?.call(elementToScrub, name);
      continue;
    }

    // 2. Special attributes (style, srcdoc, srcset)
    const specialHandler = SPECIAL_ATTRIBUTES[key];
    if (specialHandler) {
      specialHandler(elementToScrub, name, value);
      continue;
    }

    // 3. Registered URL attributes
    if (URL_ATTRIBUTES.has(key)) {
      if (Guard.isDangerousUri(value)) {
        elSetAttribute?.call(elementToScrub, name, 'data-unsafe-protocol:');
      }
      continue;
    }

    // 4. Security Blocks (DOM Clobbering, SVG Injection, & general dangerous patterns)
    if (
      isClobbered(key, lowerCaseValue) ||
      isSensitiveSvg(key, value) ||
      isDangerousContent(key, value, lowerCaseValue)
    ) {
      elRemoveAttribute?.call(elementToScrub, name);
    }
  }

  if (detectedEvents?.length) {
    elSetAttribute?.call(elementToScrub, 'data-unsafe-attr', detectedEvents.join(','));
  }
}

/**
 * @internal
 * Logic: Node Processing
 * Analyzes and transforms a node into its safe representation.
 */
function processNode(node: Node): Node {
  // 1. Logic: Text Node Sanitization
  // Detects and neutralizes encoded tags hidden within text content to prevent bypasses.
  if (getNodeType(node) === Node.TEXT_NODE) {
    const content = (nodeTextContent?.get?.call(node) as string | null) ?? '';
    if (BLACKLISTED_TEXT_TAG_REGEX.test(Guard.normalize(content))) {
      const span = docCreateElement?.call(document, 'span') as HTMLSpanElement;
      /**
       * Logic: Structural Neutralization
       * Replaces tag delimiters (<, >) with safe brackets ([, ]).
       * This approach ensures the content remains inert across all parsing contexts
       * without relying on complex HTML entity encoding/decoding cycles,
       * which are subject to browser-specific interpretation quirks.
       */
      nodeTextContent?.set?.call(span, content.replace(/</g, '[').replace(/>/g, ']'));
      return replaceNode(node, span) ? span : node;
    }
    return node;
  }

  // 2. Logic: Element Processing
  if (getNodeType(node) !== Node.ELEMENT_NODE) return node;
  const element = node as HTMLElement;
  const tag = getLocalName(element);

  scrubElement(element);

  // 3. Logic: Blacklist Neutralization
  // Replaces forbidden elements with <span> while preserving attributes and children.
  if (BLACKLISTED_TAGS.has(tag)) {
    const span = docCreateElement?.call(document, 'span') as HTMLSpanElement;
    // Simplified attribute mirroring.
    for (const attribute of getAttributes(element)) {
      elSetAttribute?.call(span, attribute.name, attribute.value);
    }
    scrubElement(span);

    // Security: Recursive Style Protection
    if (
      tag === 'style' &&
      Guard.isDangerousCss((nodeTextContent?.get?.call(element) as string | null) ?? '')
    ) {
      nodeTextContent?.set?.call(span, '/* blocked */');
    } else {
      let child = nodeFirstChildGet?.call(element) as Node | null;
      while (child) {
        nodeAppendChild?.call(span, child);
        child = nodeFirstChildGet?.call(element) as Node | null;
      }
    }

    return replaceNode(element, span) ? span : element;
  }

  return element;
}

/**
 * @internal
 * Logic: DOM Tree Traversal using native TreeWalker.
 */
function walkTree(root: Node): void {
  // Use native TreeWalker for efficient, non-recursive traversal.
  const walker = docCreateTreeWalker?.call(
    document,
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  ) as TreeWalker;

  let node: Node | null = root;
  while (node) {
    const nextNode = (walkerNextNode?.call(walker) as Node | null) ?? null;
    processNode(node);

    // Template content must be handled separately as they are inert fragments.
    if (getNodeType(node) === Node.ELEMENT_NODE && getLocalName(node as Element) === 'template') {
      walkTree(templateContentGet?.call(node) as DocumentFragment);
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
  if (defaultPolicyCache.size >= SANITIZE_CACHE_LIMIT && !defaultPolicyCache.has(rawHtml)) {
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
      return parsed !== null && Guard.isDangerousUri(parsed[0]);
    });
  }
  return (key === 'srcdoc' || URL_ATTRIBUTES.has(key)) && Guard.isDangerousUri(urlValue);
};

/**
 * Validates if a CSS value contains dangerous patterns.
 *
 * @param cssValue The CSS property value to check.
 * @returns True if dangerous patterns (e.g., expression, javascript) are detected.
 */
export const isDangerousCssValue = (cssValue: unknown): boolean =>
  typeof cssValue === 'string' ? Guard.isDangerousCss(cssValue) : false;
