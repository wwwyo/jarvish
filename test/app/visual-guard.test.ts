import { describe, expect, it } from 'vitest';

import { guardCallbacks } from '../../app/visual-guard.ts';

class Target extends EventTarget {}

function guardedScope() {
  const errors: unknown[] = [];
  const ran: (() => void)[] = [];
  const scope: Record<string, unknown> = {
    setTimeout: (callback: () => void) => ran.push(callback),
    queueMicrotask: (callback: () => void) => ran.push(callback),
  };
  guardCallbacks(scope, Target.prototype, (error) => errors.push(error));
  return { scope, errors, ran };
}

describe('callbacks in a visual', () => {
  it('reports what a timer callback throws, with its message, and still throws it', () => {
    const { scope, errors, ran } = guardedScope();
    (scope.setTimeout as (callback: () => void, ms: number) => void)(() => {
      throw new TypeError('null is not an object');
    }, 10);
    expect(() => ran[0]!()).toThrow('null is not an object');
    expect(errors).toEqual([new TypeError('null is not an object')]);
  });

  it('reports what a listener throws, and the original listener still removes it', () => {
    const errors: unknown[] = [];
    const added = new Set<EventListenerOrEventListenerObject>();
    const events = {
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) =>
        listener && added.add(listener),
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) =>
        listener && added.delete(listener),
    } as unknown as EventTarget;
    guardCallbacks({}, events, (error) => errors.push(error));
    const listener = () => {
      throw new RangeError('クリックで失敗');
    };
    events.addEventListener('click', listener);
    const [made] = added;
    expect(made).not.toBe(listener);
    expect(() => (made as EventListener)(new Event('click'))).toThrow('クリックで失敗');
    expect(errors).toEqual([new RangeError('クリックで失敗')]);
    events.removeEventListener('click', listener);
    expect(added.size).toBe(0);
  });

  it('keeps listener objects, this, and listeners that do not throw', () => {
    const { errors } = guardedScope();
    const target = new Target();
    const seen: unknown[] = [];
    target.addEventListener('ping', {
      handleEvent(event) {
        seen.push(event.type);
      },
    });
    target.addEventListener('ping', function (this: unknown) {
      seen.push(this === target);
    });
    target.dispatchEvent(new Event('ping'));
    expect(seen).toEqual(['ping', true]);
    expect(errors).toEqual([]);
  });
});
