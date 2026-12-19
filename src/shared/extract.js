/**
 * Lightweight HTML → article extraction → Markdown.
 *
 * Design goals: zero dependencies, deterministic, testable. We build a tiny DOM
 * (tag / attributes / children), prune noise nodes (script, style, nav, ads...),
 * pick the main content root (article → main → text-density descent) and render
 * a small Markdown subset: headings h1-h6, paragraphs, lists, blockquote,
 * fenced code, inline links / emphasis / inline code.
 */

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

/** Tags whose whole subtree is never article content. */
const NOISE_TAGS = new Set([
  'script', 'style', 'noscript', 'nav', 'footer', 'header', 'aside', 'iframe',
  'svg', 'form', 'template', 'canvas', 'video', 'audio', 'object', 'embed',
  'button', 'select', 'textarea', 'option', 'dialog'
]);

/** class/id patterns that almost always mark boilerplate (ads, share bars, comments...). */
const NOISE_ATTR_RE = new RegExp(
  [
    '(^|[\\s_-])(ad|ads|adsbygoogle|advert|advertisement|sponsor|sponsored|promo|promotion)',
    '(banner|share|sharing|social|comment|comments|related|recommend|recommended)',
    '(sidebar|cookie|cookies|newsletter|subscribe|popup|modal|breadcrumb|toolbar|menu)',
    '(site-header|site-footer|page-header|page-footer|entry-footer|post-nav|skip-link)'
  ].map((p) => `${p}([\\s_-]|$)`).join('|'),
  'i'
);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'table', 'tr', 'dl', 'dt', 'dd',
  'center', 'address', 'details', 'summary'
]);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…',
  mdash: '—', ndash: '–', middot: '·', copy: '©', reg: '®', trade: '™'
};

function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? m : named;
  });
}

function parseAttributes(raw) {
  const attrs = {};
  if (!raw) return attrs;
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return attrs;
}

/** Very small tolerant HTML tokenizer → tree builder (recovers from unclosed tags). */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  const stack = [root];
  const src = String(html ?? '');
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const [token, closeTag, openTag, rawAttrs, text] = m;
    const top = stack[stack.length - 1];

    if (text !== undefined) {
      if (text) top.children.push({ tag: '#text', text: decodeEntities(text), parent: top });
      continue;
    }
    if (closeTag) {
      const name = closeTag.toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (!openTag) continue; // comment / doctype / CDATA

    const tag = openTag.toLowerCase();
    const selfClosing = /\/\s*$/.test(rawAttrs || '') || VOID_TAGS.has(tag);
    const node = {
      tag,
      attrs: parseAttributes((rawAttrs || '').replace(/\/\s*$/, '')),
      children: [],
      parent: top
    };
    top.children.push(node);
    if (!selfClosing) stack.push(node);
    void token;
  }
  return root;
}

function attrText(node) {
  const cls = node.attrs?.class || '';
  const id = node.attrs?.id || '';
  return `${cls} ${id}`.trim();
}

function isHidden(node) {
  const a = node.attrs || {};
  if ('hidden' in a) return true;
  if (a['aria-hidden'] === 'true') return true;
  const style = (a.style || '').replace(/\s+/g, '').toLowerCase();
  return style.includes('display:none') || style.includes('visibility:hidden');
}

function isNoiseNode(node) {
  if (node.tag === '#text' || node.tag === '#root') return false;
  if (NOISE_TAGS.has(node.tag)) return true;
  if (isHidden(node)) return true;
  const label = attrText(node);
  if (label && NOISE_ATTR_RE.test(label)) return true;
  if (node.attrs?.role && /^(navigation|banner|contentinfo|complementary|search)$/i.test(node.attrs.role)) {
    return true;
  }
  return false;
}

/** Deep copy of the tree with noise subtrees dropped. */
export function pruneTree(node) {
  const children = [];
  for (const child of node.children || []) {
    if (child.tag === '#text') {
      children.push(child);
      continue;
    }
    if (isNoiseNode(child)) continue;
    const copy = pruneTree(child);
    if (copy.children.length > 0) children.push({ ...copy, parent: node });
  }
  return { tag: node.tag, attrs: node.attrs || {}, children, parent: node.parent };
}

function textLength(node) {
  if (node.tag === '#text') return (node.text || '').replace(/\s+/g, ' ').trim().length;
  let total = 0;
  for (const child of node.children || []) total += textLength(child);
  return total;
}

function linkTextLength(node, insideLink = false) {
  if (node.tag === '#text') return insideLink ? textLength(node) : 0;
  const inLink = insideLink || node.tag === 'a';
  let total = 0;
  for (const child of node.children || []) total += linkTextLength(child, inLink);
  return total;
}

function rawText(node) {
  if (node.tag === '#text') return node.text || '';
  let out = '';
  for (const child of node.children || []) out += rawText(child);
  return out;
}

