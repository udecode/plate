import type { Editor } from '../../core';
import {
  getViewPresentation,
  isDocumentView,
  onPresentationRelease,
  type ViewPresentation,
} from '../../facade';
import type { CommentsPluginViewState } from './BaseCommentsPlugin';
import { sameIds } from './comment-validation.internal';

export type CommentsViewStore = Readonly<{
  get: (key: 'activeIds') => readonly string[];
  set: (next: Partial<CommentsPluginViewState>) => void;
  subscribe: (listener: () => void) => () => void;
}>;

type ActiveStoreEntry = Readonly<{
  get: () => readonly string[];
  set: (ids: readonly string[]) => void;
}>;

export const createActivePresentationRegistry = ({
  emptyIds,
  isDestroyed,
  isThreadActive,
  refreshIds,
}: Readonly<{
  emptyIds: readonly string[];
  isDestroyed: () => boolean;
  isThreadActive: (id: string) => boolean;
  refreshIds: (ids: readonly string[], presentation: ViewPresentation) => void;
}>) => {
  let activeStores = new WeakMap<ViewPresentation, ActiveStoreEntry>();
  const activePresentationRefs = new Map<
    WeakRef<ViewPresentation>,
    ActiveStoreEntry
  >();
  const presentationRefByIdentity = new WeakMap<
    ViewPresentation,
    WeakRef<ViewPresentation>
  >();

  const registerPresentation = (view: Editor, viewStore: CommentsViewStore) => {
    const presentation = getViewPresentation(view);
    let entry = activeStores.get(presentation);
    if (!entry) {
      entry = {
        get: () => viewStore.get('activeIds'),
        set: (ids) => viewStore.set({ activeIds: ids }),
      };
      activeStores.set(presentation, entry);
      onPresentationRelease(presentation, () => {
        activeStores.delete(presentation);
        const ref = presentationRefByIdentity.get(presentation);
        if (ref) {
          activePresentationRefs.delete(ref);
          presentationRefByIdentity.delete(presentation);
        }
      });
    }
    return { entry, presentation };
  };

  const trackActivePresentation = (
    presentation: ViewPresentation,
    entry: ActiveStoreEntry,
    hasActive: boolean
  ) => {
    const existingRef = presentationRefByIdentity.get(presentation);
    if (hasActive) {
      if (!existingRef) {
        const ref = new WeakRef(presentation);
        presentationRefByIdentity.set(presentation, ref);
        activePresentationRefs.set(ref, entry);
      }
    } else if (existingRef) {
      activePresentationRefs.delete(existingRef);
      presentationRefByIdentity.delete(presentation);
    }
  };

  return {
    activeIdsOf: (view: Editor, viewStore: CommentsViewStore) => {
      if (isDestroyed() || isDocumentView(view)) return emptyIds;
      return viewStore.get('activeIds');
    },
    clear: () => {
      activeStores = new WeakMap();
      activePresentationRefs.clear();
    },
    pruneActiveId: (id: string) => {
      for (const [ref, entry] of [...activePresentationRefs]) {
        const presentation = ref.deref();
        if (!presentation) {
          activePresentationRefs.delete(ref);
          continue;
        }
        const previous = entry.get();
        if (!previous.includes(id)) continue;
        const next = previous.filter((key) => key !== id);
        entry.set(next.length === 0 ? emptyIds : Object.freeze(next));
        if (next.length === 0) {
          activePresentationRefs.delete(ref);
          presentationRefByIdentity.delete(presentation);
        }
        refreshIds([id], presentation);
      }
    },
    readActiveIdsForPresentation: (view: Editor) =>
      activeStores.get(getViewPresentation(view))?.get() ?? emptyIds,
    setActiveFor: (
      view: Editor,
      ids: readonly string[],
      viewStore: CommentsViewStore
    ) => {
      if (isDestroyed() || isDocumentView(view)) return;
      const { entry, presentation } = registerPresentation(view, viewStore);
      const previous = viewStore.get('activeIds');
      const live = [...new Set(ids)].filter(isThreadActive);
      const next = live.length === 0 ? emptyIds : Object.freeze(live);
      trackActivePresentation(presentation, entry, next.length > 0);
      if (sameIds(previous, next)) return;
      viewStore.set({ activeIds: next });
      refreshIds([...previous, ...next], presentation);
    },
  };
};
