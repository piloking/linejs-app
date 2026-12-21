// Web extensions: installed from a URL (.html page loading
// lineextweb.js) via 設定 > 拡張機能, then resident like a normal
// extension. The record stores the URL and the approved manifest;
// every start, the page presents its manifest again via
// lineext.init(manifest) and is only connected when that manifest
// stays within the approval (same id, scopes a subset, networkHosts
// / liff declarations identical). Widening anything requires
// reinstalling from the URL and approving again. Host-rendered UI
// (buttons / customTabs / panel size) always comes from the stored
// approved manifest, never from the page's latest presentation.

import type { ExtManifest } from "./types";

/**
 * Validate an install URL: https anywhere, http only on
 * localhost / 127.0.0.1 (dev pages). Returns the normalized URL
 * and its origin.
 */
export function parseWebExtensionUrl(input: string): { url: string; origin: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(`URL が不正です: ${input}`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(
      "web拡張のURLは https（または http://localhost / http://127.0.0.1）である必要があります",
    );
  }
  if (url.username || url.password) {
    throw new Error("web拡張のURLに認証情報を含めることはできません");
  }
  return { url: url.href, origin: url.origin };
}

/** Order-insensitive canonical form of a string list. */
function canonicalList(values: readonly string[]): string {
  return JSON.stringify([...values].sort());
}

/** Order-insensitive canonical form of a liff.apps declaration. */
function canonicalLiffApps(apps: readonly { liffId: string; scopes: string[] }[]): string {
  return JSON.stringify(
    apps
      .map((a) => ({ liffId: a.liffId, scopes: [...a.scopes].sort() }))
      .sort((a, b) => a.liffId.localeCompare(b.liffId)),
  );
}

/**
 * Null when `presented` stays within the `approved` manifest, else a
 * human-readable reason. Version/name/description may change freely
 * (page updates); anything permission-bearing may not widen.
 */
export function webManifestApprovalError(
  approved: ExtManifest,
  presented: ExtManifest,
): string | null {
  if (presented.id !== approved.id) {
    return `manifest id が承認時と異なります（${approved.id} → ${presented.id}）`;
  }
  const widened = presented.scopes.filter((scope) => !approved.scopes.includes(scope));
  if (widened.length) {
    return `承認されていないスコープが追加されています: ${widened.join(", ")}`;
  }
  if (canonicalList(presented.networkHosts ?? []) !== canonicalList(approved.networkHosts ?? [])) {
    return "networkHosts 宣言が承認時と異なります";
  }
  if (canonicalLiffApps(presented.liff?.apps ?? []) !== canonicalLiffApps(approved.liff?.apps ?? [])) {
    return "liff 宣言が承認時と異なります";
  }
  // Host-rendered UI (panel / buttons / customTabs) is part of the
  // approval: a page that changes it must be re-approved, otherwise
  // the host would render UI the user never saw.
  if (JSON.stringify(presented.ui ?? null) !== JSON.stringify(approved.ui ?? null)) {
    return "ui 宣言（panel/buttons/customTabs）が承認時と異なります";
  }
  return null;
}