function findFirst(node, predicate) {
  for (const child of node.children || []) {
    if (child.tag === '#text') continue;
    if (predicate(child)) return child;
    const hit = findFirst(child, predicate);
    if (hit) return hit;
  }
  return null;
}

function collapse(text) {
  return String(text).replace(/[\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ');
}

function absoluteUrl(href, base) {
  const raw = String(href || '').trim();
  if (!raw) return '';
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(raw)) {
    // Keep http/https/mailto only; drop javascript:, data: etc.
    return /^(https?|mailto):/i.test(raw) ? raw : '';
  }
  if (!base) return raw;
  try {
    return new URL(raw, base).toString();
  } catch {
    return raw;
  }
}

/** Render inline content of a node as a single markdown-ish string. */
function renderInline(node, ctx) {
  if (node.tag === '#text') return collapse(node.text || '');
  const children = () => (node.children || []).map((c) => renderInline(c, ctx)).join('');
  switch (node.tag) {
    case 'br':
      return '\n';
    case 'a': {
      const href = absoluteUrl(node.attrs?.href, ctx.url);
      const label = children().trim();
      if (!label) return '';
      if (!href) return label;
      return `[${label}](${href})`;
    }
    case 'code':
    case 'kbd':
    case 'samp':
    case 'tt':
      return `\`${children().trim()}\``;
    case 'strong':
    case 'b': {
      const inner = children().trim();
      return inner ? `**${inner}**` : '';
    }
    case 'em':
    case 'i': {
      const inner = children().trim();
      return inner ? `*${inner}*` : '';
    }
    case 'del':
    case 's': {
      const inner = children().trim();
      return inner ? `~~${inner}~~` : '';
    }
    case 'img':
      return '';
    default:
      return children();
  }
}

/** Language hint from `<pre class="language-x">` or its inner `<code class="language-x">`. */
function codeBlockLanguage(node) {
  const candidates = [node.attrs?.class || ''];
  for (const child of node.children || []) {
    if (child.tag === 'code') candidates.push(child.attrs?.class || '');
  }
  for (const cls of candidates) {
    const m = /(?:language|lang)-([\w+#-]+)/i.exec(cls);
    if (m) return m[1].toLowerCase();
  }
  return '';
}

function renderList(node, ctx, depth = 0) {
  const ordered = node.tag === 'ol';
  const items = (node.children || []).filter((c) => c.tag === 'li');
  const lines = [];
  items.forEach((li, index) => {
    const marker = ordered ? `${index + 1}. ` : '- ';
    const nested = [];
    const inlineParts = [];
    for (const child of li.children || []) {
      if (child.tag === 'ul' || child.tag === 'ol') {
        nested.push(renderList(child, ctx, depth + 1));
      } else if (BLOCK_TAGS.has(child.tag)) {
        const rendered = renderBlocks(child, ctx).trim();
        if (rendered) inlineParts.push(rendered.replace(/\n{2,}/g, '\n'));
      } else {
        inlineParts.push(renderInline(child, ctx));
      }
    }
    const body = inlineParts.join('').replace(/\s*\n\s*/g, ' ').trim();
    lines.push(`${marker}${body}`.trimEnd());
    for (const n of nested) {
      if (!n) continue;
      for (const line of n.split('\n')) {
        if (line.trim()) lines.push(`  ${line}`);
      }
    }
  });
  return lines.join('\n');
}

/** Render block-level content of a node into Markdown blocks. */
export function renderBlocks(node, ctx = { url: '' }) {
  const parts = [];
  let inlineBuf = '';
  const flush = () => {
    const text = inlineBuf.replace(/[ \t]{2,}/g, ' ').trim();
    if (text) parts.push(text);
    inlineBuf = '';
  };

  for (const child of node.children || []) {
    if (child.tag === '#text') {
      inlineBuf += collapse(child.text || '');
      continue;
    }
    const tag = child.tag;

    if (/^h[1-6]$/.test(tag)) {
      flush();
      const level = Number(tag[1]);
      const text = (child.children || []).map((c) => renderInline(c, ctx)).join('').replace(/\s+/g, ' ').trim();
      if (text) parts.push(`${'#'.repeat(level)} ${text}`);
      continue;
    }
    if (tag === 'pre') {
      flush();
      const code = rawText(child).replace(/\s+$/, '');
      if (code.trim()) {
        const lang = codeBlockLanguage(child);
        parts.push(`\`\`\`${lang}\n${code}\n\`\`\``);
      }
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      flush();
      const list = renderList(child, ctx);
      if (list.trim()) parts.push(list);
      continue;
    }
    if (tag === 'blockquote') {
      flush();
      const inner = renderBlocks(child, ctx).trim();
      if (inner) {
        parts.push(inner.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n'));
      }
      continue;
    }
    if (tag === 'hr') {
      flush();
      parts.push('---');
      continue;
    }
    if (tag === 'table') {
      flush();
      const rows = collectTableRows(child);
      if (rows.length > 0) parts.push(rows.map((cells) => cells.join(' | ')).join('\n'));
      continue;
    }
    if (BLOCK_TAGS.has(tag) || tag === 'li') {
      flush();
      const inner = renderBlocks(child, ctx).trim();
      if (inner) parts.push(inner);
      continue;
    }
    inlineBuf += renderInline(child, ctx);
  }
  flush();
  return parts.filter(Boolean).join('\n\n');
}

function collectTableRows(tableNode) {
  const rows = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.tag === '#text') continue;
      if (child.tag === 'tr') {
        const cells = (child.children || [])
          .filter((c) => c.tag === 'th' || c.tag === 'td')
          .map((c) => (c.children || []).map((x) => renderInline(x, { url: '' })).join('').replace(/\s+/g, ' ').trim());
        if (cells.some(Boolean)) rows.push(cells);
      } else {
        walk(child);
      }
    }
  };
  walk(tableNode);
  return rows;
}

function normalizeMarkdown(markdown) {
  return String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(\*\*|__)\s*\1/g, '')
    .trim();
}

