// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleLink, normalizePastedLineLink, resolveLink, setUriHookRunner,
  tokenizeLinks, uriHookKind, type UriHookRunner,
} from "../src/ui/links";

describe("tokenizeLinks", () => {
  it("splits http/line links and trims Japanese punctuation", () => {
    const segs = tokenizeLinks(
      "見て https://example.com/a?b=1。次 line://nv/chat、終わり (https://example.com/x)",
    );
    expect(segs.filter((s) => s.href).map((s) => s.href)).toEqual([
      "https://example.com/a?b=1",
      "line://nv/chat",
      "https://example.com/x",
    ]);
    expect(segs.map((s) => s.text).join("")).toBe(
      "見て https://example.com/a?b=1。次 line://nv/chat、終わり (https://example.com/x)",
    );
  });

  it("linkifies liff:// links in text and trims Japanese punctuation", () => {
    const text =
      "開いて liff://app/1234567890-abcdefgh/path?feature_token=tok&x=1。終わり";
    const segs = tokenizeLinks(text);
    expect(segs.filter((s) => s.href).map((s) => s.href)).toEqual([
      "liff://app/1234567890-abcdefgh/path?feature_token=tok&x=1",
    ]);
    expect(segs.map((s) => s.text).join("")).toBe(text);
  });

  it("does not linkify dangerous schemes in text", () => {
    const segs = tokenizeLinks("javascript:alert(1) data:text/html,x");
    expect(segs.every((s) => !s.href)).toBe(true);
  });
});

