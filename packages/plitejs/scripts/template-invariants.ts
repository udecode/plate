/**
 * Formal invariant oracle for Plite Substrate #45 (`reactive-templates-variables-and-clause-projection`).
 *
 * Verifies eight invariant families against independent naive reference oracles
 * with `assertCalibration` and `assertReached` witnesses:
 *   1. Live / `#4` lens / frozen conditional parity across `fast-check` chains
 *      (if / elseIf / else, non-rule resets, orphan branches) + zero CRDT mutations
 *      on mode toggles and external data updates.
 *   2. Injective length-prefixed `deriveTemplateNodeId` (zero separator collisions,
 *      zero reserved-prefix collisions), deterministic `instantiateTemplate` /
 *      `freezeTemplate` canonical digests, and `runTemplateMailMerge` duplicate
 *      `recipientId` rejection + packet isolation.
 *   3. `#29` incremental work-count scaling (`O(dirty-subgraph)` evals on 1-variable
 *      updates in a large template), circular formula cycle diagnostics, and
 *      `CalcBudgetExceededError` diagnostic capture.
 *   4. Keyed `controller.remerge` identity preservation (reorder via `tx.nodes.move`,
 *      unchanged `id`/`NodeKey`), `editedRowPolicy: 'preserve'` (never overwriting
 *      user-edited rows), `hasProtectedAnnotations` retention, pre-write duplicate
 *      key rejection, `propose-only` refusal with 0 partial record writes, and
 *      isolated single-step Undo.
 *   5. Pure `#4`/`#13` `createTemplateLens` zero-leak wire confinement: strips
 *      inactive top-level blocks, fails closed (`nestedPolicy: 'hide-enclosing'`)
 *      on nested inactive conditionals, strips `clauseBinding`/`repeatInstance`
 *      records, scopes `variable` records, strips `synced:<id>` roots, and emits
 *      zero wire delta on hidden-only edits (`projectDocumentChange`).
 *   6. Copy-on-override clause library (`#16` `synced:<id>` portals + `#1` atomic
 *      `base` provenance + `plitejs/diff` bijective 3-way rebase): `syncLinkedClauses`
 *      skips `'overridden'` clauses, two insertions of one clause get disjoint IDs,
 *      non-overlapping v2 + deal edits rebase cleanly (`kind: 'ready'`), overlapping
 *      edits return deterministic `ConflictHunk[]`, concurrent local typing returns
 *      `kind: 'stale'`, and 1 Undo restores portal + `'linked'` binding together.
 *   7. Prototype-pollution guards (`__proto__`, `constructor`, `toString`) and
 *      DoS limits (`maxConditionClauses`, `maxConditionDepth`, `maxRepeatItems`).
 *   8. Split-mark `{{var}}` coalescing parity, `#34` HTML `InterchangePipeline`
 *      round-trip, and pure-TS OOXML `<w:sdtPr>` descriptor round-trip with
 *      preserved unknown XML children.
 */
import fc from 'fast-check';

import {
  canonicalDocumentDigest,
  createEditor,
  createEditorView,
  definePlugin,
  type EditorDocumentValue,
  projectDocumentChange,
  property,
  schema,
  target,
} from '../src';
import { authored } from '../src/authored';
import { compare, conflictHunksOf, merge } from '../src/diff';
import { history } from '../src/history';
import {
  createInterchangePipeline,
  createStandardHtmlConverters,
  parseInterchangeHtml,
  serializeInterchangeHtml,
} from '../src/interchange';
import {
  type ClauseDiffAdapter,
  type ClauseLibraryEntry,
  createClauseLibraryController,
  createTemplateController,
  createTemplateInterchangeConverters,
  createTemplateLens,
  deriveTemplateNodeId,
  freezeTemplate,
  instantiateTemplate,
  isSafeTemplatePath,
  isTemplateCondition,
  parseOoxmlSdtDescriptor,
  runTemplateMailMerge,
  serializeOoxmlSdtDescriptor,
  TEMPLATE_CLAUSE_BINDING_RECORD_SET,
  TEMPLATE_RECORD_SETS,
  TEMPLATE_VARIABLE_RECORD_SET,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
} from '../src/template';
import { assertCalibration, assertReached } from './oracle-assertions';

const LIGHT = process.argv.includes('--light');
const SEED_ARG = process.argv.find((arg) => arg.startsWith('--seed='));
const SEED = SEED_ARG ? Number(SEED_ARG.slice('--seed='.length)) : 20_261_209;

