import { getViewLensSession } from '../../core/lens-host';
import { toInternalRoot } from '../../core/public-root';
import type { AnyEditor } from '../../interfaces/editor';
import { type Range, RangeApi } from '../../interfaces/range';

/**
 * Maps a remote collaborator's canonical selection into `view`'s coordinates.
 * Sync presence is always canonical, while a lens view numbers only the
 * blocks it projects, so a caret is measured on the view's own paths. Returns
 * null when either end falls outside the lens.
 */
export function projectRemoteRange(
  view: AnyEditor,
  range: Range | null
): Range | null {
  if (!range) return null;
  const session = getViewLensSession(view);
  if (!session) return range;
  const root = toInternalRoot(view.read.view.root());
  const snapshot = session.projectCurrent();
  if (!session.isRootAllowedInSnapshot(root, snapshot)) return null;
  const projected = session.projectLocationForAnchor(range, root, snapshot);
  return projected && RangeApi.isRange(projected) ? projected : null;
}
