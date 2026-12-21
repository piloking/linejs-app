// Open-chat (Square) admin / invite / leave UI (v0.9.7).
//
// Scope notes (PROFILE-SQUARE-ADMIN.md): approval, ban, co-admin
// and the own Square profile are Square-wide, not per-chat. The
// 最近退会したメンバー page is a LIFF launched from a server-config
// scheme, so its button only appears when getLeftMembersScheme
// returns a scheme. All backend methods are optional; absent ones
// render as 未対応 instead of failing.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { LineBackend, ProfileDto, UserDto } from "../backend/types";
import { Avatar, PopupShell, Spinner } from "./components";
import { VirtualRows } from "./virtual-rows";
import { isLineProvidedLiffId, OPEN_LIFF_EVENT, type LiffLaunch } from "./links";
import {
  ActionMessages,
  AdminSection,
  ConfirmDialog,
  FriendPicker,
  InviteLinkBox,
  MemberActionRow,
  asMemberPage,
  asTicketText,
  asUserList,
  extractTicket,
  roleName,
  unsupported,
  useAdminAction,
  v097,
  type AdminUser,
  type MemberPage,
  type SquareJoinPreview,
  type SquareMemberStateName,
} from "./admin-common";

/* ---- own Square profile ---- */

export function SquareProfileEditDialog({ backend, squareMid, squareName, selfMember, onClose, onUpdated }: {
  backend: LineBackend;
  squareMid: string;
  squareName?: string;
  /** Own member entry in this Square, when known (name/icon seed). */
  selfMember?: AdminUser;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const api = v097(backend);
  const [name, setName] = useState(selfMember?.displayName ?? "");
  const [image, setImage] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, error, notice, run } = useAdminAction();

  useEffect(() => {
    if (!image) { setPreview(""); return; }
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  const trimmed = name.trim();
  const nameChanged = trimmed !== (selfMember?.displayName ?? "");
  const dirty = nameChanged || image !== null;

  const save = () => {
    void run(async () => {
      if (!api.updateSquareProfile) throw unsupported("プロフィール変更");
      await api.updateSquareProfile(squareMid, {
        ...(nameChanged ? { displayName: trimmed } : {}),
        ...(image ? { image } : {}),
      });
      onUpdated?.();
      onClose();
    }, "プロフィールを変更できませんでした");
  };

  return (
    <PopupShell
      title="このオープンチャットでのプロフィール"
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            class="btn btn-primary button-confirm"
            disabled={busy || !dirty || !trimmed || !api.updateSquareProfile}
            onClick={save}
          >
            {busy ? "保存中..." : "保存"}
          </button>
        </>
      )}
    >
      <ActionMessages error={error} notice={notice} />
      <p class="muted">
        {squareName ? `「${squareName}」` : "このオープンチャット"}全体での表示です。
        同じオープンチャットの他のチャットにも反映されます。
      </p>
      {!api.updateSquareProfile && (
        <p class="muted">プロフィール変更はこのバックエンドで未対応です。</p>
      )}
      <div class="admin-profile-icon">
        <Avatar
          name={trimmed || selfMember?.displayName || "?"}
          pictureUrl={preview || selfMember?.pictureUrl}
          size={72}
          mid={selfMember?.mid}
        />
        <button
          type="button"
          class="btn btn-outline btn-small"
          disabled={busy || !api.updateSquareProfile}
          onClick={() => fileRef.current?.click()}
        >
          アイコンを変更
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          aria-label="アイコン画像を選択"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = (e.currentTarget as HTMLInputElement).files?.[0];
            if (file) setImage(file);
          }}
        />
      </div>
      <label class="field">
        <span>表示名（20文字まで）</span>
        <input
          value={name}
          maxLength={20}
          aria-label="表示名"
          disabled={busy || !api.updateSquareProfile}
          onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
    </PopupShell>
  );
}

/* ---- admin ---- */

