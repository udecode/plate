#!/usr/bin/env bun
import fc from 'fast-check';
import type { Handle } from 'mdast-util-to-markdown';
import remarkGfm from 'remark-gfm';

import {
  assertCalibration,
  assertReached,
} from '../../plitejs/scripts/oracle-assertions';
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
  BaseBoldPlugin,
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
  const assertWikilinkRoundTrip = (
    parsedDoc: unknown,
    reparsedDoc: unknown,
    label: string
  ): void => {
    if (JSON.stringify(reparsedDoc) !== JSON.stringify(parsedDoc)) {
      throw new Error(`wikilink-roundtrip: drift for ${label}`);
    }
  };

  let wikilinkRuns = 0;
  let sawEmbed = false;
  let sawBlockAnchor = false;
  let sawHeadingAnchor = false;
  let sawAlias = false;
  let lastParsedDoc: EditorDocumentValue | null = null;
  let lastReparsedDoc: EditorDocumentValue | null = null;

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

        assertWikilinkRoundTrip(
          parsed.document,
          reparsed.document,
          `${md} -> ${serialized.data}`
        );
        wikilinkRuns += 1;
        if (embed) sawEmbed = true;
        if (anchor?.kind === 'block') sawBlockAnchor = true;
        if (anchor?.kind === 'heading') sawHeadingAnchor = true;
        if (alias) sawAlias = true;
        lastParsedDoc = parsed.document;
        lastReparsedDoc = reparsed.document;
      }
    ),
    { numRuns: isLight ? 25 : 80, seed: SEED }
  );

  // CommonMark nested-bracket syntax must NEVER be stolen as wikilinks.
  const cm = parseMarkdown(
    'Keep [[nested]](https://example.com) and ![[img]](https://example.com/x.png).\n',
    { plugins: BRIDGE_PLUGINS }
  );
  let sawCommonMarkPreserved = false;

  assert(cm.ok, 'CommonMark nested bracket link failed to parse');
  if (cm.ok) {
    const p = cm.document.children[0] as { children: Array<{ type?: string }> };

    sawCommonMarkPreserved = !p.children.some((n) => n.type === 'reference');
    assert(
      sawCommonMarkPreserved,
      'Wikilink tokenizer stole CommonMark [[label]](url) syntax'
    );
  }

  assertReached(
    'wikilink-dialect:all-forms',
    wikilinkRuns > 0 &&
      sawEmbed &&
      sawBlockAnchor &&
      sawHeadingAnchor &&
      sawAlias &&
      sawCommonMarkPreserved,
    `runs=${wikilinkRuns}, embed=${sawEmbed}, block=${sawBlockAnchor}, heading=${sawHeadingAnchor}, alias=${sawAlias}`
  );
  if (lastParsedDoc && lastReparsedDoc) {
    const base = lastParsedDoc;
    const corrupted = structuredClone(lastReparsedDoc);

    corrupted.children.push({
      children: [{ text: 'corrupted-wikilink-drift' }],
      type: 'paragraph',
    });
    assertCalibration(
      'wikilink-dialect:roundtrip',
      'wikilink-roundtrip',
      () => {
        assertWikilinkRoundTrip(base, corrupted, 'calibration');
      }
    );
  }
};

