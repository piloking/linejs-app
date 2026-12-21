// v0.9.7 backend contract: profile update, Square administration,
// Talk/Square invitation & leaving, combination sticker (CSSTKID).
// Mock-centered; DTO conversion for CSSTKID / SquareMember covered
// directly. No real server / token involved.
import { afterEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend/mock";
import {
  DEFAULT_SETTINGS,
  type BackendEvent,
} from "../src/backend/types";
import {
  chatToDto,
  messageToDto,
  squareMemberToUserDto,
} from "../src/backend/linejs/dto";

const FAST = {
  qrPinDelayMs: 1,
  qrReadyDelayMs: 5,
  passwordPinDelayMs: 1,
  passwordReadyDelayMs: 5,
  tokenReadyDelayMs: 1,
  replyDelayMs: 60_000,
};

let backend: MockBackend | undefined;
afterEach(() => {
  backend?.dispose();
  backend = undefined;
});

async function makeReady() {
  backend = new MockBackend(
    { ...DEFAULT_SETTINGS, backendKind: "mock" },
    FAST,
  );
  await backend.loginWithToken("dummy-token");
  return backend;
}

describe("profile update (mock)", () => {
  it("updateProfile patches name/status, session follows, empty name rejects", async () => {
    const b = await makeReady();
    const events: BackendEvent[] = [];
    b.subscribe((e) => events.push(e));
    const updated = await b.updateProfile({
      displayName: "新しい名前",
      statusMessage: "新しいステータス",
    });
    expect(updated.displayName).toBe("新しい名前");
    expect(updated.statusMessage).toBe("新しいステータス");
    expect((await b.getProfile()).displayName).toBe("新しい名前");
    const session = await b.restoreSession();
    expect(session.status).toBe("ready");
    if (session.status === "ready") {
      expect(session.profile.displayName).toBe("新しい名前");
    }
    expect(events.some((e) => e.type === "session")).toBe(true);
    // Partial update keeps the other field; empty status clears.
    const cleared = await b.updateProfile({ statusMessage: "" });
    expect(cleared.displayName).toBe("新しい名前");
    expect(cleared.statusMessage).toBeUndefined();
    await expect(b.updateProfile({ displayName: " " })).rejects.toThrow();
  });

  it("uploadProfileImage sets pictureUrl; empty blob rejects; instances do not leak", async () => {
    const b = await makeReady();
    const updated = await b.uploadProfileImage(
      new Blob(["x"], { type: "image/jpeg" }),
    );
    expect(updated.pictureUrl).toBeTruthy();
    await expect(b.uploadProfileImage(new Blob([]))).rejects.toThrow();
    const other = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      FAST,
    );
    await other.loginWithToken("dummy-token");
    expect((await other.getProfile()).pictureUrl).toBeUndefined();
    other.dispose();
  });
});

