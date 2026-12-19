import { join, resolve, sep } from 'node:path';
import { existsSync } from 'node:fs';
import { SettingsStore, resolveDataDir, redactPath } from '../shared/settings.js';
import { ClipStore } from '../shared/clip-store.js';
import { extractArticle } from '../shared/extract.js';
import {
  buildClipDispatchGoal,
  buildClipDispatchPrompt,
  buildClipDispatchNote
} from '../shared/prompt.js';
import { fetchPageHtml, normalizeUrl } from './fetch-page.js';
import { pickBrowserTarget, normalizeSnapshot, READ_PAGE_JS } from './browser-clip.js';

let active = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

function safeName(value, max = 80) {
  return String(value ?? '').trim().slice(0, max);
}

export async function activate(ctx) {
  const home = ctx.paths?.home || '';
  const dataDir = resolveDataDir({ userData: ctx.paths?.userData, home });
  const settingsStore = new SettingsStore({ dataDir, home });
  await settingsStore.load();

  active = { ctx, settingsStore, home, dataDir };

  const getClipStore = () => new ClipStore({ outputDir: settingsStore.resolveOutputDir() });

  /** Extract + persist + (optionally) dispatch. Shared by both clip entry points. */
  async function clipAndSave({ url, title, html, selection, source }) {
    const settings = settingsStore.get();
    const article = extractArticle({
      html,
      url,
      title,
      selection,
      autoExtract: settings.autoExtractWhenNoSelection
    });
    if (!article.markdown && article.strategy !== 'disabled') {
      throw new Error('未能从该页面提取到正文，请选中需要的文字后重试');
    }
    const saved = await getClipStore().saveClip({
      title: article.title,
      url: article.url,
      body: article.markdown,
      source,
      clippedAt: new Date().toISOString()
    });

    let dispatch = { mode: 'skipped', dispatched: false };
    if (settings.dispatchToMir) {
      dispatch = await dispatchToMirai({ article, saved });
    }
    return {
      clip: saved.entry,
      file: redactPath(saved.filePath, home),
      strategy: article.strategy,
      dispatch
    };
  }

  async function dispatchToMirai({ article, saved }) {
    const goal = buildClipDispatchGoal({ title: article.title });
    const prompt = buildClipDispatchPrompt({
      title: article.title,
      url: article.url,
      file: saved.filePath,
      excerpt: article.markdown,
      clippedAt: saved.entry.clippedAt
    });
    const note = buildClipDispatchNote({ title: article.title });

    if (typeof ctx.assistant?.dispatchBackground === 'function') {
      try {
        // Background branch session only — never emitEvent / notify the main session.
        const res = await ctx.assistant.dispatchBackground({ goal, prompt, note });
        if (res?.ok) return { mode: 'dispatchBackground', dispatched: true, taskId: res.taskId, sessionId: res.sessionId };
        return { mode: 'dispatchBackground', dispatched: false, error: res?.error || 'dispatchBackground 失败' };
      } catch (err) {
        return { mode: 'dispatchBackground', dispatched: false, error: err?.message || String(err) };
      }
    }
    return { mode: 'unavailable', dispatched: false, error: '当前 MIR 版本不支持 assistant.dispatchBackground' };
  }

  // --- Settings ---
  ctx.ipc.registerHandler('clipper:settings', wrap(async () => settingsStore.toPublic()));

  ctx.ipc.registerHandler('clipper:saveSettings', wrap(async (patch) => {
    await settingsStore.save(patch || {});
    return settingsStore.toPublic();
  }));

  // --- Clips ---
  ctx.ipc.registerHandler('clipper:list', wrap(async () => {
    const clips = await getClipStore().list();
    return { clips, outputDir: redactPath(settingsStore.resolveOutputDir(), home) };
  }));

  ctx.ipc.registerHandler('clipper:openClip', wrap(async (file) => {
    const name = safeName(file, 200);
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
      throw new Error('非法的剪藏文件名');
    }
    const base = resolve(settingsStore.resolveOutputDir());
    const target = resolve(join(base, name));
    if (target !== base && !target.startsWith(`${base}${sep}`)) throw new Error('文件不在剪藏目录内');
    if (!existsSync(target)) throw new Error('剪藏文件已不存在');
    const err = await ctx.shell.openPath(target);
    if (err) throw new Error(err);
    return { opened: true, file: name };
  }));

  // --- Browser targets (for the “剪藏当前页” action) ---
  ctx.ipc.registerHandler('clipper:targets', wrap(async () => {
    if (typeof ctx.browser?.listTargets !== 'function') {
      return { targets: [], browserApi: false };
    }
    // includeForeign: the user explicitly asked to clip their current tab.
    const targets = await ctx.browser.listTargets({ includeForeign: true });
    return {
      browserApi: true,
      targets: (targets || []).map((t) => ({
        targetId: t.targetId,
        no: t.no ?? null,
        tabId: t.tabId || '',
        url: t.url || '',
        title: t.title || '',
        origin: t.origin
      }))
    };
  }));

  ctx.ipc.registerHandler('clipper:clipCurrent', wrap(async (hint) => {
    if (typeof ctx.browser?.evalTarget !== 'function') {
      throw new Error('当前 MIR 版本不支持读取内置浏览器标签页，请改用「粘贴 URL 剪藏」');
    }
    const targets = await ctx.browser.listTargets({ includeForeign: true });
    const picked = pickBrowserTarget(targets, hint || {});
    if (!picked.target) {
      if (picked.reason === 'no-targets') throw new Error('当前没有打开的内置浏览器标签页');
      if (picked.reason === 'ambiguous') throw new Error('无法确定要剪藏的标签页，请切到目标标签页后重试，或改用「粘贴 URL 剪藏」');
      throw new Error('未找到目标浏览器标签页');
    }
    const evaluated = await ctx.browser.evalTarget(picked.target.targetId, READ_PAGE_JS, {
      includeForeign: true
    });
    const snapshot = normalizeSnapshot(evaluated?.result ?? evaluated);
    if (!snapshot.url) snapshot.url = picked.target.url || '';
    if (!snapshot.title) snapshot.title = picked.target.title || '';
    if (!snapshot.html) throw new Error('未能读取页面内容（标签页可能尚未加载完成）');

    const result = await clipAndSave({
      url: snapshot.url,
      title: snapshot.title,
      html: snapshot.html,
      selection: snapshot.selection,
      source: 'browser-tab'
    });
    return { ...result, matchedBy: picked.reason, targetTitle: picked.target.title || '' };
  }));

  // --- Paste a URL (main-process fetch fallback) ---
  ctx.ipc.registerHandler('clipper:clipUrl', wrap(async (input) => {
    const rawUrl = typeof input === 'string' ? input : input?.url;
    const target = normalizeUrl(rawUrl);
    const page = await fetchPageHtml(target);
    const result = await clipAndSave({
      url: page.url,
      title: '',
      html: page.html,
      selection: '',
      source: 'url-fetch'
    });
    return { ...result, truncated: page.truncated };
  }));

  ctx.logger?.info?.(`mir-clipper activated (dataDir=${redactPath(dataDir, home)})`);
}

export async function deactivate() {
  active = null;
}

/** Test-only accessor. */
export function __getActive() {
  return active;
}
