import { beforeEach, describe, expect, it, vi } from 'vitest';
import $ from '@/index';
import { setupDOMCleanup } from '../utils/test-helpers';

describe('atomVal event registration', () => {
  const { appendToBody } = setupDOMCleanup();

  beforeEach(() => {
    $.initAEJ({ patch: true, autoCleanup: true });
  });

  function withChangeHook(hook: JQuery.SpecialEventHooks[string], run: () => void) {
    const previous = $.event.special.change;
    $.event.special.change = hook;
    try {
      run();
    } finally {
      if (previous) $.event.special.change = previous;
      else Reflect.deleteProperty($.event.special, 'change');
    }
  }

  it('removes handlers installed after reentrant unbind without removing the replacement', () => {
    const $input = appendToBody('<input>');
    const original = $.atom('original');
    const replacement = $.atom('replacement');
    const removed = vi.fn();

    withChangeHook(
      {
        setup() {
          $input.atomUnbind();
          $input.atomVal(replacement, { event: 'change' });
          return false;
        },
        remove: removed,
      },
      () => {
        $input.atomVal(original, { event: 'change' });
        expect(removed).toHaveBeenCalledTimes(1);
        $input.val('edited').trigger('change');
        expect(replacement.value).toBe('edited');
        expect(original.value).toBe('original');
        expect(original.subscriberCount()).toBe(0);
      }
    );
  });

  it('handles events triggered immediately after binding inside setup', () => {
    const $input = appendToBody('<input>');
    const replacement = $.atom('replacement');
    withChangeHook(
      {
        setup() {
          $input.atomUnbind();
          $input.atomVal(replacement, { event: 'change' }).val('edited').trigger('change');
          return false;
        },
      },
      () => $input.atomVal($.atom('original'), { event: 'change' })
    );
    expect(replacement.value).toBe('edited');
  });

  it('delivers a nested registration error to the nested caller', () => {
    const $input = appendToBody('<input>');
    const original = $.atom('original');
    const error = new Error('inner setup failed');
    const previous = $.event.special.innerReview;
    $.event.special.innerReview = {
      setup() {
        throw error;
      },
    };
    let caught: unknown;
    try {
      withChangeHook(
        {
          setup() {
            try {
              $input.atomVal($.atom('nested'), { event: 'innerReview change' });
            } catch (failure) {
              caught = failure;
            }
            return false;
          },
        },
        () => {
          $input.atomVal(original, { event: 'change' });
          expect(caught).toBe(error);
          $input.val('edited')[0]?.dispatchEvent(new Event('change'));
          expect(original.value).toBe('edited');
        }
      );
    } finally {
      if (previous) $.event.special.innerReview = previous;
      else Reflect.deleteProperty($.event.special, 'innerReview');
    }
  });

  it.each([false, true])(
    'repairs a failed setup without losing other handlers (retry fails: %s)',
    (retryFails) => {
      const $input = appendToBody('<input>');
      const other = vi.fn();
      const model = $.atom('fresh');
      const error = new Error('setup failed');
      let setups = 0;
      withChangeHook(
        {
          setup() {
            if (++setups === 1) $input.on('change.other', other);
            if (setups === 1 || (retryFails && setups === 2)) throw error;
            return false;
          },
        },
        () => {
          expect(() => $input.atomVal($.atom('failed'), { event: 'change' })).toThrow(error);
          $input.atomVal(model, { event: 'change' });
          $input.val('edited')[0]?.dispatchEvent(new Event('change'));
          expect(other).toHaveBeenCalledTimes(1);
          expect(model.value).toBe('edited');
        }
      );
    }
  );

  it('does not orphan a dispatcher when setup removes the element', () => {
    const $input = appendToBody('<input>');
    const original = $.atom('original');
    withChangeHook(
      {
        setup() {
          $input.remove();
          return false;
        },
      },
      () => $input.atomVal(original, { event: 'change' })
    );
    $input.appendTo(document.body);
    const parse = vi.fn((text: string) => text);
    $input.atomVal($.atom('fresh'), { event: 'change', parse });
    parse.mockClear();
    $input.val('edited')[0]?.dispatchEvent(new Event('change'));
    expect(parse).toHaveBeenCalledTimes(1);
    expect(original.subscriberCount()).toBe(0);
  });

  it('finishes teardown when the last handler remove hook throws', () => {
    const $input = appendToBody('<input>');
    let resources = 0;
    withChangeHook(
      {
        setup() {
          resources++;
          return false;
        },
        remove() {
          throw new Error('remove failed');
        },
        teardown() {
          resources--;
          return false;
        },
      },
      () => {
        $input.atomVal($.atom('original'), { event: 'change' });
        $input.atomUnbind();
        expect(resources).toBe(0);
        $input.atomVal($.atom('fresh'), { event: 'change' });
        expect(resources).toBe(1);
        $input.atomUnbind();
        expect(resources).toBe(0);
      }
    );
  });

  it('rolls back setup when the add hook throws', () => {
    const $input = appendToBody('<input>');
    const active = new Set<object>();
    let resource: object;
    const error = new Error('add failed');
    withChangeHook(
      {
        setup() {
          resource = {};
          active.add(resource);
          return false;
        },
        add() {
          throw error;
        },
        teardown() {
          active.delete(resource);
          return false;
        },
      },
      () => {
        expect(() => $input.atomVal($.atom('original'), { event: 'change' })).toThrow(error);
        expect(active.size).toBe(0);
      }
    );
  });

  it('registers a replacement after a reentrant setup throws', () => {
    const $input = appendToBody('<input>');
    const replacement = $.atom('replacement');
    const error = new Error('setup failed');
    let first = true;
    withChangeHook(
      {
        setup() {
          if (!first) return false;
          first = false;
          $input.atomUnbind();
          $input.atomVal(replacement, { event: 'change' });
          throw error;
        },
      },
      () => {
        expect(() => $input.atomVal($.atom('original'), { event: 'change' })).toThrow(error);
        $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
        expect(replacement.value).toBe('edited');
      }
    );
  });

  it('rolls back a reentrant replacement when setup recovery also fails', () => {
    const $input = appendToBody('<input>');
    const replacement = $.atom('replacement');
    const outerError = new Error('outer setup failed');
    const replacementError = new Error('replacement setup failed');
    let setups = 0;
    const teardown = vi.fn(() => false as const);
    withChangeHook(
      {
        setup() {
          if (++setups === 1) {
            $input.atomUnbind();
            $input.atomVal(replacement, { event: 'change' });
            throw outerError;
          }
          if (setups === 2) throw replacementError;
          return false;
        },
        teardown,
      },
      () => {
        expect(() => $input.atomVal($.atom('original'), { event: 'change' })).toThrow(outerError);
        expect(setups).toBe(2);
        expect(teardown).toHaveBeenCalledTimes(2);
        expect(replacement.subscriberCount()).toBe(0);

        const model = $.atom('fresh');
        $input.atomVal(model, { event: 'change' });
        $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
        expect(model.value).toBe('edited');
      }
    );
  });

  it('registers a replacement after reentrant teardown finishes', () => {
    const $input = appendToBody('<input>');
    const replacement = $.atom('replacement');
    withChangeHook(
      {
        teardown() {
          $input.atomVal(replacement, { event: 'change' });
          return false;
        },
      },
      () => {
        $input.atomVal($.atom('original'), { event: 'change' });
        $input.atomUnbind();
        $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
        expect(replacement.value).toBe('edited');
      }
    );
  });

  it('stops registering the remaining events after unbind during setup', () => {
    const $input = appendToBody('<input>');
    const lateSetup = vi.fn(() => {
      throw new Error('setup after unbind');
    });
    const previous = $.event.special.input;
    $.event.special.input = { setup: lateSetup };
    try {
      withChangeHook(
        {
          setup() {
            $input.atomUnbind();
            return false;
          },
        },
        () => $input.atomVal($.atom('original'), { event: 'input change' })
      );
      expect(lateSetup).not.toHaveBeenCalled();
    } finally {
      if (previous) $.event.special.input = previous;
      else Reflect.deleteProperty($.event.special, 'input');
    }
  });

  it.each(['retained', 'deleted'])(
    'runs the mapped event cleanup hooks when the alias is %s',
    (aliasState) => {
      const $input = appendToBody('<input>');
      const model = $.atom('original');
      const alias = 'atomValTestAlias';
      const previous = $.event.special[alias];
      const removed = vi.fn();
      const teardown = vi.fn(() => false as const);

      try {
        withChangeHook({ remove: removed, teardown }, () => {
          $.event.special[alias] = { bindType: 'change' };
          $input.atomVal(model, { event: alias });
          if (aliasState === 'deleted') Reflect.deleteProperty($.event.special, alias);

          $input.atomUnbind();
          expect(removed).toHaveBeenCalledTimes(1);
          expect(teardown).toHaveBeenCalledTimes(1);
        });
      } finally {
        if (previous) $.event.special[alias] = previous;
        else Reflect.deleteProperty($.event.special, alias);
      }
    }
  );

  it('cleans a partially registered event group and preserves the initial error', () => {
    const $input = appendToBody('<input>');
    const model = $.atom('original');
    const setupError = new Error('input setup failed');
    const teardownError = new Error('change teardown failed');
    const previous = $.event.special.input;
    $.event.special.input = {
      setup: () => {
        throw setupError;
      },
    };
    const removed = vi.fn();
    const warn = vi.spyOn($.debug, 'warn').mockImplementation(() => {
      throw teardownError;
    });
    try {
      withChangeHook(
        {
          remove: removed,
          teardown: () => {
            throw teardownError;
          },
        },
        () => expect(() => $input.atomVal(model)).toThrow(setupError)
      );
      expect(removed).toHaveBeenCalledTimes(1);
      expect(model.subscriberCount()).toBe(0);
    } finally {
      warn.mockRestore();
      if (previous) $.event.special.input = previous;
      else Reflect.deleteProperty($.event.special, 'input');
    }

    const replacement = $.atom('replacement');
    $input.atomVal(replacement, { event: 'input' });
    $input.val('edited').get(0)?.dispatchEvent(new Event('input'));
    expect(replacement.value).toBe('edited');
  });

  it('keeps the outer event setup intact when a nested registration fails', () => {
    const $input = appendToBody('<input>');
    const model = $.atom('original');
    const previous = $.event.special.input;
    $.event.special.input = {
      setup() {
        throw new Error('input setup failed');
      },
    };
    try {
      withChangeHook(
        {
          setup() {
            expect(() => $input.atomVal($.atom('nested'), { event: 'input' })).toThrow();
            return false;
          },
        },
        () => {
          $input.atomVal(model, { event: 'change' });
          $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
          expect(model.value).toBe('edited');
        }
      );
    } finally {
      if (previous) $.event.special.input = previous;
      else Reflect.deleteProperty($.event.special, 'input');
    }
  });

  it('removes other handlers, the effect, and a pending timer when change teardown throws', async () => {
    const $input = appendToBody('<input>');
    const model = $.atom('original');
    const parse = vi.fn((text: string) => text);
    const inputRemoved = vi.fn();
    const previous = $.event.special.input;
    $.event.special.input = { remove: inputRemoved };
    vi.useFakeTimers();
    try {
      withChangeHook(
        {
          teardown: () => {
            throw new Error('change teardown failed');
          },
        },
        () => {
          $input.atomVal(model, { debounce: 20, parse });
          parse.mockClear();
          $input.val('edited').trigger('input');
          const pending = vi.getTimerCount();
          expect(pending).toBeGreaterThan(0);
          $input.atomUnbind();
          expect(vi.getTimerCount()).toBeLessThan(pending);
          expect(inputRemoved).toHaveBeenCalledTimes(1);
          expect(model.subscriberCount()).toBe(0);
        }
      );
      await vi.runAllTimersAsync();
      expect(parse).not.toHaveBeenCalled();

      const replacement = $.atom('replacement');
      const setup = vi.fn(() => false as const);
      withChangeHook({ setup }, () => {
        $input.atomVal(replacement, { event: 'change' });
        $input.val('edited again').get(0)?.dispatchEvent(new Event('change'));
        expect(setup).toHaveBeenCalledTimes(1);
        expect(replacement.value).toBe('edited again');
        $input.atomUnbind();
      });
    } finally {
      vi.useRealTimers();
      if (previous) $.event.special.input = previous;
      else Reflect.deleteProperty($.event.special, 'input');
    }
  });

  it('rolls back a reentrant binding added during failedSetups recovery retry when retry fails', () => {
    const $input = appendToBody('<input>');
    const other = vi.fn();
    const reentrant = $.atom('reentrant');
    const err1 = new Error('initial setup failed');
    const err2 = new Error('initial recovery failed');
    const err3 = new Error('deferred retry failed');
    let setups = 0;

    withChangeHook(
      {
        setup() {
          const call = ++setups;
          if (call === 1) {
            $input.on('change.other', other);
            throw err1;
          }
          if (call === 2) throw err2;
          if (call === 3) {
            $input.atomVal(reentrant, { event: 'change' });
            throw err3;
          }
          return false;
        },
      },
      () => {
        expect(() => $input.atomVal($.atom('first'), { event: 'change' })).toThrow(err1);
        expect(() => $input.atomVal($.atom('second'), { event: 'change' })).toThrow(err3);

        // Reentrant binding must have been rolled back when retry failed.
        expect(reentrant.subscriberCount()).toBe(0);

        const fresh = $.atom('fresh');
        $input.atomVal(fresh, { event: 'change' });
        $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
        expect(other).toHaveBeenCalledTimes(1);
        expect(fresh.value).toBe('edited');
        expect(reentrant.value).toBe('reentrant');
      }
    );
  });

  it('does not run a spurious recovery setup when a reentrant binding was already unbound before setup throws', () => {
    const $input = appendToBody('<input>');
    const replacement = $.atom('replacement');
    const error = new Error('setup failed');
    let setups = 0;
    const teardown = vi.fn(() => false as const);

    withChangeHook(
      {
        setup() {
          if (++setups === 1) {
            $input.atomVal(replacement, { event: 'change' });
            $input.atomUnbind();
            throw error;
          }
          return false;
        },
        teardown,
      },
      () => {
        expect(() => $input.atomVal($.atom('original'), { event: 'change' })).toThrow(error);
        expect(setups).toBe(1);
        expect(teardown).toHaveBeenCalledTimes(1);
        expect(replacement.subscriberCount()).toBe(0);

        const fresh = $.atom('fresh');
        $input.atomVal(fresh, { event: 'change' });
        $input.val('edited').get(0)?.dispatchEvent(new Event('change'));
        expect(fresh.value).toBe('edited');
      }
    );
  });

  it('preserves own properties mutated on $.event.special[type] inside setup after restore', () => {
    const $input = appendToBody('<input>');
    const lazyTeardown = vi.fn(() => false as const);

    withChangeHook(
      {
        setup() {
          const special = $.event.special.change as Record<string, unknown>;
          special.teardown = lazyTeardown;
          special.customMeta = 'kept';
          return false;
        },
      },
      () => {
        $input.atomVal($.atom('init'), { event: 'change' });
        const special = $.event.special.change as Record<string, unknown>;
        expect(special.teardown).toBe(lazyTeardown);
        expect(special.customMeta).toBe('kept');

        $input.atomUnbind();
        expect(lazyTeardown).toHaveBeenCalledTimes(1);
      }
    );
  });
});
