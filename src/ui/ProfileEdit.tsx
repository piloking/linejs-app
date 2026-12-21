// Own profile editing (v0.9.7): display name / status message /
// icon image. Text goes through updateProfile (partial update:
// only changed fields are sent), the icon through
// uploadProfileImage. Both are optional backend methods.
import { useEffect, useRef, useState } from "preact/hooks";
import type { LineBackend, ProfileDto } from "../backend/types";
import { Avatar, PopupShell } from "./components";
import { ActionMessages, unsupported, useAdminAction, v097 } from "./admin-common";

export function ProfileEditDialog({ backend, profile, onClose, onUpdated }: {
  backend: LineBackend;
  profile: ProfileDto;
  onClose: () => void;
  /** Called with the refreshed profile after a successful save. */
  onUpdated?: (profile: ProfileDto) => void;
}) {
  const api = v097(backend);
  const [name, setName] = useState(profile.displayName);
  const [status, setStatus] = useState(profile.statusMessage ?? "");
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

  const nameChanged = name.trim() !== profile.displayName;
  const statusChanged = status !== (profile.statusMessage ?? "");
  const dirty = nameChanged || statusChanged || image !== null;
  const supported = Boolean(api.updateProfile || api.uploadProfileImage);

  const save = () => {
    void run(async () => {
      let next: ProfileDto | void = undefined;
      if (nameChanged || statusChanged) {
        if (!api.updateProfile) throw unsupported("プロフィール変更");
        next = await api.updateProfile({
          ...(nameChanged ? { displayName: name.trim() } : {}),
          ...(statusChanged ? { statusMessage: status } : {}),
        });
      }
      if (image) {
        if (!api.uploadProfileImage) throw unsupported("アイコン変更");
        next = (await api.uploadProfileImage(image)) ?? next;
      }
      // Reflect locally even when the backend returns nothing.
      const refreshed = next && typeof next === "object" && "mid" in next
        ? next
        : await backend.getProfile().catch(() => undefined);
      if (refreshed) onUpdated?.(refreshed);
      onClose();
    }, "プロフィールを変更できませんでした");
  };

  return (
    <PopupShell
      title="プロフィール編集"
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            class="btn btn-primary button-confirm"
            disabled={busy || !dirty || !name.trim() || !supported}
            onClick={save}
          >
            {busy ? "保存中..." : "保存"}
          </button>
        </>
      )}
    >
      <ActionMessages error={error} notice={notice} />
      {!supported && <p class="muted">プロフィール変更はこのバックエンドで未対応です。</p>}
      <div class="admin-profile-icon">
        <Avatar
          name={name || profile.displayName}
          pictureUrl={preview || profile.pictureUrl}
          size={72}
          mid={profile.mid}
        />
        <button
          type="button"
          class="btn btn-outline btn-small"
          disabled={busy || !api.uploadProfileImage}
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
        <span>名前</span>
        <input
          value={name}
          aria-label="名前"
          disabled={busy || !api.updateProfile}
          onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      <label class="field">
        <span>ステータスメッセージ</span>
        <input
          value={status}
          aria-label="ステータスメッセージ"
          disabled={busy || !api.updateProfile}
          onInput={(e) => setStatus((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
    </PopupShell>
  );
}