/**
 * Pick the main content root node: `<article>` → `<main>` → text-density descent.
 * Returns `{ node, strategy }`.
 */
export function selectContentRoot(root) {
  const article = findFirst(root, (n) => n.tag === 'article' && textLength(n) > 0);
  if (article && textLength(article) >= 120) {
    return { node: article, strategy: 'article' };
  }
  const main = findFirst(root, (n) => n.tag === 'main' && textLength(n) > 0);
  if (main && textLength(main) >= 120) {
    return { node: main, strategy: 'main' };
  }

  const body = findFirst(root, (n) => n.tag === 'body') || root;

  // score = text length minus link text (link-heavy blocks are navigation, not content)
  const scored = new Map();
  const walk = (node) => {
    if (node.tag !== '#text') {
      const len = textLength(node);
      scored.set(node, Math.max(0, len - linkTextLength(node)));
      for (const child of node.children || []) {
        if (child.tag !== '#text') walk(child);
      }
    }
  };
  walk(body);
  let maxScore = 0;
  for (const value of scored.values()) maxScore = Math.max(maxScore, value);
  if (maxScore <= 0) return { node: body, strategy: 'body' };

  const threshold = maxScore * 0.75;
  // Descend only through containers: stopping at leaf content (p / h1 / li / pre)
  // keeps sibling headings and paragraphs together in the extracted block.
  const LEAF_CONTENT = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'blockquote', 'td', 'th', 'tr', 'table', 'dt', 'dd']);
  let current = body;
  for (;;) {
    let next = null;
    for (const child of current.children || []) {
      if (child.tag === '#text' || LEAF_CONTENT.has(child.tag)) continue;
      const score = scored.get(child) ?? 0;
      if (score >= threshold && (!next || score > (scored.get(next) ?? 0))) next = child;
    }
    if (!next) break;
    current = next;
  }
  if (current === body) return { node: body, strategy: 'body' };
  return { node: current, strategy: 'density' };
}

function selectionToMarkdown(selection) {
  return normalizeMarkdown(
    String(selection || '')
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((block) => block.replace(/[ \t]{2,}/g, ' ').replace(/\s*\n\s*/g, ' ').trim())
      .filter(Boolean)
      .join('\n\n')
  );
}

/**
 * Extract an article from raw HTML.
 *
 * @param {object} input
 * @param {string} input.html raw page HTML
 * @param {string} [input.url] page URL (used to absolutize links)
 * @param {string} [input.title] page title (fallback when no <h1>/<title>)
 * @param {string} [input.selection] user selected text (highest priority)
 * @param {boolean} [input.autoExtract=true] extract article when selection is empty
 */
export function extractArticle(input = {}) {
  const url = String(input.url || '').trim();
  const autoExtract = input.autoExtract !== false;
  const selection = String(input.selection || '').trim();

  if (selection) {
    return {
      title: String(input.title || '').trim() || url,
      url,
      markdown: selectionToMarkdown(selection),
      strategy: 'selection',
      textLength: selection.length
    };
  }
  if (!autoExtract) {
    return {
      title: String(input.title || '').trim() || url,
      url,
      markdown: '',
      strategy: 'disabled',
      textLength: 0
    };
  }

  const tree = pruneTree(parseHtml(input.html || ''));
  const docTitle = findFirst(tree, (n) => n.tag === 'title');
  const fallbackTitle =
    String(input.title || '').trim() ||
    normalizeMarkdown(docTitle ? rawText(docTitle) : '').replace(/\s+/g, ' ') ||
    url;

  const { node, strategy } = selectContentRoot(tree);
  const markdown = normalizeMarkdown(renderBlocks(node, { url }));

  return {
    title: fallbackTitle,
    url,
    markdown,
    strategy,
    textLength: markdown.length
  };
}
