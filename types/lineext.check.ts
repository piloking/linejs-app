// Compile-time usage check for lineext.d.ts (not shipped in the app).
// Included in tsconfig so `npm run typecheck` verifies the public
// extension API types against representative call sites.

const manifest: LineExt.Manifest = {
  manifestVersion: 1,
  id: "sample",
  name: "sample",
  version: "1.0.0",
  ui: {
    panel: { entry: "panel.html", title: "sample" },
    buttons: [{ id: "b", location: "chatMenu", label: "x" }],
    customTabs: [{ id: "t", label: "T" }],
  },
  scopes: ["talk.read", "liff.token", "ui.theme", "ui.themeImages", "uri.hook", "ui.profilePopup"],
  liff: { apps: [{ liffId: "*", scopes: ["profile", "openid"] }] },
  options: { flag: { type: "boolean", label: "flag", default: true } },
};
void manifest;

// Web extension (lineextweb.js): panel/buttons/customTabs included,
// no main / ui.panel.entry (the page itself is entry and panel).
const webManifest: LineExt.WebManifest = {
  manifestVersion: 1,
  id: "sample-web",
  name: "sample web",
  version: "1.0.0",
  scopes: [
    "talk.read", "talk.write", "talk.events", "storage",
    "ui.panel", "ui.button", "ui.customTab",
  ],
  ui: {
    panel: { title: "sample", width: 360, height: 480 },
    buttons: [{ id: "open", location: "chatMenu", label: "開く" }],
    customTabs: [{ id: "tab", label: "タブ" }],
  },
  networkHosts: ["api.example.com"],
  options: { flag: { type: "boolean", label: "flag", default: true } },
};

async function checkWeb(): Promise<void> {
  const initOptions: LineExt.InitOptions = { hostOrigins: ["https://example.com"] };
  const { manifest: approved, options } = await lineext.init(
    webManifest, initOptions,
  );
  void approved.id;
  void options;
  const chats = await lineext.talk.listChats();
  void chats[0]?.chatMid;
}
void checkWeb;

async function check(): Promise<void> {
  const { options } = await lineext.ready();
  void options;
  const me = await lineext.profile.me();
  void me.displayName;
  const page = await lineext.talk.listMessages("c1");
  void page.messages[0]?.text;
  await lineext.talk.sendText("c1", "hi", { replyToId: "1" });
  await lineext.square.sendText("m1", "hi");
  const notes = await lineext.note.list({ kind: "group", chatMid: "c1" });
  void notes[0]?.comments;
  await lineext.storage.set("k", { a: 1 });
  const value = await lineext.storage.get<{ a: number }>("k");
  void value?.a;
  const ok: boolean = await lineext.ui.confirm({ title: "t" });
  void ok;
  const popup = await lineext.friends.profilePopup("u1");
  void popup.mid;
  void popup.kind;
  void popup.opened;
  // @ts-expect-error プロフィールデータは返らない
  void popup.displayName;
  // 着せ替えAPIの操作対象は本体保持の拡張着せ替えデータのみ。
  // setTheme / setIcons は拡張着せ替え表示中のみ有効。
  await lineext.ui.setTheme({ "--green": "#06c755" });
  await lineext.ui.setIcons({ chats: { off: "data:image/png;base64,AA==" } });
  await lineext.ui.clearIcons();
  const applied = await lineext.ui.applyThemeZip(
    new Blob([], { type: "application/zip" }),
    { mode: "extension", compatIcons: true },
  );
  void applied.name;
  void applied.slots;
  void applied.variables;
  void applied.compatIcons;
  void applied.compatSlots;
  const compat = await lineext.ui.setThemeCompatIcons(true);
  void compat.compatIcons;
  void compat.slots;
  void compat.compatSlots;
  // @ts-expect-error 戻り値に modes はない
  void applied.modes;
  // @ts-expect-error mode は "extension" のみ（"light" / "dark" は実行時もエラー）
  void lineext.ui.applyThemeZip(new Blob([]), { mode: "light" });
  const slot: LineExt.ThemeImageSlot = "bubble-own";
  const merged = await lineext.ui.setThemeImages({
    [slot]: new Blob([], { type: "image/png" }),
    "room-bg": new Blob([], { type: "image/png" }),
  });
  void merged.slots;
  await lineext.ui.clearThemeImages();
  const font = await lineext.ui.setThemeFont(
    new Blob([], { type: "font/woff2" }),
    { name: "sample.woff2" },
  );
  void font.name;
  void font.format;
  void font.size;
  const currentFont = await lineext.ui.getThemeFont();
  void currentFont?.format;
  await lineext.ui.clearThemeFont();
  await lineext.ui.clearTheme();
  const res = await lineext.network.fetch("https://example.com/");
  void res.bodyText;
  const token = await lineext.liff.requestToken({
    liffId: "1656508316-k7jNojXm",
    scopes: ["profile"],
  });
  void token.context.type;
  const opened = await lineext.liff.open({ liffId: "1656508316-k7jNojXm" });
  void opened.opened;
  const fetched = await lineext.network.fetch("https://w.line.me/poll/ajax/example", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Liff-Token": `Bearer ${token.accessToken}` },
    body: "{}",
    redirect: "error",
  });
  void fetched.status;
  void fetched.ok;
  void fetched.headers;
  void fetched.bodyText;
  const raw = await lineext.debug.getRaw({ kind: "chat", chatMid: "c1" });
  void raw;
  const logs = await lineext.debug.getLogs(10);
  void logs[0]?.level;

  lineext.on("message.received", (payload) => {
    void payload.message.text;
  });
  lineext.on("button.clicked", (payload) => {
    void payload.context.location;
  });
  lineext.hook("beforeSend", (payload) => {
    if (payload.text === "x") return { action: "cancel" };
    return { action: "allow" };
  });
  lineext.hook("renderMessage", () => ({ badges: ["b"] }));
  lineext.hook("beforeOpenUri", async ({ uri, kind }) => {
    if (kind === "liff" && uri.includes("1656508316")) {
      await lineext.ui.openPanel();
      return { action: "block" };
    }
    if (kind === "lineMe") return { action: "panel" };
    return { action: "pass" };
  });
}
void check;
