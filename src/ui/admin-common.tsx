// v0.9.7 admin/profile UI shared pieces.
//
// The backend contract for these features is implemented separately
// (all methods optional); the UI calls them only after an existence
// check and shows 「未対応」 when a method is absent. The contract is
// re-declared here instead of imported from src/backend/types.ts so
// the UI compiles whether or not the backend types have landed yet.
// Return shapes are normalized defensively (array vs page object,
// string vs {ticket}/{url}) because the contract only fixes the
// call shape.
import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type {
  ChatDto,
  LineBackend,
  MessageDto,
  ProfileDto,
  UserDto,
} from "../backend/types";
import { Avatar, PopupShell, SearchBox, copyText } from "./components";
import { VirtualRows } from "./virtual-rows";
import { errText } from "./format";

/** Square member as the admin UI needs it (role/state may be numeric). */
export interface AdminUser extends Omit<UserDto, "role" | "membershipState"> {
  role?: string | number;
  membershipState?: string | number;
  joinMessage?: string;
}

/** Talk chat with the v0.9.7 invitation fields. */
export interface AdminChat extends ChatDto {
  inviteeMids?: string[];
  invitationTicket?: string;
}

export type SquareMemberStateName =
  | "JOIN_REQUESTED" | "JOINED" | "REJECTED" | "LEFT"
  | "KICK_OUT" | "BANNED" | "DELETED";

/** How a Square admits new members via an invitation ticket. */
export type SquareJoinMethodType = "NONE" | "APPROVAL" | "CODE";

/**
 * Preview of a Square behind an invitation ticket (v0.9.8 join
 * flow). For APPROVAL, joinMethod.approvalMessage is the question
 * set by the admins that the applicant answers; for CODE the
 * applicant must supply the join code. Re-declared here (see the
 * file header) so the UI compiles before the backend types land.
 */
export interface SquareJoinPreview {
  squareMid: string;
  squareName?: string;
  squareChatMid?: string;
  joinMethod: {
    type: SquareJoinMethodType;
    approvalMessage?: string;
  };
  adultOnly?: boolean;
  myMembershipState?: string;
  /** Cover fields from the thrift Square (native cover screen). */
  description?: string;
  pictureUrl?: string;
  memberCount?: number;
  noteCount?: number;
  squareChatName?: string;
}

/** Result of joinSquareByTicket; JOIN_REQUESTED means 申請済み. */
export interface SquareJoinResult {
  squareMid: string;
  squareChatMid?: string;
  membershipState?: string;
}

export interface V097Backend {
  updateProfile?(update: {
    displayName?: string;
    statusMessage?: string;
  }): Promise<ProfileDto | void>;
  uploadProfileImage?(image: Blob): Promise<ProfileDto | void>;
  updateSquareProfile?(
    squareMid: string,
    update: { displayName?: string; image?: Blob },
  ): Promise<unknown>;
  listSquareMembersByState?(
    squareMid: string,
    state: SquareMemberStateName,
    continuationToken?: string,
  ): Promise<unknown>;
  setSquareMemberState?(
    squareMemberMid: string,
    state: "BANNED" | "KICK_OUT",
  ): Promise<unknown>;
  approveSquareMembers?(squareMid: string, mids: string[]): Promise<unknown>;
  rejectSquareMembers?(squareMid: string, mids: string[]): Promise<unknown>;
  leaveSquare?(squareMid: string): Promise<unknown>;
  leaveSquareChat?(squareChatMid: string): Promise<unknown>;
  setSquareMemberRole?(
    squareMemberMid: string,
    role: "CO_ADMIN" | "MEMBER",
  ): Promise<unknown>;
  listSquareCoAdmins?(squareMid: string): Promise<unknown>;
  inviteIntoChat?(chatMid: string, mids: string[]): Promise<unknown>;
  cancelChatInvitation?(chatMid: string, mids: string[]): Promise<unknown>;
  acceptChatInvitation?(chatMid: string): Promise<unknown>;
  rejectChatInvitation?(chatMid: string): Promise<unknown>;
  deleteSelfFromChat?(chatMid: string): Promise<unknown>;
  deleteOtherFromChat?(chatMid: string, mids: string[]): Promise<unknown>;
  getChatInvitationTicket?(chatMid: string): Promise<unknown>;
  reissueChatTicket?(chatMid: string): Promise<unknown>;
  findChatByTicket?(ticket: string): Promise<unknown>;
  acceptChatInvitationByTicket?(
    chatMid: string,
    ticket: string,
  ): Promise<unknown>;
  getSquareInvitationUrl?(squareChatMid: string): Promise<unknown>;
  inviteToSquare?(
    squareMid: string,
    squareChatMid: string,
    mids: string[],
  ): Promise<unknown>;
  previewSquareByTicket?(ticket: string): Promise<SquareJoinPreview>;
  joinSquareByTicket?(
    ticket: string,
    displayName: string,
    options?: { approvalMessage?: string; joinCode?: string },
  ): Promise<SquareJoinResult>;
  /**
   * Scheme (LIFF) for the 最近退会したメンバー page, or empty/null
   * when the server config does not provide one. The squareMid is
   * passed along; implementations that only return the base scheme
   * may ignore it.
   */
  getLeftMembersScheme?(
    squareMid?: string,
  ): Promise<string | null | undefined> | string | null | undefined;
  sendCombinationSticker?(
    chatMid: string,
    combinationStickerId: string,
    options?: { replyToId?: string; imageUrl?: string },
  ): Promise<MessageDto>;
}

