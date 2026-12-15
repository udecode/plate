import { dispatchCommand } from '../core/command-dispatch';
import {
  landTextWrite,
  landTextWriteOutsideStruck,
} from '../core/content-landing';
import {
  getCurrentMarks,
  getCurrentSelection,
  getCurrentSelectionRoot,
  setCurrentMarks,
  withEditorUpdateRootChildren,
} from '../core/draft-selection';
import { editorCommands } from '../core/editor-commands';
import {
  getChildren as editorGetChildren,
  void as editorVoid,
} from '../core/editor-static-api';
import { limitTextInsert } from '../core/insert-limit';
import { hasReadOnlyAncestorOrOwner } from '../core/non-writable';
import { getEditorUpdateRoot, withEditorUpdateRoot } from '../core/owner-store';
import { getChildList } from '../core/state-live-queries';
import { getEditorStateView } from '../core/state-view';
import { runEditorTransaction } from '../core/transaction-runner';
import { runMultiRangeEdits } from '../core/update-root-selection';
import { draftCreditsOwner } from '../core/view-carets';
import {
  LocationApi,
  PointApi,
  RangeApi,
  SelectionApi,
  type Location as PliteLocation,
  type Range,
} from '../interfaces';
import type { EditorStaticApi } from '../interfaces/editor';
import type { TextInsertTextOptions } from '../interfaces/transforms/text';
import {
  applyInsertText,
  copyExplicitReplacementMarks,
} from '../transforms-text/insert-text';
import { getDefaultInsertLocation } from '../utils';
import { refusesReadOnlyWrite } from './element-read-only';
import { startEmptyRoot } from './insert-default-child';

const shouldIgnoreTarget = (
  editor: Parameters<EditorStaticApi['insertText']>[0],
  at: PliteLocation | null | undefined,
  options: TextInsertTextOptions | undefined
) => {
  const voids = options?.voids ?? false;
  const target = (() => {
    if (!at) return null;
    if (LocationApi.isPoint(at)) return at;
    if (LocationApi.isRange(at) && RangeApi.isCollapsed(at)) return at.anchor;
    return null;
  })();

  return (
    (target != null && !voids && editorVoid(editor, { at: target })) ||
    (!!at &&
      (LocationApi.isPoint(at) || LocationApi.isRange(at)
        ? refusesReadOnlyWrite(editor, at)
        : LocationApi.isPath(at) &&
          hasReadOnlyAncestorOrOwner(editor, at, getEditorUpdateRoot(editor))))
  );
};

const getExplicitRangeRoot = (range: Range) => {
  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if (anchorRoot && focusRoot && anchorRoot !== focusRoot) {
    return undefined;
  }

  return anchorRoot ?? focusRoot;
};

const getExplicitLocationRoot = (
  at: TextInsertTextOptions['at']
): string | undefined => {
  if (!at || LocationApi.isPath(at)) {
    return undefined;
  }

  if (LocationApi.isPoint(at)) {
    return at.root;
  }

  return getExplicitRangeRoot(at);
};

const getImplicitSelectionRoot = (
  editor: Parameters<EditorStaticApi['insertText']>[0]
) =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

export const applyInsertTextCommand: EditorStaticApi['insertText'] = (
  editor,
  text,
  options = {}
) => {
  const explicitRoot = getExplicitLocationRoot(options.at);
  const transactionRoot =
    explicitRoot ??
    (options.at === undefined ? getImplicitSelectionRoot(editor) : undefined);
  const run = () => {
    runEditorTransaction(editor, (tx) => {
      const hasExplicitAt = options.at !== undefined;
      const pendingMarks =
        !hasExplicitAt && options.marks !== false
          ? getCurrentMarks(editor)
          : null;
      let target = tx.resolveTarget({ at: options.at });
      if (!target && !hasExplicitAt && tx.getModelSelection() == null) {
        if (
          editorGetChildren(editor).length === 0 &&
          (!text || !startEmptyRoot(editor))
        ) {
          return;
        }

        const fallback = getDefaultInsertLocation(editor);

        target = PointApi.isPoint(fallback)
          ? landTextWrite(editor, fallback, getChildList(editor))
          : fallback;
      }
      if (PointApi.isPoint(target) || RangeApi.isRange(target)) {
        target = landTextWriteOutsideStruck(
          editor,
          target,
          getChildList(editor)
        );
      }

      if (!hasExplicitAt && SelectionApi.isMultiRange(target)) {
        runMultiRangeEdits(editor, tx, target, (currentRange) => {
          if (shouldIgnoreTarget(editor, currentRange, options)) {
            return 'skip';
          }

          const limited = limitTextInsert(getEditorStateView(editor), text, {
            at: currentRange,
          });

          if (limited.length === 0 && text.length > 0) return 'skip';

          const nextOptions = {
            ...options,
            at: currentRange,
          };

          copyExplicitReplacementMarks(options, nextOptions);
          applyInsertText(editor, limited, nextOptions);

          return 'applied';
        });
        return;
      }

      if (
        !target ||
        !LocationApi.isLocation(target) ||
        shouldIgnoreTarget(editor, target, options)
      ) {
        return;
      }

      const limited = limitTextInsert(getEditorStateView(editor), text, {
        at: target,
      });

      if (limited.length === 0 && text.length > 0) return;

      if (!hasExplicitAt) {
        const caret = LocationApi.isPoint(target)
          ? SelectionApi.text({ anchor: target, focus: target })
          : LocationApi.isRange(target)
            ? SelectionApi.isText(target)
              ? target
              : SelectionApi.text(target)
            : null;

        // Restating the caret the crediting view holds would count as a
        // placement on every keystroke.
        if (
          caret &&
          !(
            draftCreditsOwner(editor) &&
            SelectionApi.equals(tx.getModelSelection(), caret)
          )
        ) {
          tx.setSelection(caret);
        }

        const selection = tx.getModelSelection();

        if (
          pendingMarks &&
          SelectionApi.isText(selection) &&
          RangeApi.isCollapsed(selection)
        ) {
          tx.setMarks(pendingMarks);
        }
      }

      const nextOptions = {
        ...options,
        at: hasExplicitAt ? target : undefined,
      };
      copyExplicitReplacementMarks(options, nextOptions);

      applyInsertText(editor, limited, nextOptions);

      if (!hasExplicitAt && options.marks !== false) {
        setCurrentMarks(editor, null);
      }
    });
  };

  if (transactionRoot) {
    withEditorUpdateRoot(editor, transactionRoot, () => {
      withEditorUpdateRootChildren(editor, transactionRoot, run);
    });
  } else {
    run();
  }
};

export const insertText: EditorStaticApi['insertText'] = (
  editor,
  text,
  options = {}
) => {
  dispatchCommand(editor, editorCommands.insertText, {
    options,
    text,
  });
};
