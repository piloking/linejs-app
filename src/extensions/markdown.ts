// Minimal, safe Markdown subset for the ui.render hook (markdown: true).
// HTML is escaped first; only the constructs below produce markup, and
// links are restricted to http(s)/line:// (clicks are intercepted by
// the host and resolved in ui/links.ts). No raw HTML passthrough, ever.

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(text: string): string {
  let out = escapeHtml(text);
  // Code spans first (contents stay literal).
  const codes: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\(((?:https?:\/\/|line:\/\/)[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${codes[Number(i)]}</code>`);
  return out;
}

export function renderMarkdown(text: string): string {
  const lines = text.split("\n");
  const blocks: string[] = [];
  let list: string[] | null = null;
  let quote: string[] | null = null;
  let code: string[] | null = null;
  const flushList = () => { if (list) { blocks.push(`<ul>${list.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`); list = null; } };
  const flushQuote = () => { if (quote) { blocks.push(`<blockquote>${quote.map(inline).join("<br>")}</blockquote>`); quote = null; } };

  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) { blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushList(); flushQuote(); code = []; continue; }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushList(); flushQuote();
      const level = heading[1].length + 3; // h4-h6 inside a bubble
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.*)$/);
    if (item) { flushQuote(); (list ??= []).push(item[1]); continue; }
    const quoted = line.match(/^>\s?(.*)$/);
    if (quoted) { flushList(); (quote ??= []).push(quoted[1]); continue; }
    flushList(); flushQuote();
    if (line.trim()) blocks.push(`<p>${inline(line)}</p>`);
  }
  if (code !== null) blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flushList(); flushQuote();
  return blocks.join("");
}