type ConfirmState =
  | { kind: "reject"; user: AdminUser }
  | { kind: "unban"; user: AdminUser }
  | { kind: "removeCoAdmin"; user: AdminUser }
  | { kind: "kick"; user: AdminUser };

interface ListState {
  page: MemberPage | null;
  error: string;
}

const emptyList: ListState = { page: null, error: "" };

function openLeftMembers(scheme: string): void {
  const match = scheme.match(
    /(?:line:\/\/app\/|liff\.line\.me\/)([A-Za-z0-9_-]+)(\?[^#]*)?/,
  );
  const raw: LiffLaunch | null = match
    ? {
        liffId: match[1],
        query: match[2] ? match[2].slice(1) : "to=leftSquareMember",
      }
    : /^[A-Za-z0-9][A-Za-z0-9_-]{2,}$/.test(scheme)
      ? { liffId: scheme, query: "to=leftSquareMember" }
      : null;
  // Config-delivered scheme; known LINE channels open confirm-free.
  const launch: LiffLaunch | null = raw && isLineProvidedLiffId(raw.liffId)
    ? { ...raw, trusted: true }
    : raw;
  if (launch) {
    window.dispatchEvent(new CustomEvent(OPEN_LIFF_EVENT, { detail: launch }));
  } else {
    window.open(scheme, "_blank", "noopener");
  }
}

export function SquareAdminDialog({ backend, squareMid, squareName, members, onClose }: {
  backend: LineBackend;
  squareMid: string;
  squareName?: string;
  /** Current chat members; fallback for the member section. */
  members?: UserDto[];
  onClose: () => void;
}) {
  const api = v097(backend);
  const { busy, error, notice, setNotice, run } = useAdminAction();
  const [requested, setRequested] = useState<ListState>(emptyList);
  const [banned, setBanned] = useState<ListState>(emptyList);
  const [joined, setJoined] = useState<ListState>(emptyList);
  const [coAdmins, setCoAdmins] = useState<ListState>(emptyList);
  const [leftScheme, setLeftScheme] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [banOnKick, setBanOnKick] = useState(true);

  const loadByState = useCallback(async (
    state: SquareMemberStateName,
    token?: string,
  ): Promise<MemberPage> => {
    if (!api.listSquareMembersByState) throw unsupported("メンバー一覧");
    return asMemberPage(
      await api.listSquareMembersByState(squareMid, state, token),
    );
    // api is a fresh cast per render; backend identity is the dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, squareMid]);

  const loadSection = useCallback(async (
    state: SquareMemberStateName,
    set: (s: ListState) => void,
  ) => {
    try {
      set({ page: await loadByState(state), error: "" });
    } catch (e) {
      set({ page: { members: [] }, error: e instanceof Error ? e.message : String(e) });
    }
  }, [loadByState]);

  const loadCoAdmins = useCallback(async () => {
    if (!api.listSquareCoAdmins) {
      setCoAdmins({ page: null, error: "" }); // derived from joined below
      return;
    }
    try {
      setCoAdmins({
        page: { members: asUserList(await api.listSquareCoAdmins(squareMid)) },
        error: "",
      });
    } catch (e) {
      setCoAdmins({ page: { members: [] }, error: e instanceof Error ? e.message : String(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, squareMid]);

  useEffect(() => {
    void loadSection("JOIN_REQUESTED", setRequested);
    void loadSection("BANNED", setBanned);
    void loadSection("JOINED", setJoined).then(() => {
      // No chat-member fallback applied here; render falls back.
    });
    void loadCoAdmins();
    if (api.getLeftMembersScheme) {
      Promise.resolve(api.getLeftMembersScheme(squareMid))
        .then((scheme) => setLeftScheme(scheme ? String(scheme) : null))
        .catch(() => setLeftScheme(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSection, loadCoAdmins]);

  const loadMore = (
    state: SquareMemberStateName,
    current: ListState,
    set: (s: ListState) => void,
  ) => {
    const token = current.page?.continuationToken;
    if (!token) return;
    void run(async () => {
      const next = await loadByState(state, token);
      set({
        page: {
          members: [...(current.page?.members ?? []), ...next.members],
          continuationToken: next.continuationToken,
          totalCount: next.totalCount,
        },
        error: "",
      });
    }, "続きを読み込めませんでした");
  };

  const dropFrom = (
    current: ListState,
    set: (s: ListState) => void,
    mid: string,
  ) => {
    if (!current.page) return;
    set({
      ...current,
      page: {
        ...current.page,
        members: current.page.members.filter((m) => m.mid !== mid),
      },
    });
  };

  const approve = (user: AdminUser) => {
    void run(async () => {
      if (!api.approveSquareMembers) throw unsupported("承認");
      await api.approveSquareMembers(squareMid, [user.mid]);
      dropFrom(requested, setRequested, user.mid);
      void loadSection("JOINED", setJoined);
    }, "承認できませんでした", `${user.displayName}を承認しました`);
  };

  const doConfirm = () => {
    if (!confirm) return;
    const { kind, user } = confirm;
    void run(async () => {
      if (kind === "reject") {
        if (!api.rejectSquareMembers) throw unsupported("拒否");
        await api.rejectSquareMembers(squareMid, [user.mid]);
        dropFrom(requested, setRequested, user.mid);
      } else if (kind === "unban") {
        if (!api.setSquareMemberState) throw unsupported("再参加禁止の解除");
        // Unban returns the member to KICK_OUT (may rejoin).
        await api.setSquareMemberState(user.mid, "KICK_OUT");
        dropFrom(banned, setBanned, user.mid);
      } else if (kind === "removeCoAdmin") {
        if (!api.setSquareMemberRole) throw unsupported("共同管理者の解除");
        await api.setSquareMemberRole(user.mid, "MEMBER");
        dropFrom(coAdmins, setCoAdmins, user.mid);
        void loadSection("JOINED", setJoined);
      } else {
        if (!api.setSquareMemberState) throw unsupported("強制退会");
        await api.setSquareMemberState(user.mid, banOnKick ? "BANNED" : "KICK_OUT");
        dropFrom(joined, setJoined, user.mid);
        if (banOnKick) void loadSection("BANNED", setBanned);
      }
      setConfirm(null);
    }, "実行できませんでした",
    kind === "reject" ? `${user.displayName}の申請を拒否しました`
    : kind === "unban" ? `${user.displayName}の再参加禁止を解除しました`
    : kind === "removeCoAdmin" ? `${user.displayName}の共同管理者を解除しました`
    : `${user.displayName}を強制退会させました`);
  };

  const grantCoAdmin = (user: AdminUser) => {
    void run(async () => {
      if (!api.setSquareMemberRole) throw unsupported("共同管理者の指定");
      await api.setSquareMemberRole(user.mid, "CO_ADMIN");
      void loadCoAdmins();
      void loadSection("JOINED", setJoined);
    }, "共同管理者に指定できませんでした", `${user.displayName}を共同管理者に指定しました`);
  };

  const joinedMembers: AdminUser[] =
    joined.page && joined.page.members.length
      ? joined.page.members
      : (members ?? []);
  const coAdminList: AdminUser[] = coAdmins.page
    ? coAdmins.page.members
    : joinedMembers.filter((m) => roleName(m.role) === "CO_ADMIN");
  const coAdminMids = new Set(coAdminList.map((m) => m.mid));

  const sectionBody = (
    state: ListState,
    emptyText: string,
    render: (user: AdminUser) => preact.ComponentChildren,
    more?: () => void,
  ) => {
    if (!api.listSquareMembersByState && state.page === null) {
      return <p class="muted">この一覧はこのバックエンドで未対応です。</p>;
    }
    if (state.page === null) return <Spinner />;
    if (state.error) return <p class="muted">{state.error}</p>;
    if (!state.page.members.length) return <p class="muted">{emptyText}</p>;
    return (
      <>
        <VirtualRows
          items={state.page.members}
          keyOf={(user) => user.mid}
          className="admin-scroll-list"
          listClassName="member-list"
          ariaLabel="メンバー一覧"
          renderItem={(user) => (
            <MemberActionRow user={user}>
              {render(user)}
            </MemberActionRow>
          )}
        />
        {state.page.continuationToken && more && (
          <button type="button" class="btn btn-outline btn-small" disabled={busy} onClick={more}>
            もっと見る
          </button>
        )}
      </>
    );
  };

  return (
    <PopupShell
      title={squareName ? `オープンチャット管理（${squareName}）` : "オープンチャット管理"}
      onClose={onClose}
      wide
      footer={(
        <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>
          閉じる
        </button>
      )}
    >
      <ActionMessages error={error} notice={notice} />

      <AdminSection title="承認待ち">
        {sectionBody(requested, "承認待ちの申請はありません。", (user) => (
          <>
            <button type="button" class="btn btn-primary btn-small" disabled={busy}
              onClick={() => approve(user)}>
              承認
            </button>
            <button type="button" class="btn btn-danger-outline btn-small" disabled={busy}
              onClick={() => setConfirm({ kind: "reject", user })}>
              拒否
            </button>
          </>
        ), () => loadMore("JOIN_REQUESTED", requested, setRequested))}
      </AdminSection>

      <AdminSection title="再参加禁止リスト">
        {sectionBody(banned, "再参加禁止のメンバーはいません。", (user) => (
          <button type="button" class="btn btn-outline btn-small" disabled={busy}
            onClick={() => setConfirm({ kind: "unban", user })}>
            解除
          </button>
        ), () => loadMore("BANNED", banned, setBanned))}
      </AdminSection>

      <AdminSection title="共同管理者">
        {coAdmins.error
          ? <p class="muted">{coAdmins.error}</p>
          : coAdminList.length === 0
            ? <p class="muted">共同管理者はいません。</p>
            : (
              <VirtualRows
                items={coAdminList}
                keyOf={(user) => user.mid}
                className="admin-scroll-list"
                listClassName="member-list"
                ariaLabel="共同管理者一覧"
                renderItem={(user) => (
                  <MemberActionRow user={user}>
                    <button type="button" class="btn btn-danger-outline btn-small" disabled={busy}
                      onClick={() => setConfirm({ kind: "removeCoAdmin", user })}>
                      解除
                    </button>
                  </MemberActionRow>
                )}
              />
            )}
        <p class="muted">指定は下のメンバー一覧から行えます。</p>
      </AdminSection>

      {leftScheme && (
        <AdminSection title="最近退会したメンバー">
          <button
            type="button"
            class="btn btn-outline btn-small"
            onClick={() => { openLeftMembers(leftScheme); setNotice("最近退会したメンバーを開きます"); }}
          >
            最近退会したメンバーを開く
          </button>
        </AdminSection>
      )}

      <AdminSection title="メンバー">
        {joined.page === null && !members?.length
          ? <Spinner />
          : joinedMembers.length === 0
            ? <p class="muted">メンバーを取得できませんでした。</p>
            : (
              <>
                <VirtualRows
                  items={joinedMembers}
                  keyOf={(user) => user.mid}
                  className="admin-scroll-list"
                  listClassName="member-list"
                  ariaLabel="メンバー一覧"
                  renderItem={(user) => (
                    <MemberActionRow user={user}>
                      {!user.isSelf && roleName(user.role) !== "ADMIN"
                        && !coAdminMids.has(user.mid) && (
                        <button type="button" class="btn btn-outline btn-small" disabled={busy}
                          onClick={() => grantCoAdmin(user)}>
                          共同管理者に指定
                        </button>
                      )}
                      {!user.isSelf && roleName(user.role) !== "ADMIN" && (
                        <button type="button" class="btn btn-danger-outline btn-small" disabled={busy}
                          onClick={() => { setBanOnKick(true); setConfirm({ kind: "kick", user }); }}>
                          強制退会
                        </button>
                      )}
                    </MemberActionRow>
                  )}
                />
                {joined.page?.continuationToken && (
                  <button type="button" class="btn btn-outline btn-small" disabled={busy}
                    onClick={() => loadMore("JOINED", joined, setJoined)}>
                    もっと見る
                  </button>
                )}
              </>
            )}
      </AdminSection>

      {confirm && (
        <ConfirmDialog
          title={
            confirm.kind === "reject" ? "申請を拒否"
            : confirm.kind === "unban" ? "再参加禁止を解除"
            : confirm.kind === "removeCoAdmin" ? "共同管理者を解除"
            : "強制退会"
          }
          body={
            confirm.kind === "reject"
              ? `${confirm.user.displayName}の参加申請を拒否しますか？`
              : confirm.kind === "unban"
                ? `${confirm.user.displayName}の再参加禁止を解除しますか？解除後は再び参加できます。`
                : confirm.kind === "removeCoAdmin"
                  ? `${confirm.user.displayName}の共同管理者を解除しますか？`
                  : `${confirm.user.displayName}を強制退会させますか？`
          }
          confirmLabel={
            confirm.kind === "reject" ? "拒否する"
            : confirm.kind === "kick" ? "強制退会させる"
            : "解除する"
          }
          busy={busy}
          onConfirm={doConfirm}
          onClose={() => setConfirm(null)}
        >
          {confirm.kind === "kick" && (
            <label class="check-row">
              <input
                type="checkbox"
                checked={banOnKick}
                onChange={(e) =>
                  setBanOnKick((e.currentTarget as HTMLInputElement).checked)}
              />
              再参加も禁止する
            </label>
          )}
        </ConfirmDialog>
      )}
    </PopupShell>
  );
}

/* ---- invite / leave ---- */

export function SquareInviteDialog({ backend, squareMid, squareChatMid, squareName, friends, onClose, onLeft }: {
  backend: LineBackend;
  squareMid: string;
  squareChatMid: string;
  squareName?: string;
  friends: UserDto[];
  onClose: () => void;
  /** Called after leaving (chat or whole Square). */
  onLeft?: () => void;
}) {
  const api = v097(backend);
  const { busy, error, notice, setNotice, run } = useAdminAction();
  const [link, setLink] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmLeave, setConfirmLeave] = useState<"chat" | "square" | null>(null);

  useEffect(() => {
    if (!api.getSquareInvitationUrl) { setLink(""); return; }
    let cancelled = false;
    api.getSquareInvitationUrl(squareChatMid)
      .then((value) => { if (!cancelled) setLink(asTicketText(value)); })
      .catch(() => { if (!cancelled) setLink(""); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, squareChatMid]);

  const invite = () => {
    void run(async () => {
      if (!api.inviteToSquare) throw unsupported("招待");
      await api.inviteToSquare(squareMid, squareChatMid, [...selected]);
      setSelected(new Set());
    }, "招待できませんでした", "招待しました");
  };

  const leave = () => {
    const target = confirmLeave;
    void run(async () => {
      if (target === "chat") {
        if (!api.leaveSquareChat) throw unsupported("チャットの退会");
        await api.leaveSquareChat(squareChatMid);
      } else {
        if (!api.leaveSquare) throw unsupported("オープンチャットの退会");
        await api.leaveSquare(squareMid);
      }
      setConfirmLeave(null);
      onClose();
      onLeft?.();
    }, "退会できませんでした");
  };

  return (
    <PopupShell
      title="招待・退会"
      onClose={onClose}
      wide
      footer={(
        <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>
          閉じる
        </button>
      )}
    >
      <ActionMessages error={error} notice={notice} />
      <AdminSection title="招待リンク">
        {link === null
          ? <Spinner />
          : api.getSquareInvitationUrl
            ? <InviteLinkBox label="招待リンク" value={link} onNotice={setNotice} />
            : <p class="muted">招待リンクはこのバックエンドで未対応です。</p>}
      </AdminSection>
      <AdminSection title="友だちを招待">
        {api.inviteToSquare
          ? (
            <>
              <FriendPicker friends={friends} selected={selected} onChange={setSelected} />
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
      <AdminSection title="退会">
        <div class="admin-button-row">
          <button
            type="button"
            class="btn btn-danger-outline btn-small"
            disabled={busy || !api.leaveSquareChat}
            onClick={() => setConfirmLeave("chat")}
          >
            このチャットを退会
          </button>
          <button
            type="button"
            class="btn btn-danger-outline btn-small"
            disabled={busy || !api.leaveSquare}
            onClick={() => setConfirmLeave("square")}
          >
            オープンチャット全体を退会
          </button>
        </div>
        {(!api.leaveSquareChat && !api.leaveSquare) && (
          <p class="muted">退会はこのバックエンドで未対応です。</p>
        )}
      </AdminSection>

      {confirmLeave && (
        <ConfirmDialog
          title={confirmLeave === "chat" ? "チャットを退会" : "オープンチャットを退会"}
          body={confirmLeave === "chat"
            ? "このチャットを退会しますか？"
            : `${squareName ? `「${squareName}」` : "このオープンチャット"}全体を退会しますか？すべてのチャットから退出します。`}
          confirmLabel="退会する"
          busy={busy}
          onConfirm={leave}
          onClose={() => setConfirmLeave(null)}
        />
      )}
    </PopupShell>
  );
}

/* ---- join by ticket ---- */

const joinMethodLabel = (preview: SquareJoinPreview): string =>
  preview.joinMethod.type === "APPROVAL"
    ? "管理者の承認が必要です"
    : preview.joinMethod.type === "CODE"
      ? "参加コードが必要です"
      : "そのまま参加できます";

/**
 * Join a Square from an invitation link (v0.9.8): enter the link,
 * press 確認 to preview the Square and its join method, then join
 * with a display name (always required, 20 chars). APPROVAL adds an
 * answer to the admins' question and ends as 申請しました when the
 * membership state comes back JOIN_REQUESTED; CODE requires the
 * join code. A backend without previewSquareByTicket shows 未対応
 * instead of falling back to the old direct-join form.
 */
export function JoinSquareByTicketDialog({ backend, profile, initialTicket, onClose, onJoined }: {
  backend: LineBackend;
  profile: ProfileDto;
  /** Ticket from a ti/g2 link (paste/QR/message): prefilled and
   * previewed on open; joining still requires pressing 参加する. */
  initialTicket?: string;
  onClose: () => void;
  onJoined?: () => void;
}) {
  const api = v097(backend);
  const { busy, error, notice, setNotice, run } = useAdminAction();
  const [link, setLink] = useState(initialTicket ? `https://line.me/ti/g2/${initialTicket}` : "");
  const [name, setName] = useState(profile.displayName.slice(0, 20));
  const [preview, setPreview] = useState<SquareJoinPreview | null>(null);
  const [previewTicket, setPreviewTicket] = useState("");
  const [approvalMessage, setApprovalMessage] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [done, setDone] = useState<"joined" | "requested" | null>(null);

  const supported = Boolean(api.previewSquareByTicket && api.joinSquareByTicket);
  const method = preview?.joinMethod.type;
  const trimmedName = name.trim();
  const canJoin = Boolean(
    preview && trimmedName &&
    (method !== "CODE" || joinCode.trim()),
  );

  const changeLink = (value: string) => {
    setLink(value);
    // A preview belongs to the ticket it was fetched for; editing
    // the link invalidates it (and the method-specific inputs).
    if (preview) {
      setPreview(null);
      setPreviewTicket("");
      setApprovalMessage("");
      setJoinCode("");
    }
  };

  const confirm = () => {
    void run(async () => {
      if (!api.previewSquareByTicket) throw unsupported("リンクからの参加");
      const ticket = extractTicket(link);
      if (!ticket) throw new Error("招待リンクを入力してください");
      const result = await api.previewSquareByTicket(ticket);
      setPreview(result);
      setPreviewTicket(ticket);
      setApprovalMessage("");
      setJoinCode("");
    }, "確認できませんでした");
  };

  useEffect(() => {
    if (initialTicket) confirm();
    // Preview once per ticket (dialog is keyed by launch in app.tsx).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTicket]);

  const join = () => {
    void run(async () => {
      if (!api.joinSquareByTicket || !preview) {
        throw unsupported("リンクからの参加");
      }
      const result = await api.joinSquareByTicket(
        previewTicket,
        trimmedName,
        method === "APPROVAL"
          ? { approvalMessage: approvalMessage.trim() }
          : method === "CODE"
            ? { joinCode: joinCode.trim() }
            : undefined,
      );
      const requested = result?.membershipState === "JOIN_REQUESTED" ||
        (method === "APPROVAL" && !result?.membershipState);
      setDone(requested ? "requested" : "joined");
      setNotice(requested ? "申請しました" : "参加しました");
      if (!requested) onJoined?.();
    }, method === "APPROVAL" ? "申請できませんでした" : "参加できませんでした");
  };

  return (
    <PopupShell
      title="リンクから参加"
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={onClose}>
            {done ? "閉じる" : "キャンセル"}
          </button>
          {supported && !done && !preview && (
            <button
              type="button"
              class="btn btn-primary button-confirm"
              disabled={busy || !link.trim()}
              onClick={confirm}
            >
              {busy ? "確認中..." : "確認"}
            </button>
          )}
          {supported && !done && preview && (
            <button
              type="button"
              class="btn btn-primary button-confirm"
              disabled={busy || !canJoin}
              onClick={join}
            >
              {busy
                ? method === "APPROVAL" ? "申請中..." : "参加中..."
                : method === "APPROVAL" ? "申請する" : "参加する"}
            </button>
          )}
        </>
      )}
    >
      <ActionMessages error={error} notice={notice} />
      {!supported && (
        <p class="muted">リンクからの参加はこのバックエンドで未対応です。</p>
      )}
      <label class="field">
        <span>招待リンク</span>
        <input
          value={link}
          aria-label="招待リンク"
          placeholder="https://line.me/ti/g2/..."
          disabled={busy || Boolean(done) || !supported}
          onInput={(e) => changeLink((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      {preview && (
        <div class="admin-join-preview">
          <p>
            <strong>{preview.squareName || preview.squareMid}</strong>
          </p>
          <p class="muted">参加方式: {joinMethodLabel(preview)}</p>
          {preview.adultOnly && (
            <p class="muted">18歳以上のみ参加できます。</p>
          )}
          {preview.myMembershipState && (
            <p class="muted">現在の状態: {preview.myMembershipState}</p>
          )}
        </div>
      )}
      <label class="field">
        <span>表示名（20文字まで）</span>
        <input
          value={name}
          maxLength={20}
          aria-label="表示名"
          disabled={busy || Boolean(done) || !supported}
          onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      {method === "APPROVAL" && (
        <>
          {preview?.joinMethod.approvalMessage && (
            <p>{preview.joinMethod.approvalMessage}</p>
          )}
          <label class="field">
            <span>申請メッセージ</span>
            <textarea
              rows={3}
              value={approvalMessage}
              aria-label="申請メッセージ"
              disabled={busy || Boolean(done)}
              onInput={(e) =>
                setApprovalMessage((e.currentTarget as HTMLTextAreaElement).value)}
            />
          </label>
        </>
      )}
      {method === "CODE" && (
        <label class="field">
          <span>参加コード</span>
          <input
            value={joinCode}
            aria-label="参加コード"
            disabled={busy || Boolean(done)}
            onInput={(e) => setJoinCode((e.currentTarget as HTMLInputElement).value)}
          />
        </label>
      )}
    </PopupShell>
  );
}
