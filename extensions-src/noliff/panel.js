"use strict";
// noliff: 投票LIFF / SquareメインLIFF を LIFFページ表示なしで使う。
// panel は CSP connect-src none 前提。外部通信は lineext.network.fetch
// 経由。LIFFトークンは liff.requestToken で context 毎に取得して
// メモリ内のみ保持し（表示・保存しない）、期限内は再利用する。

const POLL_LIFF_ID = "1477715170-Pl2JnXpR";
const SQUARE_LIFF_ID = "1573545970-LlNdaE20";
const POLL_BASE = "https://w.line.me/poll/ajax/poll";
const SQUARE_BASE = "https://square-api.line.me";
const LIFF_SCOPES = ["profile", "openid"];

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------- LIFF API --
// context（chatMid / squareChatMid / squareMid）毎に accessToken を
// 取得・保持し、期限（accessTokenExpiresIn）内は再利用する。
// 失効・401時は破棄して再取得し、1回だけ再試行する。
// fetch は lineext.network.fetch 経由（manifest networkHosts 宣言済み）。
// 認証ヘッダは拡張側で付ける。redirect:"error" で、リダイレクト先
// （別オリジン）へトークンを運ばない。
const tokenCache = new Map(); // key -> {accessToken, expiresAt}

function tokenKey(liffId, context) {
  const c = context || {};
  return [liffId, c.chatMid || "", c.squareChatMid || "", c.squareMid || ""].join("|");
}

async function getAccessToken(liffId, context, forceRefresh) {
  const key = tokenKey(liffId, context);
  const cached = tokenCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }
  if (!lineext.liff || typeof lineext.liff.requestToken !== "function") {
    throw new Error("lineext.liff.requestToken が利用できません（本体側が未対応です）");
  }
  const res = await lineext.liff.requestToken({
    liffId,
    scopes: LIFF_SCOPES,
    context,
  });
  const expiresInMs = typeof res.accessTokenExpiresIn === "number" && res.accessTokenExpiresIn > 0
    ? res.accessTokenExpiresIn * 1000
    : 5 * 60_000;
  tokenCache.set(key, {
    accessToken: res.accessToken,
    expiresAt: Date.now() + expiresInMs,
  });
  return res.accessToken;
}

// authHeaders(accessToken) が認証ヘッダを返す。戻り値は従来通り
// {raw, data}: 封筒 {statusCode, statusMessage, result, errorResult} は
// statusCode!==0 をエラーにし result を返す。生レスポンスも併せて返す
// （検索の生JSON用）。
async function apiFetch(liffId, context, url, init, authHeaders) {
  const attempt = async (forceRefresh) => {
    const accessToken = await getAccessToken(liffId, context, forceRefresh);
    return lineext.network.fetch(url, {
      method: (init && init.method) || "GET",
      headers: { ...((init && init.headers) || {}), ...authHeaders(accessToken) },
      body: init && init.body,
      redirect: "error",
    });
  };
  let res = await attempt(false);
  if (res && res.status === 401) {
    tokenCache.delete(tokenKey(liffId, context));
    res = await attempt(true);
  }
  let raw = res;
  if (res && typeof res === "object" && typeof res.bodyText === "string") {
    try { raw = JSON.parse(res.bodyText); } catch { raw = res.bodyText; }
  } else if (res && typeof res === "object" && ("json" in res || "data" in res)) {
    raw = "json" in res ? res.json : res.data;
  } else if (typeof res === "string") {
    try { raw = JSON.parse(res); } catch { raw = res; }
  }
  const httpStatus = res && typeof res === "object" ? res.status : undefined;
  if (typeof httpStatus === "number" && httpStatus >= 400) {
    const detail = raw && typeof raw === "object"
      ? (raw.statusMessage || raw.message || JSON.stringify(raw).slice(0, 200))
      : String(raw).slice(0, 200);
    throw new Error(`HTTP ${httpStatus}: ${detail}`);
  }
  if (raw && typeof raw === "object" && "statusCode" in raw) {
    if (raw.statusCode !== 0) {
      const detail = raw.statusMessage
        || (raw.errorResult && (raw.errorResult.message || JSON.stringify(raw.errorResult).slice(0, 200)))
        || "";
      throw new Error(`statusCode ${raw.statusCode}${detail ? `: ${detail}` : ""}`);
    }
    return { raw, data: raw.result };
  }
  return { raw, data: raw };
}