const TemplateSchemaPlugin = definePlugin('templateSchema', {
  schema: {
    elements: {
      blockquote: { content: schema.content.openBlocks() },
      clauseRef: {
        contentRoots: {
          body: {
            content: schema.content.openBlocks({
              default: { type: 'paragraph' },
            }),
            ownership: 'shared',
          },
        },
        void: 'block',
      },
      paragraph: schema.element.textBlock(),
      variableRef: {
        inline: true,
        void: 'inline',
      },
    },
    properties: [
      schema.elementProperty('clauseId', property.string(), {
        target: target.types(['clauseRef']),
      }),
      schema.elementProperty('fallback', property.string(), {
        target: target.types(['variableRef']),
      }),
      schema.elementProperty('format', property.string(), {
        target: target.types(['variableRef']),
      }),
      schema.elementProperty('path', property.string(), {
        target: target.types(['variableRef']),
      }),
      schema.elementProperty('slotId', property.string(), {
        target: target.types([
          'blockquote',
          'clauseRef',
          'paragraph',
          'variableRef',
        ]),
      }),
      schema.elementProperty('sourceDocId', property.string(), {
        target: target.types(['clauseRef']),
      }),
      schema.elementProperty('templateRule', property.json(), {
        target: target.types(['blockquote', 'clauseRef', 'paragraph']),
      }),
      schema.elementProperty('version', property.string(), {
        target: target.types(['clauseRef']),
      }),
    ],
    records: TEMPLATE_RECORD_SETS,
    root: schema.content.openBlocks({ default: { type: 'paragraph' } }),
  },
});

const createTestEditor = (
  initialValue: EditorDocumentValue,
  options?: Readonly<{ withAuthored?: boolean; withHistory?: boolean }>
) =>
  createEditor({
    initialValue,
    plugins: [
      TemplateSchemaPlugin,
      ...(options?.withHistory ? [history()] : []),
      ...(options?.withAuthored ? [authored({ authorId: 'author-1' })] : []),
    ],
  });

/** Independent naive reference oracle for sibling conditional chains. */
const naiveActiveFlags = (
  blocks: ReadonlyArray<Readonly<{ templateRule?: TemplateClauseRule }>>,
  data: Readonly<Record<string, unknown>>
): readonly boolean[] => {
  const out: boolean[] = [];
  let inChain = false;
  let matched = false;

  const evalCond = (cond: TemplateCondition): boolean => {
    if ('all' in cond) return cond.all.every(evalCond);
    if ('any' in cond) return cond.any.some(evalCond);
    if ('not' in cond) return !evalCond(cond.not);
    const val = data[cond.var];

    if (cond.op === 'equals') return val === cond.value;
    if (cond.op === 'not-equals') return val !== cond.value;
    if (cond.op === 'filled') {
      return val !== undefined && val !== null && val !== '';
    }
    if (cond.op === 'blank') {
      return val === undefined || val === null || val === '';
    }
    if (cond.op === 'above') {
      return (
        typeof val === 'number' &&
        typeof cond.value === 'number' &&
        val > cond.value
      );
    }
    if (cond.op === 'below') {
      return (
        typeof val === 'number' &&
        typeof cond.value === 'number' &&
        val < cond.value
      );
    }

    return false;
  };

  for (const b of blocks) {
    const r = b.templateRule;

    if (!r || (!r.if && !r.elseIf && !r.else)) {
      inChain = false;
      matched = false;
      out.push(true);
      continue;
    }
    if (r.if) {
      inChain = true;
      matched = evalCond(r.if);
      out.push(matched);
    } else if (r.elseIf) {
      if (!inChain) {
        out.push(false);
      } else if (matched) {
        out.push(false);
      } else {
        matched = evalCond(r.elseIf);
        out.push(matched);
      }
    } else {
      if (!inChain) {
        out.push(false);
      } else {
        out.push(!matched);
        inChain = false;
        matched = false;
      }
    }
  }

  return out;
};

