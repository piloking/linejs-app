// My QR card (自分のticket / マイQR) for the AddFriend screen.
//
// Issues an own user ticket via backend.generateUserTicket (Talk
// generateUserTicket) ONLY on an explicit button press -- never
// automatically, because whether reissuing invalidates the previous
// ticket is unverified. The display link is
// https://line.me/ti/p/<ticketId>; whether Ticket.id embeds into that
// form as-is (tag suffix / /R/ti/p/ variant) is also unverified
// against the real server. expirationTime/maxUseCount are requested
// with the fixed linejs-example values 999999/999999 whose units are
// unverified (see UserTicketDto in backend/types.ts); the returned
// fields are shown as-is.
import { useEffect, useState } from "preact/hooks";
import QRCode from "qrcode";
import type { LineBackend, UserTicketDto } from "../backend/types";
import { InviteLinkBox } from "./admin-common";
import { errText } from "./format";

/** Friend-add link for an own user ticket id. */
export function userTicketLink(ticketId: string): string {
  return `https://line.me/ti/p/${ticketId}`;
}

/**
 * Plausible epoch-ms window for Ticket.expirationTime: 2000-01-01 to
 * 2100-01-01. Values outside it (e.g. the fixed 999999 request echo,
 * or an epoch-seconds value) are shown raw instead of as a date.
 */
const EPOCH_MS_MIN = 946_684_800_000;
const EPOCH_MS_MAX = 4_102_444_800_000;

export function isPlausibleEpochMs(value: number): boolean {
  return Number.isFinite(value) && value >= EPOCH_MS_MIN && value <= EPOCH_MS_MAX;
}

/** "2027/1/2 3:04" local-time rendering of an epoch-ms value. */
export function formatEpochMs(value: number): string {
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${pad(d.getMinutes())}`;
}

export function MyQrCard({ backend }: { backend?: LineBackend }) {
  const [ticket, setTicket] = useState<UserTicketDto | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const supported = !!backend?.generateUserTicket;
  const link = ticket ? userTicketLink(ticket.ticketId) : "";

  // Convert the friend-add link to a QR data URL for <img> display
  // (same qrcode usage as the login QR in Login.tsx).
  useEffect(() => {
    if (!link) { setQrDataUrl(""); return; }
    let cancelled = false;
    QRCode.toDataURL(link, { width: 264, margin: 2 })
      .then((url) => { if (!cancelled) setQrDataUrl(url); })
      .catch((e) => { if (!cancelled) setError(errText(e)); });
    return () => { cancelled = true; };
  }, [link]);

  const generate = async () => {
    if (!backend?.generateUserTicket || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setTicket(await backend.generateUserTicket());
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="add-card my-qr-card">
      <div class="add-card-title">自分のQRコード</div>
      {!ticket && (
        <p>自分の友だち追加用QRコード・リンクを発行します。発行はボタンを押したときだけ行います。</p>
      )}
      {ticket && qrDataUrl && (
        <img class="qr-image" src={qrDataUrl} alt="自分のQRコード" width={264} height={264} />
      )}
      {ticket && (
        <>
          <InviteLinkBox label="友だち追加リンク" value={link} onNotice={setNotice} />
          <p class="my-qr-meta">
            {ticket.expirationTime != null && (
              <>
                有効期限: {isPlausibleEpochMs(ticket.expirationTime)
                  ? `${formatEpochMs(ticket.expirationTime)}（生値 ${ticket.expirationTime}）`
                  : `${ticket.expirationTime}（生値・単位未検証）`}
                <br />
              </>
            )}
            {ticket.maxUseCount != null && <>回数上限: {ticket.maxUseCount}</>}
          </p>
        </>
      )}
      <button
        type="button"
        class="btn btn-primary btn-block"
        disabled={busy || !supported}
        onClick={() => void generate()}
      >
        {busy ? "発行中…" : ticket ? "再発行" : "自分のQRコードを発行"}
      </button>
      {!supported && (
        <p class="muted">自分のQRコードの発行はこのバックエンドで未対応です。</p>
      )}
      {error && <p class="my-qr-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
