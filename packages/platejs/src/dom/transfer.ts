import type { Editor } from '../core/editor';
import { facet } from '../core/facet';
import { gridFacet, type TransferOut } from '../core/facets';
import { cellsIn, ends } from '../core/read';
import {
  allowsTransfer,
  clearTransferReceipt,
  decodeSlice,
  encodeSlice,
} from '../core/transfer';
import type { Slice, Span } from '../core/types';
import type { Transfer } from '../kernel/view';

/** The places that a rule hears of. The view speaks of a whole table when cells of it are selected. */
function spotsIn({ state }: Editor, all: Span): readonly Span[] {
  const { from, to } = ends(all);
  const cells = cellsIn(state)?.filter(
    ({ anchor, focus }) => anchor.pos > from && focus.pos < to
  );
  return cells?.length ? cells : [all];
}
export const transferOf = (
  editor: Editor,
  readOnly: () => boolean
): Transfer => ({
  allow: (operation, { conflicts, pieces }) =>
    (operation === 'copy' || !readOnly()) &&
    !conflicts.length &&
    pieces.length === 1 &&
    spotsIn(editor, pieces[0]).every((at) =>
      allowsTransfer(editor, operation, at)
    ),
  encode: (slice, op) => ({
    data: encodeSlice(editor, slice, op !== 'drag', op),
    finish(ok) {
      if (!ok) clearTransferReceipt(editor);
    },
  }),
  cells: (state) => facet(state, gridFacet)?.copy(state) ?? null,
  decode: (data) => decodeSlice(editor, data),
});
/** Writes content into a clipboard or a drag. For a `cut` or a `drag`, plugins take along what belongs to the content. */
export function writeDataTransferFragment(
  editor: Editor,
  data: Pick<DataTransfer, 'setData'>,
  slice: Slice,
  operation: TransferOut = 'copy'
): void {
  const readable =
    typeof (data as Partial<DataTransfer>).getData === 'function';
  const encoded = encodeSlice(editor, slice, readable, operation);
  try {
    for (const [type, value] of encoded) {
      data.setData(type, value);
    }
  } catch (error) {
    clearTransferReceipt(editor);
    throw error;
  }
}
