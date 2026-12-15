import {
  createEditor,
  createKit,
  type PluginHandle,
} from '../../../packages/platejs/src/vnext/core/index';
import * as docxMod from '../../../packages/platejs/src/vnext/docx/index';
import * as aiMod from '../../../packages/platejs/src/vnext/features/ai/index';
import * as basicMod from '../../../packages/platejs/src/vnext/features/basic/index';
import * as boardMod from '../../../packages/platejs/src/vnext/features/board/index';
import * as commentsMod from '../../../packages/platejs/src/vnext/features/comments/index';
import * as databaseMod from '../../../packages/platejs/src/vnext/features/database/index';
import * as dndMod from '../../../packages/platejs/src/vnext/features/dnd/index';
import * as inkMod from '../../../packages/platejs/src/vnext/features/ink/index';
import * as lockMod from '../../../packages/platejs/src/vnext/features/lock/index';
import * as mathMod from '../../../packages/platejs/src/vnext/features/math/index';
import * as tableMod from '../../../packages/platejs/src/vnext/features/table/index';
import * as htmlMod from '../../../packages/platejs/src/vnext/html/index';
import * as mdMod from '../../../packages/platejs/src/vnext/markdown/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

const JS_SCHEME = ['java', 'script:'].join('');
const JS_XSS_URL = `${JS_SCHEME}alert(1)`;
const JS_XSS_URL_2 = `${JS_SCHEME}alert(2)`;

export const featureCodecsTests: SuiteCases = [
  [
    'Markdown codec round-trips headings, marks, links, code blocks and strips XSS URLs',
    () => {
      const doc = {
        children: [
          { children: [{ text: 'Heading One' }], type: 'h1' },
          {
            children: [
              { text: 'Normal ' },
              { bold: true, text: 'bold' },
              { text: ' ' },
              { italic: true, text: 'italic' },
              { text: ' ' },
              {
                children: [{ text: 'Safe' }],
                type: 'link',
                url: 'https://platejs.org',
              },
              { text: ' ' },
              {
                children: [{ text: 'Bad1' }],
                type: 'link',
                url: JS_XSS_URL,
              },
              { text: ' ' },
              {
                children: [{ text: 'Bad2' }],
                type: 'link',
                url: 'vbscript:msgbox(1)',
              },
            ],
            type: 'paragraph',
          },
          {
            children: [{ text: 'const x = 42;' }],
            lang: 'ts',
            type: 'code-block',
          },
        ],
      };

      const mdOut = mdMod.serializeMarkdown(doc);
      assert(
        mdOut.includes('# Heading One') &&
          mdOut.includes('**bold**') &&
          mdOut.includes('https://platejs.org') &&
          mdOut.includes('const x = 42;'),
        `Markdown serialize missing expected constructs: ${mdOut}`
      );
      assert(
        !mdOut.toLowerCase().includes(JS_SCHEME) &&
          !mdOut.toLowerCase().includes('vbscript:'),
        `Markdown serialize leaked unsafe URL scheme: ${mdOut}`
      );

      const parsed = mdMod.deserializeMarkdown(mdOut);
      assert(
        Array.isArray(parsed) && parsed.length >= 3,
        `Markdown deserialize failed: ${JSON.stringify(parsed)}`
      );
    },
  ],
  [
    'HTML codec round-trips rich nodes and sanitizes script tags, event handlers, and javascript: URLs',
    () => {
      const htmlOut = htmlMod.serializeNodesToHtml([
        { children: [{ text: 'Title' }], type: 'h1' },
        {
          children: [
            { text: 'Click ' },
            {
              children: [{ text: 'Safe' }],
              type: 'link',
              url: 'https://platejs.org',
            },
            { text: ' ' },
            {
              children: [{ text: 'Evil' }],
              type: 'link',
              url: JS_XSS_URL,
            },
          ],
          type: 'paragraph',
        },
      ]);
      assert(
        htmlOut.includes('https://platejs.org') &&
          !htmlOut.toLowerCase().includes(JS_SCHEME),
        `HTML serialize leaked XSS URL: ${htmlOut}`
      );

      const hostile = `<h1>Title</h1><script>alert(1)</script><p><a href="${JS_XSS_URL_2}" onclick="evil()">Bad</a><strong onerror="x()">Safe</strong></p>`;
      const parsed = htmlMod.compileHtmlToNodes(hostile);
      const reserialized = htmlMod.serializeNodesToHtml(parsed);
      assert(
        !reserialized.toLowerCase().includes('<script') &&
          !reserialized.toLowerCase().includes(JS_SCHEME) &&
          !reserialized.toLowerCase().includes('onclick') &&
          reserialized.includes('Safe'),
        `HTML parse/serialize leaked hostile content: ${reserialized}`
      );
    },
  ],
  [
    'DOCX codec emits valid WordprocessingML tables, escapes XML entities, and strips illegal XML control characters',
    () => {
      const xml = docxMod.exportDocxXml({
        children: [
          p('Clean \u0000\u0008 <tag> & "quote"'),
          {
            children: [
              {
                children: [
                  { children: [p('A1')], type: 'td' },
                  { children: [p('B1')], type: 'td' },
                ],
                type: 'tr',
              },
            ],
            type: 'table',
          },
        ],
      });
      assert(
        xml.includes('<w:tbl>') &&
          xml.includes('<w:tr>') &&
          xml.includes('<w:tc>') &&
          xml.includes('&lt;tag&gt;') &&
          xml.includes('&amp;') &&
          !xml.includes('\u0000') &&
          !xml.includes('\u0008'),
        `DOCX XML output invalid: ${xml.slice(0, 300)}`
      );
    },
  ],
  [
    'All 10 feature domains export nominal PluginHandles, compile into one Kit, and execute transactions cleanly',
    () => {
      const domains = {
        ai: aiMod,
        basic: basicMod,
        board: boardMod,
        comments: commentsMod,
        database: databaseMod,
        dnd: dndMod,
        ink: inkMod,
        lock: lockMod,
        math: mathMod,
        table: tableMod,
      };
      const allPlugins: Array<PluginHandle<any, any, any, any, any, any>> = [];
      for (const [name, mod] of Object.entries(domains)) {
        const handles = Object.values(mod).filter(
          (v): v is PluginHandle<any, any, any, any, any, any> =>
            typeof v === 'object' &&
            v !== null &&
            typeof (v as { key?: unknown }).key === 'string' &&
            typeof (v as { configure?: unknown }).configure === 'function'
        );
        assert(
          handles.length > 0,
          `Feature domain "${name}" exported 0 PluginHandles`
        );
        allPlugins.push(...handles);
      }

      const kit = createKit(allPlugins);
      const ed = createEditor(kit, { children: [p('Hello 10 domains')] });
      const committed = ed.tx((tx) => tx.insertText([0, 0], 16, ' ready'));
      assert(
        committed !== null &&
          textOf(ed.read.value()) === 'Hello 10 domains ready',
        `Combined 10-domain kit tx failed: "${textOf(ed.read.value())}"`
      );
    },
  ],
];