export const v097 = (backend: LineBackend): V097Backend =>
  backend as unknown as V097Backend;

export const unsupported = (what: string): Error =>
  new Error(`${what}はこのバックエンドで未対応です`);

/* ---- result normalization ---- */

export interface MemberPage {
  members: AdminUser[];
  continuationToken?: string;
  totalCount?: number;
}

function asUser(value: unknown): AdminUser | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const mid = typeof v.mid === "string" ? v.mid
    : typeof v.squareMemberMid === "string" ? v.squareMemberMid
    : "";
  if (!mid) return null;
  return {
    ...(v as unknown as AdminUser),
    mid,
    displayName: typeof v.displayName === "string" && v.displayName
      ? v.displayName
      : mid,
    isFriend: Boolean(v.isFriend),
  };
}

export function asMemberPage(value: unknown): MemberPage {
  if (Array.isArray(value)) {
    return { members: value.map(asUser).filter((u) => u !== null) };
  }
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    const list = Array.isArray(v.members) ? v.members
      : Array.isArray(v.users) ? v.users
      : Array.isArray(v.list) ? v.list
      : [];
    return {
      members: list.map(asUser).filter((u) => u !== null),
      continuationToken:
        typeof v.continuationToken === "string" && v.continuationToken
          ? v.continuationToken
          : undefined,
      totalCount: typeof v.totalCount === "number" ? v.totalCount : undefined,
    };
  }
  return { members: [] };
}

export const asUserList = (value: unknown): AdminUser[] =>
  asMemberPage(value).members;

/** Ticket / invitation URL text from a string or a small object. */
export function asTicketText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    for (const key of [
      "url", "invitationUrl", "invitationURL", "ticket",
      "ticketId", "invitationTicket", "id",
    ]) {
      if (typeof v[key] === "string" && v[key]) return v[key] as string;
    }
  }
  return "";
}

/**
 * Extract the invitation ticket from a pasted link or raw ticket:
 * https://line.me/ti/g2/<ticket>, .../ti/g/<ticket>,
 * line://square/join?ticket=<ticket>, or the bare ticket itself.
 */