describe("square profile / members by state (mock)", () => {
  it("seed carries co-admin, approval queue, banned; listSquareMembers enriches role", async () => {
    const b = await makeReady();
    const pending = await b.listSquareMembersByState("s-hobby", "JOIN_REQUESTED");
    expect(pending.totalCount).toBe(2);
    expect(pending.members.map((m) => m.mid)).toEqual([
      "p-pending-1",
      "p-pending-2",
    ]);
    expect(pending.members[0].membershipState).toBe("JOIN_REQUESTED");
    const banned = await b.listSquareMembersByState("s-hobby", "BANNED");
    expect(banned.members.map((m) => m.mid)).toEqual(["p-banned-1"]);
    const coAdmins = await b.listSquareCoAdmins("s-hobby");
    expect(coAdmins.map((m) => m.mid)).toEqual(["u-aoi"]);
    expect(coAdmins[0].role).toBe("CO_ADMIN");
    const roomMembers = await b.listSquareMembers("m-hobby-talk");
    expect(roomMembers.find((m) => m.mid === "u-aoi")?.role).toBe("CO_ADMIN");
    expect(roomMembers.find((m) => m.mid === "u-self")?.role).toBe("ADMIN");
  });

  it("approve moves JOIN_REQUESTED -> JOINED and into the first chat; reject -> REJECTED", async () => {
    const b = await makeReady();
    await b.approveSquareMembers("s-hobby", ["p-pending-1"]);
    await b.rejectSquareMembers("s-hobby", ["p-pending-2"]);
    const pending = await b.listSquareMembersByState("s-hobby", "JOIN_REQUESTED");
    expect(pending.members).toHaveLength(0);
    const joined = await b.listSquareMembersByState("s-hobby", "JOINED");
    expect(joined.members.some((m) => m.mid === "p-pending-1")).toBe(true);
    const rejected = await b.listSquareMembersByState("s-hobby", "REJECTED");
    expect(rejected.members.map((m) => m.mid)).toEqual(["p-pending-2"]);
    const roomMembers = await b.listSquareMembers("m-hobby-talk");
    expect(roomMembers.some((m) => m.mid === "p-pending-1")).toBe(true);
  });

  it("setSquareMemberState BANNED removes from room lists; KICK_OUT unbans", async () => {
    const b = await makeReady();
    await b.setSquareMemberState("u-sho", "BANNED");
    expect(
      (await b.listSquareMembers("m-hobby-talk")).some((m) => m.mid === "u-sho"),
    ).toBe(false);
    const banned = await b.listSquareMembersByState("s-hobby", "BANNED");
    expect(banned.members.map((m) => m.mid)).toContain("u-sho");
    await b.setSquareMemberState("p-banned-1", "KICK_OUT");
    const kicked = await b.listSquareMembersByState("s-hobby", "KICK_OUT");
    expect(kicked.members.map((m) => m.mid)).toEqual(["p-banned-1"]);
    await expect(b.setSquareMemberState("p-nope", "BANNED")).rejects.toThrow();
  });

  it("setSquareMemberRole grants/revokes co-admin", async () => {
    const b = await makeReady();
    await b.setSquareMemberRole("u-sho", "CO_ADMIN");
    expect((await b.listSquareCoAdmins("s-hobby")).map((m) => m.mid))
      .toEqual(["u-aoi", "u-sho"]);
    await b.setSquareMemberRole("u-aoi", "MEMBER");
    expect((await b.listSquareCoAdmins("s-hobby")).map((m) => m.mid))
      .toEqual(["u-sho"]);
  });

  it("updateSquareProfile renames own Square profile and mirrors to room list", async () => {
    const b = await makeReady();
    const updated = await b.updateSquareProfile("s-hobby", {
      displayName: "趣味用名前",
      image: new Blob(["x"], { type: "image/jpeg" }),
    });
    expect(updated.displayName).toBe("趣味用名前");
    expect(updated.pictureUrl).toBeTruthy();
    expect(updated.isSelf).toBe(true);
    const roomMembers = await b.listSquareMembers("m-hobby-talk");
    expect(roomMembers.find((m) => m.mid === "u-self")?.displayName)
      .toBe("趣味用名前");
    // Other Square's own profile is untouched (Square-wide unit).
    const dev = await b.listSquareMembersByState("s-dev", "JOINED");
    expect(dev.members.find((m) => m.isSelf)?.displayName).not.toBe("趣味用名前");
  });

  it("leaveSquareChat / leaveSquare drop chats from the lists", async () => {
    const b = await makeReady();
    await b.leaveSquareChat("m-hobby-photo");
    expect((await b.listSquareChats()).some((c) => c.mid === "m-hobby-photo"))
      .toBe(false);
    expect((await b.listSquares()).some((sq) => sq.mid === "s-hobby")).toBe(true);
    await b.leaveSquare("s-hobby");
    expect((await b.listSquares()).some((sq) => sq.mid === "s-hobby")).toBe(false);
    expect((await b.listSquareChats()).some((c) => c.squareMid === "s-hobby"))
      .toBe(false);
    await expect(b.listSquareMembersByState("s-hobby", "JOINED"))
      .rejects.toThrow();
  });
});

