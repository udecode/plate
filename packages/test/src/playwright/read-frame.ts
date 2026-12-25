import {
  readBlockTextWithLengths,
  readEditorNodePath,
} from './dom-eval-helpers';
import { composePageEvaluator } from './page-evaluator';
import {
  createFrameBudgetTools,
  type FrameField,
  type FrameHandle,
  type FrameReadOptions,
} from './read-frame-budget';
import { createFrameDomTools } from './read-frame-dom';

export { type FrameRead, readOptions } from './read-frame-budget';

type ReadFrameDeps = {
  createBudget: typeof createFrameBudgetTools;
  createDom: typeof createFrameDomTools;
  readBlockText: typeof readBlockTextWithLengths;
  readPath: typeof readEditorNodePath;
};

function executeReadFrame(
  deps: ReadFrameDeps,
  {
    budgets,
    key,
    listItems,
    nodeTextChars,
    stringChars,
    traceEntries,
    windowBlocks,
  }: FrameReadOptions
): string {
  const budget = deps.createBudget({ listItems, stringChars, windowBlocks });
  const dom = deps.createDom({
    clip: budget.clip,
    key,
    nodeTextChars,
    readBlockText: deps.readBlockText,
    readPath: deps.readPath,
  });

  const active = dom.readDeepActiveElement();
  const activeOwner = dom.ownerOf(active);

  const editors = dom.roots.map((root, index) => {
    const handle = (root as unknown as Record<string, FrameHandle | undefined>)[
      key
    ];
    const { selection: native, source } = dom.handleSelectionIn(
      root.getRootNode() as Document | ShadowRoot
    );
    const hasRange = !!native && native.rangeCount > 0;
    const anchorOwner = hasRange ? dom.ownerOf(native.anchorNode) : null;
    const focusOwner = hasRange ? dom.ownerOf(native.focusNode) : null;
    const ends = budget.fit(
      hasRange
        ? {
            anchor: dom.point(native.anchorNode, native.anchorOffset),
            collapsed: native.isCollapsed,
            focus: dom.point(native.focusNode, native.focusOffset),
            source,
          }
        : null,
      budgets.selection
    );
    const nativeSelection: FrameField =
      ends.state === 'read' &&
      hasRange &&
      (dom.isLongText(native.anchorNode) || dom.isLongText(native.focusNode))
        ? {
            state: 'cut',
            value: ends.value,
            note: `text over ${nodeTextChars} characters shortened`,
          }
        : ends;
    const modelRaw = budget.call(handle, 'getModelSelection');
    const modelSelection =
      'state' in modelRaw
        ? modelRaw
        : budget.fit(modelRaw.value, budgets.selection);
    const model =
      'state' in modelRaw
        ? null
        : (modelRaw.value as {
            anchor?: { path?: number[] };
            anchorPath?: number[];
            focus?: { path?: number[] };
            focusPath?: number[];
          } | null);
    const centers = [
      model?.anchor?.path?.[0] ?? model?.anchorPath?.[0],
      model?.focus?.path?.[0] ?? model?.focusPath?.[0],
      anchorOwner === root
        ? dom.topBlockOf(native?.anchorNode ?? null, root)
        : undefined,
      focusOwner === root
        ? dom.topBlockOf(native?.focusNode ?? null, root)
        : undefined,
    ]
      .filter((block): block is number => Number.isInteger(block))
      .sort((a, b) => a - b);
    const windowed = budget.createWindowedPicker(centers);

    const selection = budget.read(handle, 'getSelection', budgets.selection);
    const valueRaw = budget.call(handle, 'getValue');
    const whole = 'state' in valueRaw ? null : valueRaw.value;
    const record =
      whole && typeof whole === 'object' && !Array.isArray(whole)
        ? (whole as { children?: unknown; roots?: Record<string, unknown> })
        : null;
    const rootName = root.getAttribute('data-editor-root') ?? '';
    const named = record?.roots?.[rootName];
    const shown = Array.isArray(whole)
      ? whole
      : Array.isArray(named)
        ? named
        : record?.children;
    const value =
      'state' in valueRaw
        ? valueRaw
        : budget.fit(whole, budgets.value, () => {
            if (!Array.isArray(shown)) return budget.shortened(whole);

            const cut = windowed(shown.length, budgets.value, (keep) =>
              shown.filter((_, block) => keep(block))
            );
            if (!record) return cut;

            const shownName =
              shown === named ? `roots.${rootName}` : 'children';
            const rest =
              shown === named
                ? {
                    ...record,
                    roots: Object.fromEntries(
                      Object.entries(record.roots ?? {}).filter(
                        ([name]) => name !== rootName
                      )
                    ),
                  }
                : Object.fromEntries(
                    Object.entries(record).filter(
                      ([name]) => name !== 'children'
                    )
                  );
            const withRest = {
              note: `${shownName}: ${cut.note}; in the other keys, ${budget.shortenNote}`,
              value: {
                ...(budget.shorten(rest) as object),
                [shownName]: cut.value,
              },
            };
            if (budget.bytesOf(withRest.value) <= budgets.value) {
              return withRest;
            }
            return {
              note: `${shownName}: ${cut.note}; the other keys reduced to their sizes`,
              value: {
                ...Object.fromEntries(
                  Object.entries(rest).map(([name, item]) => [
                    name,
                    Array.isArray(item)
                      ? `… (${item.length} items)`
                      : item && typeof item === 'object'
                        ? `… (${Object.keys(item).length} keys)`
                        : budget.shorten(item),
                  ])
                ),
                [shownName]: cut.value,
              },
            };
          });
    const blocks = dom.readRenderedBlocks(root);
    const renderedBlocks =
      blocks.length === 0 && Array.isArray(shown) && shown.length > 0
        ? budget.unread(
            'not-found',
            `no rendered top-level block found for a value of ${shown.length} blocks`
          )
        : budget.fit(blocks, budgets.blocks, () =>
            windowed(
              blocks.reduce(
                (count, block) => Math.max(count, block.index + 1),
                0
              ),
              budgets.blocks,
              (keep) => blocks.filter((block) => keep(block.index))
            )
          );
    const lastCommit = budget.read(
      handle,
      'getLastCommit',
      budgets.commit,
      (commit) => {
        const { change: _, ...rest } = (commit ?? {}) as Record<
          string,
          unknown
        >;
        return {
          note: `the change itself is left out; ${budget.shortenNote}`,
          value: budget.shorten(rest),
        };
      }
    );
    const traceRaw = budget.call(handle, 'getKernelTrace');
    const kernelTrace = (() => {
      if ('state' in traceRaw) return traceRaw;
      if (!Array.isArray(traceRaw.value)) {
        return budget.fit(traceRaw.value, budgets.trace);
      }
      const all = traceRaw.value;
      const last = all.slice(-traceEntries);
      const field = budget.fit(last, budgets.trace, (list) => {
        const kept = budget.shorten(list) as unknown[];
        while (kept.length > 0 && budget.bytesOf(kept) > budgets.trace) {
          kept.shift();
        }
        return {
          note: `the last ${kept.length} of ${all.length} entries; ${budget.shortenNote}`,
          value: kept,
        };
      });
      return field.state === 'read' && all.length > last.length
        ? {
            state: 'cut' as const,
            value: last,
            note: `the last ${last.length} of ${all.length} entries`,
          }
        : field;
    })();
    const inputState = budget.read(handle, 'getInputState', budgets.inputState);
    const domSelection = ((): FrameField => {
      if (hasRange && anchorOwner === root && focusOwner === root) {
        const mapped = budget.read(
          handle,
          'getDOMSelection',
          budgets.selection
        );
        return mapped.state === 'read' && mapped.value === null
          ? budget.unread(
              'unmapped',
              'the editor returned no range for a browser selection inside it'
            )
          : mapped;
      }
      if (
        hasRange &&
        (anchorOwner === root ||
          focusOwner === root ||
          root.contains(native.anchorNode) ||
          root.contains(native.focusNode))
      ) {
        return budget.unread(
          'other-editor',
          'an end of the browser selection is outside this editor or in an editor nested in it'
        );
      }
      if (source === 'document' && root.getRootNode() !== document) {
        return budget.unread(
          'shadow-root',
          'the browser selection was read from the document, which shows no position inside this shadow root'
        );
      }
      return hasRange
        ? budget.unread(
            'outside',
            'the browser selection has no end in this editor'
          )
        : budget.unread('no-selection', 'the browser holds no selection here');
    })();

    return {
      ariaLabel: budget.clip(root.getAttribute('aria-label'), 200),
      element: dom.describe(root),
      focus:
        activeOwner === root
          ? active === root
            ? 'root'
            : 'inside'
          : 'outside',
      index,
      inShadowRoot: root.getRootNode() !== document,
      nativeSelection,
      modelSelection,
      selection,
      domSelection,
      inputState,
      renderedBlocks,
      value,
      lastCommit,
      kernelTrace,
    };
  });

  let frameBytes = budget.bytesOf(editors);
  const byFocus = [...editors].sort(
    (a, b) => Number(a.focus !== 'outside') - Number(b.focus !== 'outside')
  );

  for (const name of [
    'value',
    'lastCommit',
    'kernelTrace',
    'renderedBlocks',
    'inputState',
    'selection',
    'domSelection',
    'nativeSelection',
    'modelSelection',
  ] as const) {
    for (const editor of byFocus) {
      if (frameBytes <= budgets.frame) break;
      const dropped = budget.unread(
        'over-budget',
        `left out to keep the frame under ${budgets.frame} bytes`
      );
      frameBytes += budget.bytesOf(dropped) - budget.bytesOf(editor[name]);
      editor[name] = dropped;
    }
  }

  // Playwright's own serializer takes seconds on a large frame, which blocks
  // the write after it; a JSON string crosses in a fraction of that.
  return JSON.stringify({
    activeElement: dom.describe(active),
    hasFocus: document.hasFocus(),
    editors,
  });
}

export const readFrame = composePageEvaluator<
  ReadFrameDeps,
  [FrameReadOptions],
  string
>(
  'readFrame',
  {
    createBudget: createFrameBudgetTools,
    createDom: createFrameDomTools,
    readBlockText: readBlockTextWithLengths,
    readPath: readEditorNodePath,
  },
  executeReadFrame
);