describe("resolveLink", () => {
  it("http/https external, dangerous schemes blocked", () => {
    expect(resolveLink("https://example.com/")).toEqual({
      kind: "external",
      href: "https://example.com/",
    });
    for (const raw of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd"]) {
      expect(resolveLink(raw).kind).toBe("notice");
    }
  });

  it("maps main tabs and old forms to routes", () => {
    expect(resolveLink("line://nv/friend")).toEqual({ kind: "route", path: "#/friends" });
    expect(resolveLink("line://chat")).toEqual({ kind: "route", path: "#/chats" });
    expect(resolveLink("line://addFriends")).toEqual({ kind: "route", path: "#/addFriend" });
    expect(resolveLink("line://nv/more")).toEqual({ kind: "route", path: "#/settings/basic" });
    expect(resolveLink("line://run/")).toEqual({ kind: "route", path: "#/chats" });
  });

  it("ti/p mid opens chat, LINE ID auto-searches in addFriend, invite never auto-joins", () => {
    const mid = `u${"0".repeat(31)}2`;
    expect(resolveLink(`line://ti/p/${mid}`)).toEqual({
      kind: "route",
      path: `#/chats/${mid}`,
    });
    const byId = resolveLink("line://ti/p/some.line.id");
    expect(byId.kind).toBe("route");
    if (byId.kind === "route") {
      expect(byId.path).toBe("#/addFriend");
      expect(byId.prefillLineId).toBe("some.line.id");
      expect(byId.notice).toBeUndefined();
    }
    // Invitation tickets open the join confirmation dialog.
    expect(resolveLink("line://ti/g/invite-token")).toEqual({
      kind: "invite",
      launch: { inviteKind: "group", ticket: "invite-token" },
    });
    expect(resolveLink("https://line.me/R/ti/g/invite-token")).toEqual({
      kind: "invite",
      launch: { inviteKind: "group", ticket: "invite-token" },
    });
    // Open-chat invite opens the native cover screen.
    expect(resolveLink("https://line.me/ti/g2/square-token")).toEqual({
      kind: "route",
      path: "#/squares/cover?ticket=square-token",
    });
    expect(resolveLink("line://ti/g2/square-token")).toEqual({
      kind: "route",
      path: "#/squares/cover?ticket=square-token",
    });
    const groupMid = `c${"0".repeat(31)}64`.slice(0, 33);
    expect(resolveLink(`line://ti/g/${groupMid}`).kind).toBe("route");
  });

  it("square/group/note routes", () => {
    expect(resolveLink("line://square/main")).toEqual({ kind: "route", path: "#/squares" });
    expect(resolveLink("line://square/join?ticket=abc")).toEqual({
      kind: "route",
      path: "#/squares/cover?ticket=abc",
    });
    expect(resolveLink("line://square/join?emid=xyz").kind).toBe("notice");
    const focusChatMid = `c${"0".repeat(31)}64`.slice(0, 33);
    expect(resolveLink(`line://nv/chatMsg?chatId=${focusChatMid}&messageId=123`)).toEqual({
      kind: "route",
      path: `#/chats/${focusChatMid}?messageId=123`,
    });
    const squareChatMid = `m${"0".repeat(31)}64`.slice(0, 33);
    expect(resolveLink(`line://nv/chatMsg?chatId=${squareChatMid}&messageId=456`)).toEqual({
      kind: "route",
      path: `#/squares/${squareChatMid}?messageId=456`,
    });
    expect(resolveLink("line://nv/chatMsg?messageId=123").kind).toBe("notice");
    expect(resolveLink("line://square/createSquare?octid=ref-1")).toEqual({
      kind: "route",
      path: "#/squares/create?octid=ref-1",
    });
    expect(resolveLink("line://square/createSquare")).toEqual({
      kind: "route",
      path: "#/squares/create",
    });
    const chatMid = `m${"a".repeat(32)}`;
    const squareMid = `s${"d".repeat(32)}`;
    // Square notes need the Square itself (squareMid) plus a chat
    // context; both present opens the note list / detail.
    expect(resolveLink(
      `line://square/note?squareMid=${squareMid}&squareChatMid=${chatMid}`,
    )).toEqual({ kind: "route", path: `#/notes/square/${squareMid}/${chatMid}` });
    expect(resolveLink(
      `line://square/post?squareMid=${squareMid}&squareChatMid=${chatMid}&postId=post-1`,
    )).toEqual({ kind: "route", path: `#/notes/square/${squareMid}/${chatMid}/post-1` });
    // Chat mid alone cannot identify the Square: no guessing.
    const chatOnly = resolveLink(`line://square/note?squareChatMid=${chatMid}`);
    expect(chatOnly.kind).toBe("route");
    if (chatOnly.kind === "route") {
      expect(chatOnly.path).toBe("#/squares");
      expect(chatOnly.notice).toContain("特定できない");
    }
    const groupMid = `c${"b".repeat(32)}`;
    expect(resolveLink(`line://group/posts?homeId=${groupMid}`)).toEqual({
      kind: "route",
      path: `#/notes/group/${groupMid}`,
    });
    expect(resolveLink(`line://group/home?homeId=${groupMid}`)).toEqual({
      kind: "route",
      path: `#/chats/${groupMid}`,
    });
  });

  it("msg/text and share become a draft, never an auto-send", () => {
    expect(resolveLink("line://msg/text/hello%20world")).toEqual({
      kind: "draft",
      text: "hello world",
    });
    expect(resolveLink("line://share?text=hi")).toEqual({ kind: "draft", text: "hi" });
  });

  it("auth/approval/pay/call links are never opened", () => {
    for (const raw of [
      "line://au/q/secret",
      "line://allowCh?channelId=1&shouldIssueChannelToken=true",
      "line://pay/transfer",
      "line://call/dialpad",
      "line://home/feed",
      "line://unknownhost/path",
    ]) {
      expect(resolveLink(raw).kind, raw).toBe("notice");
    }
  });

  it("line.me app links normalize to internal routes", () => {
    expect(resolveLink("https://line.me/R/nv/chat")).toEqual({
      kind: "route",
      path: "#/chats",
    });
    expect(resolveLink("https://line.me/S/sticker/12345")).toEqual({
      kind: "external",
      href: "https://line.me/S/sticker/12345",
    });
    const mid = `u${"0".repeat(31)}2`;
    expect(resolveLink(`https://line.me/ti/p/${mid}`)).toEqual({
      kind: "route",
      path: `#/chats/${mid}`,
    });
    expect(resolveLink("line://sticker/detail?id=777")).toEqual({
      kind: "external",
      href: "https://line.me/S/sticker/777",
    });
  });
});

