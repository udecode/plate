import { getViewLensSession } from '../../core/lens-host';
import { toInternalRoot } from '../../core/public-root';
import type { AnyEditor } from '../../interfaces/editor';
import { type Range, RangeApi } from '../../interfaces/range';

type RemoteRangeProjector = (range: Range | null) => Range | null;

const IDENTITY_PROJECTOR: RemoteRangeProjector = (range) => range;
const DROP_PROJECTOR: RemoteRangeProjector = () => null;

/**
 * Maps remote collaborators' canonical selections into `view`'s coordinates,
 * reading the lens projection once for every range the projector maps. Sync
 * presence is always canonical, while a lens view numbers only the blocks it
 * projects, so carets and selections are measured on the view's own paths.
 * A range with either end outside the lens maps to null.
 */
export function createRemoteRangeProjector(
  view: AnyEditor
): RemoteRangeProjector {
  const session = getViewLensSession(view);
  if (!session) return IDENTITY_PROJECTOR;
  const root = toInternalRoot(view.read.view.root());
  const snapshot = session.projectCurrent();
  if (!session.isRootAllowedInSnapshot(root, snapshot)) return DROP_PROJECTOR;
  return (range) => {
    if (!range) return null;
    const projected = session.projectLocationForAnchor(range, root, snapshot);
    return projected && RangeApi.isRange(projected) ? projected : null;
  };
}

/**
 * Maps one remote collaborator's canonical selection into `view`'s
 * coordinates. Returns null when either end falls outside the lens.
 */
export function projectRemoteRange(
  view: AnyEditor,
  range: Range | null
): Range | null {
  if (!range) return null;
  return createRemoteRangeProjector(view)(range);
}