describe("square invitation (mock)", () => {
  it("invitation url, invite, join by ticket, left-members scheme", async () => {
    const b = await makeReady();
    const url = await b.getSquareInvitationUrl("m-hobby-talk");
    expect(url).toContain("ti/g2/");
    await b.inviteToSquare("s-hobby", "m-hobby-talk", ["u-ken"]);
    const joined = await b.joinSquareByTicket("mock-m-hobby-talk", "再参加名");
    expect(joined).toEqual({
      squareMid: "s-hobby",
      squareChatMid: "m-hobby-talk",
      membershipState: "JOINED",
    });
    const fresh = await b.joinSquareByTicket("some-ticket", "新規参加名");
    expect(fresh.squareMid).toBeTruthy();
    expect(fresh.squareChatMid).toBeTruthy();
    expect((await b.listSquares()).some((sq) => sq.mid === fresh.squareMid))
      .toBe(true);
    const members = await b.listSquareMembers(fresh.squareChatMid!);
    expect(members[0].displayName).toBe("新規参加名");
    expect(await b.getLeftMembersScheme()).toBeTruthy();
    await expect(b.joinSquareByTicket("", "名前")).rejects.toThrow();
    await expect(b.getSquareInvitationUrl("m-nope")).rejects.toThrow();
  });
});

describe("square joinMethod NONE/APPROVAL/CODE (mock)", () => {
  it("preview discriminates the three seed tickets; unknown rejects", async () => {
    const b = await makeReady();
    const none = await b.previewSquareByTicket("mock-ticket-joinable");
    expect(none.joinMethod.type).toBe("NONE");
    expect(none.squareMid).toBe("s-joinable");
    expect(none.squareChatMid).toBe("m-joinable");
    expect(none.myMembershipState).toBeUndefined();
    const approval = await b.previewSquareByTicket("mock-ticket-approval");
    expect(approval.joinMethod.type).toBe("APPROVAL");
    expect(approval.joinMethod.approvalMessage).toContain("参加理由");
    const code = await b.previewSquareByTicket("mock-ticket-code");
    expect(code.joinMethod.type).toBe("CODE");
    expect(code.joinMethod.approvalMessage).toBeUndefined();
    // Invitation-url ticket previews as NONE on the existing Square.
    const existing = await b.previewSquareByTicket("mock-m-hobby-talk");
    expect(existing).toMatchObject({
      squareMid: "s-hobby",
      squareChatMid: "m-hobby-talk",
      joinMethod: { type: "NONE" },
      myMembershipState: "JOINED",
    });
    await expect(b.previewSquareByTicket("nope")).rejects.toThrow();
    await expect(b.previewSquareByTicket("")).rejects.toThrow();
  });

  it("NONE joins immediately and appears in the lists", async () => {
    const b = await makeReady();
    const joined = await b.joinSquareByTicket("mock-ticket-joinable", "参加名");
    expect(joined).toEqual({
      squareMid: "s-joinable",
      squareChatMid: "m-joinable",
      membershipState: "JOINED",
    });
    expect((await b.listSquares()).some((sq) => sq.mid === "s-joinable"))
      .toBe(true);
    expect((await b.listSquareChats()).some((c) => c.mid === "m-joinable"))
      .toBe(true);
    const preview = await b.previewSquareByTicket("mock-ticket-joinable");
    expect(preview.myMembershipState).toBe("JOINED");
  });

  it("APPROVAL lands in JOIN_REQUESTED, stores joinMessage, stays out of joined lists", async () => {
    const b = await makeReady();
    const joined = await b.joinSquareByTicket(
      "mock-ticket-approval",
      "申請名",
      { approvalMessage: "趣味が合うので参加したいです" },
    );
    expect(joined.membershipState).toBe("JOIN_REQUESTED");
    expect(joined.squareMid).toBe("s-joinable-approval");
    // Not joined: neither the Square nor its chat is listed.
    expect(
      (await b.listSquares()).some((sq) => sq.mid === "s-joinable-approval"),
    ).toBe(false);
    expect(
      (await b.listSquareChats()).some(
        (c) => c.mid === "m-joinable-approval",
      ),
    ).toBe(false);
    // The applicant answer is stored as joinMessage.
    const pending = await b.listSquareMembersByState(
      "s-joinable-approval",
      "JOIN_REQUESTED",
    );
    expect(pending.totalCount).toBe(1);
    expect(pending.members[0].displayName).toBe("申請名");
    expect(pending.members[0].joinMessage)
      .toBe("趣味が合うので参加したいです");
    const preview = await b.previewSquareByTicket("mock-ticket-approval");
    expect(preview.myMembershipState).toBe("JOIN_REQUESTED");
  });

  it("CODE joins only with the correct code", async () => {
    const b = await makeReady();
    await expect(
      b.joinSquareByTicket("mock-ticket-code", "参加名"),
    ).rejects.toThrow();
    await expect(
      b.joinSquareByTicket("mock-ticket-code", "参加名", { joinCode: "9999" }),
    ).rejects.toThrow();
    expect(
      (await b.listSquares()).some((sq) => sq.mid === "s-joinable-code"),
    ).toBe(false);
    const joined = await b.joinSquareByTicket(
      "mock-ticket-code",
      "参加名",
      { joinCode: "1234" },
    );
    expect(joined).toEqual({
      squareMid: "s-joinable-code",
      squareChatMid: "m-joinable-code",
      membershipState: "JOINED",
    });
    expect((await b.listSquares()).some((sq) => sq.mid === "s-joinable-code"))
      .toBe(true);
  });
});