// 2. Span-preserving untouched-byte + runtime re-parse fallback check
const checkSpanPreservationInvariants = (): void => {
  const assertSpanPreservation = (
    text: string,
    a: string,
    bEdited: string,
    useCrlf: boolean
  ): void => {
    if (!text.includes('# preserved comment')) {
      throw new Error(
        'span-preservation: untouched YAML frontmatter comment was lost'
      );
    }
    if (!text.includes('<!-- keep comment -->')) {
      throw new Error(
        'span-preservation: untouched HTML comment trivia was lost'
      );
    }
    if (!text.includes(`First *${a}* block.`)) {
      throw new Error(
        'span-preservation: untouched block 0 formatting was altered'
      );
    }
    if (!text.includes(`Second ${bEdited} edited.`)) {
      throw new Error('span-preservation: edited block 1 missing from output');
    }
    if (useCrlf && !text.includes('\r\n')) {
      throw new Error('span-preservation: CRLF line ending was lost');
    }
    if (
      !(
        text.indexOf(`First *${a}* block.`) <
          text.indexOf('<!-- keep comment -->') &&
        text.indexOf('<!-- keep comment -->') <
          text.indexOf(`Second ${bEdited} edited.`)
      )
    ) {
      throw new Error(
        'span-preservation: inter-block HTML comment moved out of place'
      );
    }
  };

  let spanRuns = 0;
  let sawCrlf = false;
  let sawLf = false;
  let lastSpanSample: {
    a: string;
    bEdited: string;
    text: string;
    useCrlf: boolean;
  } | null = null;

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
        assertSpanPreservation(out.text, a, bEdited, useCrlf);
        spanRuns += 1;
        if (useCrlf) {
          sawCrlf = true;
        } else {
          sawLf = true;
        }
        lastSpanSample = { a, bEdited, text: out.text, useCrlf };
      }
    ),
    { numRuns: isLight ? 15 : 50, seed: SEED + 1 }
  );

  assertReached(
    'span-preservation:lf-and-crlf',
    spanRuns > 0 && sawCrlf && sawLf && lastSpanSample !== null,
    `runs=${spanRuns}, crlf=${sawCrlf}, lf=${sawLf}`
  );
  if (lastSpanSample) {
    const sample = lastSpanSample;
    assertCalibration(
      'span-preservation:drops-comment',
      'span-preservation',
      () => {
        assertSpanPreservation(
          sample.text.replace('<!-- keep comment -->', ''),
          sample.a,
          sample.bEdited,
          sample.useCrlf
        );
      }
    );
  }
};

