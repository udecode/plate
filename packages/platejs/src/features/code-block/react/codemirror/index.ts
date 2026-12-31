'use client';

import { forceParsing } from '@codemirror/language';
import {
  Annotation,
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
  type SelectionRange,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
} from '@codemirror/view';

import { isComposingKeyEvent } from '../../../../dom';
import {
  makeDOMRect,
  readEdgeLineOffset,
  selectionSide,
} from './codemirror-geometry.internal';
import type {
  ExternalTextActions,
  ExternalTextAdapter,
  ExternalTextChange,
  ExternalTextDecoration,
  ExternalTextSelection,
  ExternalTextSelectionState,
  ExternalTextState,
} from './external-text-host';

type CodeBlockCodeMirrorConfig = Readonly<{
  /** Reactive per-block extensions reconfigured in place via a Compartment. Keep referentially stable across renders. */
  extensions?: Extension;
  language?: string;
}>;

const sameExtensions = (
  a: Extension | undefined,
  b: Extension | undefined
): boolean => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }

  return a.every((item, index) => item === b[index]);
};

const sameConfig = (
  a: CodeBlockCodeMirrorConfig,
  b: CodeBlockCodeMirrorConfig
) =>
  a === b ||
  (a.language === b.language && sameExtensions(a.extensions, b.extensions));

type CodeMirrorExternalTextUpdate = Readonly<{
  changes: readonly ExternalTextChange[] | null;
  state: ExternalTextState<CodeBlockCodeMirrorConfig>;
}>;

const INITIAL_PARSE_BUDGET_MS = 100;

const appliedByAdapter = Annotation.define<boolean>();
// The text inherits the host's color, while CodeMirror's light base theme
// paints a black caret, which disappears on a dark host.
const caretInTextColor = EditorView.baseTheme({
  '.cm-content': { caretColor: 'currentColor' },
});
const replaceDecorations = StateEffect.define<DecorationSet>();
const decorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  provide: (field) => EditorView.decorations.from(field),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(replaceDecorations)) return effect.value;
    }

    return value.map(transaction.changes);
  },
});
const replaceModelSelection = StateEffect.define<DecorationSet>();
const modelSelectionField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  provide: (field) => EditorView.decorations.from(field),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(replaceModelSelection)) return effect.value;
    }

    return value.map(transaction.changes);
  },
});
const modelSelectionDecoration = (
  selection: ExternalTextSelectionState | null
) => {
  if (selection?.mode !== 'model' || selection.anchor === selection.focus) {
    return Decoration.none;
  }

  return Decoration.set([
    Decoration.mark({
      attributes: { 'data-code-block-model-selection': '' },
    }).range(
      Math.min(selection.anchor, selection.focus),
      Math.max(selection.anchor, selection.focus)
    ),
  ]);
};
const getIntent = (
  transactions: readonly Transaction[],
  composing: boolean
): Parameters<ExternalTextActions['dispatch']>[0]['intent'] => {
  const has = (event: string) =>
    transactions.some((transaction) => transaction.isUserEvent(event));

  if (composing) return 'composition';
  if (has('input.paste')) return 'paste';
  if (has('delete.cut')) return 'cut';
  if (has('input.drop') || has('move.drop')) return 'drop';

  return 'input';
};

const writeSelection = (
  view: EditorView,
  selection: ExternalTextSelection,
  goalX?: number,
  assoc?: -1 | 1
) => {
  const current = view.state.selection.main;

  if (
    goalX === undefined &&
    assoc === undefined &&
    current.anchor === selection.anchor &&
    current.head === selection.focus
  ) {
    return false;
  }
  // CodeMirror keeps the goal column relative to the content's left edge.
  const goalColumn =
    goalX === undefined
      ? undefined
      : goalX - view.contentDOM.getBoundingClientRect().left;
  view.dispatch({
    annotations: appliedByAdapter.of(true),
    filter: false,
    scrollIntoView: goalX !== undefined,
    selection: EditorSelection.create([
      selection.anchor === selection.focus && assoc !== undefined
        ? EditorSelection.cursor(selection.focus, assoc, undefined, goalColumn)
        : EditorSelection.range(
            selection.anchor,
            selection.focus,
            goalColumn,
            undefined,
            assoc
          ),
    ]),
  });

  return true;
};

