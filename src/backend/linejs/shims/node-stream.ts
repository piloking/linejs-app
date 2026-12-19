// Browser shim for `node:stream` / `stream`.
// Nothing in linejs base/ imports it; this exists so transitive imports
// resolve. Minimal EventEmitter-based classes with the common surface.

import { EventEmitter } from "./node-events";

type Chunk = Uint8Array | string;

export class Stream extends EventEmitter {
  pipe<T extends Writable>(dest: T): T {
    this.on("data", ((chunk: Chunk) => {
      dest.write(chunk);
    }) as never);
    this.on("end", (() => dest.end()) as never);
    return dest;
  }
}

export class Readable extends Stream {
  #ended = false;
  push(chunk: Chunk | null): boolean {
    if (chunk === null) {
      if (!this.#ended) {
        this.#ended = true;
        this.emit("end");
      }
      return false;
    }
    this.emit("data", chunk);
    return true;
  }
  read(): null {
    return null;
  }
  resume(): this {
    return this;
  }
  pause(): this {
    return this;
  }
  destroy(error?: Error): this {
    if (error) this.emit("error", error);
    this.emit("close");
    return this;
  }
  static from(iterable: Iterable<Chunk> | AsyncIterable<Chunk>): Readable {
    const readable = new Readable();
    queueMicrotask(async () => {
      try {
        for await (const chunk of iterable as AsyncIterable<Chunk>) readable.push(chunk);
        readable.push(null);
      } catch (error) {
        readable.emit("error", error);
      }
    });
    return readable;
  }
}

export class Writable extends Stream {
  write(chunk: Chunk, callback?: (error?: Error) => void): boolean {
    this.emit("data", chunk);
    callback?.();
    return true;
  }
  end(chunk?: Chunk | (() => void), callback?: () => void): this {
    if (chunk && typeof chunk !== "function") this.write(chunk);
    const done = typeof chunk === "function" ? chunk : callback;
    this.emit("finish");
    done?.();
    return this;
  }
  destroy(error?: Error): this {
    if (error) this.emit("error", error);
    this.emit("close");
    return this;
  }
}

export class Duplex extends Readable {
  write(chunk: Chunk, callback?: (error?: Error) => void): boolean {
    this.emit("data", chunk);
    callback?.();
    return true;
  }
  end(chunk?: Chunk | (() => void), callback?: () => void): this {
    if (chunk && typeof chunk !== "function") this.write(chunk);
    const done = typeof chunk === "function" ? chunk : callback;
    this.emit("finish");
    done?.();
    return this;
  }
}

export class Transform extends Duplex {
  _transform(chunk: Chunk, _encoding: string, callback: (error: Error | null, data?: Chunk) => void): void {
    callback(null, chunk);
  }
  override write(chunk: Chunk, callback?: (error?: Error) => void): boolean {
    this._transform(chunk, "utf8", (error, data) => {
      if (error) {
        this.emit("error", error);
        callback?.(error);
        return;
      }
      if (data !== undefined) this.push(data);
      callback?.();
    });
    return true;
  }
}

export class PassThrough extends Transform {}

export function pipeline(...streams: Stream[]): Stream {
  let current = streams[0];
  for (const next of streams.slice(1)) {
    current = current.pipe(next as Writable) as unknown as Stream;
  }
  return current;
}

export function finished(stream: Stream, callback: (error?: Error) => void): void {
  stream.once("finish", (() => callback()) as never);
  stream.once("error", ((error: Error) => callback(error)) as never);
}

const stream = { Stream, Readable, Writable, Duplex, Transform, PassThrough, pipeline, finished };
export default stream;
