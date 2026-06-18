// Minimal, dependency-free Markdown -> HTML renderer for item descriptions.
//
// Security: the input is treated as untrusted. All HTML is escaped first, then a
// safe subset of Markdown is converted to tags. Link hrefs are restricted to
// http(s)/mailto/relative/anchor schemes so `javascript:` URLs can't sneak in.
//
// Supported: headings (#..######), unordered/ordered lists with nesting,
// blockquotes, fenced (```) and inline (`code`) code, horizontal rules,
// bold (**/__), italic (*/_), strikethrough (~~), links [text](url), and
// paragraphs with single-newline line breaks.

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_HREF = /^(https?:\/\/|mailto:|\/|#)/i;

// Inline formatting. `text` must already be HTML-escaped.
function inline(text) {
  let out = text;

  // Protect inline code spans so their contents aren't further formatted.
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000C${codes.length - 1}\u0000`;
  });

  // Links: [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label, url) => {
    if (!SAFE_HREF.test(url)) return whole; // leave unsafe links as plain text
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // Bold, then italic, then strikethrough.
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  out = out.replace(/\b_([^_\n]+)_\b/g, "<em>$1</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  // Restore code spans.
  out = out.replace(/\u0000C(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return out;
}

function formatText(t) {
  return inline(escapeHtml(t)).replace(/\n/g, "<br>");
}

// Build a tree from flat list items (each: {indent, ordered, text}).
function listTree(items) {
  const root = { children: [] };
  const stack = [{ node: root, indent: -1 }];
  for (const it of items) {
    while (stack.length > 1 && it.indent <= stack[stack.length - 1].indent) stack.pop();
    const node = { ordered: it.ordered, text: it.text, children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ node, indent: it.indent });
  }
  return root.children;
}

function serializeList(nodes) {
  let html = "";
  let i = 0;
  while (i < nodes.length) {
    const { ordered } = nodes[i];
    const tag = ordered ? "ol" : "ul";
    html += `<${tag}>`;
    while (i < nodes.length && nodes[i].ordered === ordered) {
      const n = nodes[i];
      html += `<li>${formatText(n.text)}`;
      if (n.children.length) html += serializeList(n.children);
      html += "</li>";
      i++;
    }
    html += `</${tag}>`;
  }
  return html;
}

const RE_HEADING = /^\s*(#{1,6})\s+(.*)$/;
const RE_LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RE_LIST_START = /^\s*([-*+]|\d+[.)])\s+/;
const RE_QUOTE = /^\s*>\s?/;
const RE_FENCE = /^\s*```/;
const RE_HR = /^\s*([-*_])(\s*\1){2,}\s*$/;

/**
 * Render a Markdown string to an HTML string.
 * @param {string} src
 * @returns {string}
 */
export function renderMarkdown(src) {
  if (src == null) return "";
  const lines = String(src).replace(/\r\n?/g, "\n").split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // Fenced code block
    if (RE_FENCE.test(line)) {
      i++;
      const buf = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      html += `<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`;
      continue;
    }

    // Horizontal rule
    if (RE_HR.test(line)) {
      html += "<hr>";
      i++;
      continue;
    }

    // Heading
    const h = RE_HEADING.exec(line);
    if (h) {
      const level = h[1].length;
      html += `<h${level}>${formatText(h[2].trim())}</h${level}>`;
      i++;
      continue;
    }

    // Blockquote (collect consecutive quoted lines, render recursively)
    if (RE_QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        buf.push(lines[i].replace(RE_QUOTE, ""));
        i++;
      }
      html += `<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`;
      continue;
    }

    // List (with nesting via indentation)
    if (RE_LIST_START.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = RE_LIST.exec(lines[i]);
        if (m) {
          const indent = m[1].replace(/\t/g, "    ").length;
          items.push({ indent, ordered: /\d/.test(m[2]), text: m[3] });
          i++;
        } else if (/^\s+\S/.test(lines[i]) && items.length) {
          // Wrapped continuation line -> append to the previous item.
          items[items.length - 1].text += "\n" + lines[i].trim();
          i++;
        } else {
          break;
        }
      }
      html += serializeList(listTree(items));
      continue;
    }

    // Paragraph
    const buf = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !RE_HEADING.test(lines[i]) &&
      !RE_LIST_START.test(lines[i]) &&
      !RE_QUOTE.test(lines[i]) &&
      !RE_FENCE.test(lines[i])
    ) {
      buf.push(lines[i].trim());
      i++;
    }
    html += `<p>${formatText(buf.join("\n"))}</p>`;
  }

  return html;
}
