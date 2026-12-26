import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { getWorkspaceSourceEntries } from '../../../../../config/workspace-source-entries.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '../../..');
const REPO_ROOT = resolve(PKG_ROOT, '../..');
const SRC_ROOT = resolve(PKG_ROOT, 'src');

const EXPORTS_MAP = new Map(
  getWorkspaceSourceEntries(REPO_ROOT).map(({ specifier, sourceEntry }) => [
    specifier,
    sourceEntry,
  ])
);

async function measureClosure(name, source, { target = 'browser' } = {}) {
  const entry = resolve(PKG_ROOT, `__r2_codecs_entry_${name}.ts`);
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: source },
    format: 'esm',
    target,
    splitting: false,
    minify: true,
    metafile: true,
    external: ['react', 'react/*', 'react-dom', 'react-dom/*'],
    define: {
      'process.env.NODE_ENV': '"production"',
      __DEV__: 'false',
    },
    plugins: [
      {
        name: 'platejs-source-subpaths',
        setup(builder) {
          builder.onResolve({ filter: /^platejs(\/|$)/ }, ({ path }) => {
            const resolved = EXPORTS_MAP.get(path);
            return resolved ? { path: resolved } : null;
          });
        },
      },
    ],
  });

  if (!result.success) {
    throw new Error(
      `Build failed for ${name}:\n${result.logs.map((l) => l.message).join('\n')}`
    );
  }

  let rawBytes = 0;
  let gzipBytes = 0;
  for (const out of result.outputs) {
    const buf = Buffer.from(await out.arrayBuffer());
    rawBytes += buf.length;
    gzipBytes += gzipSync(buf, { level: 9 }).length;
  }

  const inputs = {};
  let parse5Bytes = 0;
  let authoredBytes = 0;
  const parse5Files = [];
  const authoredFiles = [];

  for (const [rawPath, info] of Object.entries(result.metafile.inputs)) {
    const abs = resolve(rawPath);
    if (abs === entry) continue;
    const rel = relative(REPO_ROOT, abs);
    const bytes = info.bytes ?? 0;
    inputs[rel] = bytes;
    if (/(?:^|\/)parse5(?:\/|$)/.test(rel)) {
      parse5Bytes += bytes;
      parse5Files.push(rel);
    }
    if (rel.startsWith('packages/platejs/src/authored/')) {
      authoredBytes += bytes;
      authoredFiles.push(rel);
    }
  }

  return {
    name,
    rawBytes,
    gzipBytes,
    gzipKiB: Number((gzipBytes / 1024).toFixed(2)),
    parse5Bytes,
    parse5Files,
    authoredBytes,
    authoredFiles,
    inputs,
  };
}

function countLoc(dir) {
  let lines = 0;
  let files = 0;
  const walk = (cur) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = resolve(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === '__mocks__') continue;
        walk(full);
      } else if (
        /\.(?:ts|tsx)$/.test(entry.name) &&
        !/\.(?:spec|test)\./.test(entry.name)
      ) {
        files += 1;
        lines += readFileSync(full, 'utf-8').split('\n').length;
      }
    }
  };
  walk(dir);
  return { files, lines };
}

const RICH_BASE_SRC = `
import { createEditor } from 'platejs/core';
import { Plate, PlateView } from 'platejs/react';
import { LinearHistoryPlugin } from 'platejs/history';
import {
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin,
  LinkPlugin,
  CodeBlockPlugin,
  ListPlugin,
} from 'platejs';
export {
  createEditor, Plate, PlateView, LinearHistoryPlugin,
  ParagraphPlugin, HeadingPlugin, BlockquotePlugin,
  BoldPlugin, ItalicPlugin, UnderlinePlugin, StrikethroughPlugin, CodePlugin,
  LinkPlugin, CodeBlockPlugin, ListPlugin,
};
`;

const RICH_PLUS_BROWSER_HTML_SRC = `
${RICH_BASE_SRC}
import { BrowserHtmlPlugin } from 'platejs/html';
export { BrowserHtmlPlugin };
`;

const RICH_PLUS_BROWSER_HTML_RECOVERY_SRC = `
${RICH_PLUS_BROWSER_HTML_SRC}
import { HtmlPasteRecoveryPlugin } from 'platejs/html';
export { HtmlPasteRecoveryPlugin };
`;

const RICH_PLUS_HTML_SRC = `
${RICH_BASE_SRC}
import { HtmlPlugin } from 'platejs/html';
export { HtmlPlugin };
`;

