// In-app debug log store (設定 > ログ).
//
// Captures console output, linejs internal `log` events, RPC summaries
// (method/path/status only), backend push/polling events and extension
// API calls. Secrets are masked at capture time -- token / auth header /
// E2EE key / chunk values never enter the store, so display, copy and
// download are all safe by construction. mid and message bodies may be
// present (debug scope); the download UI warns about that.

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  source: string;
  message: string;
  detail?: string;
}

const SENSITIVE_KEY =
  /token|auth|secret|passw|credential|cookie|session|private|keymaterial|e2ee.*key|sharedsecret|chunks?$/i;
const HEADER_KEY = /^x-line-|^authorization$/i;

export const MASK = "***";

/** Mask secret-looking values inside a free-form string. */
export function maskText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${MASK}`)
    .replace(
      /\b(access[_-]?token|id[_-]?token|context[_-]?token|feature[_-]?token|auth[_-]?token|refresh[_-]?token|channel[_-]?token|x-line-access|x-line-channeltoken|password|secret)\b(\s*[:=]\s*"?)[^\s",}\]]+/gi,
      `$1$2${MASK}`,
    )
    // JWT-like triples (idToken / contextToken payloads).
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, MASK);
}

/** Deep-mask a value for logging: sensitive keys, binary, bigint, cycles. */
export function maskValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 6) return "[depth]";
  if (typeof value === "string") return maskText(value);
  if (typeof value === "bigint") return `${value}n`;
  if (value instanceof Uint8Array) return `[binary ${value.length} bytes]`;
  if (value instanceof ArrayBuffer) return `[binary ${value.byteLength} bytes]`;
  if (value instanceof Error) return maskText(`${value.name}: ${value.message}`);
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => maskValue(v, depth + 1, seen));
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      if (SENSITIVE_KEY.test(key) || HEADER_KEY.test(key)) out[key] = MASK;
      else out[key] = maskValue(v, depth + 1, seen);
    }
    return out;
  }
  return value;
}

export function formatDetail(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    const masked = maskValue(value);
    const text = typeof masked === "string" ? masked : JSON.stringify(masked);
    return text === undefined ? undefined : text.slice(0, 4000);
  } catch {
    return "[unserializable]";
  }
}

const CONSOLE_OUTPUT_KEY = "linejs-app:logConsoleOutput";

function loadConsoleOutput(): boolean {
  try {
    return localStorage.getItem(CONSOLE_OUTPUT_KEY) === "1";
  } catch {
    return false;
  }
}

// Original console.log, captured before installConsoleCapture wraps it,
// so mirroring entries to the console cannot re-enter the store.
let originalConsoleLog: ((...args: unknown[]) => void) | null = null;

class LogStore {
  #entries: LogEntry[] = [];
  #listeners = new Set<(entry: LogEntry) => void>();
  #nextId = 1;
  cap = 1000;
  /** Mirror captured entries to console.log (設定 > ログ, default OFF). */
  consoleOutput = loadConsoleOutput();

  setConsoleOutput(enabled: boolean): void {
    this.consoleOutput = enabled;
    try {
      localStorage.setItem(CONSOLE_OUTPUT_KEY, enabled ? "1" : "0");
    } catch { /* ignore */ }
  }

  add(level: LogLevel, source: string, message: string, detail?: unknown): LogEntry {
    const entry: LogEntry = {
      id: this.#nextId++,
      ts: Date.now(),
      level,
      source,
      message: maskText(message).slice(0, 2000),
      detail: formatDetail(detail),
    };
    this.#entries.push(entry);
    if (this.#entries.length > this.cap) {
      this.#entries.splice(0, this.#entries.length - this.cap);
    }
    for (const fn of [...this.#listeners]) {
      try { fn(entry); } catch { /* ignore */ }
    }
    // Mirror to console.log when enabled. Entries are already masked,
    // and console-sourced entries are skipped (they came from the
    // console in the first place); the original unwrapped console.log
    // prevents re-capture loops.
    if (this.consoleOutput && entry.source !== "console") {
      const out = originalConsoleLog ?? console.log.bind(console);
      try {
        out(`[linejs-app] ${entry.level} ${entry.source}: ${entry.message}`,
          ...(entry.detail ? [entry.detail] : []));
      } catch { /* never break logging */ }
    }
    return entry;
  }

  entries(): LogEntry[] {
    return [...this.#entries];
  }

  clear(): void {
    this.#entries = [];
  }

  setCap(cap: number): void {
    this.cap = Math.min(10000, Math.max(100, Math.floor(cap) || 1000));
    if (this.#entries.length > this.cap) {
      this.#entries.splice(0, this.#entries.length - this.cap);
    }
  }

  subscribe(fn: (entry: LogEntry) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
}

export const logStore = new LogStore();

export function logEvent(level: LogLevel, source: string, message: string, detail?: unknown): void {
  logStore.add(level, source, message, detail);
}

let consoleInstalled = false;

/** Tee console.* into the store (original output preserved). Idempotent. */
export function installConsoleCapture(): void {
  if (consoleInstalled || typeof console === "undefined") return;
  consoleInstalled = true;
  originalConsoleLog = console.log.bind(console);
  const levels: [keyof Console, LogLevel][] = [
    ["debug", "debug"],
    ["log", "info"],
    ["info", "info"],
    ["warn", "warn"],
    ["error", "error"],
  ];
  for (const [method, level] of levels) {
    const original = console[method] as (...args: unknown[]) => void;
    if (typeof original !== "function") continue;
    (console as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      try {
        const [first, ...rest] = args;
        const message = typeof first === "string" ? first : (formatDetail(first) ?? String(first));
        logStore.add(level, "console", message, rest.length ? rest : undefined);
      } catch { /* never break console */ }
      original.apply(console, args);
    };
  }
  if (typeof window !== "undefined") {
    window.addEventListener("error", (e) => {
      logStore.add("error", "window", e.message || "window error");
    });
    window.addEventListener("unhandledrejection", (e) => {
      logStore.add("error", "window", "unhandled rejection", String(e.reason));
    });
  }
}

export function formatLogText(entries: LogEntry[]): string {
  return entries
    .map((e) => {
      const time = new Date(e.ts).toISOString();
      return `${time} [${e.level}] [${e.source}] ${e.message}${e.detail ? ` ${e.detail}` : ""}`;
    })
    .join("\n");
}
