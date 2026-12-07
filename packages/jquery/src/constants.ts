/**
 * @module AEJConstants
 *
 * Centralized repository for library-wide defaults and error templates.
 */

/** Reactive DOM binding configuration and shared error templates. @internal */
export const SYSTEM_BINDING = {
  PREFIX: '[atom-binding]',
  INPUT_DEFAULTS: { event: 'input change', debounce: 0 },
  VALID_INPUT_TAGS: ['input', 'select', 'textarea'],
  ERRORS: {
    MISSING_SOURCE: (bindingName: string) => `[${bindingName}] source required.`,
    UPDATER_ERROR: (bindingType: string, isStatic?: boolean) =>
      `Updater failed: "${bindingType}"${isStatic ? ' (static)' : ''}`,
  },
} as const;

/** Security rules, validation vectors, and error templates. @internal */
export const SYSTEM_SECURITY = {
  DANGEROUS_PROPS: ['innerHTML', 'outerHTML', 'srcdoc', '__proto__', 'constructor', 'prototype'],
  DANGEROUS_PROTOCOL_PATTERN: '(?:javascript|vbscript)',
  ERRORS: {
    BLOCKED_EVENT_HANDLER: (name: string) => `Blocked handler: "${name}".`,
    BLOCKED_PROTOCOL: (name: string) => `Blocked protocol: "${name}".`,
    BLOCKED_PROP: (name: string) => `Blocked prop: "${name}".`,
  },
} as const;

/** Collection rendering diagnostic prefix. @internal */
export const SYSTEM_LIST = {
  PREFIX: '[atom-list]',
} as const;
