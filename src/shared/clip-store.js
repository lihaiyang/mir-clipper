/**
 * Clip persistence: Markdown files with YAML frontmatter + an `index.json`
 * holding the most recent INDEX_LIMIT clips.
 */

import { join } from 'node:path';
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';

export const INDEX_LIMIT = 200;
export const INDEX_FILE = 'index.json';

/** Local date stamp `YYYY-MM-DD` (used for file names, not for timestamps). */
export function formatDateStamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Turn a title or hostname into a filesystem-safe slug.
 * Keeps unicode letters (so Chinese titles stay readable), lowercases ASCII,
 * collapses everything else into single dashes.
 */
export function slugify(input, { maxLength = 60, fallback = 'clip' } = {}) {
  const raw = String(input ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if (!raw) return fallback;
  const trimmed = raw.slice(0, maxLength).replace(/-+$/g, '');
  return trimmed || fallback;
}

export function domainOf(url) {
  try {
    return new URL(String(url)).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** Slug source: title first, domain when the title yields nothing useful. */
export function slugForClip({ title, url }) {
  const fromTitle = slugify(title || '', { fallback: '' });
  if (fromTitle) return fromTitle;
  const fromDomain = slugify(domainOf(url), { fallback: '' });
  return fromDomain || 'clip';
}

/** `YYYY-MM-DD-<slug>.md`, with `-2`, `-3`... appended when the name is taken. */
export function buildFileName({ date = new Date(), slug, taken = new Set() }) {
  const stamp = typeof date === 'string' ? date : formatDateStamp(date);
  const safeSlug = slugify(slug || 'clip');
  let name = `${stamp}-${safeSlug}.md`;
  let seq = 2;
  while (taken.has(name)) {
    name = `${stamp}-${safeSlug}-${seq}.md`;
    seq += 1;
  }
  return name;
}

/** YAML frontmatter; every value is JSON-quoted so colons / quotes / newlines stay valid. */
export function buildFrontmatter(meta = {}) {
  const order = ['title', 'url', 'clippedAt', 'source'];
  const lines = ['---'];
  for (const key of order) {
    const value = meta[key];
    if (value === undefined || value === null || value === '') continue;
    lines.push(`${key}: ${JSON.stringify(String(value))}`);
  }
  for (const [key, value] of Object.entries(meta)) {
    if (order.includes(key)) continue;
    if (value === undefined || value === null || value === '') continue;
    lines.push(`${key}: ${JSON.stringify(String(value))}`);
  }
  lines.push('---');
  return lines.join('\n');
}

export function buildClipMarkdown({ title, url, clippedAt, source, body }) {
  const frontmatter = buildFrontmatter({ title, url, clippedAt, source });
  const content = String(body || '').trim();
  return `${frontmatter}\n\n# ${String(title || '').trim() || 'Untitled'}\n\n${content}\n`;
}

export function excerptOf(text, maxLength = 160) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength - 1)}…`;
}

/** Prepend an entry to the index and keep only the newest `limit` items. */
export function appendIndexEntry(entries, entry, limit = INDEX_LIMIT) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  const deduped = list.filter((e) => e.file !== entry.file);
  return [entry, ...deduped].slice(0, Math.max(1, limit));
}

async function atomicWriteJson(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, filePath);
}

export class ClipStore {
  constructor({ outputDir, indexLimit = INDEX_LIMIT, now = () => new Date() }) {
    if (!outputDir) throw new Error('ClipStore requires outputDir');
    this.outputDir = outputDir;
    this.indexLimit = indexLimit;
    this.now = now;
    this.indexPath = join(outputDir, INDEX_FILE);
  }

  async ensureDir() {
    await mkdir(this.outputDir, { recursive: true });
  }

  async readIndex() {
    if (!existsSync(this.indexPath)) return [];
    try {
      const raw = await readFile(this.indexPath, 'utf-8');
      const parsed = JSON.parse(raw);
      const clips = Array.isArray(parsed) ? parsed : parsed?.clips;
      return Array.isArray(clips) ? clips.filter((e) => e && typeof e.file === 'string') : [];
    } catch {
      return [];
    }
  }

  async list() {
    return this.readIndex();
  }

  async saveClip({ title, url, body, clippedAt, source }) {
    await this.ensureDir();
    const when = clippedAt ? new Date(clippedAt) : this.now();
    const taken = new Set(await this.listFileNames());
    const slug = slugForClip({ title, url });
    const file = buildFileName({ date: when, slug, taken });
    const filePath = join(this.outputDir, file);
    const finalTitle = String(title || '').trim() || domainOf(url) || 'Untitled';
    const markdown = buildClipMarkdown({
      title: finalTitle,
      url,
      clippedAt: when.toISOString(),
      source,
      body
    });
    await writeFile(filePath, markdown, { mode: 0o600 });

    const entry = {
      file,
      title: finalTitle,
      url: String(url || ''),
      clippedAt: when.toISOString(),
      source: source || 'clip',
      bytes: Buffer.byteLength(markdown, 'utf8'),
      excerpt: excerptOf(body, 160)
    };
    const index = appendIndexEntry(await this.readIndex(), entry, this.indexLimit);
    await atomicWriteJson(this.indexPath, { version: 1, updatedAt: when.toISOString(), clips: index });
    return { entry, filePath, markdown };
  }

  /** File names currently present in the output dir (used for collision suffixes). */
  async listFileNames() {
    const { readdir } = await import('node:fs/promises');
    try {
      const names = await readdir(this.outputDir);
      return names.filter((n) => n.endsWith('.md'));
    } catch {
      return [];
    }
  }

  async readClip(file) {
    const filePath = join(this.outputDir, file);
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('不是文件');
    return readFile(filePath, 'utf-8');
  }
}
