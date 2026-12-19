/**
 * Fallback clip source: fetch a URL in the main process and use its HTML.
 * Used when the plugin cannot read an open browser tab (or the user pastes a URL).
 */

export const MAX_HTML_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** Accepts bare hosts and upgrades them to https. Rejects anything that is not http(s). */
export function normalizeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('URL 不能为空');
  const withScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw) ? raw : `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('URL 格式不正确');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http/https 链接');
  }
  return parsed.toString();
}

function charsetFromContentType(contentType) {
  const m = /charset\s*=\s*"?([\w-]+)"?/i.exec(String(contentType || ''));
  return m ? m[1].toLowerCase() : '';
}

function charsetFromHtml(head) {
  const m1 = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
  if (m1) return m1[1].toLowerCase();
  return '';
}

function decodeBody(buffer, contentType) {
  const head = Buffer.from(buffer.slice(0, 4096)).toString('latin1');
  const charset = charsetFromContentType(contentType) || charsetFromHtml(head) || 'utf-8';
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

export async function fetchPageHtml(url, options = {}) {
  const target = normalizeUrl(url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('当前运行环境不支持 fetch');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(target, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
      }
    });
    if (!res.ok) throw new Error(`抓取失败: HTTP ${res.status}`);
    const contentType = res.headers?.get?.('content-type') || '';
    if (contentType && !/html|xml|text\/plain/i.test(contentType)) {
      throw new Error(`不是可剪藏的网页类型: ${contentType}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const truncated = buffer.length > maxBytes;
    const html = decodeBody(truncated ? buffer.slice(0, maxBytes) : buffer, contentType);
    return { url: res.url || target, html, truncated, contentType };
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`抓取超时（${Math.round(timeoutMs / 1000)}s）`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
