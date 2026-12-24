import {
  BaseBoldPlugin,
  BaseBookmarkPlugin,
  BaseCodeBlockPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseLinkPlugin,
  BaseParagraphPlugin,
  createEditor,
  definePlugin,
  type Descendant,
  type EditorDocumentValue,
  type ElementNode,
  getLinkHref,
  HtmlPlugin,
  LinkRules,
  linkUrlValidation,
  PLUGINS,
  schema,
  type Value,
  nodeText,
  InsertText,
  nodesEntries,
  nodesFind,
  nodesGet,
  valueGet,
  linkParseDraft,
  linkUpsert,
  schemaContribution,
} from 'platejs';
import { exportDocx } from 'platejs/docx';
import { parseHtml, serializeHtml } from 'platejs/html/server';
import {
  MarkdownPlugin,
  markdownParse,
  markdownSerialize,
} from 'platejs/markdown';
import { BaseMentionPlugin } from 'platejs/mention';
import {
  BaseReferencePlugin,
  evaluateReferenceDrift,
  extractDocumentReferences,
  referenceInsert,
  type ReferenceInsertInput,
} from 'platejs/reference';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  decideInterchangeUrl as decideUrl,
  isScriptCapableUrl,
  isStoredInterchangeUrl as isStoredUrl,
} from '../src/interchange/url-policy';

type Finding = Readonly<{
  caseId: string;
  detail: string;
  family:
    | 'draft-and-anchors'
    | 'link-rules-wrap'
    | 'reference-codecs'
    | 'reference-drift-extraction'
    | 'url-policy';
}>;

const makeRng = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const pick = <T>(rng: () => number, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)];