export function extractTicket(input: string): string {
  const text = input.trim();
  if (!text) return "";
  const query = text.match(/[?&]ticket=([^&\s]+)/);
  if (query) return decodeURIComponent(query[1]);
  const path = text.match(/\/ti\/g2?\/([^/?#\s]+)/);
  if (path) return decodeURIComponent(path[1]);
  return text;
}

/** Role name from the DTO value (string name or thrift number). */
export function roleName(role: string | number | undefined): string {
  if (role === 1 || role === "ADMIN") return "ADMIN";
  if (role === 2 || role === "CO_ADMIN") return "CO_ADMIN";
  if (role === 10 || role === "MEMBER") return "MEMBER";
  return typeof role === "string" ? role : "";
}

export const roleLabel = (role: string | number | undefined): string =>
  roleName(role) === "ADMIN" ? "管理者"
  : roleName(role) === "CO_ADMIN" ? "共同管理者"
  : "";

/* ---- shared UI ---- */

/** Confirmation dialog for destructive actions. */
export function ConfirmDialog({ title, body, confirmLabel, busy, onConfirm, onClose, children }: {
  title: string;
  body: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ComponentChildren;
}) {
  return (
    <PopupShell
      title={title}
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            class="btn btn-danger-outline button-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "実行中..." : confirmLabel}
          </button>
        </>
      )}
    >
      <p>{body}</p>
      {children}
    </PopupShell>
  );
}

/** Section block inside an admin dialog. */
export function AdminSection({ title, children }: {
  title: string;
  children: ComponentChildren;
}) {
  return (
    <section class="admin-section">
      <h3 class="admin-section-title">{title}</h3>
      {children}
    </section>
  );
}

/** One member row with trailing action buttons. */
export function MemberActionRow({ user, sub, children }: {
  user: AdminUser;
  sub?: string;
  children?: ComponentChildren;
}) {
  const label = roleLabel(user.role);
  return (
    <li class="admin-member-row" data-mid={user.mid}>
      <Avatar name={user.displayName} pictureUrl={user.pictureUrl} size={40} mid={user.mid} />
      <span class="member-row-main">
        <strong>
          {user.displayName}
          {user.isSelf && <span class="profile-self-badge">自分</span>}
          {label && <span class="profile-self-badge">{label}</span>}
        </strong>
        {(sub || user.joinMessage || user.statusMessage) && (
          <span class="muted">{sub || user.joinMessage || user.statusMessage}</span>
        )}
      </span>
      <span class="admin-member-actions">{children}</span>
    </li>
  );
}

/** Friend checkbox picker (invite targets). */
export function FriendPicker({ friends, excludeMids, selected, onChange }: {
  friends: UserDto[];
  excludeMids?: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = friends.filter((f) =>
    !excludeMids?.has(f.mid) &&
    (!q || f.displayName.toLowerCase().includes(q)));
  const toggle = (mid: string) => {
    const next = new Set(selected);
    if (next.has(mid)) next.delete(mid);
    else next.add(mid);
    onChange(next);
  };
  return (
    <div class="admin-friend-picker">
      <SearchBox value={query} onInput={setQuery} placeholder="友だち検索" />
      {visible.length === 0 && <p class="muted">招待できる友だちがいません。</p>}
      <VirtualRows
        items={visible}
        keyOf={(f) => f.mid}
        estimateHeight={48}
        className="admin-scroll-list"
        listClassName="member-list"
        ariaLabel="友だち一覧"
        renderItem={(f) => (
          <li data-mid={f.mid}>
            <label class="check-row admin-check-row">
              <input
                type="checkbox"
                checked={selected.has(f.mid)}
                onChange={() => toggle(f.mid)}
              />
              <Avatar name={f.displayName} pictureUrl={f.pictureUrl} size={36} mid={f.mid} />
              <span>{f.displayName}</span>
            </label>
          </li>
        )}
      />
    </div>
  );
}

/** Invitation link display + copy button. */
export function InviteLinkBox({ label, value, onNotice }: {
  label: string;
  value: string;
  onNotice: (text: string) => void;
}) {
  if (!value) return <p class="muted">招待リンクを取得できませんでした。</p>;
  return (
    <div class="admin-invite-link">
      <label class="field">
        <span>{label}</span>
        <input readOnly value={value} aria-label={label}
          onFocus={(e) => (e.currentTarget as HTMLInputElement).select()} />
      </label>
      <button
        type="button"
        class="btn btn-outline btn-small"
        onClick={() => {
          void copyText(value).then((ok) =>
            onNotice(ok ? "招待リンクをコピーしました" : "コピーできませんでした"));
        }}
      >
        コピー
      </button>
    </div>
  );
}

/** Small async-action state helper: busy flag + error/notice text. */
export function useAdminAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const run = async (
    fn: () => Promise<void>,
    failLabel: string,
    doneLabel?: string,
  ): Promise<boolean> => {
    setBusy(true);
    setError("");
    try {
      await fn();
      if (doneLabel) setNotice(doneLabel);
      return true;
    } catch (e) {
      setError(`${failLabel}: ${errText(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, notice, setError, setNotice, run };
}

export function ActionMessages({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && <div class="error-box" role="alert">{error}</div>}
      {notice && <div class="notice-box" role="status">{notice}</div>}
    </>
  );
}
