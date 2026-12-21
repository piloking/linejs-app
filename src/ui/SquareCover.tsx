// Native OpenChat cover screen, generated from thrift Square data
// (findSquareByInvitationTicket via previewSquareByTicket).
// Layout/values follow the SquareMain LIFF cover DOM/CSS survey
// (line-apk-census/square-main-liff-ui/cover.dom.html / cover.css,
// html font-size 10px so 1rem = 10px there; converted to px here):
// cover image, centered title 21px/700, member/note counts 13px/700,
// description 13px collapsed to 64px with expand chevron, fraud
// caution, sticky bottom join button 51px radius 5px with the
// 172deg #08ccca -> #07b53b gradient. LiveTalk banner is only
// rendered when live-talk data exists (thrift preview has none, so
// it does not appear; no fabricated participants).
//
// Flow: URL paste / ti/g2 / square/join -> this cover -> join
// button -> join popup (display name, icon file, CODE code,
// APPROVAL answer). The icon OBS upload happens when the join
// button in the popup is pressed, after joinSquare succeeds
// (updateSquareProfile image = OBS g2/member upload). Already
// joined (myMembershipState JOINED) navigates straight to the
// Square chat.
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  LineBackend,
  ProfileDto,
  SquareJoinPreview,
} from "../backend/types";
import { Avatar, PopupShell, Spinner } from "./components";
import { errText } from "./format";
import { navigate, squareChatPath, squarePath } from "./router";

export function SquareCoverPage({ backend, profile, ticket, onJoined }: {
  backend: LineBackend;
  profile: ProfileDto;
  ticket: string;
  onJoined?: () => void;
}) {
  const [preview, setPreview] = useState<SquareJoinPreview | null>(null);
  const [error, setError] = useState("");
  const [popup, setPopup] = useState(false);

  useEffect(() => {
    let alive = true;
    setPreview(null);
    setError("");
    if (!backend.previewSquareByTicket) {
      setError("オープンチャットの確認はこのバックエンドで未対応です");
      return;
    }
    backend.previewSquareByTicket(ticket)
      .then((result) => {
        if (!alive) return;
        if (result.myMembershipState === "JOINED") {
          navigate(result.squareChatMid
            ? squareChatPath(result.squareMid, result.squareChatMid)
            : squarePath(result.squareMid));
          return;
        }
        setPreview(result);
      })
      .catch((e: unknown) => {
        // Thrift reason verbatim (e.g. age verification required).
        if (alive) setError(errText(e));
      });
    return () => { alive = false; };
  }, [backend, ticket]);

  if (error) {
    return (
      <div class="square-cover">
        <div class="square-cover-error" role="alert">
          <p>確認できませんでした: {error}</p>
          <button
            type="button"
            class="btn btn-outline"
            onClick={() => navigate("#/squares")}
          >
            オープンチャット一覧へ
          </button>
        </div>
      </div>
    );
  }
  if (!preview) {
    return (
      <div class="square-cover">
        <Spinner />
      </div>
    );
  }

  return (
    <SquareCoverBody
      preview={preview}
      footer={(
        <button
          type="button"
          class="square-cover-join-button"
          onClick={() => setPopup(true)}
        >
          新しいプロフィールで参加
        </button>
      )}
    >
      {popup && (
        <SquareJoinPopup
          backend={backend}
          profile={profile}
          ticket={ticket}
          preview={preview}
          onClose={() => setPopup(false)}
          onJoined={onJoined}
        />
      )}
    </SquareCoverBody>
  );
}

/**
 * Joined-Square cover variant (room name button in a SquareChat):
 * same cover body, no join button; member list / notes / talk
 * buttons instead.
 */
export function SquareCoverOverlay({ backend, squareMid, onClose, onMembers, onNotes, onTalk }: {
  backend: LineBackend;
  squareMid: string;
  onClose: () => void;
  onMembers: () => void;
  onNotes?: () => void;
  onTalk: () => void;
}) {
  const [preview, setPreview] = useState<SquareJoinPreview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    if (!backend.getSquareCover) {
      setError("カバー表示はこのバックエンドで未対応です");
      return;
    }
    backend.getSquareCover(squareMid)
      .then((result) => { if (alive) setPreview(result); })
      .catch((e: unknown) => { if (alive) setError(errText(e)); });
    return () => { alive = false; };
  }, [backend, squareMid]);

  return (
    <PopupShell title="オープンチャット" onClose={onClose} wide>
      {error && <p class="error-text" role="alert">{error}</p>}
      {!preview && !error && <Spinner />}
      {preview && (
        <SquareCoverBody
          preview={preview}
          footer={(
            <div class="square-cover-actions">
              <button type="button" class="btn btn-outline" onClick={onMembers}>
                メンバー一覧
              </button>
              {onNotes && (
                <button type="button" class="btn btn-outline" onClick={onNotes}>
                  ノート
                </button>
              )}
              <button type="button" class="btn btn-primary" onClick={onTalk}>
                トーク
              </button>
            </div>
          )}
        />
      )}
    </PopupShell>
  );
}

