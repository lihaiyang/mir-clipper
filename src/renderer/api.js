let _ctx = null;

export function setPluginContext(ctx) {
  _ctx = ctx;
}

export function getPluginContext() {
  return _ctx;
}

export async function invoke(channel, ...args) {
  if (!_ctx) throw new Error('mir-clipper plugin context not initialized');
  const res = await _ctx.ipc.invoke(channel, ...args);
  if (res && typeof res === 'object' && 'ok' in res) {
    if (!res.ok) throw new Error(res.error || '操作失败');
    return res.data;
  }
  return res;
}

export function notify(text, type = 'info') {
  try {
    _ctx?.notify?.(text, type);
  } catch {
    // ignore
  }
}

/** The built-in browser tab the user is currently looking at, if any. */
export function getActiveBrowserTab() {
  try {
    const store = _ctx?.app?.stores?.browser;
    if (!store) return null;
    const projectId = store.activeProjectId;
    if (!projectId) return null;
    const tab = store.getActiveTab?.(projectId);
    if (!tab) return null;
    return { tabId: tab.id, url: tab.url || '', title: tab.title || '' };
  } catch {
    return null;
  }
}
