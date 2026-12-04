import assert from 'node:assert/strict';

import {
  createEditor,
  createEditorView,
  definePluginCompartment,
  defineIndex,
  definePlugin,
  defineRecordSet,
  defineStateField,
  EditorIndexCycleError,
  ElementApi,
  fractionalKeyBetween,
  property,
  schema,
  TextApi,
  type Descendant,
  type Editor,
  type Path,
} from '../src';
import { createAuthoredPlugin } from '../src/authored/authored';
import { withStoredAuthoredRead } from '../src/core/authored-runtime';
import { verifyIndexChangeToken } from '../src/core/index-engine';
import { normalizeSelectorDependencies } from '../src/core/selector-dependencies';
import { createEditorSelectorStore } from '../src/core/selector-store';
import { history } from '../src/history';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
    pick: <T>(items: readonly T[]): T => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return items[(state >>> 0) % items.length];
    },
  };
};

const cellsSet = defineRecordSet('cells', {
  fields: {
    color: property.string({ default: 'white' }),
    formula: property.string({ default: '' }),
    group: property.string({ default: 'g0' }),
    order: property.string({ default: 'a0' }),
    value: property.number({ default: 0 }),
  },
  mutable: true,
  orderField: 'order',
});

const cursorSet = defineRecordSet('cursor', {
  fields: {
    activeId: property.string({ default: '' }),
  },
  mutable: true,
  scope: 'session',
});

const themeField = defineStateField({
  initial: () => 'light',
  key: 'inv.theme',
});

const GROUPS = ['g0', 'g1', 'g2'] as const;
const CELL_IDS = ['c0', 'c1', 'c2', 'c3', 'c4'] as const;
const PROBE_IDS = ['ref-a', 'ref-b', 'ref-missing'] as const;

const createTestEditor = () => {
  const authored = createAuthoredPlugin({ authorId: 'alice', intent: 'edit' });

  return {
    authored,
    editor: createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Intro' }], id: 'ref-a', type: 'h1' },
          { children: [{ text: 'Body paragraph' }], type: 'p' },
          {
            children: [
              { children: [{ text: 'Nested Heading' }], type: 'h2' },
              { children: [{ text: 'Nested body' }], type: 'p' },
            ],
            type: 'box',
          },
        ],
        roots: {
          notes: [
            { children: [{ text: 'Note Heading' }], id: 'ref-b', type: 'h1' },
            { children: [{ text: 'Note body' }], type: 'p' },
          ],
        },
      },
      plugins: [
        history(),
        authored,
        definePlugin('inv-test', {
          schema: {
            elements: {
              box: {
                content: schema.content.openBlocks({ default: { type: 'p' } }),
              },
              h1: schema.element.textBlock(),
              h2: schema.element.textBlock(),
              p: schema.element.textBlock(),
            },
            records: {
              [cellsSet.name]: cellsSet.spec,
              [cursorSet.name]: cursorSet.spec,
            },
            root: schema.content.openBlocks({ default: { type: 'p' } }),
            roots: {
              notes: schema.content.openBlocks({ default: { type: 'p' } }),
            },
          },
          stateFields: [themeField],
        }),
      ],
    }),
  };
};

type HeadingItem = Readonly<{
  key: string;
  path: readonly number[];
  title: string;
  type: string;
}>;

const sameHeadings = (a: readonly HeadingItem[], b: readonly HeadingItem[]) =>
  a.length === b.length &&
  a.every(
    (item, idx) =>
      item.key === b[idx]?.key &&
      item.title === b[idx]?.title &&
      item.type === b[idx]?.type &&
      item.path.length === b[idx]?.path.length &&
      item.path.every((seg, sIdx) => seg === b[idx]?.path[sIdx])
  );

const makeIndexSuite = (prefix: string) => {
  const counts = {
    cellValue: 0,
    downstreamHeadings: 0,
    groupTotal: 0,
    headings: 0,
  };

  const headings = defineIndex(`${prefix}.headings`, {
    compute: (ctx): readonly HeadingItem[] => {
      counts.headings += 1;
      const out: HeadingItem[] = [];

      for (const entry of ctx.nodes.byType(['h1', 'h2'], { paths: true })) {
        if (!ctx.nodes.isContent(entry.node)) continue;
        let hidden = false;

        for (const anc of ctx.nodes.ancestors(entry.key)) {
          if (!ctx.nodes.isContent(anc) || ctx.schema.isVoid(anc)) {
            hidden = true;
            break;
          }
        }
        if (hidden) continue;

        const title = ctx.text.content(entry.node).trim();

        if (title) {
          out.push({
            key: entry.key,
            path: entry.path,
            title,
            type: entry.node.type,
          });
        }
      }

      return out;
    },
    equals: sameHeadings,
  });

  const headingTitles = defineIndex(`${prefix}.headingTitles`, {
    compute: (ctx): readonly string[] => {
      counts.downstreamHeadings += 1;

      return ctx.index(headings).map((h) => h.title);
    },
    equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
  });

  const byId = defineIndex(`${prefix}.byId`, {
    compute: (
      ctx,
      id: string
    ): Readonly<{ root: string; type: string }> | null => {
      const hit = ctx.nodes.byId(id);

      return hit ? { root: hit.root, type: hit.node.type } : null;
    },
    equals: (a, b) => a?.root === b?.root && a?.type === b?.type,
    keyed: true,
  });

  const cellValue = defineIndex(`${prefix}.cellValue`, {
    compute: (ctx, id: string): number | string => {
      counts.cellValue += 1;
      const formula = ctx.records.getField(cellsSet, id, 'formula');

      if (formula && formula.startsWith('=')) {
        const target = formula.slice(1);
        const upstream = ctx.index(cellValue, target);

        return typeof upstream === 'number' ? upstream + 1 : upstream;
      }

      return ctx.records.getField(cellsSet, id, 'value') ?? 0;
    },
    keyed: true,
    onCycle: (_ctx, _key, cycle) =>
      `CYCLE:${cycle.map((s) => s.split(':').at(-1)).join('->')}`,
  });

  const byGroupOrdered = defineIndex(`${prefix}.byGroupOrdered`, {
    from: cellsSet,
    keys: (cell) => [cell.group],
    order: 'record-order',
  });

  const byGroupId = defineIndex(`${prefix}.byGroupId`, {
    from: cellsSet,
    keys: (cell) => [cell.group],
    order: 'id',
  });

  const groupTotal = defineIndex(`${prefix}.groupTotal`, {
    compute: (ctx, group: string): string => {
      counts.groupTotal += 1;
      const ids = ctx.index(byGroupOrdered, group);

      return ids
        .map((id) => `${id}:${String(ctx.index(cellValue, id))}`)
        .join(',');
    },
    keyed: true,
  });

  const summary = defineIndex(`${prefix}.summary`, {
    compute: (ctx): string => {
      const theme = ctx.getField(themeField);
      const cursor = ctx.records.get(cursorSet, 'me')?.activeId ?? '';
      const roots = ctx
        .roots()
        .map((r) => r.root)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .join(',');

      return `${theme}|${cursor}|${roots}`;
    },
  });

  return {
    byGroupId,
    byGroupOrdered,
    byId,
    cellValue,
    counts,
    groupTotal,
    headingTitles,
    headings,
    summary,
  };
};

