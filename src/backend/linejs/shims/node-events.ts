// Browser shim for `node:events` / `events`.
// Only consumer in the bundle is the thrift package (WS/XHR connection
// classes do `EventEmitter.call(this)` + `util.inherits(...)`), so this is
// a function-style constructor, not an ES class (which cannot be .call()ed).

type Listener = (...args: never[]) => void;
type EventName = string | symbol;

export interface EventEmitterInstance {
  on(event: EventName, listener: Listener): this;
  addListener(event: EventName, listener: Listener): this;
  once(event: EventName, listener: Listener): this;
  off(event: EventName, listener: Listener): this;
  removeListener(event: EventName, listener: Listener): this;
  removeAllListeners(event?: EventName): this;
  emit(event: EventName, ...args: unknown[]): boolean;
  listeners(event: EventName): Listener[];
  listenerCount(event: EventName): number;
  eventNames(): EventName[];
  setMaxListeners(n: number): this;
  getMaxListeners(): number;
  prependListener(event: EventName, listener: Listener): this;
  prependOnceListener(event: EventName, listener: Listener): this;
}

interface EmitterInternals {
  _events?: Map<EventName, Listener[]>;
}

function mapOf(self: EmitterInternals): Map<EventName, Listener[]> {
  if (!self._events) self._events = new Map();
  return self._events;
}

export const EventEmitter = function (this: EmitterInternals) {
  mapOf(this);
} as unknown as new () => EventEmitterInstance;

const proto = (EventEmitter as unknown as { prototype: Record<string, unknown> }).prototype;

proto.on = function (this: EmitterInternals, event: EventName, listener: Listener) {
  const map = mapOf(this);
  const list = map.get(event) ?? [];
  list.push(listener);
  map.set(event, list);
  return this;
};
proto.addListener = proto.on;

proto.once = function (this: EventEmitterInstance & EmitterInternals, event: EventName, listener: Listener) {
  const self = this;
  const wrapper = function (this: unknown, ...args: never[]) {
    self.off(event, wrapper as Listener);
    (listener as (...a: never[]) => void).apply(this, args);
  } as Listener;
  (wrapper as { listener?: Listener }).listener = listener;
  return this.on(event, wrapper);
};

proto.off = function (this: EmitterInternals, event: EventName, listener: Listener) {
  const map = mapOf(this);
  const list = map.get(event);
  if (list) {
    const next = list.filter(
      (fn) => fn !== listener && (fn as { listener?: Listener }).listener !== listener,
    );
    if (next.length) map.set(event, next);
    else map.delete(event);
  }
  return this;
};
proto.removeListener = proto.off;

proto.removeAllListeners = function (this: EmitterInternals, event?: EventName) {
  const map = mapOf(this);
  if (event === undefined) map.clear();
  else map.delete(event);
  return this;
};

proto.emit = function (this: EmitterInternals, event: EventName, ...args: unknown[]) {
  const list = mapOf(this).get(event);
  if (!list?.length) {
    if (event === "error") throw args[0] instanceof Error ? args[0] : new Error(String(args[0]));
    return false;
  }
  for (const listener of [...list]) {
    (listener as (...a: unknown[]) => void).apply(this, args);
  }
  return true;
};

proto.listeners = function (this: EmitterInternals, event: EventName) {
  return [...(mapOf(this).get(event) ?? [])];
};

proto.listenerCount = function (this: EmitterInternals, event: EventName) {
  return mapOf(this).get(event)?.length ?? 0;
};

proto.eventNames = function (this: EmitterInternals) {
  return [...mapOf(this).keys()];
};

proto.setMaxListeners = function () {
  return this;
};

proto.getMaxListeners = function () {
  return Infinity;
};

proto.prependListener = function (this: EmitterInternals, event: EventName, listener: Listener) {
  const map = mapOf(this);
  const list = map.get(event) ?? [];
  list.unshift(listener);
  map.set(event, list);
  return this;
};

proto.prependOnceListener = function (
  this: EventEmitterInstance & EmitterInternals,
  event: EventName,
  listener: Listener,
) {
  const self = this;
  const wrapper = function (this: unknown, ...args: never[]) {
    self.off(event, wrapper as Listener);
    (listener as (...a: never[]) => void).apply(this, args);
  } as Listener;
  (wrapper as { listener?: Listener }).listener = listener;
  return this.prependListener(event, wrapper);
};

export default EventEmitter;
