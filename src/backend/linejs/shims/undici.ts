// Browser shim for `undici`.
// linejs base/core/node_fetch.ts dynamically imports undici's Agent only
// when it detects a Node runtime; in the browser it returns null and the
// custom fetch injected by LinejsBackend is used instead. This shim exists
// so the dynamic import resolves in the bundle; constructing an Agent is a
// programming error here and throws.

export class Agent {
  constructor() {
    throw new Error("undici Agent is not available in the browser build; use the injected fetch");
  }
  async close(): Promise<void> {}
  async destroy(): Promise<void> {}
}

export class Dispatcher {
  constructor() {
    throw new Error("undici Dispatcher is not available in the browser build");
  }
}

export const fetch = (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args);
export const request = fetch;
export const stream = fetch;
export const pipeline = fetch;
export const connect = fetch;
export const upgrade = fetch;

export function setGlobalDispatcher(): void {}
export function getGlobalDispatcher(): undefined {
  return undefined;
}

export default { Agent, Dispatcher, fetch, request, setGlobalDispatcher, getGlobalDispatcher };