const independentHeadingsOracle = (view: Editor): HeadingItem[] =>
  view.read((state) => {
    const out: HeadingItem[] = [];
    const readText = (node: Descendant): string => {
      if (TextApi.isText(node)) {
        return state.nodes.isContent(node) ? node.text : '';
      }
      if (!state.nodes.isContent(node) || state.schema.isVoid(node)) return '';
      let text = '';

      for (const child of node.children) text += readText(child);

      return text;
    };
    const visit = (nodes: readonly Descendant[], parentPath: Path) => {
      nodes.forEach((node, idx) => {
        if (!ElementApi.isElement(node)) return;
        if (!state.nodes.isContent(node)) return;
        const path = [...parentPath, idx];

        if (node.type === 'h1' || node.type === 'h2') {
          const title = readText(node).trim();

          if (title) {
            out.push({
              key: state.key(node),
              path,
              title,
              type: node.type,
            });
          }
        }
        if (!state.schema.isVoid(node)) {
          visit(node.children, path);
        }
      });
    };

    visit(state.children(), []);

    return out;
  });

const independentGroupBucketOracle = (
  editor: Editor,
  group: string,
  order: 'id' | 'record-order'
): string[] => {
  const matched = editor.read.records
    .entries(cellsSet)
    .filter(([, rec]) => rec.group === group);

  if (order === 'id') {
    return matched.map(([id]) => id).sort();
  }

  return matched
    .sort(([aId, aRec], [bId, bRec]) => {
      const aOrd = aRec.order ?? '';
      const bOrd = bRec.order ?? '';

      if (aOrd !== bOrd) return aOrd < bOrd ? -1 : 1;

      return aId < bId ? -1 : aId > bId ? 1 : 0;
    })
    .map(([id]) => id);
};

