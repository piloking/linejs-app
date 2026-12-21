import { describe, expect, it } from "vitest";
import {
  noteEditPath,
  noteNewPath,
  notePath,
  notesPath,
  currentRouteContext,
  parseHash,
  routeContext,
  squareChatPath,
  squarePath,
  squareCoverPath,
  squareCreatePath,
  squaresPath,
} from "../src/ui/router";

describe("router: Square routes", () => {
  it("parses #/squares -> Square -> SquareChat", () => {
    expect(parseHash(squaresPath())).toMatchObject({ tab: "squares" });
    expect(parseHash(squaresPath()).squareMid).toBeUndefined();
    expect(parseHash(squarePath("s-hobby"))).toMatchObject({
      tab: "squares",
      squareMid: "s-hobby",
    });
    expect(parseHash(squareChatPath("s-hobby", "m-hobby-talk"))).toMatchObject({
      tab: "squares",
      squareMid: "s-hobby",
      squareChatMid: "m-hobby-talk",
    });
    expect(parseHash(squareCreatePath())).toMatchObject({
      tab: "squares",
      squareView: "create",
    });
    expect(parseHash(squareCreatePath("ref-1"))).toMatchObject({
      tab: "squares",
      squareView: "create",
      squareCreateOctid: "ref-1",
    });
    expect(parseHash(squareCreatePath("ref-1")).squareMid).toBeUndefined();
    expect(parseHash("#/chats/c123?messageId=999")).toMatchObject({
      tab: "chats",
      chatMid: "c123",
      focusMessageId: "999",
    });
    expect(parseHash(squareCoverPath("ticket-1"))).toMatchObject({
      tab: "squares",
      squareView: "cover",
      squareCoverTicket: "ticket-1",
    });
  });
});

describe("router: note routes", () => {
  it("parses list/new/detail/edit for group and square scopes", () => {
    const group = { kind: "group" as const, chatMid: "c-group-dev" };
    expect(parseHash(notesPath(group))).toMatchObject({
      tab: "notes",
      noteScope: group,
      noteView: "list",
    });
    expect(parseHash(noteNewPath(group))).toMatchObject({ tab: "notes", noteView: "new" });
    expect(parseHash(notePath(group, "note-1"))).toMatchObject({
      tab: "notes",
      noteView: "detail",
      notePostId: "note-1",
    });
    expect(parseHash(noteEditPath(group, "note-1"))).toMatchObject({
      tab: "notes",
      noteView: "edit",
      notePostId: "note-1",
    });

    const square = { kind: "square" as const, chatMid: "m-hobby-talk", squareMid: "s-hobby" };
    expect(notesPath(square)).toBe("#/notes/square/s-hobby/m-hobby-talk");
    expect(parseHash(notesPath(square))).toMatchObject({
      tab: "notes",
      noteScope: square,
      noteView: "list",
    });
    expect(parseHash(noteNewPath(square))).toMatchObject({
      tab: "notes", noteScope: square, noteView: "new",
    });
    expect(parseHash(notePath(square, "note-1"))).toMatchObject({
      tab: "notes", noteScope: square, noteView: "detail", notePostId: "note-1",
    });
    expect(parseHash(noteEditPath(square, "note-1"))).toMatchObject({
      tab: "notes", noteScope: square, noteView: "edit", notePostId: "note-1",
    });
    // Old chat-only square note route: no squareMid, cannot open
    // notes (the Square is never guessed from the squareChatMid).
    expect(parseHash("#/notes/square/m-hobby-talk")).toMatchObject({ tab: "squares" });
    expect(parseHash("#/notes/square/m-hobby-talk").noteScope).toBeUndefined();
  });

  it("rejects unknown note kinds and keeps existing routes intact", () => {
    expect(parseHash("#/notes/user/u-aoi").tab).toBe("chats");
    expect(parseHash("#/chats/c-group-dev")).toMatchObject({ tab: "chats", chatMid: "c-group-dev" });
    expect(parseHash("#/settings/connection")).toMatchObject({
      tab: "settings",
      settingsTab: "connection",
    });
    expect(parseHash("")).toMatchObject({ tab: "chats" });
  });
});

describe("router: routeContext inference", () => {
  it("infers chatMid from #/chats/c... and #/friends/u...", () => {
    expect(currentRouteContext("#/chats/c0123456789abcdef0123456789abcdef"))
      .toEqual({ chatMid: "c0123456789abcdef0123456789abcdef" });
    expect(currentRouteContext("#/friends/u-aoi")).toEqual({ chatMid: "u-aoi" });
  });

  it("infers squareMid + squareChatMid from #/squares/s.../m...", () => {
    expect(currentRouteContext("#/squares/s-hobby/m-hobby-talk"))
      .toEqual({ squareMid: "s-hobby", squareChatMid: "m-hobby-talk" });
    expect(currentRouteContext(
      "#/squares/m0123456789abcdef0123456789abcdef",
    )).toEqual({ squareChatMid: "m0123456789abcdef0123456789abcdef" });
  });

  it("yields {} outside a talk and for non-mid segments", () => {
    expect(currentRouteContext("#/chats")).toEqual({});
    expect(currentRouteContext("#/squares")).toEqual({});
    expect(currentRouteContext("#/squares/create")).toEqual({});
    expect(currentRouteContext("#/settings/basic")).toEqual({});
    expect(routeContext(parseHash("#/chats/not-a-mid"))).toEqual({});
  });

  it("infers from note / album routes", () => {
    expect(currentRouteContext("#/notes/group/c-group-dev"))
      .toEqual({ chatMid: "c-group-dev" });
    expect(currentRouteContext("#/notes/square/s-hobby/m-hobby-talk"))
      .toEqual({ squareMid: "s-hobby", squareChatMid: "m-hobby-talk" });
    expect(currentRouteContext("#/albums/c-group-dev"))
      .toEqual({ chatMid: "c-group-dev" });
  });
});
