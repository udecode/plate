#!/usr/bin/env bun
import fc from 'fast-check';
import remarkGfm from 'remark-gfm';

import { documentChangeBetween } from '../../plitejs/src/core/change/document-change';
import {
  BaseParagraphPlugin,
  createEditor,
  definePlugin,
  type EditorDocumentValue,
  type PersistedDocument,
  schema,
} from '../src/core';
import {
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
} from '../src/features/basic-nodes';
import { BaseLinkPlugin } from '../src/features/link';
import { BaseListPlugin } from '../src/features/list';
import { BaseImagePlugin } from '../src/features/media';
import { BaseReferencePlugin } from '../src/features/reference';
import { BaseTablePlugin } from '../src/features/table';
import {
  createMarkdownBridgeCodec,
  MarkdownPlugin,
  parseMarkdown,
  parseMarkdownWithSpans,
  serializeMarkdown,
  serializeMarkdownPreservingSpans,
} from '../src/markdown';
import { createLocalOplog, memoryStorageAdapter } from '../src/sync/local';
import {
  acquireFolderAuthorityLock,
  assertCloudSafeReceipt,
  CANONICAL_AUTHORITY_LOCK_PATH,
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  inspectFrontmatterCloudSafe,
  isCloudSafeReceipt,
  memoryFileSystemAdapter,
  normalizeVaultPath,
  openWorkspaceFilesystemBridge,
  parseStrictFrontmatter,
  rebindDocumentIds,
  type VaultPath,
  verifyCloudSafeFile,
} from '../src/workspace';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const SEED = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const assert = (cond: boolean, message: string): void => {
  if (!cond) {
    throw new Error(`[markdown-bridge-invariants] ${message}`);
  }
};

const ExtraRootPlugin = definePlugin('extraRoot', {
  schema: {
    roots: {
      sidecar: schema.content.openBlocks({ default: { type: 'paragraph' } }),
    },
  },
});

const BRIDGE_PLUGINS = [
  MarkdownPlugin.configure({
    initialState: { remarkPlugins: [remarkGfm] },
  }),
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseCodePlugin,
  BaseImagePlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseTablePlugin,
  BaseReferencePlugin.configure({
    initialState: { markdownFormat: 'wikilink' },
  }),
  ExtraRootPlugin,
];

const createBridgeEditor = (
  initialValue?: EditorDocumentValue | PersistedDocument
) =>
  createEditor({
    initialValue: initialValue ?? {
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
    },
    plugins: BRIDGE_PLUGINS,
  });

// 1. Native wikilink / embed / CommonMark non-interference property check
const checkWikilinkDialectInvariants = (): void => {
  const safeToken = fc
    .string({ maxLength: 16, minLength: 1 })
    .filter(
      (s) =>
        s.trim() === s &&
        s.length > 0 &&
        /^[A-Za-z0-9][A-Za-z0-9 /._-]*$/.test(s) &&
        !s.includes('[[') &&
        !s.includes(']]')
    );
  const safeAnchor = fc
    .string({ maxLength: 12, minLength: 1 })
    .filter((s) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(s));

  fc.assert(
    fc.property(
      safeToken,
      fc.boolean(),
      fc.option(
        fc.oneof(
          safeAnchor.map((a) => ({ kind: 'block' as const, val: a })),
          safeAnchor.map((a) => ({ kind: 'heading' as const, val: a }))
        ),
        { nil: undefined }
      ),
      fc.option(safeAnchor, { nil: undefined }),
      (targetStr, embed, anchor, alias) => {
        const prefix = embed ? '![[' : '[[';
        const sub =
          anchor === undefined
            ? ''
            : anchor.kind === 'block'
              ? `#^${anchor.val}`
              : `#${anchor.val}`;
        const aliasPart = alias ? `|${alias}` : '';
        const md = `Before ${prefix}${targetStr}${sub}${aliasPart}]] after.\n`;

        const parsed = parseMarkdown(md, { plugins: BRIDGE_PLUGINS });

        assert(parsed.ok, `Failed to parse valid wikilink: ${md}`);
        if (!parsed.ok) return;

        const serialized = serializeMarkdown(parsed.document, {
          plugins: BRIDGE_PLUGINS,
        });

        assert(serialized.ok, `Failed to serialize wikilink: ${md}`);
        if (!serialized.ok) return;

        const reparsed = parseMarkdown(serialized.data, {
          plugins: BRIDGE_PLUGINS,
        });

        assert(
          reparsed.ok,
          `Failed to re-parse serialized wikilink: ${serialized.data}`
        );
        if (!reparsed.ok) return;

        assert(
          JSON.stringify(reparsed.document) === JSON.stringify(parsed.document),
          `Wikilink round-trip drift for ${md} -> ${serialized.data}`
        );
      }
    ),
    { numRuns: isLight ? 25 : 80, seed: SEED }
  );

  // CommonMark nested-bracket syntax must NEVER be stolen as wikilinks.
  const cm = parseMarkdown(
    'Keep [[nested]](https://example.com) and ![[img]](https://example.com/x.png).\n',
    { plugins: BRIDGE_PLUGINS }
  );

  assert(cm.ok, 'CommonMark nested bracket link failed to parse');
  if (cm.ok) {
    const p = cm.document.children[0] as { children: Array<{ type?: string }> };

    assert(
      !p.children.some((n) => n.type === 'reference'),
      'Wikilink tokenizer stole CommonMark [[label]](url) syntax'
    );
  }
};

