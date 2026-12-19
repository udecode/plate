import {
  createEditor,
  createKit,
  type ElementNode,
  type PluginHandle,
} from '../../../packages/platejs/src/core/index';
import * as docxExportMod from '../../../packages/platejs/src/docx/export/index';
import * as docxMod from '../../../packages/platejs/src/docx/index';
import { parseStrictZipArchive } from '../../../packages/platejs/src/docx/internal/zipCodec.internal';
import * as aiMod from '../../../packages/platejs/src/features/ai/index';
import * as basicMod from '../../../packages/platejs/src/features/basic/index';
import * as boardMod from '../../../packages/platejs/src/features/board/index';
import * as commentsMod from '../../../packages/platejs/src/features/comments/index';
import * as databaseMod from '../../../packages/platejs/src/features/database/index';
import * as dndMod from '../../../packages/platejs/src/features/dnd/index';
import * as inkMod from '../../../packages/platejs/src/features/ink/index';
import * as lockMod from '../../../packages/platejs/src/features/lock/index';
import * as mathMod from '../../../packages/platejs/src/features/math/index';
import * as tableMod from '../../../packages/platejs/src/features/table/index';
import * as htmlMod from '../../../packages/platejs/src/html/index';
import * as mdMod from '../../../packages/platejs/src/markdown/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

const JS_SCHEME = ['java', 'script:'].join('');
const JS_XSS_URL = `${JS_SCHEME}alert(1)`;
const JS_XSS_URL_2 = `${JS_SCHEME}alert(2)`;

