import { useState } from "preact/hooks";
import { tt } from "./format";

export function Avatar({ name, pictureUrl, size = 44 }: { name: string; pictureUrl?: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";
  if (pictureUrl && !broken) {
    return (
      <img
        class="avatar"
        style={{ width: size, height: size }}
        src={pictureUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span class="avatar avatar-fallback" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {initial}
    </span>
  );
}

export function SearchBox({ value, onInput, placeholder }: { value: string; onInput: (v: string) => void; placeholder: string }) {
  return (
    <div class="search-box">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/></svg>
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        onInput={(e) => onInput((e.currentTarget as HTMLInputElement).value)}
      />
      {value && (
        <button type="button" class="search-clear" aria-label="クリア" onClick={() => onInput("")}>×</button>
      )}
    </div>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return <span class="badge" aria-label={`未読 ${count}件`}>{count > 999 ? "999+" : count}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div class="spinner-wrap" role="status">
      <span class="spinner" aria-hidden="true" />
      {label && <span>{label}</span>}
    </div>
  );
}

export function EmptyState({ text }: { text: string }) {
  return <div class="empty-state">{text}</div>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div class="error-box" role="alert">
      <p>{message}</p>
      {onRetry && <button type="button" class="btn btn-ghost" onClick={onRetry}>再試行</button>}
    </div>
  );
}

export function LockIcon({ title }: { title: string }) {
  return (
    <svg class="lock-icon" viewBox="0 0 24 24" width="12" height="12" role="img" aria-label={title}>
      <title>{title}</title>
      <path fill="currentColor" d="M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-6 9a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm3.1-9H8.9V6a3.1 3.1 0 0 1 6.2 0v2z"/>
    </svg>
  );
}

export const searchPlaceholder = () => tt("desktop.addchatpopup.placeholder.search", "検索");