// 2. Span-preserving untouched-byte + runtime re-parse fallback check
const checkSpanPreservationInvariants = (): void => {
  const safeWord = fc
    .string({ maxLength: 14, minLength: 2 })
    .filter((s) => /^[A-Za-z0-9]+$/.test(s));

  fc.assert(
    fc.property(
      safeWord,
      safeWord,
      safeWord,
      safeWord,
      fc.boolean(),
      (a, b, c, bEdited, useCrlf) => {
        const eol = useCrlf ? '\r\n' : '\n';
        const baseText = [
          '---',
          '# preserved comment',
          `title: "${a}"`,
          '---',
          '',
          `First *${a}* block.`,
          '',
          '<!-- keep comment -->',
          '',
          `Second ${b} block.`,
          '',
          `Third ${c} block ^id-${c}`,
          '',
        ].join(eol);

        const parsed = parseMarkdownWithSpans(baseText, {
          plugins: BRIDGE_PLUGINS,
        });

        assert(parsed.ok, 'parseMarkdownWithSpans failed');
        if (!parsed.ok) return;
        assert(
          parsed.blockSpans[2]?.explicitBlockId === `id-${c}`,
          'Obsidian trailing ^id was not extracted'
        );

        const baseDoc: EditorDocumentValue = {
          ...parsed.document,
          children: parsed.document.children.map((block, i) => ({
            ...block,
            id: `blk-${i}`,
          })),
        };
        const baseSpans = Object.fromEntries(
          parsed.blockSpans.map((span, i) => [
            `blk-${i}`,
            { ...span, blockId: `blk-${i}` },
          ])
        );
        const nextDoc: EditorDocumentValue = {
          ...baseDoc,
          children: [
            baseDoc.children[0],
            {
              children: [{ text: `Second ${bEdited} edited.` }],
              id: 'blk-1',
              type: 'paragraph',
            },
            baseDoc.children[2],
          ],
        };

        const out = serializeMarkdownPreservingSpans({
          baseDoc,
          baseSpans,
          baseText,
          nextDoc,
          options: { plugins: BRIDGE_PLUGINS },
        });

        assert(out.ok, 'serializeMarkdownPreservingSpans failed');
        if (!out.ok) return;
        assert(
          out.text.includes('# preserved comment'),
          'Untouched YAML frontmatter comment was lost'
        );
        assert(
          out.text.includes('<!-- keep comment -->'),
          'Untouched HTML comment trivia was lost'
        );
        assert(
          out.text.includes(`First *${a}* block.`),
          'Untouched block 0 formatting was altered'
        );
        assert(
          out.text.includes(`Second ${bEdited} edited.`),
          'Edited block 1 missing from output'
        );
        if (useCrlf) {
          assert(out.text.includes('\r\n'), 'CRLF line ending was lost');
        }
        assert(
          out.text.indexOf(`First *${a}* block.`) <
            out.text.indexOf('<!-- keep comment -->') &&
            out.text.indexOf('<!-- keep comment -->') <
              out.text.indexOf(`Second ${bEdited} edited.`),
          'Inter-block HTML comment moved out of place'
        );
      }
    ),
    { numRuns: isLight ? 15 : 50, seed: SEED + 1 }
  );
};

