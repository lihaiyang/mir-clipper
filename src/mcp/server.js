import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { homedir } from 'node:os';
import { SettingsStore, resolveDataDir } from '../shared/settings.js';
import { ClipStore } from '../shared/clip-store.js';
import { extractArticle } from '../shared/extract.js';
import { fetchPageHtml, normalizeUrl } from '../main/fetch-page.js';

function textResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2) }]
  };
}

export function createClipperMcpServer({ dataDir, home = homedir() } = {}) {
  const settingsStore = new SettingsStore({ dataDir: resolveDataDir({ home, explicitDir: dataDir }), home });
  const server = new McpServer({ name: 'mir-clipper', version: '0.1.0' });

  const clipStore = async () => {
    await settingsStore.load();
    return new ClipStore({ outputDir: settingsStore.resolveOutputDir() });
  };

  server.tool(
    'clip_url',
    '抓取一个 http/https 网页，提取正文并保存为 Markdown 剪藏（写入配置的剪藏目录与 index.json）。',
    {
      url: z.string().describe('要剪藏的网页 URL'),
      title: z.string().optional().describe('可选：覆盖自动识别的标题')
    },
    async ({ url, title }) => {
      try {
        const target = normalizeUrl(url);
        const page = await fetchPageHtml(target);
        const article = extractArticle({ html: page.html, url: page.url, title: title || '' });
        if (!article.markdown) throw new Error('未能从该页面提取到正文');
        const saved = await (await clipStore()).saveClip({
          title: article.title,
          url: article.url,
          body: article.markdown,
          source: 'mcp-clip-url',
          clippedAt: new Date().toISOString()
        });
        return textResult({ ok: true, clip: saved.entry, strategy: article.strategy });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'list_clips',
    '列出最近的网页剪藏（读取剪藏目录的 index.json，最新在前）。',
    {
      limit: z.number().int().min(1).max(200).optional().describe('返回条数，默认 20')
    },
    async ({ limit }) => {
      try {
        const clips = await (await clipStore()).list();
        return textResult({ ok: true, count: clips.length, clips: clips.slice(0, limit ?? 20) });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'read_clip',
    '读取某个剪藏 Markdown 文件的完整内容（按 index.json 里的文件名）。',
    {
      file: z.string().describe('剪藏文件名，例如 2026-01-02-example-com.md')
    },
    async ({ file }) => {
      try {
        const name = String(file || '').trim();
        if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
          throw new Error('非法的剪藏文件名');
        }
        const markdown = await (await clipStore()).readClip(name);
        return textResult({ ok: true, file: name, markdown });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}

const isEntryPoint = (() => {
  try {
    return process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  const server = createClipperMcpServer();
  await server.connect(new StdioServerTransport());
}