const parseArgs = () => {
  const args = process.argv.slice(2);
  let light = false;
  let caseFilter: string | null = null;
  let seedFilter: number | null = null;

  for (const arg of args) {
    if (arg === '--light') {
      light = true;
    } else if (arg === '--all') {
      // Zero-baseline check runs all cases directly.
    } else if (arg.startsWith('--case=')) {
      caseFilter = arg.slice('--case='.length);
    } else if (arg.startsWith('--seed=')) {
      const parsed = Number.parseInt(arg.slice('--seed='.length), 10);

      if (!Number.isFinite(parsed)) {
        console.error(`Invalid --seed value: ${arg}`);
        process.exit(2);
      }
      seedFilter = parsed;
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return { caseFilter, light, seedFilter };
};

const shouldRunCase = (caseId: string, filter: string | null) =>
  filter === null || caseId.includes(filter);

const FLOOR_SCHEMES = [
  'javascript',
  'vbscript',
  'data',
  'blob',
  'filesystem',
] as const;

const AUTHORED_DELETE_MARK = [{ id: 's1', kind: 'delete' }];

const StrictHeadingPlugin = definePlugin({
  key: 'strictHeading',
  build() {
    return [
      schemaContribution(
        {
          element: {
            blockContent: true,
            content: schema.content.text({ default: 'text', min: 1 }),
          },
        },
        'strictHeading'
      ),
    ];
  },
});

const runUrlPolicyFamily = (
  findings: Finding[],
  light: boolean,
  caseFilter: string | null,
  seedFilter: number | null
) => {
  const push = (caseId: string, detail: string) =>
    findings.push({ caseId, detail, family: 'url-policy' });

  const [jsScheme] = FLOOR_SCHEMES;
  const floorPayloads = [
    `${jsScheme}:alert(1)`,
    `${jsScheme.toUpperCase()}:alert(1)`,
    `  ${jsScheme}:alert(1)  `,
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    `\u0001${jsScheme}:alert(1)`,
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/png;base64,AAAA',
    'blob:https://example.com/1234',
    'filesystem:https://example.com/temporary/a.txt',
    '//evil.example/path',
    '\\\\evil.example\\path',
    'https://example.com\\path',
    'https://example.com/\u0001foo',
    'https://example.com/\u007Ffoo',
    `https://example.com/${String.fromCharCode(0xd8_00)}`,
    ':relative-colon',
    '   ',
  ] as const;

  const permissiveSchemes = [
    'http',
    'https',
    'mailto',
    'tel',
    jsScheme,
    'data',
    'blob',
    'vbscript',
    'filesystem',
    'slack',
  ] as const;

  const assertUrlPolicyObservation = (
    raw: string,
    decision: ReturnType<typeof decideUrl>,
    href: string | undefined
  ): void => {
    if (decision.ok !== (href !== undefined)) {
      throw new Error(
        `url-policy-parity: decideUrl (${decision.ok}) != getLinkHref (${href !== undefined}) for ${JSON.stringify(raw)}`
      );
    }
    if (decision.ok && href !== decision.url) {
      throw new Error(
        `url-policy-parity: getLinkHref returned ${href} != decideUrl ${decision.url}`
      );
    }
    if (decision.ok && isScriptCapableUrl(decision.url)) {
      throw new Error(
        `url-policy-script-floor: admitted script-capable URL ${JSON.stringify(decision.url)}`
      );
    }
    if (decision.ok && !linkUrlValidation.validate(decision.url)) {
      throw new Error(
        `url-policy-validation: decideUrl admitted URL rejected by linkUrlValidation: ${JSON.stringify(decision.url)}`
      );
    }
  };

  let floorRejectedCount = 0;
  let seedAdmittedCount = 0;
  let seedRejectedCount = 0;
  let lastAdmittedObservation: {
    decision: ReturnType<typeof decideUrl>;
    href: string | undefined;
    raw: string;
  } | null = null;

  if (shouldRunCase('url-policy:floor-curated', caseFilter)) {
    for (const payload of floorPayloads) {
      const decision = decideUrl('navigation', payload, {
        allowedSchemes: permissiveSchemes,
      });
      if (decision.ok) {
        push(
          'url-policy:floor-curated',
          `decideUrl admitted floor/malformed URL ${JSON.stringify(payload)} -> ${decision.url}`
        );
      }

      const href = getLinkHref(payload, { allowedSchemes: permissiveSchemes });
      if (href !== undefined) {
        push(
          'url-policy:floor-curated',
          `getLinkHref admitted floor/malformed URL ${JSON.stringify(payload)} -> ${href}`
        );
      }
      if (!decision.ok && href === undefined) {
        floorRejectedCount += 1;
      }

      if (payload !== '' && linkUrlValidation.validate(payload)) {
        push(
          'url-policy:floor-curated',
          `linkUrlValidation accepted floor/malformed URL ${JSON.stringify(payload)}`
        );
      }

      const stored = isStoredUrl('navigation')(payload);
      if (stored !== linkUrlValidation.validate(payload)) {
        push(
          'url-policy:floor-curated',
          `isStoredUrl vs linkUrlValidation mismatch on ${JSON.stringify(payload)}`
        );
      }

      const freshEditor = createEditor({
        plugins: [
          BaseParagraphPlugin,
          BaseLinkPlugin.configure({
            initialState: { allowedSchemes: [...permissiveSchemes] },
          }),
        ],
        initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
      });
      const upserted = linkUpsert(freshEditor, {
        at: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        },
        url: payload,
      });
      if (
        upserted === true ||
        JSON.stringify(valueGet(freshEditor)).includes(
          `"type":"${PLUGINS.link}"`
        )
      ) {
        push(
          'url-policy:floor-curated',
          `BaseLinkPlugin.upsert admitted forbidden URL ${JSON.stringify(payload)}`
        );
      }

      const htmlParsed = parseHtml(
        `<p><a href="${payload.replaceAll('"', '&quot;')}">label</a></p>`,
        {
          plugins: [
            BaseParagraphPlugin,
            BaseLinkPlugin.configure({
              initialState: { allowedSchemes: [...permissiveSchemes] },
            }),
          ],
        }
      );
      if (
        htmlParsed.ok &&
        JSON.stringify(htmlParsed.document).includes(`"type":"${PLUGINS.link}"`)
      ) {
        push(
          'url-policy:floor-curated',
          `HTML decode emitted link node for forbidden URL ${JSON.stringify(payload)}`
        );
      }
    }

    // Padded valid URL must trim surrounding spaces and succeed in upsert.
    const paddedEditor = createEditor({
      plugins: [BaseParagraphPlugin, BaseLinkPlugin],
      initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
    });
    const paddedUpsert = linkUpsert(paddedEditor, {
      at: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
        kind: 'text',
      },
      url: '  https://platejs.org/docs  ',
    });
    const paddedLink = nodesFind(paddedEditor, {
      at: [],
      type: BaseLinkPlugin,
    });
    if (
      paddedUpsert !== true ||
      paddedLink?.[0].url !== 'https://platejs.org/docs'
    ) {
      push(
        'url-policy:floor-curated',
        `padded valid URL upsert failed: res=${String(paddedUpsert)}, url=${JSON.stringify(paddedLink?.[0]?.url)}`
      );
    }
  }

  const seedCount = light ? 32 : 128;
  const schemePool = [
    ...FLOOR_SCHEMES,
    'http',
    'https',
    'mailto',
    'tel',
    'ftp',
    'slack',
    'custom+app',
    '',
  ] as const;
  const noisePool = [
    '',
    ' ',
    '  ',
    '\t',
    '\n',
    '\r',
    '\u0000',
    '\u001F',
    '\u007F',
    '\\',
  ] as const;
  const bodyPool = [
    'example.com/a?b=1#c',
    'alert(1)',
    'user@example.com',
    '+15551234567',
    '/docs/link',
    './local?x=1',
    '../parent#h',
    '#anchor',
    '//evil.com/x',
    'example.com/path_(1)',
  ] as const;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    if (seedFilter !== null && seed !== seedFilter) continue;
    const caseId = `url-policy:seed-${seed}`;
    if (!shouldRunCase(caseId, caseFilter)) continue;

    const rng = makeRng(seed * 97 + 13);
    const scheme = pick(rng, schemePool);
    const injectNoise = rng() < 0.5;
    const lead = injectNoise
      ? pick(rng, noisePool)
      : pick(rng, ['', ' ', '  ']);
    const mid = injectNoise && rng() < 0.4 ? pick(rng, noisePool) : '';
    const trail = injectNoise
      ? pick(rng, noisePool)
      : pick(rng, ['', ' ', '  ']);
    const body = pick(rng, bodyPool);
    const raw =
      scheme === ''
        ? `${lead}${body}${trail}`
        : `${lead}${scheme.slice(0, 2)}${mid}${scheme.slice(2)}:${body.startsWith('/') ? body : `//${body}`}${trail}`;

    const schemes =
      rng() < 0.5
        ? ['http', 'https', 'mailto', 'tel']
        : ['http', 'https', 'slack', ...FLOOR_SCHEMES];

    const decision = decideUrl('navigation', raw, { allowedSchemes: schemes });
    const href = getLinkHref(raw, { allowedSchemes: schemes });

    if (decision.ok) {
      seedAdmittedCount += 1;
      lastAdmittedObservation = { decision, href, raw };
    } else {
      seedRejectedCount += 1;
    }

    try {
      assertUrlPolicyObservation(raw, decision, href);
    } catch (error) {
      push(caseId, error instanceof Error ? error.message : String(error));
    }
  }

  if (caseFilter === null && seedFilter === null) {
    assertReached(
      'url-policy:floor-and-seeded-branches',
      floorRejectedCount === floorPayloads.length &&
        seedAdmittedCount > 0 &&
        seedRejectedCount > 0 &&
        lastAdmittedObservation !== null,
      `floorRejected=${floorRejectedCount}/${floorPayloads.length}, admitted=${seedAdmittedCount}, rejected=${seedRejectedCount}`
    );
    const sample = lastAdmittedObservation;
    if (sample) {
      assertCalibration('url-policy:parity-drift', 'url-policy-parity', () => {
        assertUrlPolicyObservation(sample.raw, sample.decision, undefined);
      });
      assertCalibration(
        'url-policy:script-floor',
        'url-policy-script-floor',
        () => {
          const scriptUrl = `${jsScheme}:alert(1)`;
          assertUrlPolicyObservation(
            scriptUrl,
            { ok: true, url: scriptUrl },
            scriptUrl
          );
        }
      );
    }
  }
};

