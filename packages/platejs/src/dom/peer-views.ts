import type { Commit, Editor, TextSelection } from '../core';
import {
  claimViewCaret,
  hasPeerViews,
  holdsViewCaret,
  registerMountedView,
  resolveParkedViewCaret,
} from '../core/view-carets';
import { ViewSelectionClaims } from './roots/peers';
import type { DOMSyncTrack } from './types';

function createPeerViewsController(ctx: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly isExternalPointerPressed: () => boolean;
  readonly readSelection: () => TextSelection | null;
  readonly selection: () => TextSelection | null;
  readonly sync: (
    track?: DOMSyncTrack,
    force?: boolean,
    override?: TextSelection | null
  ) => void;
}) {
  const {
    editable,
    editor,
    isExternalPointerPressed,
    readSelection,
    selection,
    sync,
  } = ctx;
  const claims = new ViewSelectionClaims(editor, editable, () =>
    sync(undefined, true)
  );
  let heldViewCaret = holdsViewCaret(editor);
  let wasCaretHolder = false;

  const syncLiveOrParked = (
    focused: boolean,
    track?: DOMSyncTrack,
    force = false,
    allowUnclaimed = false
  ) => {
    if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
      sync(track, force);
      return true;
    }
    if (focused) {
      const parked = resolveParkedViewCaret(editor);
      if (
        parked?.kind === 'text' &&
        (!(isExternalPointerPressed() || claims.isPointerPressed()) ||
          (allowUnclaimed &&
            track?.written &&
            !track.structural &&
            claims.captureUnclaimedPress(readSelection)))
      ) {
        sync(track, false, parked);
      }
    }
    return false;
  };

  return {
    afterCommit(
      commit: Commit,
      track: DOMSyncTrack,
      structureChanged: boolean,
      baseShouldSync: boolean,
      nativeNoSync: boolean,
      focused: boolean
    ) {
      const peerActive = hasPeerViews(editor);
      let preserved = false;
      if (
        peerActive &&
        wasCaretHolder &&
        commit.docChanged &&
        commit.selectionChanged &&
        !commit.steps.some((s) => s.kind === 'setSelection') &&
        !holdsViewCaret(editor)
      ) {
        const liveSel = selection();
        if (liveSel) {
          claimViewCaret(editor, liveSel, { origin: 'dom:selection' });
          claims.onOwnCaretPreserved();
          preserved = true;
        }
      }
      const shouldSync =
        baseShouldSync &&
        (!peerActive ||
          holdsViewCaret(editor) ||
          Boolean(track.written) ||
          structureChanged);
      const synced =
        shouldSync &&
        ((nativeNoSync && !preserved) ||
          syncLiveOrParked(focused, track, preserved, true));
      heldViewCaret = holdsViewCaret(editor);
      return synced;
    },
    beforeCommit() {
      wasCaretHolder = heldViewCaret;
      claims.ensureAttached();
    },
    claim(allowRead = true) {
      if (!hasPeerViews(editor) || holdsViewCaret(editor)) return false;
      const caret =
        resolveParkedViewCaret(editor) ?? (allowRead ? readSelection() : null);
      if (!caret) return false;
      claimViewCaret(editor, caret, { origin: 'dom:selection' });
      return true;
    },
    claims,
    destroy: () => claims.destroy(),
    hasPeers: () => hasPeerViews(editor),
    importSelection(next: TextSelection, applyNext: () => void) {
      const decision = claims.decide(() => next);
      if (decision.verdict === 'veto' || decision.verdict === 'kept') return;
      if (decision.verdict === 'claim') {
        claimViewCaret(editor, decision.selection ?? next, {
          origin: 'dom:selection',
        });
        if (decision.selection) sync(undefined, true);
        decision.commit();
        return;
      }
      applyNext();
      if (decision.verdict === 'sync') decision.commit();
    },
    isPointerPressed: () => claims.isPointerPressed(),
    observeSelection: () => claims.observeSelection(),
    onMouseDown: () => claims.onMouseDown(),
    onPointerDown: () => claims.onPointerDown(),
    openKeyGesture: () => claims.openKeyGesture(),
    parkedText() {
      const parked = resolveParkedViewCaret(editor);
      return parked?.kind === 'text' ? parked : null;
    },
    sync: syncLiveOrParked,
  };
}

export const peerViewsOption = {
  createController: createPeerViewsController,
  registerMountedView,
};