function SquareCoverBody({ preview, footer, children }: {
  preview: SquareJoinPreview;
  footer: preact.ComponentChildren;
  children?: preact.ComponentChildren;
}) {
  const [expanded, setExpanded] = useState(false);
  const method = preview.joinMethod.type;
  return (
    <div class="square-cover">
      <div class="square-cover-scroll">
        <section class="square-cover-info-section">
          <div class="square-cover-image">
            {preview.pictureUrl
              ? <img alt="cover image" src={preview.pictureUrl} />
              : <div class="square-cover-image-empty" aria-hidden="true" />}
          </div>
          <div class="square-cover-info">
            <h2 class="square-cover-title">
              <span>{preview.squareName || preview.squareMid}</span>
            </h2>
            {(preview.memberCount != null || preview.noteCount != null) && (
              <p class="square-cover-count">
                {preview.memberCount != null && <>メンバー {preview.memberCount}</>}
                {preview.memberCount != null && preview.noteCount != null && "　"}
                {preview.noteCount != null && <>ノート {preview.noteCount}</>}
              </p>
            )}
            {method !== "NONE" && (
              <p class="square-cover-method">
                {method === "APPROVAL" ? "承認制" : "コード制"}
              </p>
            )}
            {preview.adultOnly && (
              <p class="square-cover-method">18歳以上のみ参加できます</p>
            )}
            {preview.description && (
              <div class="square-cover-desc-area">
                <div class="square-cover-scroll-area">
                  <p class={`square-cover-description${expanded ? " open" : ""}`}>
                    {preview.description}
                  </p>
                </div>
                {preview.description.length > 80 && (
                  <button
                    type="button"
                    class="square-cover-expand"
                    aria-label="more"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? "▲" : "▼"}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
        <p class="square-cover-fraud">
          LINEを悪用した詐欺にご注意ください。
        </p>
      </div>
      <div class="square-cover-button-box">{footer}</div>
      {children}
    </div>
  );
}

function SquareJoinPopup({ backend, profile, ticket, preview, onClose, onJoined }: {
  backend: LineBackend;
  profile: ProfileDto;
  ticket: string;
  preview: SquareJoinPreview;
  onClose: () => void;
  onJoined?: () => void;
}) {
  const [name, setName] = useState(profile.displayName.slice(0, 20));
  const [icon, setIcon] = useState<File | null>(null);
  const [iconPreview, setIconPreview] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [approvalMessage, setApprovalMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requested, setRequested] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!icon) { setIconPreview(""); return; }
    const url = URL.createObjectURL(icon);
    setIconPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [icon]);

  const method = preview.joinMethod.type;
  const canJoin = Boolean(
    backend.joinSquareByTicket && !busy && name.trim() &&
    (method !== "CODE" || joinCode.trim()),
  );

  const join = () => {
    if (!backend.joinSquareByTicket || !canJoin) return;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        const result = await backend.joinSquareByTicket!(ticket, name.trim(), {
          ...(method === "APPROVAL" ? { approvalMessage } : {}),
          ...(method === "CODE" ? { joinCode: joinCode.trim() } : {}),
        });
        if (result.membershipState === "JOIN_REQUESTED") {
          setRequested(true);
          return;
        }
        // Icon OBS upload on join press, after the join lands
        // (the member mid only exists then). Failure keeps the
        // join and surfaces the reason.
        if (icon && backend.updateSquareProfile) {
          await backend.updateSquareProfile(result.squareMid, { image: icon });
        }
        onJoined?.();
        navigate(result.squareChatMid
          ? squareChatPath(result.squareMid, result.squareChatMid)
          : squarePath(result.squareMid));
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <PopupShell
      title="オープンチャットに参加"
      onClose={onClose}
      footer={(
        <>
          <button
            type="button"
            class="btn btn-outline button-cancel"
            disabled={busy}
            onClick={onClose}
          >
            キャンセル
          </button>
          {!requested && (
            <button
              type="button"
              class="btn btn-primary button-confirm"
              disabled={!canJoin}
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
      {error && <p class="error-text" role="alert">{error}</p>}
      {requested ? (
        <p>参加を申請しました。承認されると参加できます。</p>
      ) : (
        <>
          <p>
            <strong>{preview.squareName || preview.squareMid}</strong>
          </p>
          <div class="admin-profile-icon">
            <Avatar
              name={name.trim() || "?"}
              pictureUrl={iconPreview || undefined}
              size={72}
            />
            <button
              type="button"
              class="btn btn-outline btn-small"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              アイコンを選ぶ
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              aria-label="アイコン画像"
              onChange={(e) => {
                const file = (e.currentTarget as HTMLInputElement).files?.[0];
                setIcon(file ?? null);
              }}
            />
          </div>
          <label class="field">
            <span>表示名（20文字まで）</span>
            <input
              value={name}
              maxLength={20}
              aria-label="表示名"
              disabled={busy}
              onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
            />
          </label>
          {method === "APPROVAL" && (
            <>
              {preview.joinMethod.approvalMessage && (
                <p>{preview.joinMethod.approvalMessage}</p>
              )}
              <label class="field">
                <span>申請メッセージ</span>
                <textarea
                  rows={3}
                  value={approvalMessage}
                  aria-label="申請メッセージ"
                  disabled={busy}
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
                disabled={busy}
                onInput={(e) => setJoinCode((e.currentTarget as HTMLInputElement).value)}
              />
            </label>
          )}
        </>
      )}
    </PopupShell>
  );
}
