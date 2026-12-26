import { performance } from 'node:perf_hooks';

import { GlobalRegistrator } from '@happy-dom/global-registrator';

import {
  BrowserHtmlPlugin,
  HtmlPlugin,
  htmlParseSlice,
  parseBrowserHtml,
  parseHtml,
} from '../../../src/html';
import {
  BlockquotePlugin,
  BoldPlugin,
  CodeBlockPlugin,
  CodePlugin,
  HeadingPlugin,
  ItalicPlugin,
  LinkPlugin,
  ListPlugin,
  ParagraphPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  childrenGet,
  createEditor,
  insertClipboardData,
  isElementNode,
  isTextNode,
  type Descendant,
} from '../../../src/subpaths/root';

function buildRich200BlockHtml(): {
  readonly blockCount: number;
  readonly html: string;
} {
  const parts: string[] = [];
  let blockCount = 0;
  for (let i = 0; i < 40; i += 1) {
    parts.push(`<h2>Section ${i}: Overview &amp; Details</h2>`);
    blockCount += 1;
    parts.push(
      `<p>Paragraph ${i} with <strong>bold text</strong>, <em>italic phrase</em>, <u>underlined</u>, <s>struck</s>, <code>inlineCode(${i})</code>, and <a href="https://example.com/doc/${i}">reference link ${i}</a>.</p>`
    );
    blockCount += 1;
    parts.push(
      `<blockquote><p>Quoted insight ${i} carrying <strong>emphasis</strong> and context for block verification.</p></blockquote>`
    );
    blockCount += 1;
    parts.push(
      `<p>Second prose paragraph ${i} with multiple sentences to model realistic clipboard paste traffic from web pages and knowledge bases.</p>`
    );
    blockCount += 1;
    parts.push(
      `<pre><code>const block_${i} = ${i} * 2;\nconsole.log(block_${i});</code></pre>`
    );
    blockCount += 1;
  }
  return { blockCount, html: `<div>${parts.join('')}</div>` };
}

function collectText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const n of nodes) {
    if (isTextNode(n)) out += n.text;
    else if (isElementNode(n)) out += collectText(n.children);
  }
  return out;
}

function percentile(sorted: readonly number[], p: number): number {
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx].toFixed(3));
}

function measure(
  label: string,
  warmups: number,
  rounds: number,
  fn: () => void
) {
  for (let i = 0; i < warmups; i += 1) fn();
  const times: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return {
    label,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    min: percentile(times, 0),
    max: percentile(times, 100),
    rounds,
  };
}

const { blockCount, html } = buildRich200BlockHtml();
const plugins = [
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  CodeBlockPlugin,
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin,
  LinkPlugin,
  HtmlPlugin,
];
const pluginsWithList = [...plugins, ListPlugin];

// Verify zero content loss upfront
const verifyEditor = createEditor({ plugins });
const sliceRes = htmlParseSlice(verifyEditor, html, { lossPolicy: 'allow' });
if (!sliceRes.ok) {
  throw new Error(
    `Slice parse failed: ${JSON.stringify(sliceRes.diagnostics)}`
  );
}
const textLen = collectText(sliceRes.slice.content).length;
if (sliceRes.slice.content.length < blockCount || textLen < 5000) {
  throw new Error(
    `Content loss detected: got ${sliceRes.slice.content.length} blocks (expected >= ${blockCount}), textLen=${textLen}`
  );
}

const editorForSlice = createEditor({ plugins });
const editorForListSlice = createEditor({ plugins: pluginsWithList });
const browserPlugins = plugins.map((p) =>
  p === HtmlPlugin ? BrowserHtmlPlugin : p
);
let registeredDom = false;
if (typeof (globalThis as Record<string, unknown>).DOMParser !== 'function') {
  GlobalRegistrator.register();
  registeredDom = true;
}

const browserCheck = parseBrowserHtml(html, { lossPolicy: 'allow' });
if (
  !browserCheck.ok ||
  browserCheck.document.children.length < blockCount ||
  collectText(browserCheck.document.children).length !== textLen
) {
  throw new Error(
    `BrowserHtmlPlugin parity mismatch: ok=${browserCheck.ok} blocks=${browserCheck.ok ? browserCheck.document.children.length : 0}`
  );
}

const results = [
  measure('parseHtml(200-blocks)', 3, 25, () => {
    const r = parseHtml(html, { plugins, lossPolicy: 'allow' });
    if (!r.ok || r.document.children.length < blockCount) {
      throw new Error('parseHtml content loss');
    }
  }),
  measure('parseBrowserHtml(200-blocks)', 3, 25, () => {
    const r = parseBrowserHtml(html, { lossPolicy: 'allow' });
    if (!r.ok || r.document.children.length < blockCount) {
      throw new Error('parseBrowserHtml content loss');
    }
  }),
  measure('htmlParseSlice(200-blocks, rich)', 3, 25, () => {
    const r = htmlParseSlice(editorForSlice, html, { lossPolicy: 'allow' });
    if (!r.ok || r.slice.content.length < blockCount) {
      throw new Error('htmlParseSlice content loss');
    }
  }),
  measure('htmlParseSlice(200-blocks, rich+list)', 3, 25, () => {
    const r = htmlParseSlice(editorForListSlice, html, { lossPolicy: 'allow' });
    if (!r.ok || r.slice.content.length < blockCount) {
      throw new Error('htmlParseSlice+list content loss');
    }
  }),
  measure('insertClipboardData(200-blocks, rich)', 3, 15, () => {
    const ed = createEditor({ plugins });
    const dt = {
      getData: (mime: string) => (mime === 'text/html' ? html : ''),
      types: ['text/html'],
    };
    const ok = insertClipboardData(ed, dt);
    if (!ok || childrenGet(ed).length < blockCount) {
      throw new Error('insertClipboardData content loss');
    }
  }),
  measure('insertClipboardData(200-blocks, browser-html)', 3, 15, () => {
    const ed = createEditor({ plugins: browserPlugins });
    const dt = {
      getData: (mime: string) => (mime === 'text/html' ? html : ''),
      types: ['text/html'],
    };
    const ok = insertClipboardData(ed, dt);
    if (!ok || childrenGet(ed).length < blockCount) {
      throw new Error('insertClipboardData(browser-html) content loss');
    }
  }),
];

if (registeredDom) {
  await GlobalRegistrator.unregister();
}

console.log(
  JSON.stringify(
    {
      blockCount,
      htmlBytes: Buffer.byteLength(html),
      verifiedBlocks: sliceRes.slice.content.length,
      verifiedTextLen: textLen,
      results,
    },
    null,
    2
  )
);
