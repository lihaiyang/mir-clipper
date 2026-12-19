/**
 * Reading the currently open built-in browser tab.
 *
 * MIR exposes `ctx.browser` to main-process plugins:
 *   - listTargets({ includeForeign })  → [{ targetId, no, tabId, url, title, origin, assistantOwned }]
 *   - evalTarget(targetId, code, { includeForeign }) → { targetId, result }
 *
 * `includeForeign: true` is required to see the user's own browser tabs (default
 * only lists Mirai-created tabs). We only ever pass it because the user
 * explicitly clicked “剪藏当前页”.
 */

/** JS evaluated inside the target webview; returns the page snapshot we clip. */
export const READ_PAGE_JS = `(() => {
  const selection = String(window.getSelection ? window.getSelection().toString() : '').trim();
  const html = document.documentElement ? document.documentElement.outerHTML : '';
  return {
    url: location.href,
    title: document.title || '',
    selection,
    html
  };
})()`;

/** Cap the HTML we pull across the CDP boundary (huge pages are truncated). */
export const MAX_SNAPSHOT_HTML = 800_000;

function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

/**
 * Choose which browser target to clip.
 *
 * @param {Array} targets result of `ctx.browser.listTargets({ includeForeign: true })`
 * @param {{tabId?: string, no?: number, url?: string}} hint from the renderer (active tab)
 * @returns {{target?: object, reason: string}}
 */
export function pickBrowserTarget(targets, hint = {}) {
  const list = Array.isArray(targets) ? targets.filter((t) => t && typeof t.targetId === 'number') : [];
  if (list.length === 0) return { reason: 'no-targets' };

  const tabId = hint?.tabId ? String(hint.tabId) : '';
  if (tabId) {
    const exact = list.find((t) => String(t.tabId || '') === tabId);
    if (exact) return { target: exact, reason: 'tabId' };
  }

  if (typeof hint?.no === 'number') {
    const byNo = list.find((t) => t.no === hint.no);
    if (byNo) return { target: byNo, reason: 'no' };
  }

  const hintUrl = String(hint?.url || '').trim();
  if (hintUrl) {
    const byUrl = list.find((t) => String(t.url || '').trim() === hintUrl);
    if (byUrl) return { target: byUrl, reason: 'url' };
  }

  const webTargets = list.filter((t) => isHttpUrl(t.url));
  if (webTargets.length === 1) return { target: webTargets[0], reason: 'only-web-target' };

  // Several candidates and no hint: never guess which tab the user means.
  return { reason: 'ambiguous' };
}

/** Trim a raw snapshot so it can be moved over IPC without surprises. */
export function normalizeSnapshot(raw) {
  const snapshot = raw && typeof raw === 'object' ? raw : {};
  const html = typeof snapshot.html === 'string' ? snapshot.html : '';
  return {
    url: String(snapshot.url || '').trim(),
    title: String(snapshot.title || '').trim(),
    selection: String(snapshot.selection || '').trim(),
    html: html.length > MAX_SNAPSHOT_HTML ? html.slice(0, MAX_SNAPSHOT_HTML) : html,
    truncated: html.length > MAX_SNAPSHOT_HTML
  };
}