const SERIALIZED_DECORATION_STYLES = new WeakMap<object, string>();

const serializeDecorationStyle = (
  ownerDocument: Document,
  style: object | string
) => {
  if (typeof style === 'string') return style;
  const cached = SERIALIZED_DECORATION_STYLES.get(style);
  if (cached !== undefined) return cached;
  const element = ownerDocument.createElement('span');

  Object.assign(element.style, style);
  const { cssText } = element.style;
  SERIALIZED_DECORATION_STYLES.set(style, cssText);

  return cssText;
};

const decorationAttributes = (
  ownerDocument: Document,
  decoration: ExternalTextDecoration
) => {
  const attributes: Record<string, string> = {};
  const { className, style, ...rest } = (decoration.attributes ?? {}) as {
    readonly className?: string;
    readonly style?: object;
    readonly [key: string]: unknown;
  };

  for (const [name, value] of Object.entries(rest)) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      attributes[name] = String(value);
    } else if (value === null) {
      attributes[name] = 'null';
    }
  }
  if (style) {
    const cssText = serializeDecorationStyle(ownerDocument, style);
    if (cssText) attributes.style = cssText;
  }

  return {
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    ...(className ? { class: className } : {}),
  };
};

const toCodeMirrorDecorations = (
  ownerDocument: Document,
  decorations: readonly ExternalTextDecoration[],
  textLength: number
) =>
  Decoration.set(
    decorations.flatMap((decoration) => {
      if (
        decoration.attributes &&
        'data-code-block-syntax' in decoration.attributes
      ) {
        return [];
      }
      const from = Math.max(0, Math.min(textLength, decoration.start));
      const to = Math.max(from, Math.min(textLength, decoration.end));

      return from === to
        ? []
        : [
            Decoration.mark(
              decorationAttributes(ownerDocument, decoration)
            ).range(from, to),
          ];
    }),
    true
  );

const readOnlyExtensions = (readOnly: boolean) =>
  Prec.highest([
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
  ]);

const contentAttributes = (host: HTMLElement) =>
  EditorView.contentAttributes.of({
    'aria-label': host.getAttribute('aria-label') ?? 'Code block',
    'data-code-block-codemirror-input': '',
    spellcheck: 'false',
  });

/** Project a code block through CodeMirror while the editor owns text and history.
 * Keep this adapter stable across renders. Supply theme, search and editing
 * commands as extensions; do not install CodeMirror history. Update listeners
 * observe local transactions before synchronous canonical feedback and must not
 * synchronously dispatch CodeMirror or canonical editor edits.
 */
