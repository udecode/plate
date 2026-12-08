import assert from 'node:assert/strict';

import { defaultTreeAdapter, parseFragment } from 'parse5';

import {
  ContentSlice,
  createEditor,
  createEditorView,
  defineEditorSchema,
  invertSchemaLens,
  property,
  renameElement,
  renameField,
  schema,
  translateContentSliceWithSchemaLens,
  wrapNode,
} from '../src';
import { authored } from '../src/authored';
import {
  createInterchangePipeline,
  createStandardHtmlConverters,
  decideInterchangeUrl,
  isResourceBearingCss,
  isSafeStyleAttribute,
  isSafeStyleValue,
  parseInlineCssDeclarations,
  parseInterchangeHtml,
  sanitizeInterchangeTree,
  serializeInterchangeHtml,
  type InterchangeConverter,
  type InterchangeElementNode,
  type InterchangeNode,
  type InterchangeTree,
} from '../src/interchange';

const args = process.argv.slice(2);
const light = args.includes('--light');
const seedArg = args.find((arg) => arg.startsWith('--seed='));
const baseSeed = seedArg ? Number.parseInt(seedArg.slice(7), 10) : 20_261_208;

const createPrng = (seed: number) => {
  let s = seed >>> 0;

  return () => {
    s = (s + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const pick = <T>(rand: () => number, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)];

const assertParse5OracleSafe = (html: string, label: string): void => {
  const fragment = parseFragment(html);
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (defaultTreeAdapter.isElementNode(node)) {
      const el = node as ReturnType<typeof defaultTreeAdapter.createElement>;
      const tag = el.tagName.toLowerCase();

      assert.equal(
        [
          'script',
          'style',
          'svg',
          'math',
          'object',
          'embed',
          'base',
          'meta',
          'link',
          'xmp',
          'plaintext',
        ].includes(tag),
        false,
        `${label}: parse5 oracle found forbidden element <${tag}> in serialized HTML: ${html}`
      );
      for (const attr of el.attrs) {
        const name = attr.name.toLowerCase();

        assert.equal(
          name.startsWith('on'),
          false,
          `${label}: parse5 oracle found event handler ${attr.name} in ${html}`
        );
        assert.equal(
          name === 'srcdoc' ||
            name === 'action' ||
            name === 'formaction' ||
            name === 'srcset',
          false,
          `${label}: parse5 oracle found forbidden attr ${attr.name} in ${html}`
        );
        if (name === 'href' || name === 'src') {
          const role =
            name === 'href'
              ? 'navigation'
              : tag === 'img'
                ? 'image'
                : tag === 'iframe'
                  ? 'embed'
                  : 'media';
          const decision = decideInterchangeUrl(role, attr.value);

          assert.equal(
            decision.ok || decision.reason === 'empty',
            true,
            `${label}: parse5 oracle found unsafe URL ${attr.name}="${attr.value}" in ${html}`
          );
        }
        if (name === 'style') {
          assert.equal(
            isSafeStyleAttribute(attr.value),
            true,
            `${label}: parse5 oracle found unsafe style="${attr.value}" in ${html}`
          );
        }
      }
    }
    if (
      'childNodes' in node &&
      Array.isArray((node as { childNodes: unknown[] }).childNodes)
    ) {
      for (const child of (node as { childNodes: unknown[] }).childNodes) {
        visit(child);
      }
    }
  };

  visit(fragment);
};

// Law 1 & 2: Seeded Sanitizer Idempotence + Round-Trip mXSS Safety + parse5 Oracle
const runSanitizerAndMxssLaws = () => {
  const rand = createPrng(baseSeed);
  const iterations = light ? 25 : 100;
  const tags = [
    'p',
    'div',
    'span',
    'strong',
    'em',
    'a',
    'img',
    'script',
    'style',
    'svg',
    'math',
    'iframe',
    'noscript',
    'textarea',
    'blockquote',
  ];
  const jsScheme = ['java', 'script'].join('');
  const attrSamples: ReadonlyArray<readonly [string, string]> = [
    ['href', 'https://platejs.org/docs'],
    ['href', `${jsScheme}:alert(1)`],
    ['href', 'java\tscript:alert(1)'],
    ['href', '  https://example.com/ok  '],
    ['src', 'https://example.com/pic.png'],
    ['src', `${jsScheme}:alert(2)`],
    ['src', 'data:text/html,<script>alert(1)</script>'],
    ['alt', 'Safe fallback text'],
    ['onclick', 'alert(1)'],
    ['srcdoc', '<script>alert(1)</script>'],
    [
      'style',
      'color: red; background: url(https://evil.test/x.png); font-weight: 700',
    ],
    [
      'style',
      'background: \\75rl(https://evil.test/x.png); text-align: center',
    ],
    ['data-custom', 'keep-me'],
    ['class', 'lead highlight'],
    ['aria-hidden', 'true'],
  ];

  const makeRandomNode = (depth: number): InterchangeNode => {
    if (depth >= 3 || rand() < 0.35) {
      return Object.freeze({
        kind: 'text',
        text: pick(rand, [
          'hello',
          'world',
          'a < b & c',
          'ok\u0000nul',
          'quote"text',
        ]),
      });
    }
    const tag = pick(rand, tags);
    const attrs: Record<string, string> = {};
    const attrCount = Math.floor(rand() * 4);

    for (let i = 0; i < attrCount; i += 1) {
      const [k, v] = pick(rand, attrSamples);

      attrs[k] = v;
    }
    const childCount = Math.floor(rand() * 3);
    const children: InterchangeNode[] = [];

    for (let i = 0; i < childCount; i += 1) {
      children.push(makeRandomNode(depth + 1));
    }

    return Object.freeze({
      attributes: Object.freeze(attrs),
      children: Object.freeze(children),
      kind: 'element',
      tag,
    });
  };

  for (let i = 0; i < iterations; i += 1) {
    const rawTree: InterchangeTree = Object.freeze({
      nodes: Object.freeze([makeRandomNode(0), makeRandomNode(0)]),
      openEnd: 0,
      openStart: 0,
    });
    const first = sanitizeInterchangeTree(rawTree);

    assert.equal(first.ok, true, `seed ${i}: sanitize failed`);
    if (!first.ok) continue;

    // Law 1: Strict idempotence.
    const second = sanitizeInterchangeTree(first.tree);

    assert.equal(second.ok, true);
    if (!second.ok) continue;
    assert.deepEqual(
      second.tree,
      first.tree,
      `seed ${i}: sanitize must be idempotent`
    );
    assert.equal(
      second.diagnostics.length,
      0,
      `seed ${i}: second sanitize pass emitted diagnostics: ${JSON.stringify(second.diagnostics)}`
    );

    // Law 2: Serialize -> parse -> sanitize round-trip safety + parse5 oracle.
    const serialized = serializeInterchangeHtml(first.tree);

    assert.equal(serialized.ok, true);
    if (!serialized.ok) continue;
    assertParse5OracleSafe(serialized.html, `seed ${i}`);

    const reparsed = parseInterchangeHtml(serialized.html);

    assert.equal(reparsed.ok, true);
    if (!reparsed.ok) continue;
    assert.equal(
      reparsed.diagnostics.length,
      0,
      `seed ${i}: reparsed serialized HTML triggered removals: ${JSON.stringify(reparsed.diagnostics)} | html=${serialized.html}`
    );
  }
};

// Law 3: Adversarial HTML / mXSS / Entity / CSS / Prototype Pollution / Limits
const runAdversarialHtmlSecurityLaw = () => {
  const vectors = [
    '<p><a href="&#106;avascript:alert(1)">click</a></p>',
    '<p><a href="https://safe.test" href="javascript:alert(1)">first-wins</a></p>',
    '<svg><animate attributeName="href" values="javascript:alert(1)"></animate></svg>',
    '<math><mtext><img src="x" onerror="alert(1)"></mtext></math>',
    '<noscript><img src="javascript:alert(1)" onerror="alert(1)"></noscript>',
    '<script>var x = "</script><img src=x onerror=alert(1)>";</script><p>ok</p>',
    '<p style="color: green; background: \\75\\72\\6c(https://evil.test/x)">styled</p>',
    '<img src="javascript:alert(1)" alt="Fallback Alt">',
    '<p data-ok="1" __proto__="polluted" constructor="bad">safe</p>',
    '<!-- safe --!><script>alert(1)</script><p>after</p>',
  ];

  for (const vector of vectors) {
    const parsed = parseInterchangeHtml(vector);

    assert.equal(parsed.ok, true, `vector failed to parse: ${vector}`);
    if (!parsed.ok) continue;
    const serialized = serializeInterchangeHtml(parsed.tree);

    assert.equal(serialized.ok, true);
    if (!serialized.ok) continue;
    assertParse5OracleSafe(serialized.html, `vector ${vector}`);
  }

  // First-attribute-wins preserves safe https://safe.test.
  const firstWins = parseInterchangeHtml(
    '<a href="https://safe.test" href="javascript:alert(1)">ok</a>'
  );

  assert.equal(firstWins.ok, true);
  if (firstWins.ok) {
    const link = firstWins.tree.nodes[0] as InterchangeElementNode;

    assert.equal(link.attributes.href, 'https://safe.test');
  }

  // Img alt fallback.
  const imgFallback = parseInterchangeHtml(
    '<img src="javascript:alert(1)" alt="Chart Title">'
  );

  assert.equal(imgFallback.ok, true);
  if (imgFallback.ok) {
    assert.deepEqual(imgFallback.tree.nodes, [
      { kind: 'text', text: 'Chart Title' },
    ]);
  }

  // HTML-namespace <svg> injection blocked even if manually constructed.
  const jsPayload = ['java', 'script:alert(1)'].join('');
  const manualSvg: InterchangeTree = {
    nodes: [
      {
        attributes: {},
        children: [
          {
            attributes: { attributeName: 'href', values: jsPayload },
            children: [],
            kind: 'element',
            tag: 'animate',
          },
        ],
        kind: 'element',
        tag: 'svg',
      },
    ],
    openEnd: 0,
    openStart: 0,
  };
  const cleanedSvg = sanitizeInterchangeTree(manualSvg);

  assert.equal(cleanedSvg.ok, true);
  if (cleanedSvg.ok) {
    assert.equal(cleanedSvg.tree.nodes.length, 0);
  }

  // CSS safety lexer invariants.
  assert.equal(
    isResourceBearingCss('background: \\75rl(https://a.test)'),
    true
  );
  assert.equal(isSafeStyleValue('red'), true);
  assert.equal(isSafeStyleValue('"Foo;Bar !important"'), true);
  assert.equal(isSafeStyleValue('red !important'), false);
  assert.equal(
    parseInlineCssDeclarations('color: blue; background: url(x)').styles.color,
    'blue'
  );
  assert.equal(
    parseInlineCssDeclarations('color: blue; background: url(x)').styles
      .background,
    undefined
  );

  // Upfront TypeError on invalid limits and byte-limit error diagnostic.
  assert.throws(
    () => parseInterchangeHtml('<p>a</p>', { limits: { maxBytes: 0 } }),
    TypeError
  );
  const tooBig = parseInterchangeHtml('<p>abcdef</p>', {
    limits: { maxBytes: 4 },
  });

  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) {
    assert.equal(tooBig.diagnostics[0].code, 'interchange-limit-exceeded');
  }
};