const runLinkRulesAndWrapFamily = (
  findings: Finding[],
  light: boolean,
  caseFilter: string | null,
  seedFilter: number | null
) => {
  const push = (caseId: string, detail: string) =>
    findings.push({ caseId, detail, family: 'link-rules-wrap' });

  const createRulesEditor = (value: Value, offset: number, path = [0, 0]) =>
    createEditor({
      initialSelection: {
        anchor: { offset, path },
        focus: { offset, path },
        kind: 'text',
      },
      initialValue: value,
      plugins: [
        BaseParagraphPlugin,
        BaseBoldPlugin,
        BaseCodePlugin,
        BaseCodeBlockPlugin,
        BaseLinkPlugin.configure({
          inputRules: [
            LinkRules.markdown(),
            LinkRules.autolink({ variant: 'paste' }),
            LinkRules.autolink({ variant: 'space' }),
            LinkRules.autolink({ variant: 'break' }),
          ],
        }),
      ],
    });

  if (shouldRunCase('link-rules:autolink-punctuation-and-www', caseFilter)) {
    const cases = [
      {
        expectedTail: '. ',
        expectedUrl: 'https://example.com',
        input: 'See https://example.com.',
      },
      {
        expectedTail: ') ',
        expectedUrl: 'https://platejs.org',
        input: '(https://platejs.org)',
      },
      {
        expectedTail: ' ',
        expectedUrl: 'https://en.wikipedia.org/wiki/Foo_(bar)',
        input: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      },
      {
        expectedTail: ' ',
        expectedUrl: 'https://www.example.com',
        input: 'Visit www.example.com',
      },
    ] as const;

    for (const tc of cases) {
      const editor = createRulesEditor(
        [{ children: [{ text: tc.input }], type: 'paragraph' }],
        tc.input.length
      );
      editor.update((tx) => {
        tx.run(InsertText, { text: ' ' });
      });
      const linkEntry = nodesFind(editor, {
        at: [],
        type: BaseLinkPlugin,
      });
      if (!linkEntry || linkEntry[0].url !== tc.expectedUrl) {
        push(
          'link-rules:autolink-punctuation-and-www',
          `expected url ${tc.expectedUrl} for ${JSON.stringify(tc.input)}, got ${JSON.stringify(linkEntry?.[0])}`
        );
      }
      const block0 = nodesGet(editor, [0])?.[0];
      const pText = block0 ? nodeText(block0) : '';
      if (!pText.endsWith(tc.expectedTail)) {
        push(
          'link-rules:autolink-punctuation-and-www',
          `expected paragraph ending ${JSON.stringify(tc.expectedTail)}, got ${JSON.stringify(pText)}`
        );
      }
    }
  }

  if (
    shouldRunCase('link-rules:markdown-emoji-and-balanced-parens', caseFilter)
  ) {
    const input =
      'Go [🎉 **bold** link](https://en.wikipedia.org/wiki/Foo_(bar)';
    const editor = createRulesEditor(
      [
        {
          children: [
            { text: 'Go [🎉 ' },
            { bold: true, text: 'bold' },
            { text: ' link](https://en.wikipedia.org/wiki/Foo_(bar)' },
          ],
          type: 'paragraph',
        },
      ],
      ' link](https://en.wikipedia.org/wiki/Foo_(bar)'.length,
      [0, 2]
    );
    editor.update((tx) => {
      tx.run(InsertText, { text: ')' });
    });
    const linkEntry = nodesFind(editor, { at: [], type: BaseLinkPlugin });
    if (
      !linkEntry ||
      linkEntry[0].url !== 'https://en.wikipedia.org/wiki/Foo_(bar)'
    ) {
      push(
        'link-rules:markdown-emoji-and-balanced-parens',
        `markdown rule failed on emoji+formatted+balanced parens (${input}): ${JSON.stringify(linkEntry?.[0])}`
      );
    } else if (nodeText(linkEntry[0]) !== '🎉 bold link') {
      push(
        'link-rules:markdown-emoji-and-balanced-parens',
        `markdown label corrupted: ${JSON.stringify(nodeText(linkEntry[0]))}`
      );
    }

    // Disallowed floor scheme stays declined and literal.
    const badText = '[xss](javascript:alert(1)';
    const badEditor = createRulesEditor(
      [{ children: [{ text: badText }], type: 'paragraph' }],
      badText.length
    );
    badEditor.update((tx) => {
      tx.run(InsertText, { text: ')' });
    });
    const badLink = nodesFind(badEditor, { at: [], type: BaseLinkPlugin });
    if (badLink !== undefined) {
      push(
        'link-rules:markdown-emoji-and-balanced-parens',
        'markdown rule created a link for javascript: URL'
      );
    }
  }

  if (shouldRunCase('link-rules:veto-code', caseFilter)) {
    const editor = createRulesEditor(
      [
        {
          children: [{ text: 'https://example.com' }],
          type: 'codeBlock',
        },
      ],
      'https://example.com'.length
    );
    editor.update((tx) => {
      tx.run(InsertText, { text: ' ' });
    });
    const codeBlockLink = nodesFind(editor, {
      at: [],
      type: BaseLinkPlugin,
    });
    if (codeBlockLink !== undefined) {
      push('link-rules:veto-code', 'autolink fired inside vetoed codeBlock');
    }

    const markEditor = createRulesEditor(
      [
        {
          children: [{ code: true, text: 'https://example.com' }],
          type: 'paragraph',
        },
      ],
      'https://example.com'.length
    );
    markEditor.update((tx) => {
      tx.run(InsertText, { text: ' ' });
    });
    const codeMarkLink = nodesFind(markEditor, {
      at: [],
      type: BaseLinkPlugin,
    });
    if (codeMarkLink !== undefined) {
      push('link-rules:veto-code', 'autolink fired inside vetoed code mark');
    }
  }

  if (shouldRunCase('link-wrap:atomic-per-block-and-noop', caseFilter)) {
    // Mixed-fit selection: block 0 has an existing link + strictHeading block 1
    // cannot hold links; block 0 with mention also cannot wrap around mention.
    const editor = createEditor({
      initialSelection: {
        anchor: { offset: 0, path: [0, 1, 0] },
        focus: { offset: 4, path: [1, 0] },
        kind: 'text',
      },
      initialValue: [
        {
          children: [
            { text: '' },
            {
              children: [{ text: 'kept' }],
              type: 'link',
              url: 'https://old.example',
            },
            { text: ' ' },
            { children: [{ text: '' }], ref: 'alice', type: 'mention' },
            { text: '' },
          ],
          type: 'paragraph',
        },
        {
          children: [{ text: 'body' }],
          type: 'paragraph',
        },
      ],
      plugins: [
        BaseParagraphPlugin,
        StrictHeadingPlugin,
        BaseMentionPlugin,
        BaseLinkPlugin,
      ],
    });

    // Block 0 contains a mention so link cannot wrap the whole block 0 range;
    // the existing link inside block 0 must NOT be destroyed if block 0 refuses.
    linkUpsert(editor, { url: 'https://new.example' });
    const linksInBlock0 = [
      ...nodesEntries(editor, { at: [0], type: BaseLinkPlugin }),
    ];
    if (linksInBlock0.length === 0) {
      push(
        'link-wrap:atomic-per-block-and-noop',
        'atomic upsert destroyed existing link in refused block 0'
      );
    }

    // No-op upsert inside existing link must return undefined and keep url untouched.
    const noopEditor = createEditor({
      initialSelection: {
        anchor: { offset: 2, path: [0, 1, 0] },
        focus: { offset: 2, path: [0, 1, 0] },
        kind: 'text',
      },
      initialValue: [
        {
          children: [
            { text: '' },
            {
              children: [{ text: 'docs' }],
              type: 'link',
              url: 'https://platejs.org',
            },
            { text: '' },
          ],
          type: 'paragraph',
        },
      ],
      plugins: [BaseParagraphPlugin, BaseLinkPlugin],
    });

    const noopRes = linkUpsert(noopEditor, {
      text: 'docs',
      url: 'https://platejs.org',
    });
    if (noopRes !== undefined) {
      push(
        'link-wrap:atomic-per-block-and-noop',
        `unchanged upsert returned ${String(noopRes)} instead of undefined`
      );
    }
  }

  const seedCount = light ? 8 : 24;
  const wrappers = [
    ['(', ')'],
    ['[', ']'],
    ['"', '"'],
    ['', ''],
  ] as const;
  const trailingPunct = ['', '.', ',', ';', ':', '!', '?'] as const;
  const hosts = [
    'https://example.com/a',
    'https://en.wikipedia.org/wiki/A_(b)',
    'www.platejs.org/docs',
  ] as const;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    if (seedFilter !== null && seed !== seedFilter) continue;
    const caseId = `link-rules:seed-${seed}`;
    if (!shouldRunCase(caseId, caseFilter)) continue;

    const rng = makeRng(seed * 211 + 5);
    const [openWrap, closeWrap] = pick(rng, wrappers);
    const host = pick(rng, hosts);
    const punct = pick(rng, trailingPunct);
    const token = `${openWrap}${host}${closeWrap}${punct}`;
    const expectedUrl = host.startsWith('www.') ? `https://${host}` : host;

    const editor = createRulesEditor(
      [{ children: [{ text: `hi ${token}` }], type: 'paragraph' }],
      `hi ${token}`.length
    );
    editor.update((tx) => {
      tx.run(InsertText, { text: ' ' });
    });
    const found = nodesFind(editor, { at: [], type: BaseLinkPlugin });
    if (!found || found[0].url !== expectedUrl) {
      push(
        caseId,
        `seed autolink for ${JSON.stringify(token)} expected ${expectedUrl}, got ${JSON.stringify(found?.[0]?.url)}`
      );
    }
    const block0 = nodesGet(editor, [0])?.[0];
    const text = block0 ? nodeText(block0) : '';
    if (text !== `hi ${token} `) {
      push(
        caseId,
        `seed autolink mutated text: expected ${JSON.stringify(`hi ${token} `)}, got ${JSON.stringify(text)}`
      );
    }
  }
};