describe("LIFF links", () => {
  it("line://app/<liffId> and liff.line.me resolve to a LIFF launch", () => {
    expect(resolveLink("line://app/1234567890-abcdefgh")).toEqual({
      kind: "liff",
      launch: { liffId: "1234567890-abcdefgh", path: undefined, query: undefined },
    });
    expect(resolveLink("https://liff.line.me/1234567890-abcdefgh/path?x=1")).toEqual({
      kind: "liff",
      launch: { liffId: "1234567890-abcdefgh", path: "/path", query: "x=1" },
    });
    expect(resolveLink("line://picker?liffId=x").kind).toBe("notice");
  });

  it("liff://app/<liffId> resolves to a LIFF launch, carrying every query parameter as-is", () => {
    expect(resolveLink("liff://app/1234567890-abcdefgh")).toEqual({
      kind: "liff",
      launch: { liffId: "1234567890-abcdefgh", path: undefined, query: undefined },
    });
    // feature_token and all other parameters survive, in order,
    // including duplicate keys and percent-encoding (raw search).
    expect(resolveLink(
      "liff://app/1234567890-abcdefgh?feature_token=tok123&foo=bar&foo=baz&empty=&encoded=a%20b",
    )).toEqual({
      kind: "liff",
      launch: {
        liffId: "1234567890-abcdefgh",
        path: undefined,
        query: "feature_token=tok123&foo=bar&foo=baz&empty=&encoded=a%20b",
      },
    });
  });

  it("liff://app/<liffId>/<path> keeps the extra path and query", () => {
    expect(resolveLink(
      "liff://app/1234567890-abcdefgh/deep/path?feature_token=tok&x=1",
    )).toEqual({
      kind: "liff",
      launch: {
        liffId: "1234567890-abcdefgh",
        path: "/deep/path",
        query: "feature_token=tok&x=1",
      },
    });
  });

  it("known LINE-provided LIFF links are trusted (no confirm), unknown keep confirm", () => {
    // Flex-embedded poll permanent link (noliff disabled path).
    expect(resolveLink(
      "https://liff.line.me/1477715170-Pl2JnXpR/view/123?chatId=abc",
    )).toEqual({
      kind: "liff",
      launch: {
        liffId: "1477715170-Pl2JnXpR",
        path: "/view/123", query: "chatId=abc", trusted: true,
      },
    });
    for (const raw of [
      "line://app/1573545970-LlNdaE20?to=squareCover",
      "liff://app/1655112642-8v0aXBwM/event/chat/create",
      "https://miniapp.line.me/1505962409-q8wjRbnd",
    ]) {
      const action = resolveLink(raw);
      expect(action.kind, raw).toBe("liff");
      if (action.kind === "liff") expect(action.launch.trusted, raw).toBe(true);
    }
    const unknown = resolveLink("https://liff.line.me/1234567890-abcdefgh");
    expect(unknown.kind).toBe("liff");
    if (unknown.kind === "liff") expect(unknown.launch.trusted).toBeUndefined();
  });

  it("liff:// other than app/<valid liffId> is a notice, never opened", () => {
    for (const raw of [
      "liff://other/1234567890-abcdefgh",
      "liff://picker?liffId=1234567890-abcdefgh",
      "liff://app",
      "liff://app/",
      "liff://app/ab",
      "liff://app/!bad-id",
      "liff://app/%20%20%20",
    ]) {
      expect(resolveLink(raw).kind, raw).toBe("notice");
    }
  });
});

describe("normalizePastedLineLink (paste / QR scan)", () => {
  it("accepts line://, line.me R/ti, line.naver.jp incl. subdomains", () => {
    expect(normalizePastedLineLink("line://nv/chat")).toBe("line://nv/chat");
    expect(normalizePastedLineLink("https://line.me/R/nv/chat"))
      .toBe("https://line.me/R/nv/chat");
    expect(normalizePastedLineLink("line.me/ti/p/someid"))
      .toBe("https://line.me/ti/p/someid");
    expect(normalizePastedLineLink("www.line.me/R/nv/friend"))
      .toBe("https://line.me/R/nv/friend");
    expect(normalizePastedLineLink("http://line.naver.jp/ti/p/someid"))
      .toBe("https://line.me/ti/p/someid");
    expect(normalizePastedLineLink("https://qr.line.naver.jp/R/nv/chat"))
      .toBe("https://line.me/R/nv/chat");
    expect(normalizePastedLineLink("qr.line.naver.jp/ti/g/abc"))
      .toBe("https://line.me/ti/g/abc");
  });
  it("accepts liff:// as-is and it resolves to a LIFF launch", () => {
    const raw = "liff://app/1234567890-abcdefgh/path?feature_token=tok&x=1";
    expect(normalizePastedLineLink(raw)).toBe(raw);
    expect(normalizePastedLineLink(`  ${raw}  `)).toBe(raw);
    expect(resolveLink(normalizePastedLineLink(raw)!)).toEqual({
      kind: "liff",
      launch: {
        liffId: "1234567890-abcdefgh",
        path: "/path",
        query: "feature_token=tok&x=1",
      },
    });
  });
  it("rejects unknown paths and non-LINE text (no guessed conversion)", () => {
    expect(normalizePastedLineLink("https://line.me/unknown/path")).toBeNull();
    expect(normalizePastedLineLink("https://qr.line.naver.jp/unknown")).toBeNull();
    expect(normalizePastedLineLink("https://example.com/R/nv/chat")).toBeNull();
    expect(normalizePastedLineLink("hello")).toBeNull();
    expect(normalizePastedLineLink("")).toBeNull();
  });
  it("normalized naver forms resolve through the line:// handler", () => {
    const normalized = normalizePastedLineLink("https://qr.line.naver.jp/R/nv/chat");
    expect(resolveLink(normalized!)).toEqual({ kind: "route", path: "#/chats" });
  });
});