const runSeededTrace = (seed: number, steps: number) => {
  const rng = createRng(seed);
  const { authored, editor } = createTestEditor();
  const live = makeIndexSuite(`live-${seed}`);
  const notesView = createEditorView(editor, { root: 'notes' });
  const acceptedView = createEditorView(editor, {
    authored: { preview: 'accepted' },
  });
  const proposedView = createEditorView(editor, {
    authored: { preview: 'proposed' },
  });

  let orderCursor = 'a0';
  const nextOrder = () => {
    orderCursor = fractionalKeyBetween(orderCursor, null);

    return orderCursor;
  };

  // Seed initial records
  editor.update((tx) => {
    for (let i = 0; i < CELL_IDS.length; i += 1) {
      tx.records.put(cellsSet, CELL_IDS[i], {
        color: 'white',
        formula: i === 1 ? '=c0' : '',
        group: GROUPS[i % GROUPS.length],
        order: nextOrder(),
        value: i * 10,
      });
    }
    tx.records.put(cursorSet, 'me', { activeId: 'c0' });
  });

  const checkParity = (stepLabel: string) => {
    const fresh = makeIndexSuite(`oracle-${seed}-${stepLabel}`);

    for (const [viewLabel, view] of [
      ['main', editor],
      ['notes', notesView],
      ['accepted', acceptedView],
      ['proposed', proposedView],
    ] as const) {
      const oracleHeadings = independentHeadingsOracle(view);

      assert.deepEqual(
        view.read.index(live.headings),
        oracleHeadings,
        `seed=${seed} ${stepLabel} ${viewLabel} headings independent oracle mismatch`
      );
      assert.deepEqual(
        view.read.index(live.headingTitles),
        oracleHeadings.map((h) => h.title),
        `seed=${seed} ${stepLabel} ${viewLabel} headingTitles independent oracle mismatch`
      );
      for (const id of PROBE_IDS) {
        assert.deepEqual(
          view.read.index(live.byId, id),
          view.read.index(fresh.byId, id),
          `seed=${seed} ${stepLabel} ${viewLabel} byId(${id}) mismatch`
        );
      }
      assert.equal(
        view.read.index(live.summary),
        view.read.index(fresh.summary),
        `seed=${seed} ${stepLabel} ${viewLabel} summary mismatch`
      );
    }

    // Stored read inside preview view must match main stored lane and not poison preview.
    const storedInsideAccepted = withStoredAuthoredRead(acceptedView, () =>
      acceptedView.read.index(live.headings)
    );

    assert.deepEqual(
      storedInsideAccepted,
      editor.read.index(fresh.headings),
      `seed=${seed} ${stepLabel} withStoredAuthoredRead mismatch`
    );
    assert.deepEqual(
      acceptedView.read.index(live.headings),
      acceptedView.read.index(fresh.headings),
      `seed=${seed} ${stepLabel} accepted poisoned after withStoredAuthoredRead`
    );

    // Record DAG & bucket parity
    for (const id of CELL_IDS) {
      assert.equal(
        editor.read.index(live.cellValue, id),
        editor.read.index(fresh.cellValue, id),
        `seed=${seed} ${stepLabel} cellValue(${id}) mismatch`
      );
    }
    for (const group of GROUPS) {
      assert.deepEqual(
        editor.read.index(live.byGroupOrdered, group),
        independentGroupBucketOracle(editor, group, 'record-order'),
        `seed=${seed} ${stepLabel} byGroupOrdered(${group}) independent oracle mismatch`
      );
      assert.deepEqual(
        editor.read.index(live.byGroupId, group),
        independentGroupBucketOracle(editor, group, 'id'),
        `seed=${seed} ${stepLabel} byGroupId(${group}) independent oracle mismatch`
      );
      assert.equal(
        editor.read.index(live.groupTotal, group),
        editor.read.index(fresh.groupTotal, group),
        `seed=${seed} ${stepLabel} groupTotal(${group}) mismatch`
      );
    }

    // Frozen document view parity
    const frozen = createEditorView(editor, { document: editor.read.value() });

    assert.deepEqual(
      frozen.read.index(live.headings),
      frozen.read.index(fresh.headings),
      `seed=${seed} ${stepLabel} frozen headings mismatch`
    );
  };

  checkParity('init');

  for (let step = 0; step < steps; step += 1) {
    const op = rng.int(16);

    switch (op) {
      case 0: {
        // Edit a paragraph -> headings must NOT recompute!
        const children = editor.read.children();
        const pIndex = children.findIndex((n) => 'type' in n && n.type === 'p');

        if (pIndex !== -1) {
          const beforeHeadings = live.counts.headings;

          editor.update((tx) => {
            tx.text.insert(`x${step}`, {
              at: { offset: 0, path: [pIndex, 0] },
            });
          });
          // Prime read to confirm cache hit without recompute
          editor.read.index(live.headings);
          assert.equal(
            live.counts.headings,
            beforeHeadings,
            `seed=${seed} step=${step} paragraph edit recomputed headings!`
          );
        }
        break;
      }
      case 1: {
        // Insert a heading or paragraph
        const type = rng.pick(['h1', 'h2', 'p'] as const);
        const children = editor.read.children();
        const at = rng.int(children.length + 1);

        editor.update((tx) => {
          tx.blocks.insert(
            { children: [{ text: `${type}-${step}` }], type },
            { at: [at] }
          );
        });
        break;
      }
      case 2: {
        // Trailing whitespace edit on a heading -> early cutoff!
        const children = editor.read.children();
        const hIndex = children.findIndex(
          (n) => 'type' in n && (n.type === 'h1' || n.type === 'h2')
        );

        if (hIndex !== -1) {
          // Ensure headingTitles is warm first
          editor.read.index(live.headingTitles);
          const beforeDownstream = live.counts.downstreamHeadings;

          editor.update((tx) => {
            tx.text.insert('  ', { at: { offset: 0, path: [hIndex, 0] } });
          });
          editor.read.index(live.headingTitles);
          assert.equal(
            live.counts.downstreamHeadings,
            beforeDownstream,
            `seed=${seed} step=${step} whitespace-only heading edit bypassed early cutoff!`
          );
        }
        break;
      }
      case 3: {
        // Change heading text
        const children = editor.read.children();
        const hIndex = children.findIndex(
          (n) => 'type' in n && (n.type === 'h1' || n.type === 'h2')
        );

        if (hIndex !== -1) {
          editor.update((tx) => {
            tx.text.insert(`H${step}`, {
              at: { offset: 0, path: [hIndex, 0] },
            });
          });
        }
        break;
      }
      case 4: {
        // Move a top-level block (including box containers)
        const children = editor.read.children();

        if (children.length >= 2) {
          const from = rng.int(children.length);
          const to = rng.int(children.length);

          if (from !== to) {
            editor.update((tx) => {
              tx.nodes.move({ at: [from], to: [to] });
            });
          }
        }
        break;
      }
      case 5: {
        // Delete a top-level block (keep >= 1)
        const children = editor.read.children();

        if (children.length > 1) {
          const idx = rng.int(children.length);

          editor.update((tx) => {
            tx.nodes.remove({ at: [idx] });
          });
        }
        break;
      }
      case 6: {
        // Toggle element type p <-> h1
        const children = editor.read.children();
        const idx = children.findIndex(
          (n) => 'type' in n && (n.type === 'p' || n.type === 'h1')
        );

        if (idx !== -1) {
          const current = children[idx] as { type: string };

          editor.update((tx) => {
            tx.nodes.set(
              { type: current.type === 'p' ? 'h1' : 'p' },
              { at: [idx] }
            );
          });
        }
        break;
      }
      case 7: {
        // Named root mutation
        notesView.update((tx) => {
          tx.blocks.insert(
            { children: [{ text: `Note-${step}` }], type: 'h2' },
            { at: [0] }
          );
        });
        break;
      }
      case 8: {
        // Patch unread cell.color -> zero cellValue / groupTotal recomputes!
        const id = rng.pick(CELL_IDS);

        if (editor.read.records.get(cellsSet, id)) {
          const beforeCell = live.counts.cellValue;
          const beforeGroup = live.counts.groupTotal;

          editor.update((tx) => {
            tx.records.patch(cellsSet, id, { set: { color: `c-${step}` } });
          });
          editor.read.index(live.cellValue, id);
          for (const g of GROUPS) editor.read.index(live.groupTotal, g);
          assert.equal(
            live.counts.cellValue,
            beforeCell,
            `seed=${seed} step=${step} unread color patch recomputed cellValue!`
          );
          assert.equal(
            live.counts.groupTotal,
            beforeGroup,
            `seed=${seed} step=${step} unread color patch recomputed groupTotal!`
          );
        }
        break;
      }
      case 9: {
        // Patch cell value or formula (may form/break cycles!)
        const id = rng.pick(CELL_IDS);

        if (editor.read.records.get(cellsSet, id)) {
          const useFormula = rng.int(2) === 0;
          const target = rng.pick(CELL_IDS);

          editor.update((tx) => {
            tx.records.patch(cellsSet, id, {
              set: useFormula
                ? { formula: `=${target}` }
                : { formula: '', value: rng.int(100) },
            });
          });
        }
        break;
      }
      case 10: {
        // Move cell to another group + new order
        const id = rng.pick(CELL_IDS);

        if (editor.read.records.get(cellsSet, id)) {
          editor.update((tx) => {
            tx.records.patch(cellsSet, id, {
              set: { group: rng.pick(GROUPS), order: nextOrder() },
            });
          });
        }
        break;
      }
      case 11: {
        // Drop or re-put a cell
        const id = rng.pick(CELL_IDS);

        editor.update((tx) => {
          if (tx.records.get(cellsSet, id)) {
            tx.records.drop(cellsSet, id);
          } else {
            tx.records.put(cellsSet, id, {
              color: 'new',
              formula: '',
              group: rng.pick(GROUPS),
              order: nextOrder(),
              value: step,
            });
          }
        });
        break;
      }
      case 12: {
        // Session record & state field mutation
        editor.update((tx) => {
          tx.records.put(cursorSet, 'me', { activeId: rng.pick(CELL_IDS) });
          tx.setField(themeField, rng.pick(['light', 'dark', 'sepia']));
        });
        break;
      }
      case 13: {
        // Authored proposal + decide
        editor.api.authored.setView({ intent: 'propose' });
        editor.update((tx) => {
          tx.blocks.insert(
            { children: [{ text: `Prop-${step}` }], type: 'h1' },
            { at: [0] }
          );
        });
        editor.api.authored.setView({ intent: 'edit' });
        if (rng.int(2) === 0) {
          const pending = editor.plugin(authored).read.changes().items;

          if (pending.length > 0) {
            editor.update((tx) => {
              tx.authored.decide({
                action: rng.pick(['accept', 'reject'] as const),
                changes: [pending[0]],
              });
            });
          }
        }
        break;
      }
      case 14: {
        // Undo or Redo
        if (rng.int(2) === 0) {
          editor.api.history.undo();
        } else {
          editor.api.history.redo();
        }
        break;
      }
      case 15: {
        // Transaction draft isolation + rollback
        const beforeHeadings = editor.read.index(live.headings);

        try {
          editor.update((tx) => {
            tx.blocks.insert(
              { children: [{ text: `Draft-${step}` }], type: 'h1' },
              { at: [0] }
            );
            const draftHeadings = tx.index(live.headings);

            assert.ok(
              draftHeadings.some((h) => h.title === `Draft-${step}`),
              `seed=${seed} step=${step} tx draft read missed uncommitted heading`
            );
            throw new Error('rollback');
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'rollback') {
            throw error;
          }
        }
        assert.deepEqual(
          editor.read.index(live.headings),
          beforeHeadings,
          `seed=${seed} step=${step} rolled-back tx polluted committed cache`
        );
        break;
      }
    }

    checkParity(`step-${step}`);
  }

  editor.destroy();
};

const runCuratedDiamondGlitchFreedom = () => {
  const { editor } = createTestEditor();

  editor.update((tx) => {
    tx.records.put(cellsSet, 'a', { value: 1 });
  });

  let dComputes = 0;
  const observedPairs: Array<[number, number]> = [];
  const aIdx = defineIndex('curated.diamond.a', {
    compute: (ctx) => ctx.records.getField(cellsSet, 'a', 'value') ?? 0,
  });
  const bIdx = defineIndex('curated.diamond.b', {
    compute: (ctx) => ctx.index(aIdx) * 2,
  });
  const cIdx = defineIndex('curated.diamond.c', {
    compute: (ctx) => ctx.index(aIdx) * 3,
  });
  const dIdx = defineIndex('curated.diamond.d', {
    compute: (ctx) => {
      dComputes += 1;
      const b = ctx.index(bIdx);
      const c = ctx.index(cIdx);

      observedPairs.push([b, c]);

      return b + c;
    },
  });

  assert.equal(editor.read.index(dIdx), 5);
  assert.equal(dComputes, 1);

  editor.update((tx) => {
    tx.records.patch(cellsSet, 'a', { set: { value: 10 } });
  });
  assert.equal(editor.read.index(dIdx), 50);
  assert.equal(dComputes, 2);
  assert.deepEqual(observedPairs, [
    [2, 3],
    [20, 30],
  ]);

  editor.destroy();
};

const runCuratedCycleDeterminism = () => {
  const makeCycleEditor = () => {
    const { editor } = createTestEditor();

    editor.update((tx) => {
      tx.records.put(cellsSet, 'a', { formula: '=b' });
      tx.records.put(cellsSet, 'b', { formula: '=c' });
      tx.records.put(cellsSet, 'c', { formula: '=a' });
    });

    return editor;
  };

  const results: string[] = [];

  for (const start of ['a', 'b', 'c'] as const) {
    const editor = makeCycleEditor();
    const evalCell = defineIndex(`curated.cycle.${start}`, {
      compute: (ctx, id: string): number | string => {
        const formula = ctx.records.getField(cellsSet, id, 'formula');

        if (formula?.startsWith('=')) {
          return ctx.index(evalCell, formula.slice(1));
        }

        return ctx.records.getField(cellsSet, id, 'value') ?? 0;
      },
      keyed: true,
      onCycle: (_ctx, _key, cycle) =>
        cycle.map((s) => s.split(':').at(-1)).join('->'),
    });

    results.push(String(editor.read.index(evalCell, start)));
    editor.destroy();
  }

  assert.deepEqual(results, ['a->b->c->a', 'a->b->c->a', 'a->b->c->a']);

  // Throwing cycle recovery
  const throwEditor = makeCycleEditor();
  const throwCell = defineIndex('curated.cycle.throw', {
    compute: (ctx, id: string): number => {
      const formula = ctx.records.getField(cellsSet, id, 'formula');

      if (formula?.startsWith('=')) {
        return ctx.index(throwCell, formula.slice(1)) + 1;
      }

      return ctx.records.getField(cellsSet, id, 'value') ?? 0;
    },
    keyed: true,
  });

  assert.throws(
    () => throwEditor.read.index(throwCell, 'a'),
    EditorIndexCycleError
  );
  throwEditor.update((tx) => {
    tx.records.patch(cellsSet, 'c', { set: { formula: '', value: 7 } });
  });
  assert.equal(throwEditor.read.index(throwCell, 'a'), 9);
  throwEditor.destroy();
};

const runCuratedDeepChain = () => {
  const depth = isLight ? 2000 : 5000;
  const { editor } = createTestEditor();

  editor.update((tx) => {
    tx.records.put(cellsSet, '0', { value: 1 });
  });

  const chain = defineIndex('curated.deepChain', {
    compute: (ctx, n: number): number => {
      if (n <= 0) return ctx.records.getField(cellsSet, '0', 'value') ?? 0;

      return ctx.index(chain, n - 1) + 1;
    },
    keyed: true,
  });

  assert.equal(editor.read.index(chain, depth), depth + 1);
  editor.update((tx) => {
    tx.records.patch(cellsSet, '0', { set: { value: 10 } });
  });
  assert.equal(editor.read.index(chain, depth), depth + 10);
  editor.destroy();
};

const runCuratedPublicationBoundary = () => {
  const headingCount = defineIndex('curated.pub.headingCount', {
    compute: (ctx) => ctx.nodes.byType('h1').length,
  });
  const observed: number[] = [];

  const editor = createEditor({
    initialValue: [{ children: [{ text: 'Body' }], type: 'p' }],
    plugins: [
      definePlugin('pub-observer', {
        on: {
          commit: ({ editor: ed }) => {
            observed.push(ed.read.index(headingCount));
          },
        },
        schema: {
          elements: {
            h1: schema.element.textBlock(),
            p: schema.element.textBlock(),
          },
          root: schema.content.openBlocks({ default: { type: 'p' } }),
        },
      }),
    ],
  });

  // Prime index before commit
  assert.equal(editor.read.index(headingCount), 0);

  editor.update((tx) => {
    tx.blocks.insert({ children: [{ text: 'New H1' }], type: 'h1' });
  });

  assert.deepEqual(observed, [1]);
  editor.destroy();
};

const runCuratedLruAndBucketChurn = () => {
  const { editor } = createTestEditor();

  editor.update((tx) => {
    tx.records.put(cellsSet, 'k1', { value: 1 });
    tx.records.put(cellsSet, 'k2', { value: 2 });
    tx.records.put(cellsSet, 'k3', { value: 3 });
  });

  const leaf = defineIndex('curated.lru.leaf', {
    compute: (ctx, id: string) =>
      ctx.records.getField(cellsSet, id, 'value') ?? 0,
    keyed: true,
    maxEntries: 2,
  });
  const sum = defineIndex('curated.lru.sum', {
    compute: (ctx) =>
      ctx.index(leaf, 'k1') + ctx.index(leaf, 'k2') + ctx.index(leaf, 'k3'),
  });

  assert.equal(editor.read.index(sum), 6);
  editor.update((tx) => {
    tx.records.patch(cellsSet, 'k1', { set: { value: 50 } });
  });
  assert.equal(editor.read.index(sum), 55);

  // Bucket churn cap (>300 mutations in one transaction)
  const byGroup = defineIndex('curated.churn.byGroup', {
    from: cellsSet,
    keys: (cell) => [cell.group],
    order: 'id',
  });

  editor.read.index(byGroup, 'bulk');
  editor.update((tx) => {
    for (let i = 0; i < 320; i += 1) {
      tx.records.put(cellsSet, `b-${String(i).padStart(3, '0')}`, {
        group: i % 2 === 0 ? 'bulk' : 'other',
        value: i,
      });
    }
  });
  const bulkIds = editor.read.index(byGroup, 'bulk');

  assert.equal(bulkIds.length, 160);
  assert.equal(bulkIds[0], 'b-000');
  assert.equal(bulkIds[159], 'b-318');
  editor.destroy();
};

const runCuratedBucketSafetyAndRefStability = () => {
  const { editor } = createTestEditor();
  let shouldThrow = false;

  const byGroup = defineIndex('curated.bucket.throwSafe', {
    from: cellsSet,
    keys: (cell) => {
      if (shouldThrow) throw new Error('keys boom');

      return cell.group ? [cell.group] : [];
    },
    order: 'id',
  });
  const firstHeading = defineIndex('curated.bucket.heading', {
    compute: (ctx) =>
      ctx.nodes.byType('h1').map((entry) => ctx.text.content(entry.node)),
  });

  editor.update((tx) => {
    tx.records.put(cellsSet, 'r1', { color: 'red', group: 'g0', value: 1 });
  });

  // Prime both bucket and heading index
  const initialIds = editor.read.index(byGroup, 'g0');

  assert.deepEqual(initialIds, ['r1']);
  assert.deepEqual(editor.read.index(firstHeading), ['Intro']);

  // Patching an unrelated field keeps exact Object.is reference stability!
  editor.update((tx) => {
    tx.records.patch(cellsSet, 'r1', { set: { color: 'blue' } });
  });
  assert.equal(
    editor.read.index(byGroup, 'g0'),
    initialIds,
    'unrelated record field patch broke bucket Object.is reference identity'
  );

  // Throwing keys() must NOT abort commit invalidation or lose pendingIds!
  shouldThrow = true;
  editor.update((tx) => {
    tx.records.patch(cellsSet, 'r1', { set: { group: 'g1' } });
    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });
  // Unrelated heading index MUST see the committed edit!
  assert.deepEqual(editor.read.index(firstHeading), ['Intro!']);
  assert.throws(() => editor.read.index(byGroup, 'g1'), /keys boom/);

  // Once keys() stops throwing, pendingIds MUST still drain cleanly!
  shouldThrow = false;
  assert.deepEqual(editor.read.index(byGroup, 'g0'), []);
  assert.deepEqual(editor.read.index(byGroup, 'g1'), ['r1']);
  editor.destroy();
};

const runCuratedLruDuringVerify = () => {
  const { editor } = createTestEditor();

  editor.update((tx) => {
    tx.records.put(cellsSet, '0', { value: 10 });
    tx.records.put(cellsSet, '1', { value: 10 });
  });

  const kIdx = defineIndex('curated.lruVerify.k', {
    compute: (ctx, k: number): number => {
      if (k === 0) {
        return (ctx.records.getField(cellsSet, '0', 'value') ?? 0) > 0 ? 1 : 0;
      }

      return (
        ctx.index(kIdx, 0) + (ctx.records.getField(cellsSet, '1', 'value') ?? 0)
      );
    },
    keyed: true,
    maxEntries: 1,
  });
  const downstream = defineIndex('curated.lruVerify.downstream', {
    compute: (ctx) => ctx.index(kIdx, 1),
  });

  assert.equal(editor.read.index(kIdx, 1), 11);
  // State change leaves kIdx(0) equal (still 1)
  editor.update((tx) => {
    tx.records.patch(cellsSet, '0', { set: { value: 20 } });
  });
  // Reading downstream verifies kIdx(1) -> touches kIdx(0); must NOT evict kIdx(1)!
  assert.equal(editor.read.index(downstream), 11);

  // Next state change on key 1 MUST propagate to downstream!
  editor.update((tx) => {
    tx.records.patch(cellsSet, '1', { set: { value: 25 } });
  });
  assert.equal(editor.read.index(downstream), 26);
  editor.destroy();
};

const runCuratedValueMetaAndPreviewParity = () => {
  const persistedMeta = defineStateField({
    initial: () => 'v1',
    key: 'curated.meta.field',
    persist: {
      decode: (raw) => (typeof raw === 'string' ? raw : 'v1'),
      encode: (value) => value,
      version: 1,
    },
  });
  const authored = createAuthoredPlugin({
    authorId: 'alice',
    intent: 'propose',
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'Base' }], type: 'h1' }],
    plugins: [
      authored,
      definePlugin('meta-test', {
        schema: {
          elements: {
            h1: schema.element.textBlock(),
            p: schema.element.textBlock(),
          },
          root: schema.content.openBlocks({ default: { type: 'p' } }),
        },
        stateFields: [persistedMeta],
      }),
    ],
  });

  const valueMetaIdx = defineIndex('curated.valueMeta', {
    compute: (ctx) =>
      (ctx.value().meta as Record<string, { value?: unknown }> | undefined)?.[
        'curated.meta.field'
      ]?.value,
  });

  assert.equal(editor.read.index(valueMetaIdx), 'v1');
  editor.update((tx) => {
    tx.setField(persistedMeta, 'v2');
  });
  assert.equal(editor.read.index(valueMetaIdx), 'v2');

  // ctx.value() inside accepted preview MUST match editor.read.value() (stored document)
  editor.update((tx) => {
    tx.blocks.insert(
      { children: [{ text: 'Pending' }], type: 'h1' },
      { at: [1] }
    );
  });
  const acceptedView = createEditorView(editor, {
    authored: { preview: 'accepted' },
  });
  const rawValueIdx = defineIndex('curated.rawValue', {
    compute: (ctx) => ctx.value(),
  });

  assert.deepEqual(
    acceptedView.read.index(rawValueIdx),
    acceptedView.read.value()
  );
  editor.destroy();
};

