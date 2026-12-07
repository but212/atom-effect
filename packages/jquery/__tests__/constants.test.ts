import { describe, expect, it } from 'vitest';
import { SYSTEM_BINDING, SYSTEM_SECURITY } from '@/constants';

describe('Constants', () => {
  describe('ERROR_MESSAGES', () => {
    it('should interpolate dynamic arguments into the message', () => {
      const cases: [string, string][] = [
        [SYSTEM_SECURITY.ERRORS.BLOCKED_EVENT_HANDLER('onclick'), 'onclick'],
        [SYSTEM_SECURITY.ERRORS.BLOCKED_PROTOCOL('href'), 'href'],
        [SYSTEM_SECURITY.ERRORS.BLOCKED_PROP('innerHTML'), 'innerHTML'],
        [SYSTEM_BINDING.ERRORS.MISSING_SOURCE('atomAttr'), 'atomAttr'],
        [SYSTEM_BINDING.ERRORS.UPDATER_ERROR('text', true), 'text'],
      ];

      for (const [result, expected] of cases) {
        expect(result).toContain(expected);
      }
    });
  });
});