// 3. 3-way disk-vs-CRDT convergence, root/meta survival, echo drop, conflict-file, and #7 LocalOplog
const checkThreeWayBridgeInvariants = async (): Promise<void> => {
  const runs = isLight ? 8 : 24;
  let threeWayVerified = 0;
  let sawEchoDropped = 0;
  let sawCloudSafeBlocked = 0;
  let lastThreeWaySample: {
    finalDoc: EditorDocumentValue;
    oplogDoc: EditorDocumentValue;
    runIndex: number;
  } | null = null;

  const assertThreeWayConvergence = (
    finalDoc: EditorDocumentValue,
    oplogDoc: EditorDocumentValue,
    runIndex: number
  ): void => {
    if (
      !Array.isArray(finalDoc.roots?.sidecar) ||
      finalDoc.roots.sidecar.length !== 1
    ) {
      throw new Error(
        'three-way-convergence: non-Markdown named root was wiped by Markdown reconcile'
      );
    }
    const finalTexts = finalDoc.children
      .map((b) => JSON.stringify(b))
      .join('\n');

    if (!finalTexts.includes(`Alpha DISK ${runIndex}`)) {
      throw new Error(
        'three-way-convergence: disk edit to Alpha was lost in 3-way merge'
      );
    }
    if (!finalTexts.includes(`Gamma CRDT ${runIndex}`)) {
      throw new Error(
        'three-way-convergence: CRDT edit to Gamma was lost in 3-way merge'
      );
    }
    if (!JSON.stringify(oplogDoc).includes(`Alpha DISK ${runIndex}`)) {
      throw new Error(
        'three-way-convergence: merged disk edit was not committed back to LocalOplog'
      );
    }
  };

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
    sawEchoDropped += 1;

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
      const oplogAfter = oplog.document();

      assertThreeWayConvergence(finalDoc, oplogAfter, i);
      threeWayVerified += 1;
      lastThreeWaySample = { finalDoc, oplogDoc: oplogAfter, runIndex: i };

      // Frontmatter private: true must block CloudSafe fail-closed!
      const cs = await bridge.checkCloudSafe({ docId: imp.docId });

      assert(
        !cs.ok && cs.reason === 'frontmatter-private',
        'External frontmatter private: true failed to block CloudSafe'
      );
      sawCloudSafeBlocked += 1;
    }

    await bridge.destroy();
    workspace.destroy();
  }

  assertReached(
    'three-way-bridge:all-runs-converged',
    threeWayVerified === runs &&
      sawEchoDropped === runs &&
      sawCloudSafeBlocked === runs &&
      lastThreeWaySample !== null,
    `verified=${threeWayVerified}/${runs}, echoDropped=${sawEchoDropped}, cloudSafeBlocked=${sawCloudSafeBlocked}`
  );
  if (lastThreeWaySample) {
    const sample = lastThreeWaySample;
    const corruptedDoc = structuredClone(sample.finalDoc);

    delete corruptedDoc.roots;
    assertCalibration(
      'three-way-bridge:named-root-wiped',
      'three-way-convergence',
      () => {
        assertThreeWayConvergence(
          corruptedDoc,
          sample.oplogDoc,
          sample.runIndex
        );
      }
    );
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

  let hostileBlockedCount = 0;

  for (const hostile of hostileInputs) {
    const res = inspectFrontmatterCloudSafe(hostile);

    assert(
      !res.ok,
      `CloudSafe failed open on hostile input: ${JSON.stringify(hostile)}`
    );
    if (!res.ok) hostileBlockedCount += 1;
  }

  const invalidUtf8 = parseStrictFrontmatter(new Uint8Array([0xff, 0xfe]));

  assert(
    invalidUtf8.status === 'malformed',
    'Invalid UTF-8 bytes did not fail closed'
  );

  const receiptRes = await verifyCloudSafeFile(
    fs,
    normalizeVaultPath('notes/ok.md') as VaultPath
  );
  let sawForgedReceiptRejected = false;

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
    assertCalibration(
      'authority-cloud-safe:forged-receipt',
      'CloudSafe violation',
      () => {
        assertCloudSafeReceipt(spreadForged);
      }
    );
    sawForgedReceiptRejected = !isCloudSafeReceipt(spreadForged);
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

  assertReached(
    'authority-and-cloud-safe:fail-closed-boundaries',
    !b.ok &&
      b.conflict.kind === 'already-locked' &&
      bVerified.ok &&
      !onCorrupt.ok &&
      hostileBlockedCount === hostileInputs.length &&
      invalidUtf8.status === 'malformed' &&
      sawForgedReceiptRejected &&
      amb.ambiguousBaseIds.length === 2,
    `hostileBlocked=${hostileBlockedCount}/${hostileInputs.length}, forgedRejected=${sawForgedReceiptRejected}, ambiguous=${amb.ambiguousBaseIds.length}`
  );
};