const runCuratedWarmErrorAndTryCatchSignals = () => {
  const { editor } = createTestEditor();

  editor.update((tx) => {
    tx.records.put(cellsSet, 'flag', { value: 1 });
  });

  const child = defineIndex('curated.err.child', {
    compute: (ctx) => {
      const v = ctx.records.getField(cellsSet, 'flag', 'value') ?? 0;

      if (v < 0) throw new Error('negative');

      return v;
    },
  });
  const parentCatch = defineIndex('curated.err.parentCatch', {
    compute: (ctx) => {
      try {
        return `ok:${ctx.index(child)}`;
      } catch {
        return 'fallback';
      }
    },
  });
  const parentRethrow = defineIndex('curated.err.parentRethrow', {
    compute: (ctx) => ctx.index(child) * 2,
  });

  assert.equal(editor.read.index(parentCatch), 'ok:1');
  assert.equal(editor.read.index(parentRethrow), 2);
  const tokBefore = verifyIndexChangeToken(editor, parentRethrow, undefined);

  editor.update((tx) => {
    tx.records.patch(cellsSet, 'flag', { set: { value: -1 } });
  });

  // First read of parentCatch MUST return 'fallback' immediately (never escape!)
  assert.equal(editor.read.index(parentCatch), 'fallback');
  // First verifyIndexChangeToken of parentRethrow MUST advance errorToken!
  const tokAfter = verifyIndexChangeToken(editor, parentRethrow, undefined);

  assert.notEqual(tokAfter.errorToken, tokBefore.errorToken);

  // User try/catch around ctx.index in a 1,000-deep acyclic chain must NOT swallow trampoline signal!
  const safeChain = defineIndex('curated.err.safeChain', {
    compute: (ctx, n: number): number | string => {
      if (n <= 0) return 0;
      try {
        const prev = ctx.index(safeChain, n - 1);

        return typeof prev === 'number' ? prev + 1 : prev;
      } catch {
        return '#ERR';
      }
    },
    keyed: true,
  });

  assert.equal(editor.read.index(safeChain, 1000), 1000);
  assert.equal(editor.read.index(safeChain, 1000), 1000);
  editor.destroy();
};