const runReferenceCodecFamily = (
  findings: Finding[],
  light: boolean,
  caseFilter: string | null,
  seedFilter: number | null
) => {
  const push = (caseId: string, detail: string) =>
    findings.push({ caseId, detail, family: 'reference-codecs' });

  const plugins = [
    BaseParagraphPlugin,
    BaseBoldPlugin,
    BaseItalicPlugin,
    BaseLinkPlugin,
    BaseReferencePlugin,
    HtmlPlugin,
    MarkdownPlugin,
  ];

  if (shouldRunCase('reference-codecs:invalid-rejection', caseFilter)) {
    const editor = createEditor({
      initialSelection: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 0, path: [0, 0] },
        kind: 'text',
      },
      initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      plugins,
    });

    for (const badRef of ['', '   ', 'doc\0bad']) {
      let threw = false;
      try {
        editor.update((tx) => {
          referenceInsert(tx, { ref: badRef });
        });
      } catch (error) {
        threw = error instanceof TypeError;
      }
      if (!threw) {
        push(
          'reference-codecs:invalid-rejection',
          `update.insert did not throw TypeError for invalid ref ${JSON.stringify(badRef)}`
        );
      }
    }

    const htmlBad = parseHtml(
      '<p><span data-editor-html-reference data-editor-html-reference-ref="   ">x</span></p>',
      { plugins }
    );
    if (
      htmlBad.ok &&
      JSON.stringify(htmlBad.document).includes(`"type":"${PLUGINS.reference}"`)
    ) {
      push(
        'reference-codecs:invalid-rejection',
        'HTML decode accepted blank reference ref'
      );
    }
  }

  const refPool = [
    'doc-1',
    'org/spec (v2)',
    'doc%20encoded',
    'notes#1?a=b&c=d',
    'café-🚀',
  ] as const;
  const blockPool = [
    undefined,
    'clause-4',
    'sec (1.2)',
    'b#x%2F',
    'block-🚀',
  ] as const;
  const rootPool = [undefined, 'appendix', 'tab 2/notes'] as const;
  const labelPool = [
    undefined,
    'Security Policy',
    'Spec (Draft) & Notes',
    'doc-1',
  ] as const;
  const aliasPool = [undefined, 'Residency Clause', 'See (1) & (2)'] as const;
  const revisionPool = [undefined, 'v1', 'rev 2026-12-02#a'] as const;
  const quotePool = [
    undefined,
    'Customer data stays local.',
    'Line one\n\nLine two with "quotes" & (parens)',
    'Line A\r\nLine B',
  ] as const;

  const assertReferenceMetadataParity = (
    expected: ReferenceInsertInput & { quote?: string },
    got: ReturnType<typeof extractDocumentReferences>[number],
    channel: 'html' | 'markdown',
    via?: string
  ): void => {
    if (
      got.ref !== expected.ref ||
      got.blockId !== expected.blockId ||
      got.root !== expected.root ||
      got.alias !== expected.alias ||
      got.label !== expected.label ||
      got.revision !== expected.revision ||
      got.quote !== expected.quote
    ) {
      throw new Error(
        `reference-codec-parity:${channel}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}${via ? ` via ${via}` : ''}`
      );
    }
  };

  const seedCount = light ? 16 : 64;
  let codecSeedsVerified = 0;
  let lastCodecObservation: {
    expected: ReferenceInsertInput & { quote?: string };
    got: ReturnType<typeof extractDocumentReferences>[number];
  } | null = null;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    if (seedFilter !== null && seed !== seedFilter) continue;
    const caseId = `reference-codecs:seed-${seed}`;
    if (!shouldRunCase(caseId, caseFilter)) continue;

    const rng = makeRng(seed * 313 + 7);
    const input: ReferenceInsertInput = {
      ...(pick(rng, aliasPool) ? { alias: pick(rng, aliasPool) } : {}),
      ...(pick(rng, blockPool) ? { blockId: pick(rng, blockPool) } : {}),
      ...(pick(rng, labelPool) ? { label: pick(rng, labelPool) } : {}),
      ...(pick(rng, quotePool) ? { quote: pick(rng, quotePool) } : {}),
      ref: pick(rng, refPool),
      ...(pick(rng, revisionPool) ? { revision: pick(rng, revisionPool) } : {}),
      ...(pick(rng, rootPool) ? { root: pick(rng, rootPool) } : {}),
    };
    const expectedQuote = input.quote?.replace(/\r\n?/g, '\n');
    const bold = rng() < 0.4;

    const editor = createEditor({
      initialValue: [
        {
          children: [
            { text: 'Before ' },
            {
              ...(input.alias ? { alias: input.alias } : {}),
              ...(input.blockId ? { blockId: input.blockId } : {}),
              children: [bold ? { bold: true, text: '' } : { text: '' }],
              ...(input.label ? { label: input.label } : {}),
              ...(expectedQuote ? { quote: expectedQuote } : {}),
              ref: input.ref,
              ...(input.revision ? { revision: input.revision } : {}),
              ...(input.root ? { root: input.root } : {}),
              type: PLUGINS.reference,
            },
            { text: ' after.' },
          ],
          type: 'paragraph',
        },
      ],
      plugins,
    });

    const mdRes = markdownSerialize(editor);
    if (!mdRes.ok) {
      push(caseId, `Markdown serialize failed: ${JSON.stringify(mdRes)}`);
      continue;
    }
    const mdParsed = markdownParse(editor, mdRes.data);
    if (!mdParsed.ok) {
      push(
        caseId,
        `Markdown parse failed on ${JSON.stringify(mdRes.data)}: ${JSON.stringify(mdParsed)}`
      );
      continue;
    }
    const mdRefs = extractDocumentReferences(mdParsed.document);
    if (mdRefs.length !== 1) {
      push(caseId, `Markdown round-trip yielded ${mdRefs.length} refs`);
      continue;
    }
    const mdGot = mdRefs[0];
    const expectedRef = { ...input, quote: expectedQuote };
    try {
      assertReferenceMetadataParity(expectedRef, mdGot, 'markdown', mdRes.data);
    } catch (error) {
      push(caseId, error instanceof Error ? error.message : String(error));
    }

    const htmlRes = serializeHtml(valueGet(editor), { plugins });
    if (!htmlRes.ok) {
      push(caseId, `HTML serialize failed: ${JSON.stringify(htmlRes)}`);
      continue;
    }
    const htmlParsed = parseHtml(htmlRes.data, { plugins });
    if (!htmlParsed.ok) {
      push(caseId, `HTML parse failed: ${JSON.stringify(htmlParsed)}`);
      continue;
    }
    const htmlRefs = extractDocumentReferences(htmlParsed.document);
    if (htmlRefs.length !== 1) {
      push(caseId, `HTML round-trip yielded ${htmlRefs.length} refs`);
      continue;
    }
    const htmlGot = htmlRefs[0];
    try {
      assertReferenceMetadataParity(expectedRef, htmlGot, 'html');
      codecSeedsVerified += 1;
      lastCodecObservation = { expected: expectedRef, got: mdGot };
    } catch (error) {
      push(caseId, error instanceof Error ? error.message : String(error));
    }
  }

  if (caseFilter === null && seedFilter === null) {
    assertReached(
      'reference-codecs:roundtrip-seeds',
      codecSeedsVerified === seedCount && lastCodecObservation !== null,
      `verified=${codecSeedsVerified}/${seedCount}`
    );
    const sample = lastCodecObservation;
    if (sample) {
      assertCalibration(
        'reference-codecs:metadata-parity',
        'reference-codec-parity',
        () => {
          assertReferenceMetadataParity(
            sample.expected,
            { ...sample.got, ref: `${sample.got.ref}-corrupted` },
            'markdown'
          );
        }
      );
    }
  }
};