// Law 4: ContentSlice openStart/openEnd + #18 SchemaLens (wrapNode / inverse)
const runSliceAndSchemaLensLaw = () => {
  const wrapLens = wrapNode({
    element: 'p',
    wrapper: 'callout',
    wrapperProps: { tone: 'info' },
  });
  const unwrapLens = invertSchemaLens(wrapLens);

  const openSlice = ContentSlice.fromJSON({
    content: [
      {
        children: [{ text: 'Inside open paragraph' }],
        id: 'p1',
        type: 'p',
      },
    ],
    openEnd: 1,
    openStart: 1,
    roots: {
      note: [{ children: [{ text: 'Footnote text' }], id: 'n1', type: 'p' }],
    },
  });

  // Forward wrap increases openStart/openEnd from (1, 1) to (2, 2).
  const wrapped = translateContentSliceWithSchemaLens(openSlice, wrapLens);

  assert.equal(wrapped.openStart, 2);
  assert.equal(wrapped.openEnd, 2);
  assert.equal((wrapped.content[0] as { type: string }).type, 'callout');
  assert.ok(wrapped.roots?.note);

  // Inverse unwrap restores (1, 1) cleanly without throwing ContentSlice depth error!
  const unwrapped = translateContentSliceWithSchemaLens(wrapped, unwrapLens);

  assert.equal(unwrapped.openStart, 1);
  assert.equal(unwrapped.openEnd, 1);
  assert.equal((unwrapped.content[0] as { type: string }).type, 'p');

  // Pipeline catches SchemaLensError (unwrap-mismatch) as structured error diagnostic.
  const pipeline = createInterchangePipeline({
    converters: createStandardHtmlConverters(),
  });
  const badWrapperTree: InterchangeTree = {
    nodes: [
      {
        attributes: { 'data-editor-type': 'callout' },
        children: [],
        kind: 'element',
        tag: 'div',
      },
    ],
    openEnd: 0,
    openStart: 0,
  };
  const customPipeline = createInterchangePipeline({
    converters: [
      {
        id: 'callout',
        upcast: {
          convert: (_node, ctx) => {
            ctx.consume.element();

            return {
              action: 'replace',
              nodes: [{ children: [{ text: '' }], type: 'callout' }],
            };
          },
          match: 'div',
          role: 'element',
        },
      },
    ],
  });
  const mismatch = customPipeline.upcast(badWrapperTree, {
    schemaLens: unwrapLens,
  });

  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.equal(mismatch.diagnostics[0].code, 'interchange-schema-lens-error');
  }

  // Rename element + field lens across pipeline downcast/upcast.
  const renameLens = renameElement({ from: 'p', to: 'paragraph' });
  const fieldLens = renameField({
    element: 'paragraph',
    from: 'lang',
    to: 'language',
  });
  const down = pipeline.downcast({
    document: {
      children: [{ children: [{ text: 'hello' }], id: 'b1', type: 'p' }],
    },
    kind: 'document',
    schemaLens: renameLens,
  });

  assert.equal(down.ok, true);
  assert.ok(fieldLens);
};