const runCuratedDeepCycleAndOnCycleDeps = () => {
  const { editor } = createTestEditor();

  // 1. 500-node cycle with onCycle (>400 MAX_SYNC_EVAL_DEPTH!)
  const ringSize = 500;
  const ringWithFallback = defineIndex('curated.deepCycle.fallback', {
    compute: (ctx, n: number): string =>
      ctx.index(ringWithFallback, (n + 1) % ringSize),
    keyed: true,
    onCycle: (_ctx, key) => `RING:${key}`,
  });

  assert.equal(editor.read.index(ringWithFallback, 0), 'RING:0');

  // 2. 500-node cycle without onCycle throws EditorIndexCycleError cleanly
  const ringThrow = defineIndex('curated.deepCycle.throw', {
    compute: (ctx, n: number): number =>
      ctx.index(ringThrow, (n + 1) % ringSize) + 1,
    keyed: true,
  });

  assert.throws(() => editor.read.index(ringThrow, 0), EditorIndexCycleError);

  // 3. Live onCycle nested ctx.index dependency tracking
  editor.update((tx) => {
    tx.records.put(cellsSet, 'fb', { value: 42 });
  });
  const fallbackSource = defineIndex('curated.deepCycle.fbSource', {
    compute: (ctx) => ctx.records.getField(cellsSet, 'fb', 'value') ?? 0,
  });
  const cycleWithDep = defineIndex('curated.deepCycle.withDep', {
    compute: (ctx, k: string): number =>
      ctx.index(cycleWithDep, k === 'a' ? 'b' : 'a'),
    keyed: true,
    onCycle: (ctx) => ctx.index(fallbackSource),
  });

  assert.equal(editor.read.index(cycleWithDep, 'a'), 42);
  editor.update((tx) => {
    tx.records.patch(cellsSet, 'fb', { set: { value: 99 } });
  });
  assert.equal(editor.read.index(cycleWithDep, 'a'), 99);

  // 4. Frozen view two distinct handles with same diagnostic name don't collide
  const frozen = createEditorView(editor, { document: editor.read.value() });
  const sameNameA = defineIndex('dup.name', {
    compute: (ctx, k: string): number => ctx.index(sameNameB, k),
    keyed: true,
    onCycle: () => 1,
  });
  const sameNameB = defineIndex('dup.name', {
    compute: (ctx, k: string): number => ctx.index(sameNameA, k),
    keyed: true,
    onCycle: () => 2,
  });

  assert.equal(frozen.read.index(sameNameB, 'k'), 2);
  assert.equal(frozen.read.index(sameNameA, 'k'), 1);

  // 5. Deep chain in mutated tx draft AND frozen document view (no RangeError!)
  const ephDepth = isLight ? 2000 : 12_000;
  const deepEph = defineIndex('curated.deepEph', {
    compute: (ctx, n: number): number =>
      n <= 0 ? 0 : ctx.index(deepEph, n - 1) + 1,
    keyed: true,
  });

  assert.equal(frozen.read.index(deepEph, ephDepth), ephDepth);
  editor.update((tx) => {
    tx.records.patch(cellsSet, 'fb', { set: { value: 100 } });
    assert.equal(tx.index(deepEph, ephDepth), ephDepth);
  });

  editor.destroy();
};