describe("line:// handler coverage (LINE-URI.md)", () => {
  it("maps mappable hosts to in-app routes", () => {
    const groupMid = `c${"b".repeat(32)}`;
    const squareMid = `s${"d".repeat(32)}`;
    const chatMid = `m${"a".repeat(32)}`;
    expect(resolveLink(`line://group/albums?homeId=${groupMid}`))
      .toEqual({ kind: "route", path: `#/albums/${groupMid}` });
    expect(resolveLink(`line://moa/albums?chatMid=${groupMid}&albumId=al1`))
      .toEqual({ kind: "route", path: `#/albums/${groupMid}/al1` });
    expect(resolveLink(`line://square/home?squareMid=${squareMid}&squareChatMid=${chatMid}`))
      .toEqual({ kind: "route", path: `#/squares/${squareMid}/${chatMid}` });
    expect(resolveLink("line://nv/addfriends")).toEqual({ kind: "route", path: "#/addFriend" });
    for (const raw of [
      "line://nearby", "line://birthdaylist", "line://manualrepair?category=x",
      "line://registration", "line://call/contacts", "line://home/profile",
    ]) {
      expect(resolveLink(raw).kind, raw).toBe("route");
    }
  });

  it("unmappable hosts give a reasoned notice, never silent failure", () => {
    for (const raw of [
      "line://square/livetalk", "line://square/report", "line://square/summary",
      "line://group/create", "line://calendar/list", "line://servicelist",
      "line://browserhistory", "line://newsSearch?q=x", "line://meeting/list",
      "line://live/player", "line://emoji/123", "line://sticker/download?id=",
      "line://msg/image/x", "line://unknownhost/path",
    ]) {
      const action = resolveLink(raw);
      expect(action.kind, raw).toBe("notice");
      if (action.kind === "notice") expect(action.message.length).toBeGreaterThan(5);
    }
  });

  it("dangerous schemes/hosts are never opened", () => {
    for (const raw of [
      "line://jpki?transactionId=x", "line://pnp/agreement",
      "line://premium/lyp/subscribe?success_url=https://example.com",
      "https://access.line.me/oauth2/v2.1/login?x=1",
      "https://business-account.line.me/",
      "https://touch.line.me/",
      "https://lin.ee/abc",
      "https://u.lin.ee/abc",
    ]) {
      expect(resolveLink(raw).kind, raw).toBe("notice");
    }
  });
});
describe("uriHookKind (beforeOpenUri hook target)", () => {
  it("hooks line://, lineb://, liff://, line.me/R/ and liff.line.me links only", () => {
    expect(uriHookKind("line://nv/chat")).toBe("line");
    expect(uriHookKind("lineb://nv/chat")).toBe("line");
    expect(uriHookKind("LINE://nv/chat")).toBe("line");
    expect(uriHookKind("liff://app/1234567890-abcdefgh?x=1")).toBe("liff");
    expect(uriHookKind("https://line.me/R/ti/g/invite-token")).toBe("lineMe");
    expect(uriHookKind("https://line.me/R/app/1234567890-abcdefgh")).toBe("lineMe");
    expect(uriHookKind("  https://line.me/R/nv/chat  ")).toBe("lineMe");
    expect(uriHookKind("https://liff.line.me/1234567890-abcdefgh")).toBe("liff");
    expect(uriHookKind(
      "https://liff.line.me/1234567890-abcdefgh/view/123?chatId=abc",
    )).toBe("liff");
    expect(uriHookKind("https://miniapp.line.me/1234567890-abcdefgh")).toBe("liff");
  });

  it("never hooks ordinary http(s) or other schemes", () => {
    for (const raw of [
      "https://example.com/",
      "https://liff.line.me/",
      "https://liff.line.me/x", // too short for a liffId
      "https://line.me/ti/p/someid", // no /R/ prefix
      "https://line.me/R", // nothing after /R
      "https://line.me/R/",
      "https://www.line.me/R/nv/chat",
      "https://qr.line.naver.jp/R/nv/chat",
      "tel:09012345678",
      "javascript:alert(1)",
      "not a url",
      "",
    ]) {
      expect(uriHookKind(raw), raw).toBeNull();
    }
  });
});

