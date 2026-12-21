// OpenChat creation form (line://square/createSquare, #/squares/create).
//
// The octid query parameter is a referral id: it is carried from
// the link through the route into the backend input, but
// CreateSquareRequest has no field for it, so it is never sent or
// logged. Creation itself is SquareService.createSquare via the
// backend adapter (linejs); this form only collects the fields.
import { useState } from "preact/hooks";
import type { LineBackend, ProfileDto } from "../backend/types";
import { errText } from "./format";
import { navigate, squareChatPath, squarePath } from "./router";

export function SquareCreatePage({ backend, profile, octid, onCreated }: {
  backend: LineBackend;
  profile: ProfileDto;
  /** Referral id from the createSquare link, if any. Never displayed. */
  octid?: string;
  onCreated?: () => void;
}) {
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState(profile.displayName.slice(0, 20));
  const [description, setDescription] = useState("");
  const [searchable, setSearchable] = useState(false);
  const [joinMethodType, setJoinMethodType] = useState<"NONE" | "APPROVAL">("NONE");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const supported = Boolean(backend.createSquare);
  const canCreate = supported && !busy && name.trim() && displayName.trim();

  const create = () => {
    if (!backend.createSquare || !canCreate) return;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        const result = await backend.createSquare!({
          name: name.trim(),
          displayName: displayName.trim(),
          description: description.trim() || undefined,
          searchable,
          joinMethodType,
          ...(octid ? { octid } : {}),
        });
        onCreated?.();
        navigate(result.squareChatMid
          ? squareChatPath(result.squareMid, result.squareChatMid)
          : squarePath(result.squareMid));
      } catch (e) {
        setError(`作成できませんでした: ${errText(e)}`);
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div class="square-create">
      <h2>オープンチャットを作成</h2>
      {!supported && (
        <p class="muted">オープンチャット作成はこのバックエンドで未対応です。</p>
      )}
      {error && <p class="error-text" role="alert">{error}</p>}
      <label class="field">
        <span>オープンチャット名</span>
        <input
          value={name}
          aria-label="オープンチャット名"
          disabled={busy || !supported}
          onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      <label class="field">
        <span>表示名（20文字まで）</span>
        <input
          value={displayName}
          maxLength={20}
          aria-label="表示名"
          disabled={busy || !supported}
          onInput={(e) => setDisplayName((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      <label class="field">
        <span>説明</span>
        <textarea
          rows={3}
          value={description}
          aria-label="説明"
          disabled={busy || !supported}
          onInput={(e) => setDescription((e.currentTarget as HTMLTextAreaElement).value)}
        />
      </label>
      <label class="field">
        <span>参加方式</span>
        <select
          value={joinMethodType}
          aria-label="参加方式"
          disabled={busy || !supported}
          onChange={(e) =>
            setJoinMethodType(
              (e.currentTarget as HTMLSelectElement).value as "NONE" | "APPROVAL",
            )}
        >
          <option value="NONE">参加可能</option>
          <option value="APPROVAL">承認制</option>
        </select>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          checked={searchable}
          disabled={busy || !supported}
          onChange={(e) => setSearchable((e.currentTarget as HTMLInputElement).checked)}
        />
        <span>検索で見つけられるようにする</span>
      </label>
      <div class="square-create-actions">
        <button
          type="button"
          class="btn btn-outline"
          disabled={busy}
          onClick={() => navigate("#/squares")}
        >
          キャンセル
        </button>
        <button
          type="button"
          class="btn btn-primary"
          disabled={!canCreate}
          onClick={create}
        >
          {busy ? "作成中..." : "作成する"}
        </button>
      </div>
    </div>
  );
}