// 5. Dialect marks escaping: literal text for dialects without a backslash escape
const checkDialectMarksEscapingInvariants = (): void => {
  const dialectPlugins = [...BRIDGE_PLUGINS, BaseBoldPlugin];
  const body = (children: readonly unknown[]) => ({
    children: [{ children, type: 'paragraph' }],
  });
  const serialize = (children: readonly unknown[], dialect: object) => {
    const out = serializeMarkdown(body(children) as never, {
      ...dialect,
      plugins: dialectPlugins,
    } as never);

    if (!out.ok) {
      throw new Error(`dialect-serialize failed: ${out.diagnostics[0]?.message}`);
    }

    return out.data;
  };

  const escaped = serialize([{ bold: true, text: 'a*b' }], {});
  const literal = serialize([{ bold: true, text: 'a*b' }], {
    remarkStringifyOptions: { marksEscaping: 'literal' } as never,
  });

  assert(
    escaped === '**a\\*b**\n',
    `escape mode must keep the CommonMark backslash, got ${JSON.stringify(escaped)}`
  );
  assert(
    literal === '**a*b**\n',
    `literal mode must drop the backslash, got ${JSON.stringify(literal)}`
  );

  // A dialect handler and literal escaping compose, which is the documented recipe.
  // Italic needs its own delimiter, because bold on `*` with the default italic
  // `*` is the collision the delimiter check rejects.
  const slackBold: Handle = (node, _parent, state, info) =>
    `*${state.containerPhrasing(node, { ...info, after: '*', before: '*' })}*`;
  const slackBoldText = serialize([{ bold: true, text: 'a*b' }], {
    remarkStringifyOptions: {
      emphasis: '_',
      handlers: { strong: slackBold },
      marksEscaping: 'literal',
    } as never,
  });

  assert(
    slackBoldText === '*a*b*\n',
    `dialect handler with literal escaping must emit Slack bold, got ${JSON.stringify(slackBoldText)}`
  );

  // Plain text keeps its characters, but a real delimiter pair still reads as a mark.
  const plain = serialize([{ text: '2 * 3' }], {
    remarkStringifyOptions: { marksEscaping: 'literal' } as never,
  });

  assert(
    plain === '2 * 3\n',
    `literal mode must not escape arithmetic, got ${JSON.stringify(plain)}`
  );

  const reparsed = parseMarkdown(plain, { plugins: BRIDGE_PLUGINS } as never);

  assert(reparsed.ok, 'literal-mode arithmetic must reparse');
  assert(
    JSON.stringify(reparsed.ok ? reparsed.document.children[0]?.children : null) ===
      JSON.stringify([{ text: '2 * 3' }]),
    'literal-mode arithmetic must reparse as plain text, not a mark'
  );

  // A code span still protects its own backtick in literal mode.
  const code = serialize([{ code: true, text: 'a`b' }], {
    remarkStringifyOptions: { marksEscaping: 'literal' } as never,
  });

  assert(
    code === '``a`b``\n',
    `literal mode must widen a code span's fence, got ${JSON.stringify(code)}`
  );

  // The custom key is Plate's, so it must never reach remark-stringify settings.
  const explicit = serialize([{ text: 'x' }], {
    remarkStringifyOptions: { marksEscaping: 'escape' } as never,
  });

  assert(explicit === 'x\n', `explicit escape mode must serialize, got ${explicit}`);

  assertReached('dialect-marks-escaping:modes', true);
};

