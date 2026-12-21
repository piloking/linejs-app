import {
  BUTTON_LOCATIONS,
  SCOPES,
  type ExtManifest,
  type Scope,
} from "./types";
import { validateEntryPath } from "./zip";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const OPTION_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** File extensions an extension package may contain. */
const ALLOWED_EXTENSIONS = new Set([
  "json", "js", "mjs", "html", "css", "png", "jpg", "jpeg", "gif", "svg",
  "webp", "txt", "md", "woff", "woff2", "mp3", "wav", "ogg",
]);

export function parseManifest(files: Record<string, Uint8Array>): ExtManifest {
  const raw = files["manifest.json"];
  if (!raw) throw new Error("manifest.json がありません");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new Error("manifest.json が JSON として読めません");
  }
  return validateManifest(parsed, files);
}

export function validateManifest(value: unknown, files: Record<string, Uint8Array>): ExtManifest {
  return validateManifestInternal(value, files);
}

/**
 * Validate a web-extension manifest (presented by the page via
 * lineext.init(manifest) when linejs-app loads it from its URL).
 * Same rules as a packaged extension, including ui.panel / buttons /
 * customTabs and every scope: an installed web extension behaves
 * like a normal extension. Differences are only package-related:
 * no main (the page itself is the entry), ui.panel.entry is not
 * used (the page itself is the panel), and icon / button icons are
 * https URLs instead of package paths.
 */
export function validateWebManifest(value: unknown): ExtManifest {
  return validateManifestInternal(value, null);
}

