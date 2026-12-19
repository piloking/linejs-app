import { useState } from "preact/hooks";
import { tt } from "./format";
import { Icon } from "./icons";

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
      <Icon name="search" size={16} />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        onInput={(e) => onInput((e.currentTarget as HTMLInputElement).value)}
      />
      {value && (
        <button type="button" class="search-clear" aria-label="クリア" onClick={() => onInput("")}><Icon name="close" size={14} /></button>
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
  return (
    <div class="empty-state">
      <Icon name="mediaDefault" />
      {text}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div class="error-box" role="alert">
      <Icon name="errorItem" />
      <p>{message}</p>
      {onRetry && <button type="button" class="btn btn-ghost" onClick={onRetry}>再試行</button>}
    </div>
  );
}

export function LockIcon({ title }: { title: string }) {
  return (
    <span class="lock-icon" role="img" aria-label={title} title={title}>
      <Icon name="lock" size={12} />
    </span>
  );
}

export const searchPlaceholder = () => tt("desktop.addchatpopup.placeholder.search", "検索");