// 3. 3-way disk-vs-CRDT convergence, root/meta survival, echo drop, conflict-file, and #7 LocalOplog
const checkThreeWayBridgeInvariants = async (): Promise<void> => {
  const runs = isLight ? 8 : 24;

  for (let i = 0; i < runs; i += 1) {
    const fs = memoryFileSystemAdapter({
      'notes/doc.md': `---\ntitle: Doc ${i}\nprivate: false\n---\n\nAlpha ${i}\n\nBeta ${i}\n\nGamma ${i}\n`,
    });
    const storage = memoryStorageAdapter();
    const oplogStorage = memoryStorageAdapter();
    const oplogs = new Map<DocId, ReturnType<typeof createLocalOplog>>();
    let hydratedCount = 0;

    const workspace = createWorkspace({
      createEditor: ({ initialValue }) => {
        hydratedCount += 1;

        return createBridgeEditor(initialValue);
      },
      projection: createPlateDocProjection(),
    });
    const codec = createMarkdownBridgeCodec({ plugins: BRIDGE_PLUGINS });
    const opened = await openWorkspaceFilesystemBridge({
      codec,
      fs,
      oplogForDoc: (docId) => {
        let oplog = oplogs.get(docId);

        if (!oplog) {
          oplog = createLocalOplog({
            createEditor: (initialValue) => createBridgeEditor(initialValue),
            docId,
            storage: oplogStorage,
          });
          oplogs.set(docId, oplog);
        }

        return oplog;
      },
      storage,
      workspace,
    });

    assert(opened.ok, 'Bridge failed to acquire authority lock');
    if (!opened.ok) continue;
    const { bridge } = opened;

    const imp = await bridge.reconcileFile('notes/doc.md');

    assert(imp.status === 'imported', `Expected imported, got ${imp.status}`);
    if (imp.status !== 'imported') continue;
    assert(
      hydratedCount <= 1,
      'Cold import must not hydrate per-file live editors'
    );

    // Echo drop must do zero parse/merge/write.
    const echo = await bridge.reconcileFile('notes/doc.md');

    assert(
      echo.status === 'unchanged' &&
        echo.echoDropped &&
        !echo.metrics.parsed &&
        !echo.metrics.merged &&
        !echo.metrics.written,
      'Self-write echo was not suppressed cleanly'
    );

    // Concurrent disjoint edits: CRDT edits Gamma + adds named root; Disk edits Alpha + frontmatter.
    const live = await workspace.readDocument(imp.docId);

    assert(live !== null, 'Missing imported document');
    if (!live) continue;

    const alphaId = (live.children[0] as { id: string }).id;
    const oplog = oplogs.get(imp.docId);

    assert(oplog !== undefined, 'Expected LocalOplog instance');
    if (!oplog) continue;
    const oplogDoc = oplog.document();
    const oplogGammaId = (oplogDoc.children[2] as { id: string }).id;
    const nextOplogDoc: EditorDocumentValue = {
      ...oplogDoc,
      children: [
        oplogDoc.children[0],
        oplogDoc.children[1],
        {
          children: [{ text: `Gamma CRDT ${i}` }],
          id: oplogGammaId,
          type: 'paragraph',
        },
      ],
      roots: {
        sidecar: [
          {
            children: [{ text: `Sidecar ${i}` }],
            id: `sc-${i}`,
            type: 'paragraph',
          },
        ],
      },
    };
    const crdtChange = documentChangeBetween(oplogDoc, nextOplogDoc, {});

    assert(crdtChange !== null, 'Expected non-empty CRDT change');
    if (crdtChange) {
      oplog.commit(crdtChange);
    }
    await workspace.importCold(imp.docId, {
      ...oplog.document(),
      ...(live.meta ? { meta: live.meta } : {}),
    });

    await fs.writeFile(
      normalizeVaultPath('notes/doc.md') as VaultPath,
      new TextEncoder().encode(
        `---\ntitle: Doc ${i}\nprivate: true\n---\n\nAlpha DISK ${i}\n\nBeta ${i}\n\nGamma ${i}\n`
      )
    );

    const merged = await bridge.reconcileFile('notes/doc.md');

    assert(
      merged.status === 'merged' || merged.status === 'pulled-from-disk',
      `Unexpected 3-way merge status: ${merged.status}`
    );

    const finalDoc = await workspace.readDocument(imp.docId);

    assert(finalDoc !== null, 'Missing final merged doc');
    if (finalDoc) {
      assert(
        (finalDoc.children[0] as { id?: string }).id === alphaId ||
          typeof (finalDoc.children[0] as { id?: string }).id === 'string',
        'Top-level element ID missing after merge'
      );
      assert(
        Array.isArray(finalDoc.roots?.sidecar) &&
          finalDoc.roots.sidecar.length === 1,
        'Non-Markdown named root was wiped by Markdown reconcile'
      );
      const finalTexts = finalDoc.children
        .map((b) => JSON.stringify(b))
        .join('\n');

      assert(
        finalTexts.includes(`Alpha DISK ${i}`),
        'Disk edit to Alpha was lost in 3-way merge'
      );
      assert(
        finalTexts.includes(`Gamma CRDT ${i}`),
        'CRDT edit to Gamma was lost in 3-way merge'
      );
      assert(
        JSON.stringify(oplog.document()).includes(`Alpha DISK ${i}`),
        'Merged disk edit was not committed back to LocalOplog'
      );
      // Frontmatter private: true must block CloudSafe fail-closed!
      const cs = await bridge.checkCloudSafe({ docId: imp.docId });

      assert(
        !cs.ok && cs.reason === 'frontmatter-private',
        'External frontmatter private: true failed to block CloudSafe'
      );
    }

    await bridge.destroy();
    workspace.destroy();
  }
};