function validateManifestInternal(
  value: unknown,
  files: Record<string, Uint8Array> | null,
): ExtManifest {
  const web = files === null;
  const errors: string[] = [];
  const fail = (msg: string) => { errors.push(msg); };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("manifest がオブジェクトではありません");
  }
  const m = value as Record<string, unknown>;

  if (m.manifestVersion !== 1) fail("manifestVersion は 1 である必要があります");
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) fail("id は英小文字・数字・ハイフン（64文字以内）である必要があります");
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 100) fail("name が必要です（100文字以内）");
  if (typeof m.version !== "string" || !VERSION_RE.test(m.version)) fail("version は semver 形式（例 1.0.0）である必要があります");
  if (m.description !== undefined && (typeof m.description !== "string" || m.description.length > 500)) fail("description は500文字以内です");
  if (m.author !== undefined && typeof m.author !== "string") fail("author は文字列です");

  const checkFileRef = (path: unknown, label: string): string | undefined => {
    if (typeof path !== "string" || !path) { fail(`${label} が必要です`); return undefined; }
    const pathError = validateEntryPath(path);
    if (pathError) { fail(`${label} のパスが不正です: ${path} (${pathError})`); return undefined; }
    if (files && !(path in files)) { fail(`${label} のファイルが zip 内にありません: ${path}`); return undefined; }
    return path;
  };

  if (web) {
    // The page itself is the entry; there is no package.
    if (m.main !== undefined) fail("web版では main は指定できません（ページ自体がエントリです）");
    if (m.icon !== undefined
      && (typeof m.icon !== "string" || !/^https:\/\/[^\s]+$/.test(m.icon))) {
      fail("web版の icon は https URL である必要があります");
    }
  } else {
    if (m.icon !== undefined) checkFileRef(m.icon, "icon");
    if (m.main !== undefined) checkFileRef(m.main, "main");
  }

  // ui
  let hasPanel = false;
  if (m.ui !== undefined) {
    if (typeof m.ui !== "object" || m.ui === null) fail("ui はオブジェクトです");
    else {
      const ui = m.ui as Record<string, unknown>;
      if (ui.panel !== undefined) {
        hasPanel = true;
        const panel = ui.panel as Record<string, unknown>;
        if (typeof panel !== "object" || panel === null) fail("ui.panel はオブジェクトです");
        else {
          if (web) {
            if (panel.entry !== undefined) {
              fail("web版では ui.panel.entry は指定できません（ページ自体がパネルです）");
            }
          } else {
            checkFileRef(panel.entry, "ui.panel.entry");
          }
          if (typeof panel.title !== "string" || !panel.title) fail("ui.panel.title が必要です");
          for (const key of ["width", "height"] as const) {
            const v = panel[key];
            if (v !== undefined && (typeof v !== "number" || v < 200 || v > 1200)) {
              fail(`ui.panel.${key} は 200〜1200 の数値です`);
            }
          }
        }
      }
      if (ui.customTabs !== undefined) {
        if (!Array.isArray(ui.customTabs) || ui.customTabs.length > 4) {
          fail("ui.customTabs は4件以内の配列です");
        } else {
          const seenTabs = new Set<string>();
          for (const t of ui.customTabs as Record<string, unknown>[]) {
            if (typeof t?.id !== "string" || !ID_RE.test(t.id)) fail("ui.customTabs[].id が不正です");
            else if (seenTabs.has(t.id)) fail(`ui.customTabs[].id が重複しています: ${t.id}`);
            else seenTabs.add(t.id);
            if (typeof t?.label !== "string" || !t.label || t.label.length > 20) {
              fail("ui.customTabs[].label が必要です（20文字以内）");
            }
            if (t?.iconUrl !== undefined
              && (typeof t.iconUrl !== "string" || !/^https:\/\/[^\s]+$/.test(t.iconUrl))) {
              fail("ui.customTabs[].iconUrl は https URL である必要があります");
            }
          }
        }
      }
      if (ui.buttons !== undefined) {
        if (!Array.isArray(ui.buttons) || ui.buttons.length > 32) fail("ui.buttons は32件以内の配列です");
        else {
          const seen = new Set<string>();
          for (const b of ui.buttons as Record<string, unknown>[]) {
            if (typeof b?.id !== "string" || !ID_RE.test(b.id)) fail("ui.buttons[].id が不正です");
            else if (seen.has(b.id)) fail(`ui.buttons[].id が重複しています: ${b.id}`);
            else seen.add(b.id);
            if (!BUTTON_LOCATIONS.includes(b?.location as never)) {
              fail(`ui.buttons[].location は ${BUTTON_LOCATIONS.join("/")} のいずれかです`);
            }
            if (typeof b?.label !== "string" || !b.label || b.label.length > 40) fail("ui.buttons[].label が必要です（40文字以内）");
            if (b?.icon !== undefined) {
              if (web) {
                if (typeof b.icon !== "string" || !/^https:\/\/[^\s]+$/.test(b.icon)) {
                  fail("web版の ui.buttons[].icon は https URL である必要があります");
                }
              } else {
                checkFileRef(b.icon, "ui.buttons[].icon");
              }
            }
          }
        }
      }
    }
  }
  if (!web && !hasPanel && m.main === undefined) {
    fail("ui.panel が無い場合は main（Workerエントリ）が必須です");
  }

  // scopes
  if (!Array.isArray(m.scopes)) fail("scopes は配列である必要があります");
  else {
    const seen = new Set<string>();
    for (const scope of m.scopes) {
      if (!(SCOPES as readonly string[]).includes(scope as string)) fail(`未知のスコープです: ${String(scope)}`);
      else if (seen.has(scope as string)) fail(`スコープが重複しています: ${String(scope)}`);
      else seen.add(scope as string);
    }
    const scopes = seen as Set<Scope>;
    const ui = (m.ui ?? {}) as Record<string, unknown>;
    if (hasPanel && !scopes.has("ui.panel")) fail("ui.panel を使う場合は ui.panel スコープが必要です");
    if (Array.isArray(ui.buttons) && ui.buttons.length > 0 && !scopes.has("ui.button")) {
      fail("ui.buttons を使う場合は ui.button スコープが必要です");
    }
    if (Array.isArray(ui.customTabs) && ui.customTabs.length > 0 && !scopes.has("ui.customTab")) {
      fail("ui.customTabs を使う場合は ui.customTab スコープが必要です");
    }
    if (scopes.has("liff.token")) {
      const apps = (m.liff as { apps?: unknown } | undefined)?.apps;
      if (!Array.isArray(apps) || apps.length === 0) {
        fail("liff.token スコープには liff.apps（liffIdと要求スコープの宣言）が必要です");
      }
    }
    if (scopes.has("network")) {
      if (!Array.isArray(m.networkHosts) || m.networkHosts.length === 0) {
        fail("network スコープには networkHosts の列挙が必要です");
      }
    }
  }
  if (m.networkHosts !== undefined) {
    if (!Array.isArray(m.networkHosts) || m.networkHosts.length > 32) fail("networkHosts は32件以内の配列です");
    else {
      for (const host of m.networkHosts) {
        if (typeof host !== "string" || !/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
          fail(`networkHosts の形式が不正です: ${String(host)}`);
        }
      }
    }
  }

  // liff declaration (allowlist for the liff.token scope).
  // liffId "*" declares any liffId (scope cap only); the actual id
  // is then approved per request at runtime (liff-sample).
  if (m.liff !== undefined) {
    const liff = m.liff as { apps?: unknown };
    if (typeof liff !== "object" || liff === null || !Array.isArray(liff.apps) || liff.apps.length > 16) {
      fail("liff.apps は16件以内の配列です");
    } else {
      const seenIds = new Set<string>();
      for (const app of liff.apps as { liffId?: unknown; scopes?: unknown }[]) {
        if (typeof app?.liffId !== "string" ||
          (app.liffId !== "*" && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(app.liffId))) {
          fail("liff.apps[].liffId の形式が不正です");
        } else if (seenIds.has(app.liffId)) fail(`liff.apps[].liffId が重複しています: ${app.liffId}`);
        else seenIds.add(app.liffId);
        if (!Array.isArray(app?.scopes) || app.scopes.length === 0 || app.scopes.length > 16) {
          fail("liff.apps[].scopes は1〜16件の配列です");
        } else {
          for (const scope of app.scopes) {
            if (typeof scope !== "string" || !/^[a-z][a-z0-9_.]{0,63}$/.test(scope)) {
              fail(`liff.apps[].scopes の形式が不正です: ${String(scope)}`);
            }
          }
        }
      }
    }
  }

  // options
  if (m.options !== undefined) {
    if (typeof m.options !== "object" || m.options === null || Array.isArray(m.options)) fail("options はオブジェクトです");
    else {
      const entries = Object.entries(m.options as Record<string, Record<string, unknown>>);
      if (entries.length > 64) fail("options は64件以内です");
      for (const [key, opt] of entries) {
        if (!OPTION_KEY_RE.test(key)) fail(`options のキー名が不正です: ${key}`);
        if (!["boolean", "string", "number", "select", "stringList"].includes(opt?.type as string)) {
          fail(`options.${key}.type が不正です`);
        }
        if (typeof opt?.label !== "string" || !opt.label) fail(`options.${key}.label が必要です`);
        if (opt?.type === "select") {
          if (!Array.isArray(opt.choices) || opt.choices.length === 0) fail(`options.${key}.choices が必要です`);
          else for (const c of opt.choices as Record<string, unknown>[]) {
            if (typeof c?.value !== "string" || typeof c?.label !== "string") fail(`options.${key}.choices の形式が不正です`);
          }
        }
      }
    }
  }

  // package contents
  for (const path of Object.keys(files ?? {})) {
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED_EXTENSIONS.has(ext)) fail(`許可されていないファイル形式です: ${path}`);
  }

  if (errors.length) throw new Error(`manifest が不正です:\n- ${errors.join("\n- ")}`);
  return value as ExtManifest;
}