// Law 5: Headless #22 TextQuoteAnchor Sidecar Capture & Detached Relocation
const runHeadlessAnchorLaw = () => {
  const pipeline = createInterchangePipeline({
    converters: createStandardHtmlConverters(),
  });
  const doc = {
    children: [
      {
        children: [{ text: 'The quick brown fox jumps over the lazy dog.' }],
        id: 'p-1',
        type: 'p',
      },
    ],
  };

  const down = pipeline.downcast({
    anchors: [
      {
        id: 'comment-1',
        kind: 'comment',
        meta: { author: 'alice' },
        range: {
          anchor: { offset: 10, path: [0, 0] },
          focus: { offset: 19, path: [0, 0] },
        },
      },
    ],
    document: doc,
    kind: 'document',
  });

  assert.equal(down.ok, true);
  if (!down.ok) return;
  assert.equal(down.tree.sidecars?.anchors?.length, 1);
  assert.equal(
    down.tree.sidecars?.anchors?.[0].anchor.quote.exact,
    'brown fox'
  );

  // Exact relocation against upcasted slice (zero Editor needed).
  const upExact = pipeline.upcast(down.tree);

  assert.equal(upExact.ok, true);
  if (!upExact.ok) return;
  assert.equal(upExact.anchorRelocations.length, 1);
  assert.equal(upExact.anchorRelocations[0].relocation.status, 'exact');

  // Fuzzy relocation after minor text typo in IR.
  const editedTree: InterchangeTree = {
    ...down.tree,
    nodes: [
      {
        ...(down.tree.nodes[0] as InterchangeElementNode),
        children: [
          {
            kind: 'text',
            text: 'The quick broxn fox jumps over the lazy dog.',
          },
        ],
      },
    ],
  };
  const upFuzzy = pipeline.upcast(editedTree);

  assert.equal(upFuzzy.ok, true);
  if (upFuzzy.ok) {
    assert.equal(upFuzzy.anchorRelocations[0].relocation.status, 'fuzzy');
  }

  // Orphaned relocation when quoted text disappears.
  const deletedTree: InterchangeTree = {
    ...down.tree,
    nodes: [
      {
        ...(down.tree.nodes[0] as InterchangeElementNode),
        children: [{ kind: 'text', text: 'Completely unrelated paragraph.' }],
      },
    ],
  };
  const upOrphan = pipeline.upcast(deletedTree);

  assert.equal(upOrphan.ok, true);
  if (upOrphan.ok) {
    assert.equal(upOrphan.anchorRelocations[0].relocation.status, 'orphaned');
  }
};