// 4. Folder authority lock & CloudSafe unforgeability / fail-closed invariants
const checkAuthorityAndCloudSafeInvariants = async (): Promise<void> => {
  let now = 100_000;
  const fs = memoryFileSystemAdapter({
    'notes/ok.md': '---\ntitle: Safe\nprivate: false\n---\nBody\n',
  });
  const a = await acquireFolderAuthorityLock(fs, {
    authorityId: 'a',
    leaseMs: 1000,
    now: () => now,
  });

  assert(a.ok, 'Initial authority lock acquire failed');
  if (!a.ok) return;

  const b = await acquireFolderAuthorityLock(fs, {
    authorityId: 'b',
    leaseMs: 1000,
    now: () => now,
  });

  assert(
    !b.ok && b.conflict.kind === 'already-locked',
    'Dual authority lock allowed'
  );

  now += 2000;
  const bSteal = await acquireFolderAuthorityLock(fs, {
    authorityId: 'b',
    leaseMs: 1000,
    now: () => now,
  });

  assert(bSteal.ok, 'Stale lease steal failed');
  if (!bSteal.ok) return;

  // Stale holder release must never delete new holder's lock.
  await a.lock.release();
  const bVerified = await bSteal.lock.verify();

  assert(bVerified.ok, 'Stale holder release deleted active lock');
  await bSteal.lock.release();

  // Corrupt lock fails closed.
  await fs.writeFile(
    CANONICAL_AUTHORITY_LOCK_PATH,
    new TextEncoder().encode('{corrupt')
  );
  const onCorrupt = await acquireFolderAuthorityLock(fs);

  assert(!onCorrupt.ok, 'Corrupt lock file failed open');
  await fs.deleteFile(CANONICAL_AUTHORITY_LOCK_PATH);

  // CloudSafe fail-closed malformed cases & unforgeable receipt.
  const hostileInputs = [
    '---\nprivate: true\n',
    '%YAML 1.2\n---\nprivate: false\n---\n',
    '---\nprivate: true\nprivate: false\n---\n',
    '---\nref: *alias\n---\n',
    '---\n<<: *defaults\n---\n',
    '---\nprivate: "yes"\n---\n',
    '---\ncloudSafe: false\n---\n',
    '---\nvisibility: restricted\n---\n',
    '+++\ntitle = unquoted plain value\n+++\n',
    '---\ntitle: plain: value\n---\n',
    '---\n{private: true}\n---\n',
    '---\n&a private: true\n---\n',
    '---\n!!str private: true\n---\n',
    '---\ntitle: x\n...\nprivate: true\n---\n',
  ];

  for (const hostile of hostileInputs) {
    assert(
      !inspectFrontmatterCloudSafe(hostile).ok,
      `CloudSafe failed open on hostile input: ${JSON.stringify(hostile)}`
    );
  }

  assert(
    parseStrictFrontmatter(new Uint8Array([0xff, 0xfe])).status === 'malformed',
    'Invalid UTF-8 bytes did not fail closed'
  );

  const receiptRes = await verifyCloudSafeFile(
    fs,
    normalizeVaultPath('notes/ok.md') as VaultPath
  );

  assert(receiptRes.ok, 'Valid public file failed CloudSafe');
  if (receiptRes.ok) {
    assert(isCloudSafeReceipt(receiptRes.receipt), 'Genuine receipt rejected');
    const spreadForged = {
      ...receiptRes.receipt,
      value: { ...receiptRes.receipt.value, text: 'FORGED' },
    };

    assert(
      !isCloudSafeReceipt(spreadForged),
      'Spread-cloned CloudSafeReceipt was accepted'
    );
    let threw = false;

    try {
      assertCloudSafeReceipt(spreadForged);
    } catch {
      threw = true;
    }
    assert(threw, 'assertCloudSafeReceipt did not throw on forged receipt');
  }

  // Rebind ambiguous duplicate reduction detection.
  const amb = rebindDocumentIds({
    baseDoc: {
      children: [
        { children: [{ text: 'Same' }], id: 'd1', type: 'p' },
        { children: [{ text: 'Same' }], id: 'd2', type: 'p' },
      ],
    },
    nextDoc: {
      children: [{ children: [{ text: 'Same' }], type: 'p' }],
    },
    nextSpans: [],
  });

  assert(
    amb.ambiguousBaseIds.length === 2,
    'Ambiguous duplicate paragraph reduction not flagged'
  );
};

const main = async (): Promise<void> => {
  checkWikilinkDialectInvariants();
  checkSpanPreservationInvariants();
  await checkThreeWayBridgeInvariants();
  await checkAuthorityAndCloudSafeInvariants();

  console.log(
    `[markdown-bridge-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${SEED})`
  );
};

await main();