function toast(text) {
  try { lineext.ui.toast(text).catch(() => {}); } catch { /* noop */ }
}

function setStatus(id, text, isError) {
  const el = $(id);
  el.textContent = text;
  el.className = isError ? "error" : "muted";
}

// ------------------------------------------------------------------ tabs --
function showTab(name) {
  const poll = name !== "search";
  $("tab-poll").setAttribute("aria-selected", String(poll));
  $("tab-search").setAttribute("aria-selected", String(!poll));
  $("pane-poll").hidden = !poll;
  $("pane-search").hidden = poll;
}
$("tab-poll").addEventListener("click", () => showTab("poll"));
$("tab-search").addEventListener("click", () => showTab("search"));

lineext.on("tab.clicked", async () => {
  await lineext.ui.openPanel();
});

// -------------------------------------------------------------- URI hook --
// 投票LIFF / SquareメインLIFF の起動URIを捕捉してパネル表示に切り替える。
// 対象形式: line://app/<liffId> / liff://app/<liffId> /
//           (https://)line.me/R/app/<liffId> /
//           (https://)liff.line.me/<liffId>（miniapp.line.me 含む。
//           /view/<pollId>?chatId=... 等のパス・クエリ付きも捕捉する。
//           ?chatId= は暗号化済みの値で chatMid ではないため使わない。
//           文脈は本体が現在ルート（#/chats/c...、#/squares/s.../m...）
//           から推測して payload.context で渡す）
// Squareメインは to=squareCover 等のクエリ付きも含め捕捉する。
const HOOK_RE = new RegExp(
  "^(?:line://app/|liff://app/|(?:https?://)?line\\.me/R/app/|(?:https?://)?(?:liff|miniapp)\\.line\\.me/)" +
  `(${POLL_LIFF_ID}|${SQUARE_LIFF_ID})(?=$|[/?#])`,
);

let pendingHook = null; // {uri, tab} パネル表示時に適用する