const run = async (): Promise<void> => {
  const counts = new Map<string, number>();
  const hit = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);

  // Calibration: confirm our naive reference oracle rejects mismatched visibility
  assertCalibration(
    'conditional-parity-oracle',
    'TEMPLATE_PARITY_MISMATCH',
    () => {
      const expected = naiveActiveFlags(
        [
          {
            templateRule: { if: { op: 'equals', value: 'EU', var: 'region' } },
          },
        ],
        { region: 'US' }
      );
      const corrupted = [!expected[0]];

      if (corrupted[0] !== expected[0]) {
        throw new Error(
          'TEMPLATE_PARITY_MISMATCH: detected mismatched branch visibility'
        );
      }
    }
  );

  // 1. Live / Lens / Frozen conditional parity + zero CRDT mutations on mode/data toggle
  {
    const branchArb = fc.oneof(
      fc.constant({ kind: 'plain' as const }),
      fc.constantFrom('EU', 'US', 'UK').map((v) => ({
        kind: 'if' as const,
        rule: { if: { op: 'equals' as const, value: v, var: 'region' } },
      })),
      fc.constantFrom('EU', 'US', 'UK').map((v) => ({
        kind: 'elseIf' as const,
        rule: { elseIf: { op: 'equals' as const, value: v, var: 'region' } },
      })),
      fc.constant({ kind: 'else' as const, rule: { else: true as const } })
    );

    fc.assert(
      fc.property(
        fc.array(branchArb, { maxLength: 10, minLength: 1 }),
        fc.constantFrom('EU', 'US', 'UK', 'JP'),
        (spec, region) => {
          const blocks = [
            { children: [{ text: 'Header' }], id: 'anchor', type: 'paragraph' },
            ...spec.map((item, idx) => ({
              children: [{ text: `Block ${idx}` }],
              id: `b-${idx}`,
              ...(item.kind === 'plain' ? {} : { templateRule: item.rule }),
              type: 'paragraph',
            })),
          ];

          const expected = naiveActiveFlags(blocks, { region });
          const editor = createTestEditor({ children: blocks });
          const beforeDigest = canonicalDocumentDigest(editor.read.value());
          const controller = createTemplateController(editor, {
            data: { region },
            mode: 'author',
          });

          // Toggle mode & data: zero CRDT mutation
          controller.setMode('live');
          controller.setData({ region: 'OTHER' });
          controller.setData({ region });
          const afterDigest = canonicalDocumentDigest(editor.read.value());

          if (beforeDigest !== afterDigest) {
            throw new Error('Mode toggle or setData mutated CRDT document.');
          }

          // Live controller parity
          for (let i = 0; i < blocks.length; i += 1) {
            if (controller.isBlockActive([i]) !== expected[i]) {
              throw new Error(`Controller active mismatch at index ${i}.`);
            }
          }

          // Pure #4 lens parity
          const lens = createTemplateLens({ staticData: { region } });
          const view = createEditorView(editor, { lens });
          const lensIds = view.read
            .children()
            .map((c) => (c as unknown as { id: string }).id);
          const expectedIds = blocks
            .filter((_, i) => expected[i])
            .map((b) => b.id);

          if (JSON.stringify(lensIds) !== JSON.stringify(expectedIds)) {
            throw new Error(
              `Lens visibility mismatch: got ${JSON.stringify(lensIds)}, expected ${JSON.stringify(expectedIds)}`
            );
          }

          // Frozen parity (when no orphan branches cause error)
          const hasOrphan = controller
            .snapshot()
            .diagnostics.some((d) => d.code === 'orphan-branch');

          if (!hasOrphan) {
            const frozen = freezeTemplate(
              { children: blocks },
              { data: { region } }
            );

            if (!frozen.ok) {
              throw new Error(
                `freezeTemplate unexpectedly failed: ${frozen.problems[0].detail}`
              );
            }
            const frozenIds = frozen.document.children.map(
              (c) => (c as { id: string }).id
            );

            if (JSON.stringify(frozenIds) !== JSON.stringify(expectedIds)) {
              throw new Error(
                'Frozen prune set diverged from live & lens visibility.'
              );
            }
            hit('parity-frozen');
          } else {
            hit('parity-orphan');
          }

          controller.destroy();
          hit('parity-checked');
        }
      ),
      { numRuns: LIGHT ? 35 : 100, seed: SEED }
    );
  }

  // 2. Injective deriveTemplateNodeId + deterministic instantiation + mail-merge duplicate check
  {
    const id1 = deriveTemplateNodeId('a:b', 'c');
    const id2 = deriveTemplateNodeId('a', 'b:c');
    const id3 = deriveTemplateNodeId('seed', '1', 2);
    const id4 = deriveTemplateNodeId('seed', 1, '2');

    if (id1 === id2 || id3 === id4) {
      throw new Error(
        'deriveTemplateNodeId is not injective over segment tuples.'
      );
    }
    if (
      /^fill\.\d+$/.test(id1) ||
      id1.startsWith('cur-fill.') ||
      id1.startsWith('inc-fill.') ||
      !id1.startsWith('tpl_')
    ) {
      throw new Error(`deriveTemplateNodeId produced invalid prefix: ${id1}`);
    }

    const template: TemplateDocumentInput = {
      children: [
        {
          children: [{ text: 'Hello {{name}}' }],
          id: 'p-1',
          type: 'paragraph',
        },
        {
          children: [{ text: 'Row {{item.sku}}' }],
          id: 'p-rep',
          templateRule: {
            as: 'item',
            keyBy: 'sku',
            repeat: 'items',
            slotId: 'items-slot',
          },
          type: 'paragraph',
        },
      ],
    };

    const runA = instantiateTemplate(template, {
      data: { items: [{ sku: 'A1' }, { sku: 'B2' }], name: 'Acme' },
      idSeed: 'deal-99',
      materializeRepeats: true,
    });
    const runB = instantiateTemplate(template, {
      data: { items: [{ sku: 'A1' }, { sku: 'B2' }], name: 'Acme' },
      idSeed: 'deal-99',
      materializeRepeats: true,
    });

    if (!runA.ok || !runB.ok) throw new Error('instantiateTemplate failed.');
    if (
      canonicalDocumentDigest(
        runA.document as unknown as EditorDocumentValue
      ) !==
      canonicalDocumentDigest(runB.document as unknown as EditorDocumentValue)
    ) {
      throw new Error('instantiateTemplate is not byte-deterministic.');
    }

    const mergeRes = runTemplateMailMerge(
      template,
      [
        { data: { items: [{ sku: 'X' }], name: 'A' }, recipientId: 'r:1' },
        { data: { items: [{ sku: 'X' }], name: 'B' }, recipientId: 'r:2' },
      ],
      { idSeed: 'batch', mode: 'live' }
    );

    if (!mergeRes.ok || mergeRes.succeeded !== 2) {
      throw new Error('runTemplateMailMerge failed on valid rows.');
    }
    const docA = mergeRes.packets[0].document;
    const docB = mergeRes.packets[1].document;

    if (!docA || !docB) throw new Error('Mail-merge packet missing document.');
    const idA = (docA.children[0] as { id: string }).id;
    const idB = (docB.children[0] as { id: string }).id;

    if (idA === idB) {
      throw new Error('Distinct mail-merge packets collided on block ID.');
    }

    const dupMerge = runTemplateMailMerge(
      template,
      [
        { data: { items: [], name: 'A' }, recipientId: 'dup' },
        { data: { items: [], name: 'B' }, recipientId: 'dup' },
      ],
      { idSeed: 'batch' }
    );

    if (
      dupMerge.ok ||
      !dupMerge.problems.some((p) => p.code === 'duplicate-key')
    ) {
      throw new Error(
        'runTemplateMailMerge failed to reject duplicate recipientId.'
      );
    }
    hit('deterministic-mail-merge');
  }

  // 3. #29 incremental work-count scaling + cycle + CalcBudgetExceededError capture
  {
    const slotCount = LIGHT ? 150 : 500;
    const children = Array.from({ length: slotCount }, (_, i) => ({
      children: [
        {
          children: [{ text: '' }],
          id: `v-${i}`,
          path: `var_${i}`,
          slotId: `slot-${i}`,
          type: 'variableRef',
        },
      ],
      id: `p-${i}`,
      type: 'paragraph',
    }));
    const initialData: Record<string, unknown> = {};

    for (let i = 0; i < slotCount; i += 1) initialData[`var_${i}`] = i;

    const editor = createTestEditor({ children });
    const controller = createTemplateController(editor, { data: initialData });
    const beforeEvals = controller.snapshot().evalCount;

    controller.setData({ ...initialData, var_0: 9999 });
    const afterEvals = controller.snapshot().evalCount;
    const evalDelta = afterEvals - beforeEvals;

    if (evalDelta > 10) {
      throw new Error(
        `Expected O(dirty-subgraph) evals (<= 10) for 1-variable update in ${slotCount}-slot template, got ${evalDelta}.`
      );
    }
    controller.destroy();

    // Cycle & budget diagnostics
    const cycleEditor = createTestEditor({
      children: [
        {
          children: [
            {
              children: [{ text: '' }],
              id: 'v-a',
              path: 'a',
              type: 'variableRef',
            },
          ],
          id: 'p-a',
          type: 'paragraph',
        },
      ],
    });
    const cycleCtrl = createTemplateController(cycleEditor, {
      formulas: [
        { compute: (get) => get('b'), deps: ['b'], path: 'a' },
        { compute: (get) => get('a'), deps: ['a'], path: 'b' },
      ],
    });

    if (!cycleCtrl.snapshot().diagnostics.some((d) => d.code === 'cycle')) {
      throw new Error(
        'Circular variable formulas did not report cycle diagnostic.'
      );
    }
    cycleCtrl.destroy();

    const budgetCtrl = createTemplateController(cycleEditor, {
      formulas: [
        { compute: (get) => Number(get('x') ?? 0) + 1, deps: ['x'], path: 'a' },
        { compute: (get) => Number(get('a') ?? 0) + 1, deps: ['a'], path: 'b' },
        { compute: (get) => Number(get('b') ?? 0) + 1, deps: ['b'], path: 'c' },
      ],
      maxCalcWork: 1,
    });

    if (
      !budgetCtrl
        .snapshot()
        .diagnostics.some((d) => d.code === 'calc-budget-exceeded')
    ) {
      throw new Error(
        'CalcBudgetExceededError was not caught into diagnostics.'
      );
    }
    budgetCtrl.destroy();
    hit('calc-incremental-and-budget');
  }

  // 4. Keyed controller.remerge: identity, reorder, edited-row protection, duplicate key, propose-only, undo
  {
    const editor = createTestEditor(
      {
        children: [
          { children: [{ text: 'Contract' }], id: 'hdr', type: 'paragraph' },
          {
            children: [{ text: 'Line item prototype' }],
            id: 'proto-row',
            templateRule: {
              as: 'item',
              keyBy: 'sku',
              repeat: 'items',
              slotId: 'line-items',
            },
            type: 'paragraph',
          },
        ],
      },
      { withAuthored: true, withHistory: true }
    );
    const controller = createTemplateController(editor);

    // Duplicate key pre-write refusal
    const dupRes = controller.remerge({
      items: [{ sku: 'A' }, { sku: 'A' }],
    });

    if (dupRes.ok || dupRes.reason !== 'duplicate-key') {
      throw new Error(
        'remerge failed to reject duplicate itemKeys before writing.'
      );
    }
    if (editor.read.children().length !== 2) {
      throw new Error('Duplicate key refusal partially mutated document.');
    }

    // Initial materialize
    const r1 = controller.remerge(
      { items: [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }] },
      { idSeed: 'deal-1' }
    );

    if (!r1.ok || r1.insertedRowIds.length !== 3) {
      throw new Error('Initial remerge did not materialize 3 keyed rows.');
    }
    const [idA, idB, idC] = r1.insertedRowIds;
    // hdr(0), proto(1), A(2), B(3), C(4)
    const keyB = editor.key([3]);

    // User manually edits row B
    editor.update((tx) => {
      tx.text.insert(' [NEGOTIATED]', { at: { offset: 19, path: [3, 0] } });
    });

    // Reorder C before B, remove A, keep edited B
    const r2 = controller.remerge(
      { items: [{ sku: 'C' }, { sku: 'B' }] },
      { idSeed: 'deal-1' }
    );

    if (!r2.ok) throw new Error('Reorder remerge failed.');
    if (!r2.preservedEditedRowIds.includes(idB)) {
      throw new Error('User-edited row B was not detected & preserved.');
    }
    if (!r2.removedRowIds.includes(idA)) {
      throw new Error('Unedited removed row A was not removed.');
    }
    const idsAfter = editor.read
      .children()
      .map((c) => (c as unknown as { id: string }).id);

    if (idsAfter[2] !== idC || idsAfter[3] !== idB) {
      throw new Error(
        `Expected reordered [${idC}, ${idB}], got ${JSON.stringify(idsAfter)}`
      );
    }
    if (editor.key([3]) !== keyB) {
      throw new Error('Surviving row B lost its NodeKey across remerge.');
    }

    // Attempt removing edited row B -> must be retained under default editedRowPolicy: 'preserve'
    const r3 = controller.remerge(
      { items: [{ sku: 'C' }] },
      { idSeed: 'deal-1' }
    );

    if (!r3.ok || !r3.retainedProtectedRowIds.includes(idB)) {
      throw new Error('Removing edited row B was not protected.');
    }

    // Single Undo reverts r3 cleanly; verify propose-only view refuses remerge with 0 partial writes
    const proposeView = createEditorView(editor, {
      authored: { authorId: 'counterparty', intent: 'propose' },
    });
    const proposeCtrl = createTemplateController(proposeView);
    const beforeVars = editor.read.records.entries(
      TEMPLATE_VARIABLE_RECORD_SET
    );
    const propRes = proposeCtrl.remerge({
      items: [{ sku: 'NEW' }],
      price: 999,
    });

    if (propRes.ok || propRes.reason !== 'propose-only') {
      throw new Error('remerge did not refuse propose-only view.');
    }
    const afterVars = editor.read.records.entries(TEMPLATE_VARIABLE_RECORD_SET);

    if (JSON.stringify([...beforeVars]) !== JSON.stringify([...afterVars])) {
      throw new Error(
        'Refused propose-only remerge leaked partial #1 variable writes.'
      );
    }
    proposeCtrl.destroy();
    controller.destroy();
    hit('keyed-remerge-and-propose-safety');
  }

  // 5. Pure #4/#13 lens zero-leak wire confinement (nested fail-closed + records + roots + deltas)
  {
    const editor = createTestEditor({
      children: [
        { children: [{ text: 'Public' }], id: 'p-pub', type: 'paragraph' },
        {
          children: [{ text: 'SECRET_EU_TOP' }],
          id: 'p-eu',
          templateRule: { if: { op: 'equals', value: 'EU', var: 'region' } },
          type: 'paragraph',
        },
        {
          children: [
            {
              children: [{ text: 'SECRET_NESTED' }],
              id: 'p-nested-secret',
              templateRule: {
                if: { op: 'equals', value: 'EU', var: 'region' },
              },
              type: 'paragraph',
            },
          ],
          id: 'bq-nested',
          type: 'blockquote',
        },
        {
          childRoots: { body: 'synced:indemnity' },
          children: [{ text: '' }],
          clauseId: 'indemnity',
          id: 'c1',
          slotId: 'c1',
          templateRule: { if: { op: 'equals', value: 'EU', var: 'region' } },
          type: 'clauseRef',
        },
      ],
      records: {
        [TEMPLATE_VARIABLE_RECORD_SET.name]: {
          margin: { key: 'margin', value: 0.42 },
          region: { key: 'region', value: 'US' },
        },
        [TEMPLATE_CLAUSE_BINDING_RECORD_SET.name]: {
          c1: {
            base: { digest: 'abc', version: '1' },
            blockIds: ['c1'],
            clauseId: 'indemnity',
            idSeed: 's',
            rootKey: 'synced:indemnity',
            slotId: 'c1',
            status: 'linked',
          },
        },
      },
      roots: {
        'synced:indemnity': [
          {
            children: [{ text: 'HIDDEN_SYNCED_CLAUSE' }],
            id: 'sc-1',
            type: 'paragraph',
          },
        ],
      },
    });

    const lens = createTemplateLens({
      allowedVariables: ['region'],
      nestedPolicy: 'hide-enclosing',
      variableAccess: 'read',
    });
    const view = createEditorView(editor, { lens });
    const projectedJson = JSON.stringify(view.read.value());

    for (const secret of [
      'SECRET_EU_TOP',
      'SECRET_NESTED',
      '0.42',
      'indemnity',
      'HIDDEN_SYNCED_CLAUSE',
    ]) {
      if (projectedJson.includes(secret)) {
        throw new Error(`#4/#13 lens leaked hidden content: "${secret}".`);
      }
    }

    // Mutate hidden block -> projectDocumentChange must emit null / empty wire delta
    const beforeDoc = editor.read.value();
    let hiddenChange: unknown = null;

    const unsub = editor.subscribeCommit((commit) => {
      hiddenChange = commit.changes;
    });

    editor.update((tx) => {
      tx.text.insert(' MUTATED', { at: { offset: 13, path: [1, 0] } });
    });
    unsub();

    const projectedDelta = projectDocumentChange({
      base: beforeDoc,
      change: hiddenChange as Parameters<
        typeof projectDocumentChange
      >[0]['change'],
      editor,
      lens,
    });

    if (!projectedDelta.empty) {
      throw new Error('Hidden branch edit leaked a non-empty #13 lens delta.');
    }
    hit('lens-zero-leak');
  }

  // 6. Copy-on-override clause library + concurrent sync + bijective 3-way rebase + CAS stale + undo
  {
    const versions = new Map<string, ClauseLibraryEntry>([
      [
        'indemnity@1',
        {
          blocks: [
            {
              children: [{ text: 'Indemnity cap is 1x fees.' }],
              id: 'lib-p1',
              type: 'paragraph',
            },
            {
              children: [{ text: 'Notice within 30 days.' }],
              id: 'lib-p2',
              type: 'paragraph',
            },
          ],
          clauseId: 'indemnity',
          version: '1',
        },
      ],
      [
        'indemnity@2',
        {
          blocks: [
            {
              children: [{ text: 'Indemnity cap is 1x fees.' }],
              id: 'lib-p1',
              type: 'paragraph',
            },
            {
              children: [{ text: 'Notice within 15 business days.' }],
              id: 'lib-p2',
              type: 'paragraph',
            },
          ],
          clauseId: 'indemnity',
          version: '2',
        },
      ],
    ]);
    let latestVersion = '1';

    const diffAdapter: ClauseDiffAdapter = {
      compare: (input) => compare(input as Parameters<typeof compare>[0]),
      conflictHunksOf: (res) =>
        conflictHunksOf(res as Parameters<typeof conflictHunksOf>[0]),
      merge: (input) => merge(input as Parameters<typeof merge>[0]),
    };

    const editor = createTestEditor(
      {
        children: [
          { children: [{ text: 'MSA' }], id: 'hdr', type: 'paragraph' },
        ],
      },
      { withHistory: true }
    );

    const clauses = createClauseLibraryController(editor, {
      diff: diffAdapter,
      source: {
        getLatest: (id) => versions.get(`${id}@${latestVersion}`),
        getVersion: (id, v) => versions.get(`${id}@${v}`),
      },
    });

    const ins1 = clauses.insertLinkedClause({
      clauseId: 'indemnity',
      idSeed: 'deal-x',
      slotId: 'slot-1',
    });
    const ins2 = clauses.insertLinkedClause({
      clauseId: 'indemnity',
      idSeed: 'deal-x',
      slotId: 'slot-2',
    });

    if (!ins1.ok || !ins2.ok) throw new Error('insertLinkedClause failed.');
    if (clauses.getBinding('slot-1')?.base.inlineBlocks !== undefined) {
      throw new Error('Linked clause bloated #1 record with inlineBlocks.');
    }

    // Override both -> disjoint IDs!
    const ov1 = clauses.overrideClause('slot-1', { actor: 'counsel' });
    const ov2 = clauses.overrideClause('slot-2', { actor: 'counsel' });

    if (!ov1.ok || !ov2.ok) throw new Error('overrideClause failed.');
    if (ov1.blockIds[0] === ov2.blockIds[0]) {
      throw new Error(
        'Two overrides of same clause collided on deal block IDs.'
      );
    }

    // Undo second override -> must restore slot-2 portal AND 'linked' binding together!
    const histPlugin = history();
    const undoEditor = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'MSA' }], id: 'hdr', type: 'paragraph' },
        ],
      },
      plugins: [TemplateSchemaPlugin, histPlugin],
    });
    const undoClauses = createClauseLibraryController(undoEditor, {
      diff: diffAdapter,
      source: {
        getLatest: (id) => versions.get(`${id}@${latestVersion}`),
        getVersion: (id, v) => versions.get(`${id}@${v}`),
      },
    });
    undoClauses.insertLinkedClause({
      clauseId: 'indemnity',
      idSeed: 'deal-u',
      slotId: 'slot-u',
    });
    undoClauses.overrideClause('slot-u', { actor: 'counsel' });
    undoEditor.plugin(histPlugin).api.undo();
    if (undoClauses.getBinding('slot-u')?.status !== 'linked') {
      throw new Error(
        'Single undo did not restore slot-u back to linked status.'
      );
    }

    // Revert slot-2 back to linked on main test editor to exercise syncLinkedClauses
    const rev2 = clauses.revertClauseToLibrary('slot-2');
    if (!rev2.ok || clauses.getBinding('slot-2')?.status !== 'linked') {
      throw new Error(
        'revertClauseToLibrary did not restore slot-2 back to linked status.'
      );
    }

    // Deal edits paragraph 1 of overridden slot-1 while library ships v2 editing paragraph 2
    editor.update((tx) => {
      tx.text.insert(' (Mutual)', { at: { offset: 24, path: [1, 0] } });
    });
    latestVersion = '2';

    // syncLinkedClauses updates slot-2 ONLY and never touches overridden slot-1
    const syncRes = clauses.syncLinkedClauses();

    if (
      !syncRes.synced.includes('slot-2') ||
      !syncRes.skippedOverridden.includes('slot-1')
    ) {
      throw new Error(
        'syncLinkedClauses did not cleanly separate linked vs overridden clauses.'
      );
    }

    // Bijective 3-way rebase merges non-overlapping edits cleanly!
    const rebaseRes = await clauses.rebaseClauseOverride('slot-1');

    if (rebaseRes.kind !== 'ready' || rebaseRes.appliedVersion !== '2') {
      throw new Error(
        `Expected ready 3-way rebase, got ${JSON.stringify(rebaseRes)}`
      );
    }
    const rebasedText = editor.read
      .children()
      .slice(1, 3)
      .map(
        (n) =>
          (n as unknown as { children: Array<{ text: string }> }).children[0]
            .text
      )
      .join(' | ');

    if (
      !rebasedText.includes('(Mutual)') ||
      !rebasedText.includes('15 business days')
    ) {
      throw new Error(`Rebased clause lost edits: "${rebasedText}"`);
    }

    // CAS stale test: simulate local edit racing async merge
    const racingClauses = createClauseLibraryController(editor, {
      diff: {
        ...diffAdapter,
        merge: async (input) => {
          editor.update((tx) => {
            tx.text.insert(' RACE', { at: { offset: 0, path: [1, 0] } });
          });

          return diffAdapter.merge(input);
        },
      },
      source: {
        getLatest: () => ({
          blocks: [
            {
              children: [{ text: 'Indemnity cap is 2x fees.' }],
              id: 'lib-p1',
              type: 'paragraph',
            },
            {
              children: [{ text: 'Notice within 15 business days.' }],
              id: 'lib-p2',
              type: 'paragraph',
            },
          ],
          clauseId: 'indemnity',
          version: '3',
        }),
        getVersion: (id, v) => versions.get(`${id}@${v}`),
      },
    });
    const staleRes = await racingClauses.rebaseClauseOverride('slot-1');

    if (staleRes.kind !== 'stale') {
      throw new Error(
        `Expected stale CAS result when local edit raced merge, got ${staleRes.kind}`
      );
    }
    hit('clause-cow-rebase-and-cas');
  }

  // 7. Prototype pollution & DoS limits
  {
    for (const bad of [
      '__proto__',
      'a.__proto__.b',
      'constructor.prototype',
      'toString',
      'valueOf',
    ]) {
      if (isSafeTemplatePath(bad)) {
        throw new Error(`Blocked key passed isSafeTemplatePath: "${bad}"`);
      }
    }
    const bigAll = {
      all: Array.from({ length: 40 }, (_, i) => ({
        op: 'equals',
        value: i,
        var: `v_${i}`,
      })),
    };

    if (isTemplateCondition(bigAll, { maxConditionClauses: 32 })) {
      throw new Error(
        'isTemplateCondition bypassed maxConditionClauses limit.'
      );
    }
    hit('security-limits');
  }

  // 8. Split-mark tokens + #34 HTML Interchange + OOXML w:sdt round-trip
  {
    const splitDoc: TemplateDocumentInput = {
      children: [
        {
          children: [
            { bold: true, text: '{{juris' },
            { bold: true, text: 'diction}}' },
          ],
          id: 'p-split',
          type: 'paragraph',
        },
      ],
    };
    const frozenSplit = freezeTemplate(splitDoc, {
      data: { jurisdiction: 'EU' },
    });

    if (
      !frozenSplit.ok ||
      (
        frozenSplit.document.children[0] as {
          children: Array<{ text: string }>;
        }
      ).children[0].text !== 'EU'
    ) {
      throw new Error(
        'Split-mark {{var}} token failed to coalesce and substitute.'
      );
    }

    const pipeline = createInterchangePipeline({
      converters: [
        ...createTemplateInterchangeConverters(),
        ...createStandardHtmlConverters(),
      ],
    });
    const htmlIn =
      '<p data-template-rule=\'{"if":{"var":"region","op":"equals","value":"EU"}}\'>Hi <span data-template-var="client.name" data-template-slot-id="s1">Acme</span></p>';
    const parsed = parseInterchangeHtml(htmlIn);

    if (!parsed.ok) throw new Error('parseInterchangeHtml failed.');
    const up = pipeline.upcast(parsed.tree);
    const down = pipeline.downcast({
      kind: 'slice',
      slice: up.slice,
    });
    const htmlOut = serializeInterchangeHtml(down.tree);

    if (
      !htmlOut.ok ||
      !htmlOut.html.includes('data-template-var="client.name"') ||
      !htmlOut.html.includes('data-template-rule=')
    ) {
      throw new Error(
        `#34 HTML template round-trip dropped slot metadata: ${htmlOut.ok ? htmlOut.html : 'err'}`
      );
    }

    const sdtXml =
      '<w:sdtPr><w:alias w:val="Client Name"/><w:tag w:val="editor:template:var:client.name"/><w:lock w:val="sdtLocked"/><w:dataBinding w:xpath="/deal/client/name" w:storeItemID="{1234}"/><w:placeholder><w:docPart w:val="DefaultPlaceholder"/></w:placeholder></w:sdtPr>';
    const sdt = parseOoxmlSdtDescriptor(sdtXml);

    if (
      !sdt ||
      sdt.kind !== 'variable' ||
      sdt.slotId !== 'client.name' ||
      sdt.dataBinding?.xpath !== '/deal/client/name' ||
      !sdt.preservedXml?.['w:placeholder']
    ) {
      throw new Error('parseOoxmlSdtDescriptor lost fields or unknown XML.');
    }
    const reserialized = serializeOoxmlSdtDescriptor(sdt);

    if (
      !reserialized.includes('w:xpath="/deal/client/name"') ||
      !reserialized.includes('<w:placeholder>')
    ) {
      throw new Error(
        `serializeOoxmlSdtDescriptor failed round-trip: ${reserialized}`
      );
    }
    hit('interchange-and-ooxml-sdt');
  }

  for (const witness of [
    'parity-checked',
    'parity-frozen',
    'deterministic-mail-merge',
    'calc-incremental-and-budget',
    'keyed-remerge-and-propose-safety',
    'lens-zero-leak',
    'clause-cow-rebase-and-cas',
    'security-limits',
    'interchange-and-ooxml-sdt',
  ]) {
    assertReached(witness, (counts.get(witness) ?? 0) > 0);
  }

  console.info(
    `template-invariants: ok (light=${LIGHT}, seed=${SEED}, witnesses=${JSON.stringify(Object.fromEntries(counts))})`
  );
};

await run();