/** Default option values from the manifest. */
export function defaultOptions(manifest: ExtManifest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, opt] of Object.entries(manifest.options ?? {})) {
    if (opt.default !== undefined) out[key] = opt.default;
    else if (opt.type === "boolean") out[key] = false;
    else if (opt.type === "number") out[key] = 0;
    else if (opt.type === "stringList") out[key] = [];
    else if (opt.type === "select") out[key] = opt.choices?.[0]?.value ?? "";
    else out[key] = "";
  }
  return out;
}

/** Validate/coerce a single option value against its declaration. */
export function coerceOption(manifest: ExtManifest, key: string, value: unknown): unknown {
  const opt = manifest.options?.[key];
  if (!opt) throw new Error(`unknown option: ${key}`);
  switch (opt.type) {
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`option ${key} must be boolean`);
      return value;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`option ${key} must be a number`);
      if (opt.min !== undefined && value < opt.min) throw new Error(`option ${key} must be >= ${opt.min}`);
      if (opt.max !== undefined && value > opt.max) throw new Error(`option ${key} must be <= ${opt.max}`);
      return value;
    }
    case "string":
      if (typeof value !== "string" || value.length > 10000) throw new Error(`option ${key} must be a string`);
      return value;
    case "stringList":
      if (!Array.isArray(value) || value.length > 1000 || value.some((v) => typeof v !== "string")) {
        throw new Error(`option ${key} must be a string array`);
      }
      return value;
    case "select":
      if (typeof value !== "string" || !opt.choices?.some((c) => c.value === value)) {
        throw new Error(`option ${key} must be one of the choices`);
      }
      return value;
  }
}
