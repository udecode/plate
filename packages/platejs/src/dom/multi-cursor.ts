// Several carets: Alt with a click adds one, and Escape goes back to the primary one.
import type { Editor } from '../core/editor';
import { provide } from '../core/facet';
import { decorationFacet, multiFacet } from '../core/facets';
import { domEvents } from '../core/mounted';
import { allowsTransfer, decodeSlice } from '../core/transfer';
import type { Point, Selection, Transaction } from '../core/types';
import type { Decoration } from '../kernel/view';
import {
  addRange,
  applyMulti,
  many,
  moveAll,
  normalize,
  PARTS,
  partsOf,
  takeMany,
} from '../kernel/view/parts';
import type { Mounted } from './focus';

/** Carets whose rows a virtual view keeps on the page. Edits reach the others all the same. */
export const MAX_MULTI_CURSOR_PINS = 64;
/** The name in `CSS.highlights` that a style sheet draws the text of the other ranges with. */
export const SECONDARY_SELECTION = 'secondary-selection';
/** The `data-highlight` that a style sheet draws the other carets with. */
export const SECONDARY_CARET = 'secondary-caret';

/** The places of the carets around the primary one. */
function pins(selection: Selection) {
  if (selection.kind !== 'multi-range') return [];
  const { primary, ranges } = selection;
  const last = Math.min(primary + MAX_MULTI_CURSOR_PINS / 2, ranges.length);
  return ranges
    .slice(Math.max(last - MAX_MULTI_CURSOR_PINS, 0))
    .slice(0, MAX_MULTI_CURSOR_PINS)
    .map(({ focus }) => focus);
}

function take(event: Event, at: Point | null, tx: Transaction) {
  const all = many(tx.state);
  const select = (value: Selection) => {
    tx.step({ kind: 'selection', value });
    return true;
  };
  if (event.type === 'pointerdown') {
    const { altKey, button, shiftKey } = event as PointerEvent;
    if (!altKey || shiftKey || button || !at) return false;
    return select(addRange(tx.state, { anchor: at, focus: at }));
  }
  if (!all || event.type !== 'keydown') return false;
  const { key, altKey, ctrlKey, metaKey, shiftKey } = event as KeyboardEvent;
  if (altKey || ctrlKey || metaKey) return false;
  const main = all.ranges[all.primary];
  if (key === 'Escape' && main) return select(normalize([main], 0));
  return /^Arrow(Left|Right)$/.test(key)
    ? select(moveAll(tx.state, all, key === 'ArrowLeft', shiftKey))
    : false;
}

/**
 * Copies, cuts and pastes with several ranges selected. True takes the event. Otherwise the view does what it does with
 * the primary range, which is nothing for a copy of carets, and the same content at every caret for a paste.
 */
function transfer({
  editor,
  event,
  mounted: { host, root, view },
}: Readonly<{
  editor: Editor;
  event: ClipboardEvent;
  mounted: Mounted;
}>) {
  view.flush();
  const { ranges } = many(editor.state) ?? {};
  const { clipboardData: data, type } = event;
  if (!data || !ranges || ranges[0]?.anchor.root !== root) return false;
  if (type !== 'paste') return takeMany(view, event);
  if (
    !host.isContentEditable ||
    !ranges.every((range) => allowsTransfer(editor, type, range))
  ) {
    return true;
  }
  const parts = partsOf(data.getData(PARTS), (each) =>
    decodeSlice(editor, each)
  );
  if (!parts) return false;
  const slice = decodeSlice(
    editor,
    new Map([...data.types].map((each) => [each, data.getData(each)]))
  );
  if (slice) view.enter({ kind: 'paste', slice, parts });
  return !!slice;
}
/**
 * Deletes at every caret in the way that the key says. Safari calls each deletion of a selected text a backward one, and
 * that is what the other carets would do then.
 */
function remove({
  editor,
  event: { altKey, ctrlKey, key, metaKey },
  mounted: { view },
}: Readonly<{
  editor: Editor;
  event: KeyboardEvent;
  mounted: Mounted;
}>) {
  const all = many(editor.state);
  const main = all?.ranges[all.primary];
  if (
    !main ||
    main.anchor.pos === main.focus.pos ||
    ctrlKey ||
    view.composing ||
    !/^(Delete|Backspace)$/.test(key)
  ) {
    return false;
  }
  const backward = key === 'Backspace';
  const unit = metaKey ? 'SoftLine' : altKey ? 'Word' : 'Content';
  const by = `delete${unit}${backward ? 'Backward' : 'Forward'}`;
  return view.enter({ kind: 'delete', backward, by });
}
/** A drag takes or brings one piece of content, so only the primary range stays. */
function single({ editor }: Readonly<{ editor: Editor }>) {
  const all = many(editor.state);
  const main = all?.ranges[all.primary];
  if (main) {
    editor.update((tx) => {
      tx.step({ kind: 'selection', value: { kind: 'text', range: main } });
    });
  }
}

/** Several carets for an editor, with an edit, a copy and a paste for each. */
export const multiCursor = () => [
  provide(multiFacet, { edit: applyMulti, pins, take }),
  domEvents<Mounted>({
    copy: transfer,
    cut: transfer,
    paste: transfer,
    keydown: remove,
    dragstart: single,
    drop: single,
  }),
  provide(decorationFacet, {
    pluginKey: 'multiCursor',
    *decorate({ state }): Iterable<Decoration> {
      const { ranges = [], primary } = many(state) ?? {};
      const others = ranges.filter((_, i) => i !== primary);
      const isCaret = ({ anchor, focus }: (typeof others)[number]) =>
        anchor.pos === focus.pos;
      for (const [highlight, some] of [
        [SECONDARY_SELECTION, others.filter((range) => !isCaret(range))],
        [SECONDARY_CARET, others.filter(isCaret)],
      ] as const) {
        if (!some.length) continue;
        yield {
          kind: 'inactive',
          key: highlight,
          highlight,
          selection: { kind: 'multi-range', ranges: some, primary: 0 },
        };
      }
    },
  }),
];
