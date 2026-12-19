/**
 * Plugin settings store: JSON file in the plugin data dir, written atomically
 * with 0600 permissions. Values returned to the renderer are redacted
 * (absolute home paths collapse to `~/...`, unknown keys are dropped).
 */

import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';

export const PLUGIN_ID = 'mir-clipper';
export const SETTINGS_FILE = 'settings.json';
export const DEFAULT_CLIPS_SUBDIR = join('.mir', 'clips');

export const DEFAULT_SETTINGS = Object.freeze({
  /** Empty string = default (`~/.mir/clips`). `~` is expanded on read. */
  outputDir: '',
  /** Dispatch the clip to a Mirai background session for summary / archiving. */
  dispatchToMir: true,
  /** Extract the article body automatically when the user has no text selected. */
  autoExtractWhenNoSelection: true
});

const ALLOWED_KEYS = Object.keys(DEFAULT_SETTINGS);

/**
 * Keep only known keys, coerce types, drop anything secret-looking.
 * Unknown keys (including `apiKey` / `token` / `password`) are discarded.
 */
export function sanitizeSettings(input) {
  const out = {};
  const src = input && typeof input === 'object' ? input : {};
  for (const key of ALLOWED_KEYS) {
    if (!(key in src)) continue;
    const value = src[key];
    if (typeof DEFAULT_SETTINGS[key] === 'boolean') {
      if (typeof value === 'boolean') out[key] = value;
      else if (value === 'true' || value === 'false') out[key] = value === 'true';
    } else {
      out[key] = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
    }
  }
  return out;
}

/** Replace a leading home directory with `~` (never leak an absolute local path to the UI). */
export function redactPath(targetPath, home = homedir()) {
  const value = String(targetPath || '').trim();
  if (!value) return '';
  if (!home) return value;
  const homeResolved = resolve(home);
  const resolved = resolve(expandHome(value, home));
  if (resolved === homeResolved) return '~';
  if (resolved.startsWith(`${homeResolved}${sep}`)) {
    return `~${resolved.slice(homeResolved.length)}`;
  }
  return value;
}

export function expandHome(targetPath, home = homedir()) {
  const value = String(targetPath || '').trim();
  if (!value) return '';
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2));
  return value;
}

/** Data dir for this plugin, derived from MIR's Electron userData dir. */
export function resolveDataDir({ userData, home = homedir(), explicitDir } = {}) {
  const explicit = String(explicitDir || process.env.MIR_CLIPPER_DATA_DIR || '').trim();
  if (explicit && !explicit.includes('${')) return resolve(explicit);
  const canonical = join(home, '.mir', 'plugins-data', PLUGIN_ID);
  if (existsSync(join(canonical, SETTINGS_FILE))) return resolve(canonical);
  if (userData) return resolve(join(userData, 'plugin-data', PLUGIN_ID));
  return resolve(canonical);
}

export class SettingsStore {
  constructor({ dataDir, home = homedir(), defaults = DEFAULT_SETTINGS } = {}) {
    if (!dataDir) throw new Error('SettingsStore requires dataDir');
    this.dataDir = resolve(dataDir);
    this.home = home;
    this.filePath = join(this.dataDir, SETTINGS_FILE);
    this.defaults = { ...defaults };
    this.settings = { ...defaults };
  }

  get() {
    return { ...this.settings };
  }

  async load() {
    if (!existsSync(this.filePath)) {
      this.settings = { ...this.defaults };
      return this.get();
    }
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf-8'));
      this.settings = { ...this.defaults, ...sanitizeSettings(parsed) };
    } catch {
      this.settings = { ...this.defaults };
    }
    return this.get();
  }

  async save(patch = {}) {
    const merged = { ...this.settings, ...sanitizeSettings(patch) };
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, this.filePath);
    this.settings = merged;
    return this.get();
  }

  /** Absolute directory where clip markdown files are written. */
  resolveOutputDir() {
    const configured = expandHome(this.settings.outputDir, this.home);
    if (configured) return resolve(configured);
    return join(this.home, DEFAULT_CLIPS_SUBDIR);
  }

  /** Renderer-facing view: paths redacted to `~/...`. */
  toPublic() {
    return {
      settings: { ...this.settings },
      outputDir: redactPath(this.resolveOutputDir(), this.home),
      dataDir: redactPath(this.dataDir, this.home)
    };
  }
}