describe("talk invitation / membership (mock)", () => {
  it("seed invitee/ticket ride on ChatDto; invite + cancel update them", async () => {
    const b = await makeReady();
    const chats = await b.listChats();
    const dev = chats.find((c) => c.mid === "c-group-dev");
    expect(dev?.inviteeMids).toEqual(["u-yuma"]);
    expect(dev?.invitationTicket).toBe("mock-ticket-group-dev");
    await b.inviteIntoChat("c-group-dev", ["u-daisuke", "u-ken"]);
    // u-ken is already a member: not added as invitee.
    let after = (await b.listChats()).find((c) => c.mid === "c-group-dev");
    expect(after?.inviteeMids).toEqual(["u-yuma", "u-daisuke"]);
    await b.cancelChatInvitation("c-group-dev", ["u-yuma"]);
    after = (await b.listChats()).find((c) => c.mid === "c-group-dev");
    expect(after?.inviteeMids).toEqual(["u-daisuke"]);
  });

  it("ticket get/reissue/find/accept-by-ticket", async () => {
    const b = await makeReady();
    expect(await b.getChatInvitationTicket("c-group-dev"))
      .toBe("mock-ticket-group-dev");
    expect(await b.getChatInvitationTicket("c-aoi")).toBeNull();
    const reissued = await b.reissueChatTicket("c-group-dev");
    expect(reissued).not.toBe("mock-ticket-group-dev");
    expect(await b.getChatInvitationTicket("c-group-dev")).toBe(reissued);
    expect(await b.findChatByTicket("mock-ticket-group-dev")).toBeNull();
    expect((await b.findChatByTicket(reissued))?.mid).toBe("c-group-dev");
    const preview = await b.findChatByTicket("mock-ticket-joinable");
    expect(preview?.mid).toBe("c-joinable");
    expect((await b.listChats()).some((c) => c.mid === "c-joinable")).toBe(false);
    await b.acceptChatInvitationByTicket("c-joinable", "mock-ticket-joinable");
    expect((await b.listChats()).some((c) => c.mid === "c-joinable")).toBe(true);
    await expect(
      b.acceptChatInvitationByTicket("c-joinable", "wrong"),
    ).rejects.toThrow();
  });

  it("accept/reject invitation, delete self/other", async () => {
    const b = await makeReady();
    await b.acceptChatInvitation("c-group-family");
    expect((await b.listChats()).some((c) => c.mid === "c-group-family"))
      .toBe(true);
    await b.deleteOtherFromChat("c-group-dev", ["u-rin"]);
    const members = await b.listChatMembers("c-group-dev");
    expect(members.some((m) => m.mid === "u-rin")).toBe(false);
    await b.rejectChatInvitation("c-room-lunch");
    expect((await b.listChats()).some((c) => c.mid === "c-room-lunch"))
      .toBe(false);
    await b.deleteSelfFromChat("c-group-family");
    expect((await b.listChats()).some((c) => c.mid === "c-group-family"))
      .toBe(false);
  });
});