const runCuratedPreviewIsolationAndById = () => {
  const { editor } = createTestEditor();

  editor.api.authored.setView({ intent: 'propose' });
  editor.update((tx) => {
    tx.blocks.insert(
      { children: [{ text: 'Proposed' }], id: 'prop-1', type: 'h1' },
      { at: [0] }
    );
  });

  const acceptedView = createEditorView(editor, {
    authored: { preview: 'accepted' },
  });
  const proposedView = createEditorView(editor, {
    authored: { preview: 'proposed' },
  });

  let computes = 0;
  const byIdIdx = defineIndex('curated.preview.byId', {
    compute: (ctx) => {
      computes += 1;

      return ctx.nodes.byId('prop-1')?.node.type ?? null;
    },
  });

  // Alternating 10 reads across accepted & proposed must only compute ONCE per scope!
  for (let i = 0; i < 10; i += 1) {
    assert.equal(acceptedView.read.index(byIdIdx), null);
    assert.equal(proposedView.read.index(byIdIdx), 'h1');
  }
  assert.equal(
    computes,
    2,
    `preview scopes thrashed each other: expected 2 computes, got ${computes}`
  );

  // Verdict-only accept must invalidate acceptedView's byId entry!
  const pending = editor.read.authored.changes().items;

  editor.update((tx) => {
    tx.authored.decide({ action: 'accept', changes: pending });
  });
  assert.equal(acceptedView.read.index(byIdIdx), 'h1');
  editor.destroy();
};

const subscribeSelectorDep = (
  target: Editor,
  dependsOn: Parameters<typeof normalizeSelectorDependencies>[0],
  onNotify: () => void
): (() => void) => {
  const deps = normalizeSelectorDependencies(dependsOn);
  const store = createEditorSelectorStore(deps);

  store.commit(target, () => null, Object.is, null, 0, deps);

  return store.subscribe(onNotify, deps, {
    hasExplicitEditor: true,
    resolve: () => target,
  });
};

const runCuratedViewScopedSelectorStore = () => {
  const { editor } = createTestEditor();

  const h1Count = defineIndex('curated.viewSelector.h1Count', {
    compute: (ctx) => ctx.nodes.byType('h1').length,
  });

  const notesView = createEditorView(editor, { root: 'notes' });
  const acceptedView = createEditorView(editor, {
    authored: { preview: 'accepted' },
  });
  const frozenDoc = editor.read.value();
  const frozenView = createEditorView(editor, { document: frozenDoc });

  let notesNotifications = 0;
  const unsubNotes = subscribeSelectorDep(notesView, h1Count, () => {
    notesNotifications += 1;
  });

  let accNotifications = 0;
  const unsubAcc = subscribeSelectorDep(acceptedView, h1Count, () => {
    accNotifications += 1;
  });

  assert.equal(
    verifyIndexChangeToken(notesView, h1Count as never, undefined).scopeKey,
    'notes\u0000stored'
  );
  assert.equal(
    verifyIndexChangeToken(acceptedView, h1Count as never, undefined).scopeKey,
    'main\u0000accepted'
  );
  assert.equal(
    verifyIndexChangeToken(frozenView, h1Count as never, undefined).scopeKey,
    'main\u0000document'
  );

  // Editing main must NOT wake notesView selector
  editor.update((tx) => {
    tx.blocks.insert(
      { children: [{ text: 'MainH1' }], type: 'h1' },
      { at: [0] }
    );
  });
  assert.equal(notesNotifications, 0);

  // Editing notes MUST wake notesView selector
  notesView.update((tx) => {
    tx.blocks.insert({ children: [{ text: 'N2' }], type: 'h1' }, { at: [1] });
  });
  assert.equal(notesNotifications, 1);

  // Proposing a hidden h1 must NOT wake acceptedView selector (early cutoff holds)
  const accBefore = accNotifications;

  editor.api.authored.setView({ intent: 'propose' });
  editor.update((tx) => {
    tx.blocks.insert(
      { children: [{ text: 'HiddenH1' }], type: 'h1' },
      { at: [0] }
    );
  });
  assert.equal(accNotifications, accBefore);

  unsubNotes();
  unsubAcc();
  editor.destroy();
};

const runCuratedBucketErrorIsolationAndPrunedNode = () => {
  const { editor } = createTestEditor();

  const failingBucket = defineIndex('curated.bucket.fail', {
    from: cellsSet,
    keys: (card) => {
      if (card.group === 'BOOM') throw new Error('bucket keys boom');
      return [card.group];
    },
  });
  const textIdx = defineIndex('curated.bucket.text', {
    compute: (ctx) => ctx.text.content(ctx.nodes.children()[0]),
  });

  // Cold & warm parent catching bucket errors + bucket -> A -> B chain
  const catchingParent = defineIndex('curated.bucket.catchParent', {
    compute: (ctx) => {
      try {
        return ctx.index(failingBucket, 'g0').length;
      } catch {
        return -1;
      }
    },
  });
  const chainA = defineIndex('curated.bucket.chainA', {
    compute: (ctx) => ctx.index(failingBucket, 'g0').length * 10,
  });
  const chainB = defineIndex('curated.bucket.chainB', {
    compute: (ctx) => ctx.index(chainA),
  });

  let textNotifies = 0;
  let bucketNotifies = 0;
  let chainBNotifies = 0;

  const u1 = subscribeSelectorDep(editor, textIdx, () => {
    textNotifies += 1;
  });
  const u2 = subscribeSelectorDep(
    editor,
    { index: failingBucket, key: 'g0' },
    () => {
      bucketNotifies += 1;
    }
  );
  const u3 = subscribeSelectorDep(editor, chainB, () => {
    chainBNotifies += 1;
  });

  editor.update((tx) => {
    tx.records.put(cellsSet, 'c1', { color: 'red', group: 'g0' });
  });
  assert.equal(editor.read.index(catchingParent), 1);
  assert.equal(editor.read.index(chainB), 10);

  // Mixed commit: poison bucket AND insert text -> unrelated text subscriber MUST still notify!
  const textBefore = textNotifies;

  editor.update((tx) => {
    tx.records.patch(cellsSet, 'c1', { set: { group: 'BOOM' } });
    tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
  });
  assert.equal(textNotifies, textBefore + 1);
  assert.equal(editor.read.index(catchingParent), -1);

  // Fresh cold catching parent must recover once poisoned record is repaired!
  const coldCatch = defineIndex('curated.bucket.coldCatch', {
    compute: (ctx) => {
      try {
        return ctx.index(failingBucket, 'g0').length;
      } catch {
        return -1;
      }
    },
  });

  assert.equal(editor.read.index(coldCatch), -1);

  const bBeforeRepair = chainBNotifies;

  editor.update((tx) => {
    tx.records.patch(cellsSet, 'c1', { set: { group: 'g0' } });
    tx.records.put(cellsSet, 'c2', { color: 'blue', group: 'g0' });
  });
  assert.equal(editor.read.index(catchingParent), 2);
  assert.equal(editor.read.index(coldCatch), 2);
  assert.equal(editor.read.index(chainB), 20);
  assert.ok(chainBNotifies > bBeforeRepair);

  // Subsequent commit MUST keep notifying chainB!
  const bBeforeThird = chainBNotifies;

  editor.update((tx) => {
    tx.records.put(cellsSet, 'c3', { color: 'green', group: 'g0' });
  });
  assert.equal(editor.read.index(chainB), 30);
  assert.ok(chainBNotifies > bBeforeThird);

  // Membership-preserving patch must NOT notify unrelated bucket key subscribers!
  let g1Notifies = 0;
  const u4 = subscribeSelectorDep(
    editor,
    { index: failingBucket, key: 'g1' },
    () => {
      g1Notifies += 1;
    }
  );
  const g0BeforePatch = bucketNotifies;

  editor.update((tx) => {
    tx.records.patch(cellsSet, 'c1', { set: { color: 'purple' } });
  });
  assert.equal(bucketNotifies, g0BeforePatch);
  assert.equal(g1Notifies, 0);

  // Pruned BucketKeyNode mid-evaluation must not leave reader F orphaned!
  const flagIdx = defineIndex('curated.prune.E', {
    compute: (ctx) =>
      ctx.getField(themeField) === 'light'
        ? ctx.index(failingBucket, 'emptyX')
        : [],
  });
  const outerF = defineIndex('curated.prune.F', {
    compute: (ctx) =>
      ctx.getField(themeField) === 'light'
        ? [ctx.index(flagIdx)]
        : [ctx.index(failingBucket, 'emptyX'), ctx.index(flagIdx)],
  });

  assert.deepEqual(editor.read.index(outerF), [[]]);
  editor.update((tx) => {
    tx.setField(themeField, 'dark');
  });
  assert.deepEqual(editor.read.index(outerF), [[], []]);
  editor.update((tx) => {
    tx.records.put(cellsSet, 'cx', { color: 'yellow', group: 'emptyX' });
  });
  assert.deepEqual(editor.read.index(outerF), [['cx'], []]);

  u1();
  u2();
  u3();
  u4();
  editor.destroy();
};