export function createCodeMirrorAdapter({
  extensions = [],
  loadLanguage: resolveLanguage,
}: {
  /** Presentation, filters, observers and native commands. History stays with the editor. */
  extensions?: Extension;
  /** Resolve one language; stale loads and disposed views are ignored. */
  loadLanguage?: (language: string) => Extension | Promise<Extension>;
} = {}): ExternalTextAdapter<CodeBlockCodeMirrorConfig> {
  return {
    mount({ actions, host, state }) {
      const readOnly = new Compartment();
      const attributes = new Compartment();
      const language = new Compartment();
      const configExtensions = new Compartment();
      let current = state;
      let predictedEntry: {
        assoc?: -1 | 1;
        offset: number;
        x: number;
      } | null = null;
      const keepPredictedEntry = (
        changes: readonly ExternalTextChange[] | null,
        next: CodeMirrorExternalTextUpdate['state']
      ) => {
        if (
          predictedEntry &&
          (changes === null ||
            changes.length > 0 ||
            next.selection?.anchor !== predictedEntry.offset ||
            next.selection.focus !== predictedEntry.offset)
        ) {
          predictedEntry = null;
        }
      };
      let destroyed = false;
      let composing = false;
      let applyingCodeMirror = false;
      let languageGeneration = 0;
      let compositionGeneration = 0;
      let pendingCompositionEnd = false;
      let view: EditorView;

      const assertIdle = () => {
        if (!applyingCodeMirror) return;

        throw new Error(
          'CodeMirror update listeners must not synchronously mutate CodeMirror or the editor; use a transaction filter or an editing command.'
        );
      };

      const canAcceptInFlightFocusRefresh = ({
        changes,
        state: next,
      }: CodeMirrorExternalTextUpdate) => {
        if (changes === null || changes.length > 0) return false;
        if (
          next.version !== current.version + 1 ||
          next.text !== view.state.doc.toString() ||
          !sameConfig(next.config, current.config) ||
          next.decorations !== current.decorations ||
          next.readOnly !== current.readOnly ||
          host.getAttribute('aria-label') !==
            view.contentDOM.getAttribute('aria-label')
        ) {
          return false;
        }
        const currentPaint =
          current.selection?.mode === 'model' &&
          current.selection.anchor !== current.selection.focus
            ? current.selection
            : null;
        const nextPaint =
          next.selection?.mode === 'model' &&
          next.selection.anchor !== next.selection.focus
            ? next.selection
            : null;
        if (
          currentPaint?.anchor !== nextPaint?.anchor ||
          currentPaint?.focus !== nextPaint?.focus
        ) {
          return false;
        }
        if (!next.selection) return true;
        const selection = view.state.selection.main;

        return (
          next.selection.anchor === selection.anchor &&
          next.selection.focus === selection.head
        );
      };

      const loadLanguage = (name?: string) => {
        languageGeneration += 1;
        const generation = languageGeneration;
        delete host.dataset.codeBlockLanguageError;
        if (!name || !resolveLanguage) return;
        const active = () => !destroyed && generation === languageGeneration;
        const apply = (extension: Extension) => {
          if (!active()) return;
          view.dispatch({
            annotations: appliedByAdapter.of(true),
            effects: language.reconfigure(extension),
            filter: false,
          });
          // Bound initial parse work for deep first edits.
          forceParsing(view, view.state.doc.length, INITIAL_PARSE_BUDGET_MS);
        };
        const failed = () => {
          if (active()) host.dataset.codeBlockLanguageError = 'unavailable';
        };
        try {
          const result = resolveLanguage(name);
          if (result instanceof Promise) void result.then(apply, failed);
          else apply(result);
        } catch {
          failed();
        }
      };

      const syncSelection = () => {
        const selection = view.state.selection.main;
        actions.select({
          baseVersion: current.version,
          selection: { anchor: selection.anchor, focus: selection.head },
        });
      };
      const exitX = (selection: SelectionRange, forward: boolean) =>
        selection.goalColumn === undefined
          ? view.coordsAtPos(selection.head, selectionSide(selection, forward))
              ?.left
          : view.contentDOM.getBoundingClientRect().left + selection.goalColumn;
      const isAtVerticalBoundary = (
        selection: SelectionRange,
        direction: 'down' | 'up'
      ) => {
        const line = view.state.doc.lineAt(selection.head);
        const onEdgeLine =
          direction === 'up'
            ? line.number === 1
            : line.number === view.state.doc.lines;

        if (!onEdgeLine) return false;
        if (!view.lineWrapping) return true;

        const headCoords = view.coordsAtPos(
          selection.head,
          selectionSide(selection, direction === 'down')
        );

        if (!headCoords) return true;

        const edgeCoords =
          direction === 'up'
            ? view.coordsAtPos(line.from, 1)
            : view.coordsAtPos(line.to, -1);

        if (!edgeCoords) return false;

        const tolerance = Math.max(
          2,
          Math.min(
            headCoords.bottom - headCoords.top,
            edgeCoords.bottom - edgeCoords.top
          ) * 0.5
        );

        return direction === 'up'
          ? Math.abs(headCoords.top - edgeCoords.top) <= tolerance
          : Math.abs(headCoords.bottom - edgeCoords.bottom) <= tolerance;
      };
      const handleBoundaryKey = (event: KeyboardEvent) => {
        if (
          composing ||
          isComposingKeyEvent(event) ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey
        ) {
          return false;
        }
        const selection = view.state.selection.main;
        const backward =
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowUp' ||
          event.key === 'Backspace';
        const forward =
          event.key === 'ArrowRight' ||
          event.key === 'ArrowDown' ||
          event.key === 'Delete';

        if (!backward && !forward) return false;
        const atBoundary =
          event.key === 'ArrowUp'
            ? isAtVerticalBoundary(selection, 'up')
            : event.key === 'ArrowDown'
              ? isAtVerticalBoundary(selection, 'down')
              : backward
                ? selection.head === 0
                : selection.head === view.state.doc.length;

        if (!atBoundary) return false;
        const direction = backward ? 'backward' : 'forward';

        if (event.key === 'Backspace' || event.key === 'Delete') {
          if (!selection.empty || current.readOnly) return false;
          // native-override: canonical editor owns boundary Backspace and Delete via deleteOut instead of CodeMirror or browser deletion
          event.preventDefault();
          syncSelection();
          actions.deleteOut({
            baseVersion: current.version,
            direction,
          });

          return true;
        }
        if (!selection.empty && !event.shiftKey) return false;
        const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
        // native-override: canonical editor owns boundary arrow exit and selection extension via navigateOut instead of CodeMirror or browser caret movement
        event.preventDefault();
        syncSelection();
        actions.navigateOut({
          baseVersion: current.version,
          direction,
          extend: event.shiftKey,
          x: vertical ? exitX(selection, forward) : undefined,
        });

        return true;
      };

      view = new EditorView({
        dispatchTransactions(transactions, target) {
          assertIdle();
          let changes = ChangeSet.empty(target.state.doc.length);

          for (const transaction of transactions) {
            changes = changes.compose(transaction.changes);
          }
          const finalState = transactions.at(-1)?.state ?? target.state;

          applyingCodeMirror = true;
          try {
            target.update(transactions);
          } finally {
            applyingCodeMirror = false;
          }
          if (
            transactions.some((transaction) =>
              transaction.annotation(appliedByAdapter)
            )
          ) {
            return;
          }
          if (changes.empty) {
            if (transactions.some((transaction) => transaction.selection)) {
              syncSelection();
            }

            return;
          }
          const patches: Array<{
            from: number;
            insert: string;
            to: number;
          }> = [];

          changes.iterChanges((from, to, _fromAfter, _toAfter, inserted) => {
            patches.push({ from, insert: inserted.toString(), to });
          });
          const selection = finalState.selection.main;
          actions.dispatch({
            baseVersion: current.version,
            changes: patches,
            intent: getIntent(transactions, composing),
            selection: { anchor: selection.anchor, focus: selection.head },
          });
        },
        doc: state.text,
        extensions: [
          language.of([]),
          modelSelectionField.init(() =>
            modelSelectionDecoration(state.selection)
          ),
          decorationField.init(() =>
            toCodeMirrorDecorations(
              host.ownerDocument,
              state.decorations,
              state.text.length
            )
          ),
          readOnly.of(readOnlyExtensions(state.readOnly)),
          attributes.of(contentAttributes(host)),
          caretInTextColor,

          EditorView.domEventHandlers({
            beforeinput(event) {
              if (
                event.inputType !== 'historyUndo' &&
                event.inputType !== 'historyRedo'
              ) {
                return false;
              }
              // native-override: canonical editor owns historyUndo and historyRedo beforeinput so the browser does not mutate CodeMirror DOM out of band
              event.preventDefault();
              actions.history(
                event.inputType === 'historyUndo' ? 'undo' : 'redo'
              );

              return true;
            },
            compositionend() {
              composing = false;
              pendingCompositionEnd = true;
              compositionGeneration += 1;
              const generation = compositionGeneration;
              queueMicrotask(() => {
                if (destroyed || generation !== compositionGeneration) return;
                pendingCompositionEnd = false;
                actions.composition('end');
              });

              return false;
            },
            compositionstart() {
              compositionGeneration += 1;
              if (pendingCompositionEnd) actions.composition('end');
              pendingCompositionEnd = false;
              composing = true;
              actions.composition('start');

              return false;
            },
            focus() {
              const selection = view.state.selection.main;

              if (
                selection.anchor !== current.selection?.anchor ||
                selection.head !== current.selection?.focus
              ) {
                syncSelection();
              }

              return false;
            },
            keydown(event) {
              if (composing || view.composing || isComposingKeyEvent(event)) {
                return false;
              }

              return handleBoundaryKey(event);
            },
          }),
          keymap.of([
            {
              key: 'Mod-z',
              preventDefault: true,
              run: () => {
                actions.history('undo');

                return true;
              },
            },
            {
              linux: 'Ctrl-Shift-z',
              mac: 'Mod-Shift-z',
              preventDefault: true,
              run: () => {
                actions.history('redo');

                return true;
              },
            },
            {
              key: 'Mod-y',
              preventDefault: true,
              run: () => {
                actions.history('redo');

                return true;
              },
            },
          ]),
          configExtensions.of(state.config.extensions ?? []),
          extensions,
          Prec.lowest(
            EditorView.domEventHandlers({
              keydown(event) {
                actions.yieldKey(event);

                return false;
              },
            })
          ),
        ],
        parent: host,
        selection:
          state.selection?.mode === 'native'
            ? EditorSelection.single(
                state.selection.anchor,
                state.selection.focus
              )
            : undefined,
      });
      const applyUpdate = ({
        changes,
        state: next,
      }: CodeMirrorExternalTextUpdate) => {
        if (destroyed) return;
        const previous = current;
        current = next;
        keepPredictedEntry(changes, next);
        const effects: Array<StateEffect<unknown>> = [];
        if (next.config.language !== previous.config.language) {
          effects.push(language.reconfigure([]));
        }
        if (
          !sameExtensions(next.config.extensions, previous.config.extensions)
        ) {
          effects.push(
            configExtensions.reconfigure(next.config.extensions ?? [])
          );
        }

        const previousPaint =
          previous.selection?.mode === 'model' &&
          previous.selection.anchor !== previous.selection.focus
            ? previous.selection
            : null;
        const nextPaint =
          next.selection?.mode === 'model' &&
          next.selection.anchor !== next.selection.focus
            ? next.selection
            : null;
        if (
          changes === null ||
          nextPaint?.anchor !== previousPaint?.anchor ||
          nextPaint?.focus !== previousPaint?.focus
        ) {
          effects.push(
            replaceModelSelection.of(modelSelectionDecoration(next.selection))
          );
        }
        if (changes === null || next.decorations !== previous.decorations) {
          effects.push(
            replaceDecorations.of(
              toCodeMirrorDecorations(
                host.ownerDocument,
                next.decorations,
                next.text.length
              )
            )
          );
        }
        if (next.readOnly !== previous.readOnly) {
          effects.push(readOnly.reconfigure(readOnlyExtensions(next.readOnly)));
        }
        if (
          next.config.language !== previous.config.language ||
          host.getAttribute('aria-label') !==
            view.contentDOM.getAttribute('aria-label')
        ) {
          effects.push(attributes.reconfigure(contentAttributes(host)));
          host.dataset.language = next.config.language ?? '';
        }
        const specification: TransactionSpec = {
          annotations: appliedByAdapter.of(true),
          ...(effects.length > 0 ? { effects } : {}),
          filter: false,
        };

        if (changes === null) {
          composing = false;
          specification.changes = {
            from: 0,
            insert: next.text,
            to: view.state.doc.length,
          };
        } else if (changes.length > 0) {
          specification.changes = changes.map(({ from, insert, to }) => ({
            from,
            insert,
            to,
          }));
        }
        if (next.selection?.mode === 'native') {
          const selection = view.state.selection.main;

          if (
            changes === null ||
            selection.anchor !== next.selection.anchor ||
            selection.head !== next.selection.focus
          ) {
            specification.selection = EditorSelection.single(
              next.selection.anchor,
              next.selection.focus
            );
          }
        }
        if (
          !specification.changes &&
          !specification.selection &&
          effects.length === 0
        ) {
          return;
        }
        view.dispatch(specification);
        if (next.config.language !== previous.config.language) {
          loadLanguage(next.config.language);
        }
      };
      host.dataset.codeBlockCodemirror = '';
      host.dataset.language = state.config.language ?? '';
      loadLanguage(state.config.language);

      return {
        destroy() {
          destroyed = true;
          if (composing || pendingCompositionEnd) actions.composition('end');
          view.destroy();
          delete host.dataset.codeBlockCodemirror;
          delete host.dataset.language;
          delete host.dataset.codeBlockLanguageError;
        },
        focus() {
          const entered = predictedEntry;
          predictedEntry = null;
          if (current.selection) {
            const matched = entered?.offset === current.selection.focus;
            writeSelection(
              view,
              current.selection,
              matched ? entered.x : undefined,
              matched ? entered.assoc : undefined
            );
          }
          view.focus();
        },
        offsetAt({ edge, x }) {
          const result = readEdgeLineOffset(view, edge, x);
          predictedEntry = { assoc: result.assoc, offset: result.offset, x };

          return result.offset;
        },
        scrollIntoView({ anchor, focus }) {
          if (destroyed) return null;
          const { length } = view.state.doc;
          const pos = Math.max(0, Math.min(length, focus));
          const from = Math.max(0, Math.min(length, Math.min(anchor, focus)));
          const to = Math.max(from, Math.min(length, Math.max(anchor, focus)));

          if (!applyingCodeMirror) {
            view.dispatch({
              annotations: appliedByAdapter.of(true),
              effects: EditorView.scrollIntoView(
                from === to ? from : EditorSelection.range(from, to),
                { y: 'center' }
              ),
              filter: false,
            });
          }
          view.requestMeasure();
          // Flushing measure synchronously executes the scrollIntoView effect;
          // a follow-up flush mounts newly scrolled lines and decoration marks
          // when the target started outside CodeMirror's previous viewport.
          let startCoords = view.coordsAtPos(from, 1);
          if (!startCoords) {
            view.requestMeasure();
            startCoords = view.coordsAtPos(from, 1);
          }

          const scroller = view.scrollDOM;
          const scrollerRect = scroller.getBoundingClientRect();
          const block = view.lineBlockAt(pos);
          const contentOffsetTop =
            view.documentTop - scrollerRect.top + scroller.scrollTop;
          const lineTop = contentOffsetTop + block.top;
          const lineBottom = contentOffsetTop + block.bottom;

          if (
            scroller.scrollHeight > scroller.clientHeight + 1 &&
            (lineTop < scroller.scrollTop ||
              lineBottom > scroller.scrollTop + scroller.clientHeight)
          ) {
            scroller.scrollTop = Math.max(
              0,
              lineTop - Math.max(0, (scroller.clientHeight - block.height) / 2)
            );
            view.requestMeasure();
            startCoords = view.coordsAtPos(from, 1);
          }

          let endCoords =
            to === from
              ? startCoords
              : (view.coordsAtPos(to, -1) ?? startCoords);

          const scrollerVisibleTop = scrollerRect.top + scroller.clientTop;
          const scrollerVisibleBottom =
            scrollerVisibleTop + scroller.clientHeight;
          const scrollerVisibleLeft = scrollerRect.left + scroller.clientLeft;
          const scrollerVisibleRight =
            scrollerVisibleLeft + scroller.clientWidth;

          if (
            startCoords &&
            endCoords &&
            scroller.scrollHeight > scroller.clientHeight + 1
          ) {
            const topEdge = Math.min(startCoords.top, endCoords.top);
            const bottomEdge = Math.max(startCoords.bottom, endCoords.bottom);
            const matchHeight = Math.max(1, bottomEdge - topEdge);
            const focusCoords = focus >= anchor ? endCoords : startCoords;
            const targetTop =
              matchHeight > scroller.clientHeight ? focusCoords.top : topEdge;
            const targetBottom =
              matchHeight > scroller.clientHeight
                ? focusCoords.bottom
                : bottomEdge;
            const targetHeight = Math.max(1, targetBottom - targetTop);

            if (
              targetTop < scrollerVisibleTop ||
              targetBottom > scrollerVisibleBottom
            ) {
              scroller.scrollTop = Math.max(
                0,
                scroller.scrollTop +
                  (targetTop - scrollerVisibleTop) -
                  Math.max(0, (scroller.clientHeight - targetHeight) / 2)
              );
              view.requestMeasure();
              startCoords = view.coordsAtPos(from, 1);
              endCoords =
                to === from
                  ? startCoords
                  : (view.coordsAtPos(to, -1) ?? startCoords);
            }
          }

          if (
            startCoords &&
            endCoords &&
            scroller.scrollWidth > scroller.clientWidth + 1
          ) {
            const leftEdge = Math.min(startCoords.left, endCoords.left);
            const rightEdge = Math.max(startCoords.right, endCoords.right);
            if (leftEdge < scrollerVisibleLeft) {
              scroller.scrollLeft = Math.max(
                0,
                scroller.scrollLeft - (scrollerVisibleLeft - leftEdge) - 16
              );
              view.requestMeasure();
              startCoords = view.coordsAtPos(from, 1);
              endCoords =
                to === from
                  ? startCoords
                  : (view.coordsAtPos(to, -1) ?? startCoords);
            } else if (rightEdge > scrollerVisibleRight) {
              scroller.scrollLeft += rightEdge - scrollerVisibleRight + 16;
              view.requestMeasure();
              startCoords = view.coordsAtPos(from, 1);
              endCoords =
                to === from
                  ? startCoords
                  : (view.coordsAtPos(to, -1) ?? startCoords);
            }
          }

          if (startCoords && endCoords) {
            const left = Math.min(startCoords.left, endCoords.left);
            const top = Math.min(startCoords.top, endCoords.top);
            const right = Math.max(startCoords.right, endCoords.right);
            const bottom = Math.max(startCoords.bottom, endCoords.bottom);

            return makeDOMRect(
              left,
              top,
              Math.max(1, right - left),
              Math.max(1, bottom - top)
            );
          }

          if (scrollerRect.width > 0 || scrollerRect.height > 0) {
            const top = scrollerRect.top + (lineTop - scroller.scrollTop);
            const height = Math.max(1, block.height || view.defaultLineHeight);

            return makeDOMRect(
              scrollerRect.left,
              top,
              Math.max(1, scrollerRect.width),
              height
            );
          }

          return null;
        },
        update(input) {
          if (applyingCodeMirror) {
            if (!canAcceptInFlightFocusRefresh(input)) assertIdle();
            current = input.state;
            keepPredictedEntry(input.changes, input.state);

            return;
          }
          applyUpdate(input);
        },
      };
    },
  };
}