describe("combination sticker CSSTKID form", () => {
  it("mock sendCombinationSticker carries combinationId, no package/sticker id", async () => {
    const b = await makeReady();
    const created = await b.createCombinationSticker([
      {
        packageId: "1", stickerId: "1", imageUrl: "https://example.invalid/1.png",
        x: 0, y: 0, width: 100, height: 100, rotation: 0,
      },
    ]);
    const sent = await b.sendCombinationSticker("c-aoi", created.id);
    expect(sent.kind).toBe("sticker");
    expect(sent.sticker?.combinationId).toBe(created.id);
    expect(sent.sticker?.packageId).toBe("");
    expect(sent.sticker?.stickerId).toBe("");
    expect(sent.sticker?.imageUrl).toBe("https://example.invalid/1.png");
    const page = await b.listMessages("c-aoi");
    expect(page.messages.at(-1)?.sticker?.combinationId).toBe(created.id);
    const squareSent = await b.sendCombinationSticker("m-hobby-talk", created.id);
    expect(squareSent.sticker?.combinationId).toBe(created.id);
    await expect(b.sendCombinationSticker("c-aoi", "")).rejects.toThrow();
  });

  it("dto: CSSTKID-only metadata becomes a combination sticker DTO", () => {
    const dto = messageToDto(
      {
        id: "1",
        from: "u-x",
        to: "c-x",
        contentType: "STICKER",
        contentMetadata: { CSSTKID: "combination-abc" },
        createdTime: 1_700_000_000_000,
      } as never,
      { chatMid: "c-x", e2eeState: "plain" },
    );
    expect(dto.kind).toBe("sticker");
    expect(dto.sticker).toEqual({
      packageId: "",
      stickerId: "",
      imageUrl: "",
      combinationId: "combination-abc",
    });
  });

  it("dto: normal sticker metadata unchanged; SquareMember role/state names", () => {
    const dto = messageToDto(
      {
        id: "2",
        from: "u-x",
        to: "c-x",
        contentType: "STICKER",
        contentMetadata: { STKPKGID: "1", STKID: "10", STKVER: "100" },
        createdTime: 1_700_000_000_000,
      } as never,
      { chatMid: "c-x", e2eeState: "plain" },
    );
    expect(dto.sticker?.stickerId).toBe("10");
    expect(dto.sticker?.combinationId).toBeUndefined();
    const member = squareMemberToUserDto({
      squareMemberMid: "p-x",
      squareMid: "s-x",
      displayName: "名前",
      profileImageObsHash: "",
      role: 2,
      membershipState: 6,
    } as never);
    expect(member.role).toBe("CO_ADMIN");
    expect(member.membershipState).toBe("BANNED");
    const chat = chatToDto({
      chatMid: "c-x",
      chatName: "グループ",
      extra: {
        groupExtra: {
          memberMids: { "u-a": 1, "u-b": 2 },
          inviteeMids: { "u-c": 3 },
          invitationTicket: "ticket-x",
        },
      },
    } as never);
    expect(chat.memberCount).toBe(2);
    expect(chat.inviteeMids).toEqual(["u-c"]);
    expect(chat.invitationTicket).toBe("ticket-x");
  });
});

describe("createSquare (mock)", () => {
  it("creates a Square + chat, lists it, octid accepted and dropped", async () => {
    const b = await makeReady();
    const result = await b.createSquare({
      name: "新しいオープンチャット",
      displayName: "作成者",
      description: "説明",
      searchable: true,
      joinMethodType: "APPROVAL",
      octid: "ref-1",
    });
    expect(result.squareMid).toMatch(/^s-created-/);
    expect(result.squareChatMid).toMatch(/^m-created-/);
    const squares = await b.listSquares();
    expect(squares.some((s) => s.mid === result.squareMid && s.name === "新しいオープンチャット")).toBe(true);
    const chats = await b.listSquareChats();
    expect(chats.some((c) => c.mid === result.squareChatMid && c.squareMid === result.squareMid)).toBe(true);
    await expect(b.createSquare({ name: "", displayName: "x" })).rejects.toThrow();
    await expect(
      b.createSquare({ name: "x", displayName: "y", joinMethodType: "CODE" }),
    ).rejects.toThrow(/コード制/);
  });
});