const runCuratedTrampolineTryCatchAndDeepOnCycle = () => {
  const { editor } = createTestEditor();

  // 1. 400-hop chain with throwing leaf caught at root returns 'caught' on read #1 (live & frozen)
  const deepThrow = defineIndex('curated.deepThrow', {
    compute: (ctx, k: number): string => {
      if (k === 0) throw new Error('leaf boom');
      if (k === 420) {
        try {
          return ctx.index(deepThrow, k - 1);
        } catch {
          return 'caught';
        }
      }

      return ctx.index(deepThrow, k - 1);
    },
    keyed: true,
  });

  assert.equal(editor.read.index(deepThrow, 420), 'caught');
  const frozen = createEditorView(editor, { document: editor.read.value() });

  assert.equal(frozen.read.index(deepThrow, 420), 'caught');

  // 2. 500-node cycle whose onCycle reads a separate 500-hop chain (live & frozen)
  const deepChain = defineIndex('curated.deepChain500', {
    compute: (ctx, n: number): number =>
      n === 0 ? 0 : ctx.index(deepChain, n - 1) + 1,
    keyed: true,
  });
  const ring500 = defineIndex('curated.ring500', {
    compute: (ctx, k: number): number => ctx.index(ring500, (k + 1) % 500) + 1,
    keyed: true,
    onCycle: (ctx) => ctx.index(deepChain, 500),
  });

  assert.equal(editor.read.index(ring500, 0), 500);
  assert.equal(frozen.read.index(ring500, 0), 500);

  // 3. Throwing onCycle in a >400 rho graph cleans pausedChain completely
  let shouldThrow = true;
  const rhoThrow = defineIndex('curated.rhoThrow', {
    compute: (ctx, k: string): number => {
      if (!shouldThrow) return 42;
      if (k.startsWith('L')) {
        const n = Number(k.slice(1));

        return n < 405
          ? ctx.index(rhoThrow, `L${n + 1}`)
          : ctx.index(rhoThrow, 'R0');
      }
      const r = Number(k.slice(1));

      return ctx.index(rhoThrow, `R${(r + 1) % 450}`);
    },
    keyed: true,
    onCycle: () => {
      throw new Error('onCycle boom');
    },
  });

  assert.throws(() => editor.read.index(rhoThrow, 'L0'), /onCycle boom/);
  shouldThrow = false;
  editor.update((tx) => {
    tx.setField(themeField, 'dark');
  });
  // Fresh index handle on same owner verifies pausedChain was cleared!
  const freshAfterThrow = defineIndex('curated.freshAfterRhoThrow', {
    compute: () => 42,
  });

  assert.equal(editor.read.index(freshAfterThrow), 42);

  // 4. LRU maxEntries < cycleSize pins headEntry during cross-segment cycle resolution
  const rhoLru = defineIndex('curated.rhoLru', {
    compute: (ctx, k: string): number => {
      if (k === 'L0') return ctx.index(rhoLru, 'R0') + 1000;
      const r = Number(k.slice(1));

      return ctx.index(rhoLru, `R${(r + 1) % 450}`) + 1;
    },
    keyed: true,
    maxEntries: 50,
    onCycle: () => 5,
  });

  assert.equal(editor.read.index(rhoLru, 'L0'), 1005);

  editor.destroy();
};

const runCuratedAtomicSharedDepCycleAndTiedLabels = () => {
  const { editor } = createTestEditor();

  // 1. Cycle participants share ALL onCycle deps atomically
  let failOnCycle = false;
  const ringShared = defineIndex('curated.ringShared', {
    compute: (ctx, k: string): number => {
      if (k === 'a') return ctx.index(ringShared, 'b');
      if (k === 'b') return ctx.index(ringShared, 'c');

      return ctx.index(ringShared, 'a');
    },
    keyed: true,
    onCycle: (ctx, key) => {
      if (key === 'b' && failOnCycle) throw new Error('partial boom');
      if (key === 'b') {
        return ctx.getField(themeField) === 'light' ? 10 : 99;
      }

      return 20;
    },
  });

  assert.equal(editor.read.index(ringShared, 'a'), 20);
  assert.equal(editor.read.index(ringShared, 'b'), 10);

  editor.update((tx) => {
    tx.setField(themeField, 'dark');
  });
  // Mutating themeField MUST dirty all 3 participants so b re-enters the cycle
  // and returns 99 (matching fresh evaluation), NOT 20 from clean neighbor c!
  assert.equal(editor.read.index(ringShared, 'b'), 99);
  assert.equal(editor.read.index(ringShared, 'a'), 20);

  // Non-atomic onCycle throw must leave ZERO participants half-committed
  failOnCycle = true;
  editor.update((tx) => {
    tx.setField(themeField, 'light');
  });
  assert.throws(() => editor.read.index(ringShared, 'a'), /partial boom/);
  failOnCycle = false;
  assert.equal(editor.read.index(ringShared, 'b'), 10);
  assert.equal(editor.read.index(ringShared, 'a'), 20);

  // 2. Tied diagnostic labels produce identical canonical cycle array regardless of entry order
  const same1 = defineIndex('same', {
    compute: (ctx, k: string): readonly string[] => ctx.index(same2, k),
    keyed: true,
    onCycle: (_ctx, _k, cycle) => cycle,
  });
  const same2 = defineIndex('same', {
    compute: (ctx, k: string): readonly string[] => ctx.index(zHandle, k),
    keyed: true,
    onCycle: (_ctx, _k, cycle) => cycle,
  });
  const zHandle = defineIndex('z', {
    compute: (ctx, k: string): readonly string[] => ctx.index(same1, k),
    keyed: true,
    onCycle: (_ctx, _k, cycle) => cycle,
  });

  const e1 = createTestEditor().editor;
  const e2 = createTestEditor().editor;

  assert.deepEqual(e1.read.index(same1, 'k'), e2.read.index(same2, 'k'));
  assert.deepEqual(e1.read.index(same1, 'k'), [
    'same:k',
    'same:k',
    'z:k',
    'same:k',
  ]);

  e1.destroy();
  e2.destroy();
  editor.destroy();
};