export const featureCodecsTests: SuiteCases = [
  [
    'Markdown codec round-trips headings, marks, inline backtick code, images, links, code blocks and strips XSS URLs',
    () => {
      const doc = {
        children: [
          { children: [{ text: 'Heading One' }], type: 'h1' },
          {
            children: [
              { text: 'Normal ' },
              { bold: true, text: 'bold' },
              { text: ' ' },
              { code: true, text: 'a`b' },
              { text: ' ' },
              {
                alt: 'Logo',
                children: [{ text: '' }],
                type: 'img',
                url: 'https://platejs.org/logo.png',
              },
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
          mdOut.includes('``a`b``') &&
          mdOut.includes('![Logo](https://platejs.org/logo.png)') &&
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
      const para = parsed[1];
      const codeLeaf = para.children.find(
        (c) => 'code' in c && c.code === true
      );
      const imgNode = para.children.find(
        (c) => 'type' in c && c.type === 'img'
      );
      assert(
        codeLeaf && 'text' in codeLeaf && codeLeaf.text === 'a`b',
        `Inline code with backtick failed round-trip: ${JSON.stringify(para.children)}`
      );
      assert(
        imgNode &&
          'url' in imgNode &&
          imgNode.url === 'https://platejs.org/logo.png' &&
          'alt' in imgNode &&
          imgNode.alt === 'Logo',
        `Markdown image failed round-trip: ${JSON.stringify(para.children)}`
      );

      // Backslash-escaped bracket MUST NOT allow URL-hijack and pathological bracket input stays linear
      const escImg = mdMod.deserializeMarkdown(
        '![a\\]b](https://safe.test)'
      )[0];
      const escImgNode = escImg.children[0] as ElementNode;
      assert(
        escImgNode.type === 'img' &&
          escImgNode.alt === 'a]b' &&
          escImgNode.url === 'https://safe.test',
        `Escaped bracket image failed: ${JSON.stringify(escImg)}`
      );
      const t0 = performance.now();
      mdMod.deserializeMarkdown(`${'![a'.repeat(15_000)}]`);
      assert(
        performance.now() - t0 < 500,
        'Pathological bracket Markdown input triggered quadratic blowup'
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
    'DOCX codec emits full OOXML colSpan (<w:gridSpan>) + rowSpan (<w:vMerge>) tables, strips illegal XML chars, and importDocxHtml strips Word conditionals and XSS',
    async () => {
      const exported = await docxExportMod.exportDocx(
        {
          children: [
            p('Clean \u0000\u0008 <tag> & "quote"'),
            {
              children: [
                {
                  children: [
                    {
                      children: [p('H1')],
                      colSpan: 2,
                      header: true,
                      type: 'tableCell',
                    },
                  ],
                  type: 'tableRow',
                },
                {
                  children: [
                    {
                      children: [p('Merged')],
                      rowSpan: 2,
                      type: 'tableCell',
                    },
                    { children: [p('R1C2')], type: 'tableCell' },
                  ],
                  type: 'tableRow',
                },
                {
                  children: [{ children: [p('R2C2')], type: 'tableCell' }],
                  type: 'tableRow',
                },
              ],
              type: 'table',
            },
          ],
        },
        {
          plugins: [basicMod.ParagraphPlugin, tableMod.TablePlugin],
          projection: 'accepted',
        }
      );
      assert(
        exported.ok,
        `DOCX exportDocx failed: ${JSON.stringify(exported.diagnostics)}`
      );
      const archive = parseStrictZipArchive(
        new Uint8Array(await exported.blob.arrayBuffer())
      );
      const docEntry = archive.entries.find(
        (entry) => entry.filename === 'word/document.xml'
      );
      assert(docEntry, 'DOCX archive missing word/document.xml');
      const xml = new TextDecoder().decode(await docEntry.getData());
      assert(
        xml.includes('<w:tbl>') &&
          xml.includes('<w:gridSpan w:val="2"/>') &&
          xml.includes('<w:vMerge w:val="restart"/>') &&
          (xml.includes('<w:vMerge w:val="continue"/>') ||
            xml.includes('<w:vMerge/>')) &&
          xml.includes('H1') &&
          xml.includes('R2C2') &&
          xml.includes('&lt;tag&gt;') &&
          xml.includes('&amp;') &&
          !xml.includes('\u0000') &&
          !xml.includes('\u0008'),
        `DOCX OOXML output invalid: ${xml.slice(0, 800)}`
      );

      const quickXml = docxMod.exportDocxXml({
        children: [p('Clean \u0000\u0008 <tag> & "quote"')],
      });
      assert(
        quickXml.includes('&lt;tag&gt;') &&
          quickXml.includes('&amp;') &&
          !quickXml.includes('\u0000') &&
          !quickXml.includes('\u0008'),
        `exportDocxXml output invalid: ${quickXml.slice(0, 500)}`
      );

      const wordHtml = `<!--[if gte mso 9]><xml><w:WordDocument/></xml><![endif]--><!--[if !mso]><!--><p>Revealed Content</p><!--<![endif]--><p>From Word</p><script>alert(1)</script><p><a href="${JS_XSS_URL}">Bad</a></p>`;
      const imported = docxMod.importDocxHtml(wordHtml);
      const importedText = textOf({ children: imported });
      assert(
        imported.length >= 1 &&
          importedText.includes('Revealed Content') &&
          importedText.includes('From Word') &&
          !importedText.includes('WordDocument') &&
          !htmlMod
            .serializeNodesToHtml(imported)
            .toLowerCase()
            .includes(JS_SCHEME),
        `importDocxHtml failed: ${JSON.stringify(imported)}`
      );
    },
  ],
  [
    'All 10 feature domains execute real domain commands and APIs end-to-end inside one combined Kit',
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
      const ed = createEditor(kit, {
        children: [p('First block'), p('Second block')],
      });

      // 1. basic: Heading + Bold
      basicMod.HeadingPlugin.of(ed).do.setHeading([0], 2);
      const h0 = ed.read.value().children[0] as ElementNode & {
        level?: number;
      };
      assert(
        h0.type === 'heading' && h0.level === 2,
        'basic HeadingPlugin.setHeading failed'
      );
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        })
      );
      basicMod.BoldPlugin.of(ed).do.toggle();
      assert(
        ed.read
          .value()
          .children[0].children.some((c) => 'bold' in c && c.bold === true),
        'basic BoldPlugin.toggleBold failed'
      );

      // 2. ai: proposeMarkdown + acceptProposal + exportContextMarkdown
      aiMod.AIPlugin.of(ed).do.proposeMarkdown({
        id: 'p1',
        insertAt: 2,
        markdown: 'AI generated paragraph',
      });
      assert(
        aiMod.AIPlugin.of(ed).api.getPendingProposal()?.id === 'p1',
        'ai proposeMarkdown failed'
      );
      assert(
        aiMod.AIPlugin.of(ed).do.acceptProposal(),
        'ai acceptProposal failed'
      );
      assert(
        aiMod.AIPlugin.of(ed)
          .api.exportContextMarkdown()
          .includes('AI generated paragraph'),
        'ai accepted proposal missing from markdown context'
      );

      // 3. board: upsertCard + moveCard + listCards
      boardMod.BoardPlugin.of(ed).do.upsertCard('b1', {
        height: 100,
        id: 'c1',
        label: 'Card 1',
        width: 200,
        x: 10,
        y: 20,
      });
      boardMod.BoardPlugin.of(ed).do.moveCard('b1', 'c1', 50, 60);
      const cards = boardMod.BoardPlugin.of(ed).api.listCards('b1');
      assert(
        cards.length === 1 && cards[0].x === 50 && cards[0].y === 60,
        `board moveCard failed: ${JSON.stringify(cards)}`
      );

      // 4. comments: addComment + getThread + listThreads
      commentsMod.CommentsPlugin.of(ed).do.addComment(
        [1, 0],
        'thr1',
        'Looks great'
      );
      assert(
        commentsMod.CommentsPlugin.of(ed).api.getThread('thr1')?.body ===
          'Looks great' &&
          commentsMod.CommentsPlugin.of(ed).api.listThreads().length === 1,
        'comments addComment/getThread failed'
      );

      // 5. database: upsertRow + getRow + listRows + deleteRow
      databaseMod.DatabasePlugin.of(ed).do.upsertRow('db1', 'r1', {
        status: 'done',
      });
      assert(
        databaseMod.DatabasePlugin.of(ed).api.listRows('db1').length === 1,
        'database upsertRow failed'
      );
      databaseMod.DatabasePlugin.of(ed).do.deleteRow('db1', 'r1');
      assert(
        databaseMod.DatabasePlugin.of(ed).api.listRows('db1').length === 0,
        'database deleteRow failed'
      );

      // 6. dnd: startDrag + dropBlock
      dndMod.DndPlugin.of(ed).do.startDrag([2]);
      dndMod.DndPlugin.of(ed).do.dropBlock(1);
      assert(
        textOf({ children: [ed.read.value().children[1]] }) ===
          'AI generated paragraph',
        `dnd dropBlock did not reorder block: ${textOf(ed.read.value())}`
      );

      // 7. ink: addStroke + listStrokes + removeStroke
      inkMod.InkPlugin.of(ed).do.addStroke('canvas1', {
        color: '#000',
        id: 'st1',
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
        width: 2,
      });
      assert(
        inkMod.InkPlugin.of(ed).api.listStrokes('canvas1').length === 1,
        'ink addStroke failed'
      );
      inkMod.InkPlugin.of(ed).do.removeStroke('canvas1', 'st1');
      assert(
        inkMod.InkPlugin.of(ed).api.listStrokes('canvas1').length === 0,
        'ink removeStroke failed'
      );

      // 8. math: insertEquation + updateEquation
      mathMod.MathPlugin.of(ed).do.insertEquation(3, 'E=mc^2');
      mathMod.MathPlugin.of(ed).do.updateEquation([3], 'a^2+b^2=c^2');
      assert(
        (ed.read.value().children[3] as ElementNode & { tex?: string }).tex ===
          'a^2+b^2=c^2',
        'math insertEquation/updateEquation failed'
      );

      // 9. table: TableMap + deleteRow
      const tableIdx = ed.read.value().children.length;
      ed.tx((tx) =>
        tx.insertNodes([], tableIdx, [
          {
            children: [
              {
                children: [
                  { children: [p('A1')], type: 'td' },
                  { children: [p('B1')], type: 'td' },
                ],
                type: 'tr',
              },
              {
                children: [
                  { children: [p('A2')], type: 'td' },
                  { children: [p('B2')], type: 'td' },
                ],
                type: 'tr',
              },
            ],
            type: 'table',
          },
        ])
      );
      const tBefore = ed.read.value().children[tableIdx];
      assert(
        tableMod.TablePlugin.of(ed).api.getMap(tBefore).height === 2,
        'table TableMap.get failed'
      );
      assert(
        tableMod.TablePlugin.of(ed).do.deleteRow([tableIdx], 1),
        'table deleteRow failed'
      );
      assert(
        tableMod.TablePlugin.of(ed).api.getMap(
          ed.read.value().children[tableIdx]
        ).height === 1,
        'table deleteRow did not shrink table'
      );

      // 10. lock: lockPath vetoes edit, unlockPath restores edit
      lockMod.LockPlugin.of(ed).do.lockPath([1]);
      assert(
        ed.tx((tx) => tx.insertText([1, 0], 0, 'X')) === null,
        'lock lockPath did not veto edit on locked block'
      );
      lockMod.LockPlugin.of(ed).do.unlockPath([1]);
      assert(
        ed.tx((tx) => tx.insertText([1, 0], 0, 'X')) !== null,
        'lock unlockPath did not restore editing'
      );
    },
  ],
];