describe("handleLink with a beforeOpenUri runner", () => {
  afterEach(() => {
    setUriHookRunner(null);
    vi.unstubAllGlobals();
    location.hash = "";
  });

  const runner = (
    verdict: "pass" | "block" | "panel", hasHooks = true,
  ): UriHookRunner & { calls: [string, string, unknown][] } => {
    const calls: [string, string, unknown][] = [];
    return {
      calls,
      hasUriHooks: () => hasHooks,
      beforeOpenUri: async (uri, kind, context) => {
        calls.push([uri, kind, context]);
        return verdict;
      },
    };
  };

  it("no runner: synchronous default handling, returns undefined", () => {
    const notices: string[] = [];
    const result = handleLink("line://pay/transfer", (t) => notices.push(t));
    expect(result).toBeUndefined();
    expect(notices).toHaveLength(1); // already delivered synchronously
  });

  it("runner without hooks: synchronous default handling, hook not called", () => {
    const r = runner("block", false);
    setUriHookRunner(r);
    const notices: string[] = [];
    const result = handleLink("line://pay/transfer", (t) => notices.push(t));
    expect(result).toBeUndefined();
    expect(notices).toHaveLength(1);
    expect(r.calls).toHaveLength(0);
  });

  it("pass: hook sees {uri, kind}, then default handling runs", async () => {
    const r = runner("pass");
    setUriHookRunner(r);
    const notices: string[] = [];
    await handleLink("line://pay/transfer", (t) => notices.push(t));
    expect(r.calls).toEqual([["line://pay/transfer", "line", {}]]);
    expect(notices).toHaveLength(1);
  });

  it("block and panel: default handling is short-circuited", async () => {
    for (const verdict of ["block", "panel"] as const) {
      const r = runner(verdict);
      setUriHookRunner(r);
      const notices: string[] = [];
      await handleLink("https://line.me/R/pay/transfer", (t) => notices.push(t));
      expect(r.calls).toEqual([["https://line.me/R/pay/transfer", "lineMe", {}]]);
      expect(notices).toHaveLength(0);
    }
  });

  it("non-hookable URI bypasses the hook synchronously", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    const r = runner("block");
    setUriHookRunner(r);
    const result = handleLink("https://example.com/");
    expect(result).toBeUndefined();
    expect(r.calls).toHaveLength(0);
    expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");
  });

  it("context is inferred from the current route, not the URI query", async () => {
    const r = runner("panel");
    setUriHookRunner(r);
    // Poll LIFF permanent link opened inside a Square chat: the
    // ?chatId= value is encrypted, so context must come from the
    // route (#/squares/s.../m...), never from the query.
    location.hash = "#/squares/s-hobby/m-hobby-talk";
    await handleLink(
      "https://liff.line.me/1477715170-Pl2JnXpR/view/456?chatId=ENCRYPTED",
    );
    expect(r.calls).toEqual([[
      "https://liff.line.me/1477715170-Pl2JnXpR/view/456?chatId=ENCRYPTED",
      "liff",
      { squareMid: "s-hobby", squareChatMid: "m-hobby-talk" },
    ]]);
    location.hash = "#/chats/c-group-dev";
    await handleLink("line://app/1477715170-Pl2JnXpR?chatId=ENCRYPTED");
    expect(r.calls[1][2]).toEqual({ chatMid: "c-group-dev" });
  });

  it("a throwing runner falls through to default handling (pass)", async () => {
    setUriHookRunner({
      hasUriHooks: () => true,
      beforeOpenUri: async () => { throw new Error("boom"); },
    });
    const notices: string[] = [];
    await handleLink("liff://other/x", (t) => notices.push(t));
    expect(notices).toHaveLength(1);
  });
});