const runReferenceDriftAndExtractionFamily = (
  findings: Finding[],
  light: boolean,
  caseFilter: string | null,
  seedFilter: number | null
) => {
  const push = (caseId: string, detail: string) =>
    findings.push({
      caseId,
      detail,
      family: 'reference-drift-extraction',
    });

  // Curated bug 1: authored-deleted target block MUST return target-not-found,
  // never quote-changed with liveText: ''.
  if (shouldRunCase('reference-drift:authored-deleted-block', caseFilter)) {
    const targetDoc: EditorDocumentValue = {
      children: [
        {
          authored: AUTHORED_DELETE_MARK,
          children: [{ text: 'Customer data stays local.' }],
          id: 'clause-4',
          type: 'paragraph',
        },
      ],
    };

    const drift = evaluateReferenceDrift(
      {
        blockId: 'clause-4',
        quote: 'Customer data stays local.',
        ref: 'doc-policy',
        revision: 'v1',
      },
      { document: targetDoc, revision: 'v1' }
    );

    if (drift.status !== 'drifted' || drift.reason !== 'target-not-found') {
      push(
        'reference-drift:authored-deleted-block',
        `expected drifted/target-not-found for authored-deleted block, got ${JSON.stringify(drift)}`
      );
    }
  }

  // Curated bug 2: block inside an authored-deleted ancestor container MUST NOT
  // be treated as live or returned as reanchoredBlockId.
  if (shouldRunCase('reference-drift:authored-deleted-ancestor', caseFilter)) {
    const targetDoc: EditorDocumentValue = {
      children: [
        {
          authored: AUTHORED_DELETE_MARK,
          children: [
            {
              children: [{ text: 'Unique relocated quote text.' }],
              id: 'nested-deleted-block',
              type: 'paragraph',
            },
          ],
          id: 'deleted-callout',
          type: 'calloutBox',
        },
      ],
    };

    const driftById = evaluateReferenceDrift(
      {
        blockId: 'nested-deleted-block',
        quote: 'Unique relocated quote text.',
        ref: 'doc-policy',
        revision: 'v1',
      },
      { document: targetDoc, revision: 'v1' }
    );
    if (
      driftById.status !== 'drifted' ||
      driftById.reason !== 'target-not-found' ||
      driftById.reanchoredBlockId !== undefined
    ) {
      push(
        'reference-drift:authored-deleted-ancestor',
        `expected target-not-found without reanchor inside deleted ancestor, got ${JSON.stringify(driftById)}`
      );
    }

    const driftMoved = evaluateReferenceDrift(
      {
        blockId: 'old-missing-id',
        quote: 'Unique relocated quote text.',
        ref: 'doc-policy',
        revision: 'v1',
      },
      { document: targetDoc, revision: 'v1' }
    );
    if (
      driftMoved.status !== 'drifted' ||
      driftMoved.reanchoredBlockId !== undefined
    ) {
      push(
        'reference-drift:authored-deleted-ancestor',
        `reanchored into block inside authored-deleted ancestor: ${JSON.stringify(driftMoved)}`
      );
    }
  }

  // Curated bug 3: inline element with Plite reserved `id` MUST NOT hijack
  // reanchoredBlockId from its enclosing block.
  if (shouldRunCase('reference-drift:inline-id-no-reanchor', caseFilter)) {
    const targetDoc: EditorDocumentValue = {
      children: [
        {
          children: [
            { text: 'See ' },
            {
              children: [{ text: 'Unique relocated quote text.' }],
              id: 'inline-link-id',
              type: 'link',
              url: 'https://example.com',
            },
            { text: ' for details.' },
          ],
          id: 'live-paragraph-id',
          type: 'paragraph',
        },
      ],
    };

    const drift = evaluateReferenceDrift(
      {
        blockId: 'old-missing-id',
        quote: 'Unique relocated quote text.',
        ref: 'doc-policy',
        revision: 'v1',
      },
      { document: targetDoc, revision: 'v2' }
    );
    if (
      drift.status !== 'drifted' ||
      drift.reanchoredBlockId !== 'live-paragraph-id'
    ) {
      push(
        'reference-drift:inline-id-no-reanchor',
        `expected reanchoredBlockId='live-paragraph-id', got ${JSON.stringify(drift)}`
      );
    }
  }

  // Curated laws: anti-spoof quote check on equal revision, partialVisibility, unpinned, unavailable.
  if (shouldRunCase('reference-drift:core-laws', caseFilter)) {
    const unpinned = evaluateReferenceDrift(
      { ref: 'doc-1' },
      { revision: 'v1' }
    );
    if (unpinned.status !== 'unpinned') {
      push(
        'reference-drift:core-laws',
        `expected unpinned, got ${JSON.stringify(unpinned)}`
      );
    }

    const unavailable = evaluateReferenceDrift(
      { quote: 'hello', ref: 'doc-1' },
      null
    );
    if (unavailable.status !== 'unavailable') {
      push(
        'reference-drift:core-laws',
        `expected unavailable, got ${JSON.stringify(unavailable)}`
      );
    }

    const unverifiable = evaluateReferenceDrift(
      { quote: 'hello', ref: 'doc-1', revision: 'v1' },
      { liveText: 'different', partialVisibility: true, revision: 'v2' }
    );
    if (unverifiable.status !== 'unverifiable') {
      push(
        'reference-drift:core-laws',
        `expected unverifiable on partialVisibility, got ${JSON.stringify(unverifiable)}`
      );
    }

    const spoofed = evaluateReferenceDrift(
      { quote: 'original clause', ref: 'doc-1', revision: 'v1' },
      { liveText: 'tampered clause', revision: 'v1' }
    );
    if (spoofed.status !== 'drifted' || spoofed.reason !== 'quote-changed') {
      push(
        'reference-drift:core-laws',
        `quote spoof with equal revision was not caught: ${JSON.stringify(spoofed)}`
      );
    }
  }

  // Seeded document-tree extraction + drift + pin-update convergence fuzz.
  const seedCount = light ? 16 : 64;
  const quotes = [
    'Data remains in customer infra.',
    'Zero PII leaves the boundary.',
    'Approve only current revisions.',
  ] as const;

  const assertReferenceDriftLaw = (
    drift: ReturnType<typeof evaluateReferenceDrift>,
    expected: {
      hasLiveDuplicate: boolean;
      mutatedText: boolean;
      primaryIsDeleted: boolean;
      targetRev: string;
    }
  ): void => {
    if (expected.primaryIsDeleted) {
      if (drift.status !== 'drifted' || drift.reason !== 'target-not-found') {
        throw new Error(
          `reference-drift-law: deleted primary block expected target-not-found, got ${JSON.stringify(drift)}`
        );
      }
      if (expected.hasLiveDuplicate && drift.reanchoredBlockId !== 'b-dup') {
        throw new Error(
          `reference-drift-law: deleted primary with unique live duplicate expected reanchoredBlockId='b-dup', got ${JSON.stringify(drift)}`
        );
      }
      if (!expected.hasLiveDuplicate && drift.reanchoredBlockId !== undefined) {
        throw new Error(
          `reference-drift-law: deleted primary without live duplicate returned reanchoredBlockId=${drift.reanchoredBlockId}`
        );
      }
    } else if (expected.mutatedText) {
      if (drift.status !== 'drifted' || drift.reason !== 'quote-changed') {
        throw new Error(
          `reference-drift-law: mutated primary expected quote-changed, got ${JSON.stringify(drift)}`
        );
      }
    } else if (expected.targetRev !== 'v1') {
      if (drift.status !== 'drifted' || drift.reason !== 'revision-changed') {
        throw new Error(
          `reference-drift-law: revision bump expected revision-changed, got ${JSON.stringify(drift)}`
        );
      }
    } else if (drift.status !== 'current') {
      throw new Error(
        `reference-drift-law: unchanged primary expected current, got ${JSON.stringify(drift)}`
      );
    }
  };

  let sawDeletedReanchored = 0;
  let sawQuoteChanged = 0;
  let sawRevisionChanged = 0;
  let sawCurrent = 0;
  let sawPinConverged = 0;
  let lastDriftedObservation: {
    drift: ReturnType<typeof evaluateReferenceDrift>;
    expected: {
      hasLiveDuplicate: boolean;
      mutatedText: boolean;
      primaryIsDeleted: boolean;
      targetRev: string;
    };
  } | null = null;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    if (seedFilter !== null && seed !== seedFilter) continue;
    const caseId = `reference-drift:seed-${seed}`;
    if (!shouldRunCase(caseId, caseFilter)) continue;

    const rng = makeRng(seed * 541 + 19);
    const quote = pick(rng, quotes);
    const targetDeleted = rng() < 0.35;
    const containerDeleted = rng() < 0.25;
    const hasInlineLink = rng() < 0.5;
    const hasLiveDuplicate = rng() < 0.45;
    const inNamedRoot = rng() < 0.35;
    const mutatedText = rng() < 0.4;
    const targetRev = rng() < 0.5 ? 'v1' : 'v2';

    const makeParagraph = (
      id: string,
      text: string,
      deleted: boolean,
      wrapInLink: boolean
    ): ElementNode => ({
      ...(deleted ? { authored: AUTHORED_DELETE_MARK } : {}),
      children: wrapInLink
        ? [
            { text: '' },
            {
              children: [{ text }],
              id: `${id}-inline-link`,
              type: 'link',
              url: 'https://example.com',
            },
            { text: '' },
          ]
        : [{ text }],
      id,
      type: 'paragraph',
    });

    const primaryText = mutatedText
      ? `Amended: ${quote.slice(0, 8)} changed`
      : quote;
    const primaryBlock = makeParagraph(
      'b-primary',
      primaryText,
      targetDeleted,
      hasInlineLink
    );

    const wrappedPrimary: Descendant = containerDeleted
      ? {
          authored: AUTHORED_DELETE_MARK,
          children: [primaryBlock],
          id: 'c-primary',
          type: 'calloutBox',
        }
      : primaryBlock;

    const dupBlock = hasLiveDuplicate
      ? makeParagraph('b-dup', quote, false, hasInlineLink)
      : null;

    const refNode: ElementNode = {
      blockId: 'b-primary',
      children: [{ text: '' }],
      quote,
      ref: 'doc-target',
      revision: 'v1',
      type: PLUGINS.reference,
    };
    const refDeleted = rng() < 0.5;
    const sourceDoc: EditorDocumentValue = {
      children: [
        {
          ...(refDeleted ? { authored: AUTHORED_DELETE_MARK } : {}),
          children: [{ text: 'See ' }, refNode],
          id: 'src-1',
          type: 'paragraph',
        },
      ],
    };

    const extractedLive = extractDocumentReferences(sourceDoc);
    const extractedAll = extractDocumentReferences(sourceDoc, {
      includeDeleted: true,
    });
    if (refDeleted && extractedLive.length !== 0) {
      push(
        caseId,
        `extractDocumentReferences leaked reference inside authored-deleted block`
      );
    }
    if (!refDeleted && extractedLive.length !== 1) {
      push(
        caseId,
        `extractDocumentReferences missed live reference: got ${extractedLive.length}`
      );
    }
    if (extractedAll.length !== 1) {
      push(
        caseId,
        `extractDocumentReferences({ includeDeleted: true }) expected 1, got ${extractedAll.length}`
      );
    }

    const targetDoc: EditorDocumentValue = inNamedRoot
      ? {
          children: [
            makeParagraph('b-main-filler', 'Unrelated intro.', false, false),
          ],
          roots: {
            appendix: dupBlock ? [wrappedPrimary, dupBlock] : [wrappedPrimary],
          },
        }
      : {
          children: dupBlock ? [wrappedPrimary, dupBlock] : [wrappedPrimary],
        };

    const refInput = {
      blockId: 'b-primary',
      quote,
      ref: 'doc-target',
      revision: 'v1',
    };
    const drift = evaluateReferenceDrift(refInput, {
      document: targetDoc,
      revision: targetRev,
    });

    const primaryIsDeleted = targetDeleted || containerDeleted;
    const expectedDrift = {
      hasLiveDuplicate,
      mutatedText,
      primaryIsDeleted,
      targetRev,
    };

    try {
      assertReferenceDriftLaw(drift, expectedDrift);
    } catch (error) {
      push(caseId, error instanceof Error ? error.message : String(error));
      continue;
    }

    if (primaryIsDeleted && hasLiveDuplicate) {
      sawDeletedReanchored += 1;
      lastDriftedObservation = { drift, expected: expectedDrift };
    } else if (!primaryIsDeleted && mutatedText) {
      sawQuoteChanged += 1;
      lastDriftedObservation = { drift, expected: expectedDrift };
    } else if (!primaryIsDeleted && targetRev !== 'v1') {
      sawRevisionChanged += 1;
      lastDriftedObservation = { drift, expected: expectedDrift };
    } else if (!primaryIsDeleted) {
      sawCurrent += 1;
    }

    // Pin-update convergence invariant: applying the UI's surgical pin patch
    // must transition a drifted reference to status: 'current'.
    if (drift.status === 'drifted') {
      let patched: typeof refInput | null = null;
      if (drift.reanchoredBlockId !== undefined) {
        if (drift.reanchoredBlockId.endsWith('-inline-link')) {
          push(
            caseId,
            `reanchoredBlockId targeted inline element ${drift.reanchoredBlockId}`
          );
          continue;
        }
        patched = {
          ...refInput,
          blockId: drift.reanchoredBlockId,
          ...(drift.currentRevision ? { revision: drift.currentRevision } : {}),
        };
      } else if (drift.reason === 'revision-changed' && drift.currentRevision) {
        patched = { ...refInput, revision: drift.currentRevision };
      } else if (
        drift.reason === 'quote-changed' &&
        typeof drift.liveText === 'string' &&
        drift.liveText.trim().length > 0
      ) {
        patched = {
          ...refInput,
          quote: drift.liveText,
          ...(drift.currentRevision ? { revision: drift.currentRevision } : {}),
        };
      }

      if (patched !== null) {
        const after = evaluateReferenceDrift(patched, {
          document: targetDoc,
          revision: targetRev,
        });
        if (after.status !== 'current') {
          push(
            caseId,
            `Update pin patch did not converge to current: before=${JSON.stringify(drift)}, patched=${JSON.stringify(patched)}, after=${JSON.stringify(after)}`
          );
        } else {
          sawPinConverged += 1;
        }
      }
    }
  }

  if (caseFilter === null && seedFilter === null) {
    assertReached(
      'reference-drift:all-outcomes-and-pin-convergence',
      sawDeletedReanchored > 0 &&
        sawQuoteChanged > 0 &&
        sawRevisionChanged > 0 &&
        sawCurrent > 0 &&
        sawPinConverged > 0 &&
        lastDriftedObservation !== null,
      `reanchored=${sawDeletedReanchored}, quoteChanged=${sawQuoteChanged}, revChanged=${sawRevisionChanged}, current=${sawCurrent}, pinConverged=${sawPinConverged}`
    );
    const sample = lastDriftedObservation;
    if (sample) {
      assertCalibration(
        'reference-drift:law-rejects-corrupted-current',
        'reference-drift-law',
        () => {
          assertReferenceDriftLaw(
            { ...sample.drift, status: 'current' },
            sample.expected
          );
        }
      );
    }
  }
};

