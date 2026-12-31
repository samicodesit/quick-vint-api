import layout from "../utils/emailLayout.cjs";

const { escapeEmailText: escapeHtml } = layout;

function renderInlineText(lines) {
  const source = lines.join("\n");
  const pattern =
    /\[([^\]\n]+)\]\((https?:\/\/[^\s<>"()]+)\)|(https?:\/\/[^\s<>"()]+)/g;
  const plain = (value) =>
    escapeHtml(value)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\n/g, "<br />");
  let result = "";
  let position = 0;
  for (const match of source.matchAll(pattern)) {
    result += plain(source.slice(position, match.index));
    const rawUrl = match[2] || match[3];
    const url = match[2] ? rawUrl : rawUrl.replace(/[.,;!?]+$/, "");
    const suffix = rawUrl.slice(url.length);
    try {
      const parsed = new URL(url);
      const label = match[1] || `${parsed.hostname}${parsed.pathname}`;
      result += `<a href="${escapeHtml(url)}" style="color:${layout.link};text-decoration:underline;overflow-wrap:anywhere;">${escapeHtml(label)}</a>${plain(suffix)}`;
    } catch {
      result += plain(match[0]);
    }
    position = match.index + match[0].length;
  }
  return result + plain(source.slice(position));
}

// A recipient name or address in a privacy notice is data, never link markup.
export function textToPrivacyHtml(text, subject) {
  const paragraphs = text
    .split("\n\n")
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px;">${escapeHtml(paragraph).replaceAll("\n", "<br />")}</p>`,
    );
  return layout.renderEmail(paragraphs.join("\n"), subject, {
    website: true,
  });
}

export function textToSupportHtml(text) {
  const lines = String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const blocks = [];
  let paragraph = [];
  let bullets = [];
  let quote = [];

  function flushParagraph() {
    if (paragraph.length === 0) return;
    blocks.push(
      `<p style="margin: 0 0 16px 0;">${renderInlineText(paragraph)}</p>`,
    );
    paragraph = [];
  }

  function flushBullets() {
    if (bullets.length === 0) return;
    blocks.push(
      `<ul style="margin: -4px 0 18px 0; padding-left: 22px;">${bullets
        .map(
          (line) =>
            `<li style="margin: 0 0 6px 0;">${renderInlineText([line])}</li>`,
        )
        .join("")}</ul>`,
    );
    bullets = [];
  }

  function flushQuote() {
    if (quote.length === 0) return;
    blocks.push(
      `<div class="email-panel" style="margin:0 0 18px;padding:14px 16px;background-color:#ebf3ee;border:1px dashed #a4b9aa;border-radius:12px;color:#28543f;">${renderInlineText(quote)}</div>`,
    );
    quote = [];
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const bulletMatch = line.match(/^\s*[-*]\s+(.+)$/);
    const quoteMatch = line.match(/^\s*>\s?(.*)$/);

    if (!line.trim()) {
      flushParagraph();
      flushBullets();
      flushQuote();
      continue;
    }

    if (quoteMatch) {
      flushParagraph();
      flushBullets();
      quote.push(quoteMatch[1]);
      continue;
    }

    if (bulletMatch) {
      flushParagraph();
      flushQuote();
      bullets.push(bulletMatch[1]);
      continue;
    }

    flushBullets();
    flushQuote();
    paragraph.push(line);
  }

  flushParagraph();
  flushBullets();
  flushQuote();

  const preheader = lines
    .join(" ")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^\s<>"()]+\)/g, "$1")
    .replace(/https?:\/\/[^\s<>"()]+/g, "")
    .replaceAll("**", "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return layout.renderEmail(blocks.join("\n"), preheader, { website: true });
}