function applyHook(hook) {
  showTab(hook.tab);
  const note = $("hooked");
  note.hidden = false;
  // クエリ（暗号化chatId等）は表示しない。
  note.textContent = `LIFF起動を捕捉しました: ${hook.uri.split(/[?#]/)[0]}`;
  // URI中の pollId / 文脈mid / 検索キーワードがあれば入力欄へ反映する。
  let params;
  try {
    params = new URL(hook.uri.replace(/^(?:line|liff):\/\//, "https://")).searchParams;
  } catch {
    params = new URLSearchParams();
  }
  const pollId = params.get("pollId") || params.get("pollid")
    || (hook.uri.match(/\/view\/([A-Za-z0-9_-]+)/) || [])[1];
  if (pollId) $("pollId").value = pollId;
  // 文脈は現在ルート由来の payload.context が正。URIクエリの
  // chatId / squareChatId / squareId は暗号化済みの値でmidでは
  // ないため使わない。明示の *Mid パラメータだけ、ルート推測が
  // 無い場合の補助として受ける。前回の部屋の文脈が残らないよう
  // 投票タブでは毎回上書きする（推測なしなら空）。
  if (hook.tab === "poll") {
    const context = hook.context || {};
    $("chatMid").value = context.chatMid || params.get("chatMid") || "";
    $("squareChatMid").value = context.squareChatMid
      || params.get("squareChatMid") || "";
    $("squareMid").value = context.squareMid || params.get("squareMid") || "";
  }
  const keyword = params.get("keyword") || params.get("query") || params.get("q");
  if (keyword) $("search-keyword").value = keyword;
}

lineext.hook("beforeOpenUri", (payload) => {
  const uri = typeof payload === "string"
    ? payload
    : String((payload && (payload.uri || payload.url)) || "");
  const match = HOOK_RE.exec(uri);
  if (!match) return { action: "pass" };
  const context = payload && typeof payload === "object"
    ? payload.context : undefined;
  pendingHook = {
    uri,
    tab: match[1] === POLL_LIFF_ID ? "poll" : "search",
    context: context && typeof context === "object" ? context : undefined,
  };
  // 既にパネルが開いていれば即時反映する（閉じていれば panel.opened で）。
  applyHook(pendingHook);
  return { action: "panel" };
});

lineext.on("panel.opened", () => {
  if (pendingHook) {
    applyHook(pendingHook);
    pendingHook = null;
  }
});

// ------------------------------------------------------------------ poll --
function pollContext() {
  const context = {};
  const chatMid = $("chatMid").value.trim();
  const squareChatMid = $("squareChatMid").value.trim();
  const squareMid = $("squareMid").value.trim();
  if (chatMid) context.chatMid = chatMid;
  if (squareChatMid) context.squareChatMid = squareChatMid;
  if (squareMid) context.squareMid = squareMid;
  return Object.keys(context).length ? context : undefined;
}

// 投票APIの文脈ヘッダ（X-Liff-Token は apiFetch が付ける）。
function pollHeaders() {
  const headers = {
    "Content-Type": "application/json",
    Region: "JP",
    "X-LINE-Accept-Language": "ja",
  };
  const chatId = $("chatMid").value.trim() || $("squareChatMid").value.trim();
  if (chatId) headers["X-LINE-Chat-ID"] = chatId;
  const squareMid = $("squareMid").value.trim();
  if (squareMid) headers["X-LINE-Square-ID"] = squareMid;
  return headers;
}

function pollFetch(path, init) {
  return apiFetch(POLL_LIFF_ID, pollContext(), POLL_BASE + path, {
    method: (init && init.method) || "GET",
    headers: pollHeaders(),
    body: init && init.body,
  }, (accessToken) => ({ "X-Liff-Token": `Bearer ${accessToken}` }));
}

function fmtDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("ja-JP");
}

function pollMeta(poll) {
  const parts = [];
  if (poll.voterCount !== undefined) parts.push(`投票数 ${poll.voterCount}`);
  if (poll.multiple) parts.push("複数選択可");
  if (poll.anonymous) parts.push("匿名");
  if (poll.closed) parts.push("終了");
  if (poll.voteByMe) parts.push("投票済み");
  const created = fmtDate(poll.createDate);
  if (created) parts.push(created);
  return parts.join(" / ");
}

async function loadPollList() {
  setStatus("poll-status", "一覧を取得中...");
  const { data } = await pollFetch("/question/list?count=20");
  const list = Array.isArray(data) ? data : (data && data.list) || [];
  const box = $("poll-list-result");
  box.textContent = "";
  if (!list.length) {
    box.textContent = "投票がありません。";
  }
  for (const poll of list) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "poll-item";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = poll.title || "(タイトルなし)";
    const meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = [pollMeta(poll), `pollId: ${poll.questionId}`]
      .filter(Boolean).join(" / ");
    item.append(title, meta);
    item.addEventListener("click", () => {
      $("pollId").value = String(poll.questionId);
      loadPollDetail().catch((e) => setStatus("poll-status", e.message, true));
    });
    box.append(item);
  }
  setStatus("poll-status", `一覧 ${list.length}件`);
}

let currentPoll = null;

function renderPollDetail(poll) {
  currentPoll = poll;
  const box = $("poll-detail-result");
  box.textContent = "";
  const heading = document.createElement("h2");
  heading.textContent = poll.title || "(タイトルなし)";
  const meta = document.createElement("p");
  meta.className = "muted";
  meta.textContent = [pollMeta(poll), `pollId: ${poll.questionId}`]
    .filter(Boolean).join(" / ");
  box.append(heading, meta);

  const choices = poll.choiceList || poll.choices || [];
  for (const choice of choices) {
    const row = document.createElement("label");
    row.className = "choice";
    const input = document.createElement("input");
    input.type = poll.multiple ? "checkbox" : "radio";
    input.name = "noliff-choice";
    input.value = String(choice.choiceId);
    input.checked = !!choice.voteByMe;
    input.disabled = !!poll.closed;
    const text = document.createElement("span");
    text.className = "text";
    text.textContent = choice.text || "";
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = choice.voterCount !== undefined
      ? `${choice.voterCount}票` : "";
    row.append(input, text, count);
    box.append(row);
  }

  if (!poll.closed) {
    const controls = document.createElement("div");
    controls.className = "controls";
    const vote = document.createElement("button");
    vote.type = "button";
    vote.textContent = "投票";
    vote.addEventListener("click", async () => {
      vote.disabled = true;
      try {
        await votePoll();
      } catch (e) {
        setStatus("poll-status", `投票できませんでした: ${e.message}`, true);
      } finally {
        vote.disabled = false;
      }
    });
    controls.append(vote);
    box.append(controls);
  }
}