const runCuratedReconfigAdmissionAndFrozenCache = () => {
  const slot = definePluginCompartment('extraSlot');
  const pluginA = definePlugin('extraA', {});
  let sawInActivate: boolean | null = null;
  let sawInCleanup: boolean | null = null;
  const pluginB = definePlugin('extraB', {
    activate: ({ editor }) => {
      sawInActivate = editor.read.index(isBInstalled);
    },
  });
  const isBInstalled = defineIndex('curated.reconfig.isB', {
    compute: (ctx) => ctx.schema.isInstalled(pluginB),
  });
  const cleanupPlugin = definePlugin('cleanupWatcher', {
    activate: ({ editor, onCleanup }) => {
      onCleanup(() => {
        sawInCleanup = editor.read.index(isBInstalled);
      });
    },
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'hi' }], type: 'p' }],
    plugins: [
      definePlugin('base', {
        schema: {
          elements: { p: schema.element.textBlock() },
          root: schema.content.openBlocks({ default: { type: 'p' } }),
        },
      }),
      slot.of([pluginA, cleanupPlugin]),
    ],
  });
  const frozen = createEditorView(editor, { document: editor.read.value() });

  assert.equal(editor.read.index(isBInstalled), false);
  assert.equal(frozen.read.index(isBInstalled), false);

  editor.update((tx) => {
    tx.plugins.reconfigure(slot, [pluginB]);
  });
  assert.equal(sawInActivate, true);
  assert.equal(sawInCleanup, true);
  assert.equal(editor.read.index(isBInstalled), true);
  assert.equal(frozen.read.index(isBInstalled), true);
  editor.destroy();
};

const runCuratedColdDeepChainLinearTime = () => {
  const { editor } = createTestEditor();
  const depth = isLight ? 2000 : 5000;
  const linearChain = defineIndex('curated.linearChain', {
    compute: (ctx, n: number): number =>
      n === 0 ? 1 : ctx.index(linearChain, n - 1) + 1,
    keyed: true,
    maxEntries: depth + 16,
  });

  const t0 = performance.now();

  assert.equal(editor.read.index(linearChain, depth), depth + 1);
  const elapsed = performance.now() - t0;

  assert.ok(
    elapsed < 2000,
    `cold ${depth}-hop chain took ${Math.round(elapsed)}ms (expected linear O(N))`
  );
  editor.destroy();
};

const curatedCases: ReadonlyArray<readonly [string, () => void]> = [
  ['diamond-glitch-freedom', runCuratedDiamondGlitchFreedom],
  ['cycle-determinism', runCuratedCycleDeterminism],
  ['deep-chain-trampoline', runCuratedDeepChain],
  ['publication-boundary', runCuratedPublicationBoundary],
  ['lru-and-bucket-churn', runCuratedLruAndBucketChurn],
  ['bucket-safety-and-ref-stability', runCuratedBucketSafetyAndRefStability],
  ['lru-during-verify', runCuratedLruDuringVerify],
  ['value-meta-and-preview-parity', runCuratedValueMetaAndPreviewParity],
  ['warm-error-and-try-catch-signals', runCuratedWarmErrorAndTryCatchSignals],
  ['deep-cycle-and-oncycle-deps', runCuratedDeepCycleAndOnCycleDeps],
  ['preview-isolation-and-byid', runCuratedPreviewIsolationAndById],
  ['view-scoped-selector-store', runCuratedViewScopedSelectorStore],
  [
    'bucket-error-isolation-and-pruned-node',
    runCuratedBucketErrorIsolationAndPrunedNode,
  ],
  [
    'trampoline-try-catch-and-deep-oncycle',
    runCuratedTrampolineTryCatchAndDeepOnCycle,
  ],
  [
    'atomic-shared-dep-cycle-and-tied-labels',
    runCuratedAtomicSharedDepCycleAndTiedLabels,
  ],
  [
    'reconfig-admission-cleanup-and-frozen-cache',
    runCuratedReconfigAdmissionAndFrozenCache,
  ],
  ['cold-deep-chain-linear-time', runCuratedColdDeepChainLinearTime],
  [
    'oracle-gap-boundaries',
    () => {
      // 1. Keyed LRU with maxEntries: 1 keeps active entry alive while evicting prior key (`index-engine.ts:994`)
      const { editor } = createTestEditor();
      let calls = 0;
      const singleSlot = defineIndex('curated.oracle.singleSlot', {
        compute: (ctx, id: string): number => {
          calls += 1;

          return ctx.records.getField(cellsSet, id, 'value') ?? 0;
        },
        keyed: true,
        maxEntries: 1,
      });

      editor.update((tx) => {
        tx.records.put(cellsSet, 'k1', { value: 11 });
        tx.records.put(cellsSet, 'k2', { value: 22 });
      });
      assert.equal(editor.read.index(singleSlot, 'k1'), 11);
      assert.equal(editor.read.index(singleSlot, 'k2'), 22);
      const callsAfterK2 = calls;

      // Re-reading k2 must hit the 1-entry cache without self-eviction; k1 must have been evicted.
      assert.equal(editor.read.index(singleSlot, 'k2'), 22);
      assert.equal(calls, callsAfterK2);
      assert.equal(editor.read.index(singleSlot, 'k1'), 11);
      assert.equal(calls, callsAfterK2 + 1);

      // 2. Draft cache isolation across two separate uncommitted transactions (`index-engine.ts:4078`)
      const sumIdx = defineIndex('curated.oracle.draftSum', {
        compute: (ctx) =>
          (ctx.records.getField(cellsSet, 'k1', 'value') ?? 0) +
          (ctx.records.getField(cellsSet, 'k2', 'value') ?? 0),
      });
      let firstDraftVal = -1;
      let secondDraftVal = -1;

      try {
        editor.update((tx) => {
          tx.records.patch(cellsSet, 'k1', { set: { value: 100 } });
          firstDraftVal = tx.index(sumIdx);
          throw new Error('abort-first-draft');
        });
      } catch {
        // Expected abort
      }
      editor.update((tx) => {
        tx.records.patch(cellsSet, 'k1', { set: { value: 200 } });
        secondDraftVal = tx.index(sumIdx);
      });
      const assertIndexOracleValue = (
        label: string,
        actual: number,
        expected: number
      ) => {
        if (actual !== expected) {
          throw new Error(
            `oracle-mismatch: ${label} served ${actual}, expected ${expected}`
          );
        }
      };

      assertIndexOracleValue('aborted-first-draft', firstDraftVal, 122);
      assertIndexOracleValue('committed-second-draft', secondDraftVal, 222);

      // 3. Ancestor query on top-level block (`path.length === 1`) returns empty array (`index-engine.ts:2381`)
      const topAncestors = defineIndex('curated.oracle.topAncestors', {
        compute: (ctx) => {
          const first = ctx.nodes.byType('p')[0];

          return first ? ctx.nodes.ancestors(first.key).length : -1;
        },
      });
      const committedSum = editor.read.index(sumIdx);

      assertIndexOracleValue('committed-read-sum', committedSum, 222);
      assert.equal(editor.read.index(topAncestors), 0);
      assertReached(
        'index-lru-self-keep-and-draft-txkey-isolation',
        firstDraftVal === 122 &&
          secondDraftVal === 222 &&
          committedSum === 222 &&
          editor.read.index(topAncestors) === 0
      );

      assertCalibration('index-oracle-mismatch', 'oracle-mismatch', () => {
        assertIndexOracleValue(
          'stale-aborted-txKey',
          firstDraftVal,
          committedSum
        );
      });

      editor.destroy();
    },
  ],
];

const main = () => {
  const started = performance.now();
  let casesRun = 0;

  if (selectedSeed === null) {
    for (const [name, fn] of curatedCases) {
      if (selectedCase && selectedCase !== name) continue;
      fn();
      casesRun += 1;
    }
  }

  if (!selectedCase) {
    const seedCount = selectedSeed !== null ? 1 : isLight ? 12 : 48;
    const stepCount = isLight ? 16 : 24;

    for (let i = 0; i < seedCount; i += 1) {
      const seed = selectedSeed ?? 1001 + i;

      runSeededTrace(seed, stepCount);
      casesRun += 1;
    }
  }

  const elapsedMs = Math.round(performance.now() - started);

  console.log(
    `[index-invariants] ok: ${casesRun} cases (${isLight ? 'light' : 'full'}) in ${elapsedMs}ms`
  );
};

main();