const RICH_PLUS_WORD_PASTE_SRC = `
${RICH_PLUS_HTML_SRC}
import { WordPastePlugin } from 'platejs/docx/paste';
export { WordPastePlugin };
`;

const HTML_STANDALONE_SRC = `
export {
  HtmlPlugin,
  parseHtml,
  serializeHtml,
  compileHtmlToNodes,
  serializeNodesToHtml,
  htmlParse,
  htmlParseDocument,
  htmlParseSlice,
  htmlSerialize,
  htmlDeserialize,
} from 'platejs/html';
`;

const HTML_PLUGIN_ONLY_SRC = `
export { HtmlPlugin } from 'platejs/html';
`;

const MATH_BROWSER_SRC = `
export * from 'platejs/math';
`;

const DATABASE_BROWSER_SRC = `
export * from 'platejs/database';
`;

const HTML_SERVER_SRC = `
export * from 'platejs/html/server';
`;

const closures = await Promise.all([
  measureClosure('rich-base', RICH_BASE_SRC),
  measureClosure('rich-plus-browser-html', RICH_PLUS_BROWSER_HTML_SRC),
  measureClosure(
    'rich-plus-browser-html-recovery',
    RICH_PLUS_BROWSER_HTML_RECOVERY_SRC
  ),
  measureClosure('rich-plus-html', RICH_PLUS_HTML_SRC),
  measureClosure('rich-plus-word-paste', RICH_PLUS_WORD_PASTE_SRC),
  measureClosure('html-standalone', HTML_STANDALONE_SRC),
  measureClosure('html-plugin-only', HTML_PLUGIN_ONLY_SRC),
  measureClosure('math-browser', MATH_BROWSER_SRC),
  measureClosure('database-browser', DATABASE_BROWSER_SRC),
  measureClosure('html-server-node', HTML_SERVER_SRC, { target: 'node' }),
]);

const byName = Object.fromEntries(closures.map((c) => [c.name, c]));
const browserHtmlIncrementBytes =
  byName['rich-plus-browser-html'].gzipBytes - byName['rich-base'].gzipBytes;
const browserRecoveryIncrementBytes =
  byName['rich-plus-browser-html-recovery'].gzipBytes -
  byName['rich-base'].gzipBytes;
const htmlIncrementBytes =
  byName['rich-plus-html'].gzipBytes - byName['rich-base'].gzipBytes;
const wordPasteIncrementBytes =
  byName['rich-plus-word-paste'].gzipBytes - byName['rich-base'].gzipBytes;

const addedByHtml = Object.entries(byName['rich-plus-html'].inputs)
  .filter(([file]) => !(file in byName['rich-base'].inputs))
  .sort((a, b) => b[1] - a[1]);

const htmlLoc = countLoc(resolve(SRC_ROOT, 'html'));
const interchangeLoc = countLoc(resolve(SRC_ROOT, 'interchange'));

const summary = {
  loc: {
    html: htmlLoc,
    interchange: interchangeLoc,
  },
  increments: {
    richBrowserHtmlIncrementKiB: Number(
      (browserHtmlIncrementBytes / 1024).toFixed(2)
    ),
    richBrowserHtmlIncrementBytes: browserHtmlIncrementBytes,
    richBrowserRecoveryIncrementKiB: Number(
      (browserRecoveryIncrementBytes / 1024).toFixed(2)
    ),
    richBrowserRecoveryIncrementBytes: browserRecoveryIncrementBytes,
    richHtmlIncrementKiB: Number((htmlIncrementBytes / 1024).toFixed(2)),
    richHtmlIncrementBytes: htmlIncrementBytes,
    richFullRecoveryIncrementKiB: Number(
      (wordPasteIncrementBytes / 1024).toFixed(2)
    ),
    richFullRecoveryIncrementBytes: wordPasteIncrementBytes,
  },
  closures: closures.map((c) => ({
    name: c.name,
    rawBytes: c.rawBytes,
    gzipBytes: c.gzipBytes,
    gzipKiB: c.gzipKiB,
    parse5Bytes: c.parse5Bytes,
    authoredBytes: c.authoredBytes,
    parse5Files: c.parse5Files,
    authoredFiles: c.authoredFiles,
  })),
  topAddedByHtml: addedByHtml.slice(0, 25).map(([file, bytes]) => ({
    file,
    bytes,
  })),
};

console.log(JSON.stringify(summary, null, 2));