async function loadPollDetail() {
  const pollId = $("pollId").value.trim();
  if (!pollId) throw new Error("pollIdを入力してください");
  setStatus("poll-status", "詳細を取得中...");
  const { data } = await pollFetch(`/question/${encodeURIComponent(pollId)}`);
  renderPollDetail(data || {});
  setStatus("poll-status", "詳細を取得しました");
}

async function votePoll() {
  const pollId = $("pollId").value.trim()
    || (currentPoll && String(currentPoll.questionId));
  if (!pollId) throw new Error("pollIdを入力してください");
  const checked = [...document.querySelectorAll('input[name="noliff-choice"]:checked')];
  if (!checked.length) throw new Error("選択肢を選んでください");
  // choiceId の JSON配列をそのまま送る（数値idは数値に戻す）。
  const choiceIds = checked.map((el) => {
    const n = Number(el.value);
    return Number.isSafeInteger(n) && String(n) === el.value ? n : el.value;
  });
  setStatus("poll-status", "投票中...");
  await pollFetch(`/question/${encodeURIComponent(pollId)}/vote`, {
    method: "POST",
    body: JSON.stringify(choiceIds),
  });
  toast("投票しました");
  await loadPollDetail();
}

async function createPoll() {
  const title = $("create-title").value.trim();
  const choices = $("create-choices").value
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!title) throw new Error("タイトルを入力してください");
  if (choices.length < 2) throw new Error("選択肢を2件以上入力してください");
  setStatus("poll-status", "作成中...");
  const { data } = await pollFetch("/question/create", {
    method: "POST",
    body: JSON.stringify({
      questionType: "TEXT",
      title,
      multiple: $("create-multiple").checked,
      anonymous: $("create-anonymous").checked,
      editable: false,
      choiceList: choices.map((text) => ({ text })),
    }),
  });
  const pollId = data && typeof data === "object"
    ? (data.questionId ?? data.pollId) : data;
  toast("投票を作成しました");
  if (pollId !== undefined && pollId !== null && pollId !== "") {
    $("pollId").value = String(pollId);
    setStatus("poll-status", `作成しました（pollId: ${pollId}）`);
    await loadPollDetail().catch(() => {});
  } else {
    setStatus("poll-status", "作成しました");
  }
}

$("poll-list").addEventListener("click", () => {
  loadPollList().catch((e) => setStatus("poll-status", `一覧を取得できませんでした: ${e.message}`, true));
});
$("poll-detail").addEventListener("click", () => {
  loadPollDetail().catch((e) => setStatus("poll-status", `詳細を取得できませんでした: ${e.message}`, true));
});
$("poll-create").addEventListener("click", () => {
  createPoll().catch((e) => setStatus("poll-status", `作成できませんでした: ${e.message}`, true));
});

// ---------------------------------------------------------------- search --
// 検索API（ユーザー提供 2026-12-22）:
// GET https://square-api.line.me/smw/api/v2p/sm/search?query=<q>&limit=20
// 追加取得は &ct=<取得済み件数>（ct=20 で21件目から）。
const SEARCH_LIMIT = 20;
const searchState = { query: null, ct: 0, total: 0, hasMore: false, loading: false };
function findArrays(value, out, depth) {
  if (depth > 6 || value === null || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    if (value.length && value.every((v) => v && typeof v === "object")) {
      out.push(value);
    }
    for (const v of value) findArrays(v, out, depth + 1);
  } else {
    for (const v of Object.values(value)) findArrays(v, out, depth + 1);
  }
  return out;
}