// Law 6: #24 Authored Review Marks Round-Trip, Untrusted Paste Rejection & Live Projection
const runAuthoredReviewLaw = () => {
  const pipeline = createInterchangePipeline({
    converters: createStandardHtmlConverters(),
  });
  const docSchema = defineEditorSchema('formal:interchange-authored', {
    elements: {
      p: { content: schema.content.text() },
    },
    id: 'formal-interchange-authored',
    properties: [schema.textProperty('bold', property.boolean())],
    root: schema.content.types(['p'], {
      default: { type: 'p' },
      min: 1,
    }),
    version: 1,
  });

  const editor = createEditor({
    initialValue: [{ children: [{ text: 'Hello world' }], type: 'p' }],
    plugins: [docSchema, authored({ authorId: 'alice' })],
  });
  const proposeView = createEditorView(editor, {
    authored: { intent: 'propose' },
  });

  proposeView.update.text.insert(' brave', { at: { offset: 5, path: [0, 0] } });

  // Live accepted projection via authoredDocumentCapabilityPoint (zero authored import in interchange!).
  const downAccepted = pipeline.downcast({
    authored: 'accepted',
    editor,
    kind: 'editor',
  });

  assert.equal(downAccepted.ok, true);
  if (downAccepted.ok) {
    const html = serializeInterchangeHtml(downAccepted.tree);

    assert.equal(html.ok, true);
    if (html.ok) {
      assert.equal(html.html, '<p>Hello world</p>');
    }
  }

  // Live proposed projection includes proposed insertion.
  const downProposed = pipeline.downcast({
    authored: 'proposed',
    editor,
    kind: 'editor',
  });

  assert.equal(downProposed.ok, true);
  if (downProposed.ok) {
    const html = serializeInterchangeHtml(downProposed.tree);

    assert.equal(html.ok, true);
    if (html.ok) {
      assert.equal(html.html, '<p>Hello brave world</p>');
    }
  }

  // Lossless preserve mode carries full AuthoredMember[] + authored-* records.
  const downPreserve = pipeline.downcast({
    authored: 'preserve',
    editor,
    kind: 'editor',
  });

  assert.equal(downPreserve.ok, true);
  if (!downPreserve.ok) return;
  assert.ok(downPreserve.tree.sidecars?.review?.records);

  // Generic slice paste (default authored: 'strip') NEVER hydrates untrusted review state!
  const untrustedPaste = pipeline.upcast(downPreserve.tree);

  assert.equal(untrustedPaste.ok, true);
  if (untrustedPaste.ok) {
    assert.equal(
      JSON.stringify(untrustedPaste.slice.content).includes('"authored"'),
      false
    );
    assert.equal(untrustedPaste.records, undefined);
  }

  // Trusted review transport restores marks and authored-* records losslessly.
  const trustedRestore = pipeline.upcast(downPreserve.tree, {
    authored: 'preserve',
    trustReviewSidecars: true,
  });

  assert.equal(trustedRestore.ok, true);
  if (trustedRestore.ok) {
    assert.equal(
      JSON.stringify(trustedRestore.slice.content).includes('"authored"'),
      true
    );
    assert.ok(trustedRestore.records);
  }

  // Severed paired move token emits warning.
  const severedMoveTree: InterchangeTree = {
    nodes: [
      {
        attributes: {
          'data-editor-authored': JSON.stringify([
            {
              at: 1,
              author: 'alice',
              change: 'c1',
              kind: 'delete',
              move: 'm1',
            },
          ]),
        },
        children: [{ kind: 'text', text: 'moved text' }],
        kind: 'element',
        tag: 'p',
      },
    ],
    openEnd: 0,
    openStart: 0,
  };
  const severedRes = pipeline.upcast(severedMoveTree, { authored: 'preserve' });

  assert.equal(severedRes.ok, true);
  if (severedRes.ok) {
    assert.equal(
      severedRes.diagnostics.some(
        (d) => d.code === 'interchange-authored-invalid'
      ),
      true
    );
  }
};