// 6. Dialect delimiter conflicts: two marks on one delimiter fail at configuration
const checkDialectDelimiterConflictInvariants = (): void => {
  const dialectPlugins = [...BRIDGE_PLUGINS, BaseBoldPlugin];
  const createWith = (remarkStringifyOptions: unknown) =>
    createEditor({
      initialValue: {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
      },
      plugins: [
        MarkdownPlugin.configure({
          initialState: { remarkStringifyOptions: remarkStringifyOptions as never },
        }),
        ...dialectPlugins.filter((plugin) => plugin !== MarkdownPlugin),
      ],
    });

  const starStrong: Handle = (node, _parent, state, info) =>
    `*${state.containerPhrasing(node, { ...info, after: '*', before: '*' })}*`;
  const underscoreStrong: Handle = (node, _parent, state, info) =>
    `_${state.containerPhrasing(node, { ...info, after: '_', before: '_' })}_`;

  const conflictMessage = (options: unknown): string => {
    try {
      createWith(options);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }

    throw new Error(
      `dialect-delimiter-conflict: expected a throw for ${JSON.stringify(Object.keys(options as object))}, but the editor was created`
    );
  };

  // A handler delimiter is invisible to the options, so it must be rendered to be seen.
  const starMessage = conflictMessage({ handlers: { strong: starStrong } });

  assert(
    starMessage.includes('strong') && starMessage.includes('emphasis'),
    `dialect-delimiter-conflict: the message must name both marks, got ${JSON.stringify(starMessage)}`
  );

  const underscoreMessage = conflictMessage({
    emphasis: '_',
    handlers: { strong: underscoreStrong },
  });

  assert(
    underscoreMessage.includes('strong') && underscoreMessage.includes('emphasis'),
    `dialect-delimiter-conflict: the underscore collision must name both marks, got ${JSON.stringify(underscoreMessage)}`
  );

  // Configurations this repository ships and the Slack recipe must still build.
  const accepted: unknown[] = [
    {},
    { strong: '*', emphasis: '_' },
    { strong: '*', emphasis: '*' },
    { emphasis: '_', handlers: { strong: starStrong } },
  ];

  for (const options of accepted) {
    try {
      createWith(options);
    } catch (error) {
      throw new Error(
        `dialect-delimiter-conflict: rejected a valid configuration ${JSON.stringify(options)}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }
  }

  assertReached('dialect-delimiter-conflict:named-marks', true);
};

// 7. Declarative dialect: delimiters as data, nesting correct, collisions rejected
const checkMarkdownDialectApiInvariants = (): void => {
  const dialectPlugins = [...BRIDGE_PLUGINS, BaseBoldPlugin];
  const serialize = (children: readonly unknown[], remarkStringifyOptions: object) => {
    const out = serializeMarkdown(
      { children: [{ children, type: 'paragraph' }] } as never,
      { plugins: dialectPlugins, remarkStringifyOptions } as never
    );

    if (!out.ok) {
      throw new Error(`dialect-api-serialize failed: ${out.diagnostics[0]?.message}`);
    }

    return out.data.trim();
  };

  const slack = { dialect: { emphasis: '_', strong: '*' }, marksEscaping: 'literal' } as const;
  const cases: ReadonlyArray<readonly [string, readonly unknown[], string]> = [
    ['bold', [{ bold: true, text: 'b' }], '*b*'],
    ['italic', [{ italic: true, text: 'i' }], '_i_'],
    ['nested', [{ bold: true, italic: true, text: 'x' }], '_*x*_'],
    ['adjacent bold', [{ bold: true, text: 'a' }, { bold: true, text: 'b' }], '*ab*'],
    ['bold with star', [{ bold: true, text: 'a*b' }], '*a*b*'],
    ['italic with underscore', [{ italic: true, text: 'a_b' }], '_a_b_'],
  ];

  for (const [label, children, expected] of cases) {
    const actual = serialize(children, slack);

    assert(
      actual === expected,
      `dialect-api: ${label} must serialize to ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }

  // A repeat count expresses CommonMark bold without a custom handler.
  const commonmark = serialize([{ bold: true, text: 'b' }], {
    dialect: { strong: { marker: '*', size: 2 } },
  });

  assert(
    commonmark === '**b**',
    `dialect-api: a size-2 strong delimiter must write "**b**", got ${JSON.stringify(commonmark)}`
  );

  // Two marks on one delimiter must fail before any output is written.
  let collided = false;

  try {
    serialize([{ bold: true, text: 'b' }], {
      dialect: { emphasis: '*', strong: '*' },
    });
  } catch {
    collided = true;
  }

  assert(collided, 'dialect-api: a shared delimiter must be rejected');

  // A malformed delimiter is a configuration error, not silent output.
  let rejectedMarker = false;

  try {
    serialize([{ bold: true, text: 'b' }], { dialect: { strong: 'abc' } });
  } catch {
    rejectedMarker = true;
  }

  assert(rejectedMarker, 'dialect-api: a non-punctuation delimiter must be rejected');

  assertReached('dialect-api:nesting-and-collisions', true);
};

const main = async (): Promise<void> => {
  checkWikilinkDialectInvariants();
  checkSpanPreservationInvariants();
  await checkThreeWayBridgeInvariants();
  await checkAuthorityAndCloudSafeInvariants();
  checkDialectMarksEscapingInvariants();
  checkDialectDelimiterConflictInvariants();
  checkMarkdownDialectApiInvariants();

  console.log(
    `[markdown-bridge-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${SEED})`
  );
};

await main();