function pickField(obj, keys) {
  for (const key of keys) {
    const v = obj && obj[key];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function renderSearchResult(data, append) {
  const box = $("search-result");
  if (!append) box.textContent = "";
  const arrays = findArrays(data, [], 0)
    .sort((a, b) => b.length - a.length);
  const items = arrays.find((arr) => arr.some((item) => pickField(item, [
    "name", "squareName", "displayName", "title",
  ]) !== undefined)) || arrays[0] || [];
  if (!items.length) {
    if (!append) {
      box.textContent = "一覧として表示できる配列が結果にありませんでした（生JSONを確認してください）。";
    }
    return 0;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "square-item";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = String(pickField(item, [
      "name", "squareName", "displayName", "title",
    ]) ?? "(名前なし)");
    row.append(name);
    const memberCount = pickField(item, [
      "memberCount", "membersCount", "member_count",
      "joinedMemberCount", "squareMemberCount",
    ]);
    const metaParts = [];
    if (memberCount !== undefined) metaParts.push(`メンバー ${memberCount}`);
    const desc = pickField(item, ["description", "desc", "introduction"]);
    if (desc !== undefined) metaParts.push(String(desc));
    const id = pickField(item, ["emid", "squareEmid", "mid", "squareMid", "id"]);
    if (id !== undefined) metaParts.push(String(id));
    if (metaParts.length) {
      const meta = document.createElement("div");
      meta.className = "muted";
      meta.textContent = metaParts.join(" / ");
      row.append(meta);
    }
    box.append(row);
  }
  return items.length;
}

async function runSearch(append) {
  if (searchState.loading) return;
  const query = append ? searchState.query : $("search-keyword").value.trim();
  if (!append) {
    searchState.query = query;
    searchState.ct = 0;
    searchState.total = 0;
    searchState.hasMore = false;
    $("search-more").hidden = true;
  }
  const ct = searchState.ct;
  let path = `/smw/api/v2p/sm/search?query=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`;
  if (ct > 0) path += `&ct=${ct}`;
  searchState.loading = true;
  $("search-more").disabled = true;
  setStatus("search-status", append ? "追加取得中..." : "検索中...");
  try {
    const { raw, data } = await apiFetch(SQUARE_LIFF_ID, undefined, SQUARE_BASE + path, {
      method: "GET",
      headers: { "Content-Type": "application/json", "x-lal": "ja_JP" },
    }, (accessToken) => ({ "x-line-channeltoken": accessToken }));
    const count = renderSearchResult(data, append);
    searchState.ct = ct + count;
    searchState.total += count;
    // limit件返れば続きがあるとみなす。未満なら終端。
    searchState.hasMore = count >= SEARCH_LIMIT;
    $("search-more").hidden = !searchState.hasMore;
    $("search-raw").textContent = typeof raw === "string"
      ? raw : JSON.stringify(raw, null, 2);
    $("search-raw-wrap").hidden = false;
    setStatus("search-status", searchState.total
      ? `${searchState.total}件を表示しました${searchState.hasMore ? "（続きあり）" : ""}`
      : "結果を取得しました");
  } finally {
    searchState.loading = false;
    $("search-more").disabled = false;
  }
}

$("search-run").addEventListener("click", () => {
  runSearch(false).catch((e) => setStatus("search-status", `検索できませんでした: ${e.message}`, true));
});
$("search-more").addEventListener("click", () => {
  runSearch(true).catch((e) => setStatus("search-status", `追加取得できませんでした: ${e.message}`, true));
});
$("search-keyword").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("search-run").click();
});
// スクロール行き止まり近傍で追加取得する。
window.addEventListener("scroll", () => {
  if ($("pane-search").hidden || !searchState.hasMore || searchState.loading) return;
  const doc = document.documentElement;
  if (doc.scrollHeight - (window.scrollY + window.innerHeight) < 240) {
    runSearch(true).catch((e) => setStatus("search-status", `追加取得できませんでした: ${e.message}`, true));
  }
}, { passive: true });
