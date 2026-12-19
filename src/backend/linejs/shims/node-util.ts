// Browser shim for `node:util` / `util`.
// Bundle consumers: thrift (util.inherits, util.format in its logger).

export function inherits(
  ctor: { prototype: object; super_?: unknown },
  superCtor: { prototype: object },
): void {
  if (ctor === undefined || ctor === null) throw new TypeError("inherits: constructor is null");
  if (superCtor === undefined || superCtor === null) {
    throw new TypeError("inherits: super constructor is null");
  }
  ctor.super_ = superCtor;
  Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

export function format(fmt: unknown, ...args: unknown[]): string {
  if (typeof fmt !== "string") {
    return [fmt, ...args].map((value) => inspect(value)).join(" ");
  }
  let index = 0;
  const replaced = fmt.replace(/%[sdifjoO%]/g, (token) => {
    if (token === "%%") return "%";
    if (index >= args.length) return token;
    const value = args[index++];
    switch (token) {
      case "%s":
        return String(value);
      case "%d":
      case "%f":
        return String(Number(value));
      case "%i":
        return String(Math.trunc(Number(value)));
      case "%j":
        try {
          return JSON.stringify(value) ?? "undefined";
        } catch {
          return "[Circular]";
        }
      default:
        return inspect(value);
    }
  });
  const rest = args.slice(index).map((value) => inspect(value));
  return rest.length ? `${replaced} ${rest.join(" ")}` : replaced;
}

export function inspect(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function promisify<T extends (...args: never[]) => void>(
  fn: T,
): (...args: Parameters<T>) => Promise<unknown> {
  return (...args: Parameters<T>) =>
    new Promise((resolve, reject) => {
      (fn as unknown as (...a: unknown[]) => void)(...args, (err: unknown, result: unknown) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve(result);
      });
    });
}

export function callbackify<T extends (...args: never[]) => Promise<unknown>>(
  fn: T,
): (...args: [...Parameters<T>, (err: unknown, result?: unknown) => void]) => void {
  return (...args) => {
    const callback = args.pop() as (err: unknown, result?: unknown) => void;
    fn(...(args as unknown as Parameters<T>)).then(
      (result) => callback(null, result),
      (err) => callback(err),
    );
  };
}

export function deprecate<T extends (...args: never[]) => unknown>(fn: T): T {
  return fn;
}

export const types = {
  isDate: (value: unknown): value is Date => value instanceof Date,
  isRegExp: (value: unknown): value is RegExp => value instanceof RegExp,
  isPromise: (value: unknown): value is Promise<unknown> =>
    value instanceof Promise ||
    (typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function"),
  isNativeError: (value: unknown): value is Error => value instanceof Error,
  isArrayBuffer: (value: unknown): value is ArrayBuffer => value instanceof ArrayBuffer,
  isTypedArray: (value: unknown): boolean => ArrayBuffer.isView(value) && !(value instanceof DataView),
  isUint8Array: (value: unknown): value is Uint8Array => value instanceof Uint8Array,
};

export class TextEncoderShim extends globalThis.TextEncoder {}
export class TextDecoderShim extends globalThis.TextDecoder {}

const util = {
  inherits,
  format,
  inspect,
  promisify,
  callbackify,
  deprecate,
  types,
  TextEncoder: globalThis.TextEncoder,
  TextDecoder: globalThis.TextDecoder,
};

export default util;
