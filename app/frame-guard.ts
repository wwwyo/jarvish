type Callback = (...args: never[]) => unknown;

export const GUARDED_TIMERS = ['setTimeout', 'setInterval', 'requestAnimationFrame', 'queueMicrotask'] as const;

export function guardCallbacks(
  scope: Partial<Record<(typeof GUARDED_TIMERS)[number], unknown>>,
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  caught: (error: unknown) => void,
): void {
  const guarded = <T extends Callback>(callback: T): T =>
    function (this: unknown, ...args: Parameters<T>) {
      try {
        return callback.apply(this, args);
      } catch (error) {
        caught(error);
        throw error;
      }
    } as T;

  for (const name of GUARDED_TIMERS) {
    const original = scope[name];
    if (typeof original !== 'function') continue;
    scope[name] = (callback: unknown, ...rest: unknown[]) =>
      (original as (...args: unknown[]) => unknown)(
        typeof callback === 'function' ? guarded(callback as Callback) : callback,
        ...rest,
      );
  }

  const listeners = new WeakMap<object, EventListener>();
  const listen = events.addEventListener;
  const unlisten = events.removeEventListener;
  const listenerFor = (given: EventListenerOrEventListenerObject): EventListener => {
    let made = listeners.get(given);
    if (!made) {
      made =
        typeof given === 'function'
          ? guarded(given)
          : guarded(function (this: unknown, event: Event) {
              return given.handleEvent(event);
            });
      listeners.set(given, made);
    }
    return made;
  };
  events.addEventListener = function (this: EventTarget, type, given, options) {
    listen.call(this, type, given ? listenerFor(given) : given, options);
  };
  events.removeEventListener = function (this: EventTarget, type, given, options) {
    unlisten.call(this, type, given ? (listeners.get(given) ?? given) : given, options);
  };
}
