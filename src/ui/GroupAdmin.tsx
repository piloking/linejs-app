// Group (Talk chat) invite / leave UI (v0.9.7): friend invite,
// pending invitees with cancel, accept/reject when invited,
// invitation link display + reissue, member removal, leave, and
// joining a group from an invitation link. All backend methods
// are optional; absent ones render as 未対応.
import { useEffect, useState } from "preact/hooks";
import type { LineBackend, ProfileDto, UserDto } from "../backend/types";
import { PopupShell, Spinner } from "./components";
import { VirtualRows } from "./virtual-rows";
import {
  ActionMessages,
  AdminSection,
  ConfirmDialog,
  FriendPicker,
  InviteLinkBox,
  MemberActionRow,
  asTicketText,
  unsupported,
  useAdminAction,
  v097,
  type AdminChat,
  type AdminUser,
} from "./admin-common";

/** Display form of a group invitation ticket (raw ticket -> link). */
function ticketLink(value: string): string {
  if (!value) return "";
  if (/^https?:\/\//.test(value) || value.startsWith("line://")) return value;
  return `https://line.me/R/ti/g/${value}`;
}

type ConfirmState =
  | { kind: "cancelInvite"; user: AdminUser }
  | { kind: "rejectInvite" }
  | { kind: "removeMember"; user: AdminUser }
  | { kind: "reissue" }
  | { kind: "leave" };

export function GroupAdminDialog({ backend, chat, friends, profile, members, onClose, onLeft }: {
  backend: LineBackend;
  chat: AdminChat;
  friends: UserDto[];
  profile: ProfileDto;
  members?: UserDto[];
  onClose: () => void;
  onLeft?: () => void;
}) {
  const api = v097(backend);
  const { busy, error, notice, setNotice, run } = useAdminAction();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inviteeMids, setInviteeMids] = useState<string[]>(chat.inviteeMids ?? []);
  const [memberList, setMemberList] = useState<UserDto[] | null>(members ?? null);
  const [ticket, setTicket] = useState<string | null>(
    chat.invitationTicket ? ticketLink(chat.invitationTicket) : null,
  );
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [invited, setInvited] = useState(
    (chat.inviteeMids ?? []).includes(profile.mid),
  );

  useEffect(() => {
    if (memberList === null && backend.listChatMembers) {
      let cancelled = false;
      backend.listChatMembers(chat.mid)
        .then((list) => { if (!cancelled) setMemberList(list); })
        .catch(() => { if (!cancelled) setMemberList([]); });
      return () => { cancelled = true; };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, chat.mid]);

  useEffect(() => {
    if (ticket !== null) return;
    if (!api.getChatInvitationTicket) { setTicket(""); return; }
    let cancelled = false;
    api.getChatInvitationTicket(chat.mid)
      .then((value) => { if (!cancelled) setTicket(ticketLink(asTicketText(value))); })
      .catch(() => { if (!cancelled) setTicket(""); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, chat.mid]);

  const nameOf = (mid: string): AdminUser => {
    const found = friends.find((f) => f.mid === mid)
      ?? memberList?.find((m) => m.mid === mid);
    return found
      ? { ...found }
      : { mid, displayName: mid, isFriend: false };
  };
  const memberMids = new Set((memberList ?? []).map((m) => m.mid));
  const exclude = new Set([...memberMids, ...inviteeMids, profile.mid]);

  const invite = () => {
    const mids = [...selected];
    void run(async () => {
      if (!api.inviteIntoChat) throw unsupported("招待");
      await api.inviteIntoChat(chat.mid, mids);
      setInviteeMids((prev) => [...prev, ...mids.filter((m) => !prev.includes(m))]);
      setSelected(new Set());
    }, "招待できませんでした", "招待しました");
  };

  const accept = () => {
    void run(async () => {
      if (!api.acceptChatInvitation) throw unsupported("招待の承認");
      await api.acceptChatInvitation(chat.mid);
      setInvited(false);
      setInviteeMids((prev) => prev.filter((m) => m !== profile.mid));
    }, "参加できませんでした", "参加しました");
  };

  const doConfirm = () => {
    if (!confirm) return;
    void run(async () => {
      if (confirm.kind === "cancelInvite") {
        if (!api.cancelChatInvitation) throw unsupported("招待のキャンセル");
        await api.cancelChatInvitation(chat.mid, [confirm.user.mid]);
        setInviteeMids((prev) => prev.filter((m) => m !== confirm.user.mid));
      } else if (confirm.kind === "rejectInvite") {
        if (!api.rejectChatInvitation) throw unsupported("招待の拒否");
        await api.rejectChatInvitation(chat.mid);
        setInvited(false);
        setInviteeMids((prev) => prev.filter((m) => m !== profile.mid));
      } else if (confirm.kind === "removeMember") {
        if (!api.deleteOtherFromChat) throw unsupported("強制退出");
        await api.deleteOtherFromChat(chat.mid, [confirm.user.mid]);
        setMemberList((prev) => (prev ?? []).filter((m) => m.mid !== confirm.user.mid));
      } else if (confirm.kind === "reissue") {
        if (!api.reissueChatTicket) throw unsupported("招待リンクの再発行");
        setTicket(ticketLink(asTicketText(await api.reissueChatTicket(chat.mid))));
      } else {
        if (!api.deleteSelfFromChat) throw unsupported("退会");
        await api.deleteSelfFromChat(chat.mid);
        setConfirm(null);
        onClose();
        onLeft?.();
        return;
      }
      setConfirm(null);
    }, "実行できませんでした",
    confirm.kind === "cancelInvite" ? "招待をキャンセルしました"
    : confirm.kind === "rejectInvite" ? "招待を拒否しました"
    : confirm.kind === "removeMember" ? `${confirm.user.displayName}を退出させました`
    : confirm.kind === "reissue" ? "招待リンクを再発行しました"
    : undefined);
  };

  return (
    <PopupShell
      title={`グループ管理（${chat.name}）`}
      onClose={onClose}
      wide
      footer={(
        <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>
          閉じる
        </button>
      )}
    >
      <ActionMessages error={error} notice={notice} />

      {invited && (
        <AdminSection title="招待されています">
          <div class="admin-button-row">
            <button type="button" class="btn btn-primary btn-small" disabled={busy || !api.acceptChatInvitation}
              onClick={accept}>
              参加する
            </button>
            <button type="button" class="btn btn-danger-outline btn-small" disabled={busy || !api.rejectChatInvitation}
              onClick={() => setConfirm({ kind: "rejectInvite" })}>
              拒否する
            </button>
          </div>
        </AdminSection>
      )}

      <AdminSection title="友だちを招待">
        {api.inviteIntoChat
          ? (
            <>
              <FriendPicker
                friends={friends}
                excludeMids={exclude}
                selected={selected}
                onChange={setSelected}
              />
              <button
                type="button"
                class="btn btn-primary btn-small"
                disabled={busy || selected.size === 0}
                onClick={invite}
              >
                {selected.size ? `${selected.size}人を招待する` : "招待する"}
              </button>
            </>
          )
          : <p class="muted">招待はこのバックエンドで未対応です。</p>}
      </AdminSection>

      <AdminSection title="招待中">
        {inviteeMids.length === 0
          ? <p class="muted">招待中のメンバーはいません。</p>
          : (
            <VirtualRows
              items={inviteeMids}
              keyOf={(mid) => mid}
              className="admin-scroll-list"
              listClassName="member-list"
              ariaLabel="招待中メンバー一覧"
              renderItem={(mid) => {
                const user = nameOf(mid);
                return (
                  <MemberActionRow user={user}>
                    <button
                      type="button"
                      class="btn btn-danger-outline btn-small"
                      disabled={busy || !api.cancelChatInvitation}
                      onClick={() => setConfirm({ kind: "cancelInvite", user })}
                    >
                      キャンセル
                    </button>
                  </MemberActionRow>
                );
              }}
            />
          )}
      </AdminSection>

      <AdminSection title="招待リンク">
        {ticket === null
          ? <Spinner />
          : (
            <>
              <InviteLinkBox label="招待リンク" value={ticket} onNotice={setNotice} />
              <button
                type="button"
                class="btn btn-outline btn-small"
                disabled={busy || !api.reissueChatTicket}
                onClick={() => setConfirm({ kind: "reissue" })}
              >
                招待リンクを再発行
              </button>
              {!api.reissueChatTicket && (
                <p class="muted">再発行はこのバックエンドで未対応です。</p>
              )}
            </>
          )}
      </AdminSection>

      <AdminSection title="メンバー">
        {memberList === null
          ? <Spinner />
          : memberList.length === 0
            ? <p class="muted">メンバーを取得できませんでした。</p>
            : (
              <VirtualRows
                items={memberList}
                keyOf={(member) => member.mid}
                className="admin-scroll-list"
                listClassName="member-list"
                ariaLabel="メンバー一覧"
                renderItem={(member) => (
                  <MemberActionRow
                    user={{ ...member, isSelf: member.mid === profile.mid }}
                  >
                    {member.mid !== profile.mid && (
                      <button
                        type="button"
                        class="btn btn-danger-outline btn-small"
                        disabled={busy || !api.deleteOtherFromChat}
                        onClick={() => setConfirm({ kind: "removeMember", user: { ...member } })}
                      >
                        退出させる
                      </button>
                    )}
                  </MemberActionRow>
                )}
              />
            )}
      </AdminSection>

      <AdminSection title="退会">
        <button
          type="button"
          class="btn btn-danger-outline btn-small"
          disabled={busy || !api.deleteSelfFromChat}
          onClick={() => setConfirm({ kind: "leave" })}
        >
          このグループを退会
        </button>
        {!api.deleteSelfFromChat && (
          <p class="muted">退会はこのバックエンドで未対応です。</p>
        )}
      </AdminSection>

      {confirm && (
        <ConfirmDialog
          title={
            confirm.kind === "cancelInvite" ? "招待をキャンセル"
            : confirm.kind === "rejectInvite" ? "招待を拒否"
            : confirm.kind === "removeMember" ? "メンバーを退出させる"
            : confirm.kind === "reissue" ? "招待リンクを再発行"
            : "グループを退会"
          }
          body={
            confirm.kind === "cancelInvite"
              ? `${confirm.user.displayName}への招待をキャンセルしますか？`
              : confirm.kind === "rejectInvite"
                ? "このグループへの招待を拒否しますか？"
                : confirm.kind === "removeMember"
                  ? `${confirm.user.displayName}をこのグループから退出させますか？`
                  : confirm.kind === "reissue"
                    ? "招待リンクを再発行しますか？今のリンクは使えなくなります。"
                    : `「${chat.name}」を退会しますか？`
          }
          confirmLabel={
            confirm.kind === "cancelInvite" ? "キャンセルする"
            : confirm.kind === "rejectInvite" ? "拒否する"
            : confirm.kind === "removeMember" ? "退出させる"
            : confirm.kind === "reissue" ? "再発行する"
            : "退会する"
          }
          busy={busy}
          onConfirm={doConfirm}
          onClose={() => setConfirm(null)}
        />
      )}
    </PopupShell>
  );
}

/* ---- join a group from an invitation link ---- */

interface TicketPreview {
  chatMid: string;
  name: string;
  memberCount?: number;
}

function asPreview(value: unknown): TicketPreview | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const chat = (v.chat && typeof v.chat === "object"
    ? v.chat as Record<string, unknown>
    : v);
  const chatMid = typeof chat.mid === "string" ? chat.mid
    : typeof chat.chatMid === "string" ? chat.chatMid
    : "";
  if (!chatMid) return null;
  return {
    chatMid,
    name: typeof chat.name === "string" && chat.name ? chat.name
      : typeof chat.chatName === "string" && chat.chatName ? chat.chatName
      : chatMid,
    memberCount: typeof chat.memberCount === "number" ? chat.memberCount : undefined,
  };
}

/**
 * Group join confirmation for an invitation ticket (ti/g/<ticket>),
 * opened from paste/QR/message links via OPEN_INVITE_EVENT. The
 * ticket is previewed on open (findChatByTicket); joining requires
 * pressing 参加する (acceptChatInvitationByTicket) — never automatic.
 * There is no dedicated link-input section anymore.
 */
export function GroupJoinByTicketDialog({ backend, ticket, onClose, onJoined }: {
  backend: LineBackend;
  ticket: string;
  onClose: () => void;
  onJoined?: (chatMid: string) => void;
}) {
  const api = v097(backend);
  const { busy, error, notice, run } = useAdminAction();
  const [preview, setPreview] = useState<TicketPreview | null>(null);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    void run(async () => {
      if (!api.findChatByTicket) throw unsupported("招待リンクの確認");
      const found = asPreview(await api.findChatByTicket(ticket));
      if (!found) throw new Error("グループが見つかりませんでした");
      setPreview(found);
    }, "確認できませんでした");
    // Preview once per ticket (dialog is keyed by launch in app.tsx).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket]);

  const join = () => {
    if (!preview) return;
    void run(async () => {
      if (!api.acceptChatInvitationByTicket) throw unsupported("リンクからの参加");
      await api.acceptChatInvitationByTicket(preview.chatMid, ticket);
      setJoined(true);
      onJoined?.(preview.chatMid);
    }, "参加できませんでした", `「${preview.name}」に参加しました`);
  };

  return (
    <PopupShell
      title="グループに参加"
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={onClose}>
            {joined ? "閉じる" : "キャンセル"}
          </button>
          {preview && !joined && (
            <button
              type="button"
              class="btn btn-primary button-confirm"
              disabled={busy || !api.acceptChatInvitationByTicket}
              onClick={join}
            >
              {busy ? "参加中..." : "参加する"}
            </button>
          )}
        </>
      )}
    >
      <ActionMessages error={error} notice={notice} />
      {!api.findChatByTicket && (
        <p class="muted">招待リンクからの参加はこのバックエンドで未対応です。</p>
      )}
      {api.findChatByTicket && !preview && !error && (
        <p><Spinner /> 招待リンクを確認中…</p>
      )}
      {preview && !joined && (
        <p>
          「{preview.name}」
          {preview.memberCount != null && `（${preview.memberCount}人）`}
          に参加しますか？
        </p>
      )}
    </PopupShell>
  );
}