const runDraftAndAnchorFamily = async (
  findings: Finding[],
  light: boolean,
  caseFilter: string | null,
  seedFilter: number | null
) => {
  const push = (caseId: string, detail: string) =>
    findings.push({ caseId, detail, family: 'draft-and-anchors' });

  if (shouldRunCase('draft:parity-and-classification', caseFilter)) {
    const editor = createEditor({
      plugins: [BaseParagraphPlugin, BaseLinkPlugin],
      initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
    });
    const expectedValid = [
      ['example.com', 'https://example.com'],
      ['example.com/my file.pdf', 'https://example.com/my%20file.pdf'],
      ['https://example.com/my file.pdf', 'https://example.com/my%20file.pdf'],
      ['localhost:3000/my page', 'http://localhost:3000/my%20page'],
      ['  https://example.com/a\n', 'https://example.com/a'],
      ['team@example.com', 'mailto:team@example.com'],
      ['#heading-intro', '#heading-intro'],
      ['/docs/my file', '/docs/my%20file'],
    ] as const;

    for (const [input, expectedUrl] of expectedValid) {
      const res = linkParseDraft(editor, input);
      if (!res.ok || res.url !== expectedUrl) {
        push(
          'draft:parity-and-classification',
          `parseDraft(${JSON.stringify(input)}) expected ok:${expectedUrl}, got ${JSON.stringify(res)}`
        );
        continue;
      }

      const probe = createEditor({
        plugins: [BaseParagraphPlugin, BaseLinkPlugin],
        initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
      });
      const upserted = linkUpsert(probe, {
        at: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        },
        url: res.url,
      });
      if (upserted !== true) {
        push(
          'draft:parity-and-classification',
          `upsert rejected parseDraft output ${JSON.stringify(res.url)}`
        );
      }
    }

    for (const invalid of [
      '//evil.example',
      'http:example.com',
      'Note: hello',
      'foo:bar',
      'example.com:123456',
      'localhost:999999',
      'https://example.com\\path',
    ]) {
      const res = linkParseDraft(editor, invalid);
      if (res.ok || res.reason !== 'invalid') {
        push(
          'draft:parity-and-classification',
          `parseDraft(${JSON.stringify(invalid)}) expected invalid, got ${JSON.stringify(res)}`
        );
      }
    }

    for (const disallowed of [
      `${FLOOR_SCHEMES[0]}:alert(1)`,
      'data:text/html,<script>alert(1)</script>',
      'blob:https://example.com/1',
      'ftp://example.com/x',
    ]) {
      const res = linkParseDraft(editor, disallowed);
      if (res.ok || res.reason !== 'disallowed') {
        push(
          'draft:parity-and-classification',
          `parseDraft(${JSON.stringify(disallowed)}) expected disallowed, got ${JSON.stringify(res)}`
        );
      }
    }
  }

  if (shouldRunCase('anchors:html-and-docx-reload-durability', caseFilter)) {
    const plugins = [
      BaseParagraphPlugin,
      BaseHeadingPlugin,
      BaseLinkPlugin,
      BaseBookmarkPlugin,
      HtmlPlugin,
    ];
    const doc = [
      {
        bookmark: 'sec_intro',
        children: [{ text: 'Bookmarked Heading' }],
        id: 'intro_id',
        level: 2,
        type: 'heading',
      },
      {
        children: [{ text: 'Café Heading' }],
        id: 'café',
        level: 2,
        type: 'heading',
      },
      {
        children: [{ text: 'Temp Fill Heading' }],
        id: 'fill.1',
        level: 2,
        type: 'heading',
      },
      {
        children: [{ text: 'Unreferenced Heading' }],
        id: 'unreferenced_id',
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            children: [{ text: 'Intro' }],
            type: 'link',
            url: '#sec_intro',
          },
          { text: ' ' },
          {
            children: [{ text: 'Café' }],
            type: 'link',
            url: '#heading-caf%C3%A9',
          },
          { text: ' ' },
          {
            children: [{ text: 'Temp' }],
            type: 'link',
            url: '#heading-fill.1',
          },
        ],
        type: 'paragraph',
      },
    ] as Value;

    const htmlRes = serializeHtml({ children: doc }, { plugins });
    if (!htmlRes.ok) {
      push(
        'anchors:html-and-docx-reload-durability',
        `HTML export failed on bookmarked+id heading: ${JSON.stringify(htmlRes.diagnostics)}`
      );
    } else {
      if (
        !htmlRes.data.includes('data-bookmark="sec_intro"') ||
        !htmlRes.data.includes('id="sec_intro"')
      ) {
        push(
          'anchors:html-and-docx-reload-durability',
          `Bookmarked heading HTML missing id/data-bookmark: ${htmlRes.data}`
        );
      }
      if (!htmlRes.data.includes('id="heading-café"')) {
        push(
          'anchors:html-and-docx-reload-durability',
          `Durable heading HTML missing id="heading-café": ${htmlRes.data}`
        );
      }
      if (htmlRes.data.includes('id="heading-fill.1"')) {
        push(
          'anchors:html-and-docx-reload-durability',
          `Temporary fill.1 ID leaked into heading HTML id: ${htmlRes.data}`
        );
      }
      if (htmlRes.data.includes('id="heading-unreferenced_id"')) {
        push(
          'anchors:html-and-docx-reload-durability',
          `Unreferenced heading ID leaked into heading HTML id: ${htmlRes.data}`
        );
      }
    }

    const plainDoc = [
      {
        children: [{ text: 'Plain Heading' }],
        level: 2,
        type: 'heading',
      },
    ] as Value;
    const plainFirst = serializeHtml({ children: plainDoc }, { plugins });
    const plainParsed = plainFirst.ok
      ? parseHtml(plainFirst.data, { plugins })
      : null;
    const plainSecond = plainParsed?.ok
      ? serializeHtml(plainParsed.document, { plugins })
      : null;
    if (
      !plainFirst.ok ||
      !plainSecond?.ok ||
      plainFirst.data !== '<h2>Plain Heading</h2>' ||
      plainSecond.data !== plainFirst.data
    ) {
      push(
        'anchors:html-and-docx-reload-durability',
        `Unreferenced heading HTML round-trip was not idempotent: first=${JSON.stringify(plainFirst)} second=${JSON.stringify(plainSecond)}`
      );
    }

    const reloaded = createEditor({ initialValue: doc, plugins });
    const docxRes = await exportDocx(reloaded, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });
    if (!docxRes.ok) {
      push(
        'anchors:html-and-docx-reload-durability',
        `DOCX export failed on persisted anchors: ${JSON.stringify(docxRes.diagnostics)}`
      );
    }
  }

  const seedCount = light ? 8 : 24;
  const badPorts = ['123456', '99999', '70000'] as const;
  const hosts = ['example.com', 'localhost', 'platejs.org'] as const;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    if (seedFilter !== null && seed !== seedFilter) continue;
    const caseId = `draft:seed-${seed}`;
    if (!shouldRunCase(caseId, caseFilter)) continue;

    const rng = makeRng(seed * 313 + 7);
    const host = pick(rng, hosts);
    const port = pick(rng, badPorts);
    const editor = createEditor({
      plugins: [BaseParagraphPlugin, BaseLinkPlugin],
      initialValue: [{ children: [{ text: 'x' }], type: 'paragraph' }],
    });
    const res = linkParseDraft(editor, `${host}:${port}`);
    if (res.ok || res.reason !== 'invalid') {
      push(
        caseId,
        `malformed port ${host}:${port} expected invalid, got ${JSON.stringify(res)}`
      );
    }
  }
};

const main = async () => {
  const { caseFilter, light, seedFilter } = parseArgs();
  const findings: Finding[] = [];

  runUrlPolicyFamily(findings, light, caseFilter, seedFilter);
  runLinkRulesAndWrapFamily(findings, light, caseFilter, seedFilter);
  runReferenceCodecFamily(findings, light, caseFilter, seedFilter);
  runReferenceDriftAndExtractionFamily(findings, light, caseFilter, seedFilter);
  await runDraftAndAnchorFamily(findings, light, caseFilter, seedFilter);

  if (findings.length > 0) {
    console.error(
      `link-invariants: ${findings.length} finding(s) (${light ? 'light' : 'full'})`
    );
    for (const finding of findings.slice(0, 20)) {
      console.error(
        `  [${finding.family}] ${finding.caseId}: ${finding.detail}`
      );
    }
    process.exit(1);
  }

  console.log(`link-invariants: ok (0 findings, ${light ? 'light' : 'full'})`);
};

await main();