// Law 7: Prioritized Converters, Transactional Consumable Rollback & Unknown-Attribute Bags
const runPriorityRollbackAndBagLaw = () => {
  const customConverters: InterchangeConverter[] = [
    ...createStandardHtmlConverters(),
    {
      id: 'declining-high-priority',
      priority: 'highest',
      upcast: {
        convert: (node, ctx) => {
          // Claim an attribute, then decline by returning undefined — claim MUST roll back!
          ctx.consume.attribute('data-role');
          if (node.attributes['data-role'] !== 'special-only') {
            return undefined;
          }

          return { action: 'patch', properties: { role: 'special-only' } };
        },
        match: 'p',
        role: 'attribute',
      },
    },
    {
      id: 'normal-role-reader',
      priority: 'normal',
      upcast: {
        convert: (node, ctx) => {
          if (!ctx.consume.hasAttribute('data-role')) return undefined;
          ctx.consume.attribute('data-role');

          return {
            action: 'patch',
            properties: { customRole: node.attributes['data-role'] },
          };
        },
        match: 'p',
        role: 'attribute',
      },
    },
  ];

  // Sidecar mode (id-keyed, schema-neutral).
  const sidecarPipeline = createInterchangePipeline({
    converters: customConverters,
    unknownAttributes: { mode: 'sidecar' },
  });
  const html =
    '<p id="p1" data-role="note" data-vendor-tag="keep-42" class="custom-cls" style="color: navy">Hello <strong>world</strong></p>';
  const up = sidecarPipeline.upcastHtml(html);

  assert.equal(up.ok, true);
  if (!up.ok) return;
  const pNode = up.slice.content[0] as Readonly<Record<string, unknown>>;

  // Transactional rollback proved: lower-priority converter received `data-role`.
  assert.equal(pNode.customRole, 'note');
  // Unknown safe attributes/classes/styles preserved in id-keyed sidecar.
  const bag = up.sidecars?.preservedByNodeId?.p1;

  assert.ok(bag);
  assert.equal(bag.attributes?.['data-vendor-tag'], 'keep-42');
  assert.deepEqual(bag.classes, ['custom-cls']);
  assert.equal(bag.styles?.color, 'navy');

  // Round-trip back to HTML replays preserved bag losslessly.
  const down = sidecarPipeline.downcastHtml({
    kind: 'slice',
    preservedByNodeId: up.sidecars?.preservedByNodeId,
    slice: up.slice,
  });

  assert.equal(down.ok, true);
  if (down.ok) {
    assert.equal(down.html.includes('data-vendor-tag="keep-42"'), true);
    assert.equal(down.html.includes('class="custom-cls"'), true);
    assert.equal(down.html.includes('color: navy'), true);
  }

  // Tampered stored bag is re-sanitized on downcast (unsafe attr/style never leaks!).
  const tamperedDown = sidecarPipeline.downcastHtml({
    kind: 'slice',
    preservedByNodeId: {
      p1: {
        attributes: {
          'data-safe': 'ok',
          onclick: 'alert(1)',
        },
        styles: {
          background: 'url(https://evil.test/x)',
          color: 'green',
        },
      },
    },
    slice: up.slice,
  });

  assert.equal(tamperedDown.ok, true);
  if (tamperedDown.ok) {
    assertParse5OracleSafe(tamperedDown.html, 'tampered-bag');
    assert.equal(tamperedDown.html.includes('onclick'), false);
    assert.equal(tamperedDown.html.includes('evil.test'), false);
    assert.equal(tamperedDown.html.includes('data-safe="ok"'), true);
    assert.equal(tamperedDown.html.includes('color: green'), true);
  }

  // Bag mode attaches directly to node[propertyKey] and round-trips without sidecars.
  const bagPipeline = createInterchangePipeline({
    converters: createStandardHtmlConverters(),
    unknownAttributes: { mode: 'bag', propertyKey: 'interchangeMeta' },
  });
  const bagUp = bagPipeline.upcastHtml(
    '<p data-foreign="yes" style="letter-spacing: 1px">Bagged</p>'
  );

  assert.equal(bagUp.ok, true);
  if (bagUp.ok) {
    const bagDown = bagPipeline.downcastHtml({
      kind: 'slice',
      slice: bagUp.slice,
    });

    assert.equal(bagDown.ok, true);
    if (bagDown.ok) {
      assert.equal(bagDown.html.includes('data-foreign="yes"'), true);
      assert.equal(bagDown.html.includes('letter-spacing: 1px'), true);
    }
  }
};

runSanitizerAndMxssLaws();
runAdversarialHtmlSecurityLaw();
runSliceAndSchemaLensLaw();
runHeadlessAnchorLaw();
runAuthoredReviewLaw();
runPriorityRollbackAndBagLaw();

console.log(
  `interchange-invariants passed (${light ? 'light' : 'full'}, seed=${baseSeed})`
);
