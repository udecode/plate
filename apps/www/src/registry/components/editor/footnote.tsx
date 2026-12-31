'use client';

import { cn } from 'cn';
import {
  blockOf,
  footnoteCreateDefinition,
  footnoteDefinition,
  type FootnoteDefinitionElement as FootnoteDefinitionElementNode,
  FootnoteDefinitionPlugin,
  type FootnoteElement as FootnoteElementNode,
  type FootnoteIndexEntry,
  footnoteInsert,
  footnoteIsDuplicateDefinition,
  footnoteLabel,
  footnoteNextRef,
  footnoteNormalizeDuplicateDefinition,
  FootnotePlugin,
  footnoteReferences,
  footnoteRefs,
  footnoteSelectDefinition,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  textOf,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import { LockPlugin, isLocked } from 'platejs/lock';
import {
  EditorElement,
  EditorRoot,
  PagedFootnotesBand,
  PlateView,
  footnoteFocusDefinition,
  footnoteFocusReference,
  nodeView,
  resolveFootnoteTargetDOMNode,
  slotView,
  type Editor,
  type EditorElementProps,
  type PagedFootnotesBandProps,
  type SlotProps,
  useActiveRoot,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useFootnoteHostEditor,
  useFootnoteLabel,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxItem,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';
import { foldSearchText } from '@/registry/components/editor/rank-options';
import { handleOptionKeyDown } from '@/registry/lib/option-focus';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

// Markdown keeps these labels byte for byte up to CommonMark's 999-char limit;
// `&`, `;`, spaces, or longer labels turn into entities or plain text on parse.
const CREATABLE_FOOTNOTE_REF = /^[A-Za-z0-9_-]{1,999}$/;
// Footnote reads depend on the document, never on the selection.
const FOOTNOTE_DEPENDENCIES = ['document'] as const;
const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;

type FootnoteOptions = Readonly<{
  footnotes: ReadonlyArray<
    Readonly<{ label: string; ref: string; text?: string }>
  >;
  nextRef: string;
}>;

type FootnoteDefinitionState = Readonly<{
  duplicateReplacementRef?: string;
  isDuplicateDefinition: boolean;
  referenceCount: number;
}>;

type ReferenceItem = Readonly<{ index: number; label: string }>;

const CLOSED_REFERENCE_ITEMS: readonly ReferenceItem[] = [];

const sameDefinitionState = (
  left: FootnoteDefinitionState,
  right: FootnoteDefinitionState
) =>
  left.duplicateReplacementRef === right.duplicateReplacementRef &&
  left.isDuplicateDefinition === right.isDuplicateDefinition &&
  left.referenceCount === right.referenceCount;

const sameReferenceItems = (
  left: readonly ReferenceItem[],
  right: readonly ReferenceItem[]
) =>
  left.length === right.length &&
  left.every(
    (item, index) =>
      item.index === right[index].index && item.label === right[index].label
  );

const sameOptions = (left: FootnoteOptions, right: FootnoteOptions) =>
  left.nextRef === right.nextRef &&
  left.footnotes.length === right.footnotes.length &&
  left.footnotes.every(
    (footnote, index) =>
      footnote.label === right.footnotes[index].label &&
      footnote.ref === right.footnotes[index].ref &&
      footnote.text === right.footnotes[index].text
  );

const focusFootnoteControl = (editor: Editor, key?: NodeKey) => {
  if (key) {
    resolveFootnoteTargetDOMNode(editor, key)
      ?.querySelector<HTMLButtonElement>('button')
      ?.focus({ preventScroll: true });
  }
};

const isKeyLocked = (editor: Editor, key?: NodeKey) =>
  Boolean(key && hasPlugin(editor, LockPlugin) && isLocked(editor, key));

const getDefinitionPreviewText = (
  entry?: FootnoteIndexEntry<FootnoteDefinitionElementNode>
) =>
  entry
    ? entry.node.children
        .map((child) => nodeText(child))
        .filter((line) => line.length > 0)
        .join(' ')
    : undefined;

const getFootnotePreviewLabel = (text?: string) => {
  const normalized = text?.replace(/\s+/g, ' ').trim();

  if (!normalized) return 'Empty footnote';

  return normalized.length > 48
    ? `${normalized.slice(0, 45).trimEnd()}...`
    : normalized;
};

const getReferenceContextLabel = (
  editor: Editor,
  entry: FootnoteIndexEntry<FootnoteElementNode>,
  index: number
) => {
  const block = blockOf(editor, point(entry.pos, entry.root));
  const fallback = `Reference ${index + 1}`;

  if (!block) return fallback;

  const text = textOf(editor, block.key);
  const normalized = text.replace(/\s+/g, ' ').trim();

  if (!normalized) return fallback;

  return normalized.length > 56
    ? `${normalized.slice(0, 53).trimEnd()}...`
    : normalized;
};

function InlineFootnoteLensFocus({ refId }: { refId: string }) {
  const lensEditor = useEditor();

  React.useLayoutEffect(() => {
    lensEditor.update((tx) => {
      footnoteSelectDefinition(tx, { ref: refId });
    });
    focusEditor(lensEditor);
  }, [lensEditor, refId]);

  return null;
}

function InlineFootnoteEditor({
  refId,
  readOnly,
}: {
  readOnly: boolean;
  refId: string;
}) {
  const modelEditor = useEditor();
  const { root: hostRoot } = useActiveRoot();

  return (
    <div
      className="max-h-48 overflow-y-auto rounded-md border border-input bg-background px-2.5 py-1.5 text-sm leading-relaxed focus-within:ring-2 focus-within:ring-ring [&_.editor-footnoteDefinition]:mt-0 [&_[data-slot=footnote-backlink]]:hidden [&_[data-slot=footnote-definition-label]]:hidden"
      data-slot="footnote-inline-editor"
    >
      <EditorRoot
        editor={modelEditor}
        nested
        readOnly={readOnly}
        root={hostRoot}
      >
        <PlateView
          aria-label={`Edit footnote [^${refId}]`}
          className="min-h-10 outline-none"
          readOnly={readOnly}
          root={hostRoot && hostRoot !== 'main' ? hostRoot : undefined}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        />
        <InlineFootnoteLensFocus refId={refId} />
      </EditorRoot>
    </div>
  );
}

export function FootnoteReferenceElement(
  props: EditorElementProps<FootnoteElementNode>
) {
  const { element, nodeKey } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const ref = element.ref ?? '';
  const label = useFootnoteLabel({ ref });
  const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);
  // `hover` closes when the pointer leaves; `pointer` and `keyboard` stay open
  // until dismissed, and `keyboard` moves focus into the card.
  const [openedBy, setOpenedBy] = React.useState<
    'hover' | 'keyboard' | 'pointer' | null
  >(null);
  const [editingInline, setEditingInline] = React.useState(false);
  const [prevReadOnly, setPrevReadOnly] = React.useState(readOnly);
  if (prevReadOnly !== readOnly) {
    setPrevReadOnly(readOnly);
    if (openedBy !== null) {
      setOpenedBy(null);
    }
    if (editingInline) {
      setEditingInline(false);
    }
  }
  const hoverTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const returnFocus = React.useRef(false);
  const cardActionRef = React.useRef<HTMLButtonElement | null>(null);
  const modJumpedOnPointerDownRef = React.useRef(false);
  const open = openedBy !== null;
  const isResolved = useEditorSelector(
    () => Boolean(ref && footnoteDefinition(editor, { ref })),
    { dependsOn: FOOTNOTE_DEPENDENCIES }
  );
  if (editingInline && !isResolved) {
    setEditingInline(false);
  }
  const previewText = useEditorSelector(
    () =>
      open && !editingInline && ref
        ? getDefinitionPreviewText(footnoteDefinition(editor, { ref }))
        : undefined,
    { dependsOn: FOOTNOTE_DEPENDENCIES }
  );
  const locked = useEditorSelector(
    (current) => open && !readOnly && isKeyLocked(current, nodeKey),
    { dependsOn: ['document'] }
  );
  const definitionLocked = useEditorSelector(
    (current) => {
      if (!open || readOnly || !ref) return false;
      const defKey = footnoteDefinition(current, { ref })?.key;

      return isKeyLocked(current, defKey);
    },
    { dependsOn: ['document'] }
  );

  React.useEffect(() => () => clearTimeout(hoverTimer.current), [readOnly]);

  React.useEffect(() => {
    if (openedBy === 'keyboard') {
      cardActionRef.current?.focus({ preventScroll: true });
    }
  }, [openedBy]);

  const scheduleHover = (next: 'hover' | null) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(
      () =>
        setOpenedBy((current) => {
          if (next) return current ?? next;

          return current === 'hover' ? null : current;
        }),
      next ? HOVER_OPEN_DELAY : HOVER_CLOSE_DELAY
    );
  };
  const onHoverStart = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') scheduleHover('hover');
  };
  const onHoverEnd = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') scheduleHover(null);
  };
  const close = () => {
    clearTimeout(hoverTimer.current);
    setOpenedBy(null);
    setEditingInline(false);
  };
  const jumpToDefinition = () => {
    close();

    if (!footnoteDefinition(editor, { ref })) {
      if (readOnly || isKeyLocked(editor, nodeKey)) return false;

      footnoteCreateDefinition(editor, { focus: false, ref });
    }

    return footnoteFocusDefinition(editor, { ref });
  };

  return (
    <EditorElement
      {...props}
      as="sup"
      className="editor-footnoteReference group/footnote-ref relative -top-1 align-baseline leading-none"
      contentEditable={false}
      draggable={!readOnly}
    >
      {props.children}
      <FloatingPopover
        insideElement={anchor}
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <FloatingPopoverAnchor
          element={
            <button
              ref={setAnchor}
              type="button"
              aria-expanded={readOnly ? undefined : open}
              aria-haspopup={readOnly ? undefined : 'dialog'}
              aria-label={`Footnote [${label}]`}
              data-footnote-ref={ref}
              data-slot="footnote-reference"
              data-state={isResolved ? 'resolved' : 'unresolved'}
              title={isResolved ? undefined : 'No definition'}
              className={cn(
                'cursor-pointer rounded-xs px-px font-medium text-[11px] leading-none text-foreground/80 no-underline hover:bg-accent hover:text-foreground hover:underline hover:decoration-foreground/60 hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 group-data-[nav-target=true]/footnote-ref:bg-highlight/30',
                'data-[state=unresolved]:border data-[state=unresolved]:border-amber-500/60 data-[state=unresolved]:border-dashed data-[state=unresolved]:bg-amber-500/10 data-[state=unresolved]:text-amber-800 dark:data-[state=unresolved]:text-amber-300',
                'in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/footnote-ref:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/footnote-ref:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/footnote-ref:ring-offset-1 group-data-[editor-selection-mode~=collapsed]/footnote-ref:ring-2 group-data-[editor-selection-mode~=collapsed]/footnote-ref:ring-ring group-data-[editor-selection-mode~=collapsed]/footnote-ref:ring-offset-1'
              )}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                modJumpedOnPointerDownRef.current = false;

                // Mod+click already jumped on pointerdown or mousedown.
                if (!readOnly && (event.metaKey || event.ctrlKey)) return;
                if (readOnly) {
                  const def = footnoteDefinition(editor, { ref });
                  if (def && jumpToDefinition()) {
                    focusFootnoteControl(editor, def.key);
                  }

                  return;
                }

                clearTimeout(hoverTimer.current);
                // A keyboard press reports no clicks in `detail`.
                const source = event.detail === 0 ? 'keyboard' : 'pointer';

                setOpenedBy((current) =>
                  current && current !== 'hover' ? null : source
                );
              }}
              onKeyDown={(event) => {
                // The button handles its own activation keys; the editor
                // must not split or type around the reference.
                if (event.key === 'Enter' || event.key === ' ') {
                  event.stopPropagation();
                }
              }}
              onMouseDown={(event) => {
                if (readOnly || !(event.metaKey || event.ctrlKey)) return;

                event.preventDefault();
                event.stopPropagation();
                if (modJumpedOnPointerDownRef.current) {
                  modJumpedOnPointerDownRef.current = false;

                  return;
                }
                jumpToDefinition();
              }}
              onMouseUp={(event) => {
                if (readOnly || !(event.metaKey || event.ctrlKey)) return;

                event.preventDefault();
                event.stopPropagation();
              }}
              onPointerCancel={() => {
                modJumpedOnPointerDownRef.current = false;
              }}
              onPointerDown={(event) => {
                if (readOnly || !(event.metaKey || event.ctrlKey)) return;

                event.preventDefault();
                event.stopPropagation();
                modJumpedOnPointerDownRef.current = true;
                jumpToDefinition();
              }}
              onPointerUp={() => {
                modJumpedOnPointerDownRef.current = false;
              }}
              onPointerEnter={onHoverStart}
              onPointerLeave={onHoverEnd}
            >
              {label}
            </button>
          }
        />

        {open && ref ? (
          <FloatingPopoverContent
            aria-label={`Footnote [^${ref}]`}
            className="w-80 p-3"
            align="start"
            data-slot="footnote-preview"
            data-state={isResolved ? 'resolved' : 'unresolved'}
            sideOffset={6}
            onEscapeKeyDown={() => {
              const shouldReturn = openedBy === 'keyboard' || editingInline;
              returnFocus.current = shouldReturn;
              if (editingInline) {
                setEditingInline(false);
              }
              if (shouldReturn) {
                requestAnimationFrame(() =>
                  anchor?.focus({ preventScroll: true })
                );
              }
            }}
            onFinalFocus={(event) => {
              // Only Escape hands focus back to the chip; a jump has already
              // moved it to the definition.
              if (!returnFocus.current) event.preventDefault();
              returnFocus.current = false;
            }}
            onInitialFocus={(event) => {
              if (openedBy !== 'keyboard') event.preventDefault();
            }}
            onPointerEnter={onHoverStart}
            onPointerLeave={onHoverEnd}
          >
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-xs bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                  {label === ref ? `[^${ref}]` : `[${label}]`}
                </span>
                {label !== ref ? (
                  <span className="font-mono text-xs text-muted-foreground/70">
                    [^{ref}]
                  </span>
                ) : null}
                {isResolved ? null : (
                  <span className="text-xs font-medium text-amber-800 dark:text-amber-300">
                    No definition
                  </span>
                )}
              </div>
              {editingInline && isResolved && !readOnly ? (
                <InlineFootnoteEditor readOnly={readOnly} refId={ref} />
              ) : (
                <p className="line-clamp-6 text-sm leading-relaxed text-muted-foreground">
                  {isResolved
                    ? previewText || 'This footnote is empty.'
                    : 'Nothing defines this reference yet.'}
                </p>
              )}
              {readOnly ? null : (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {editingInline ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          close();
                          footnoteFocusReference(editor, { ref });
                        }}
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                      >
                        Done
                      </Button>
                    ) : null}
                    <Button
                      ref={cardActionRef}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      disabled={!isResolved && locked}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        jumpToDefinition();
                      }}
                      onMouseDown={(event) => {
                        event.preventDefault();
                      }}
                    >
                      {isResolved ? 'Go to footnote' : 'Create definition'}
                    </Button>
                    {isResolved && !editingInline ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={definitionLocked}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          clearTimeout(hoverTimer.current);
                          setOpenedBy('pointer');
                          setEditingInline(true);
                        }}
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                      >
                        Edit
                      </Button>
                    ) : null}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {editingInline ? (
                      <kbd className="font-sans">Esc</kbd>
                    ) : (
                      <>
                        <kbd className="font-sans">⌘/Ctrl</kbd>+click
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>
          </FloatingPopoverContent>
        ) : null}
      </FloatingPopover>
    </EditorElement>
  );
}

export function FootnoteDefinitionElement(
  props: EditorElementProps<FootnoteDefinitionElementNode>
) {
  const { element, nodeKey } = props;
  const editor = useEditor();
  const hostEditor = useFootnoteHostEditor();
  const readOnly = useEditorReadOnly();
  const isProjected = hostEditor !== editor;
  const ref = element.ref ?? '';
  const label = useFootnoteLabel({ ref });
  const [referencePickerOpen, setReferencePickerOpen] = React.useState(false);
  // Pointer opens keep the caret in the editor; keyboard opens and Escape
  // move focus so arrow keys reach the picker.
  const pickerFocus = React.useRef({ initial: false, final: false });
  const backlinkRef = React.useRef<HTMLButtonElement | null>(null);
  const { duplicateReplacementRef, isDuplicateDefinition, referenceCount } =
    useEditorSelector<FootnoteDefinitionState>(
      () => {
        const isDuplicate =
          !isProjected &&
          footnoteIsDuplicateDefinition(hostEditor, { key: nodeKey });

        return {
          duplicateReplacementRef: isDuplicate
            ? footnoteNextRef(hostEditor)
            : undefined,
          isDuplicateDefinition: isDuplicate,
          referenceCount:
            !isDuplicate && ref
              ? footnoteReferences(hostEditor, { ref }).length
              : 0,
        };
      },
      {
        dependsOn: FOOTNOTE_DEPENDENCIES,
        editor: hostEditor,
        equalityFn: sameDefinitionState,
      }
    );
  const hasMultipleReferences = referenceCount > 1;
  const [hadMultipleReferences, setHadMultipleReferences] = React.useState(
    hasMultipleReferences
  );
  if (hadMultipleReferences !== hasMultipleReferences) {
    setHadMultipleReferences(hasMultipleReferences);
    if (!hasMultipleReferences && referencePickerOpen) {
      setReferencePickerOpen(false);
    }
  }
  const renumberLocked = useEditorSelector(
    (current) =>
      isDuplicateDefinition && !readOnly && isKeyLocked(current, nodeKey),
    { dependsOn: ['document'], editor: hostEditor }
  );
  const referenceItems: readonly ReferenceItem[] = useEditorSelector(
    (current) =>
      referencePickerOpen && !isDuplicateDefinition && ref
        ? footnoteReferences(hostEditor, { ref }).map((entry, index) => ({
            index,
            label: getReferenceContextLabel(current, entry, index),
          }))
        : CLOSED_REFERENCE_ITEMS,
    {
      dependsOn: FOOTNOTE_DEPENDENCIES,
      editor: hostEditor,
      equalityFn: sameReferenceItems,
    }
  );
  const focusReference = (index = 0) => {
    if (footnoteFocusReference(hostEditor, { ref, index }) && readOnly) {
      focusFootnoteControl(
        hostEditor,
        footnoteReferences(hostEditor, { ref })[index]?.key
      );
    }
  };

  return (
    <EditorElement
      {...props}
      data-slot="footnote-definition"
      className={cn(
        'mt-1.5 flex items-start gap-1.5 data-[nav-target=true]:rounded-md data-[nav-target=true]:bg-highlight/30',
        'in-data-[slot=page-footnotes]:mt-0 in-data-[slot=page-footnotes]:text-xs in-data-[slot=page-footnotes]:leading-5 in-data-[slot=page-footnotes]:[&_p]:py-0.5 in-data-[slot=page-footnotes]:[&+.editor-footnoteDefinition]:mt-1',
        isDuplicateDefinition &&
          'rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-2'
      )}
    >
      <div contentEditable={false}>
        {isDuplicateDefinition ? (
          <span className="min-w-3 text-xs text-amber-800 tabular-nums dark:text-amber-300">
            {label}
          </span>
        ) : referenceCount === 0 ? (
          <span
            data-slot="footnote-definition-label"
            data-state="uncited"
            className="min-w-3 text-xs text-muted-foreground/70 tabular-nums"
            title="No reference cites this footnote"
          >
            {label}
          </span>
        ) : !hasMultipleReferences ? (
          <button
            ref={backlinkRef}
            type="button"
            aria-label={`Back to reference ${label}`}
            data-slot="footnote-backlink"
            className="min-w-3 cursor-pointer rounded-xs text-xs text-muted-foreground tabular-nums underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              focusReference();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation();
              }
            }}
            onMouseDown={(event) => {
              if (!readOnly) event.preventDefault();
            }}
          >
            {label}
          </button>
        ) : (
          <FloatingPopover
            open={referencePickerOpen}
            onOpenChange={setReferencePickerOpen}
          >
            <FloatingPopoverAnchor
              element={
                <button
                  ref={backlinkRef}
                  type="button"
                  aria-expanded={referencePickerOpen}
                  aria-haspopup="dialog"
                  aria-label={`Back to reference ${label}`}
                  data-slot="footnote-backlink"
                  className="min-w-3 cursor-pointer rounded-xs text-xs text-muted-foreground tabular-nums underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    pickerFocus.current.initial =
                      readOnly || event.detail === 0;
                    setReferencePickerOpen((open) => !open);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.stopPropagation();
                    }
                  }}
                  onMouseDown={(event) => {
                    if (!readOnly) event.preventDefault();
                  }}
                >
                  {label}
                </button>
              }
            />

            {referencePickerOpen ? (
              <FloatingPopoverContent
                aria-label={`References to footnote ${ref}`}
                className="w-72 p-0"
                align="start"
                sideOffset={8}
                onEscapeKeyDown={() => {
                  pickerFocus.current.final = true;
                  requestAnimationFrame(() =>
                    backlinkRef.current?.focus({ preventScroll: true })
                  );
                }}
                onFinalFocus={(event) => {
                  if (!pickerFocus.current.final) event.preventDefault();
                  pickerFocus.current.final = false;
                }}
                onInitialFocus={(event) => {
                  if (!pickerFocus.current.initial) event.preventDefault();
                }}
              >
                <div
                  aria-label={`References to footnote ${ref}`}
                  className="max-h-[300px] overflow-x-hidden overflow-y-auto p-1"
                  role="listbox"
                  tabIndex={-1}
                  onKeyDown={handleOptionKeyDown}
                >
                  {referenceItems.map((item) => (
                    <button
                      key={`${ref}-${item.index}`}
                      aria-selected={false}
                      className="relative flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground"
                      role="option"
                      tabIndex={item === referenceItems[0] ? 0 : -1}
                      type="button"
                      onClick={() => {
                        setReferencePickerOpen(false);
                        focusReference(item.index);
                      }}
                      onMouseDown={(event) => {
                        event.preventDefault();
                      }}
                    >
                      <span className="font-mono text-xs text-muted-foreground">
                        {item.index + 1}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  ))}
                </div>
              </FloatingPopoverContent>
            ) : null}
          </FloatingPopover>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {isDuplicateDefinition ? (
          <div
            contentEditable={false}
            className="mb-2 flex flex-wrap items-center gap-2"
          >
            <span
              data-slot="footnote-duplicate-badge"
              className="rounded-xs border border-amber-500/40 bg-amber-500/10 px-1 text-[10px] leading-4 font-medium tracking-wide text-amber-800 uppercase dark:text-amber-300"
            >
              Duplicate
            </span>
            {!readOnly && duplicateReplacementRef ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 rounded-xs border-amber-500/40 px-2 text-[11px] text-amber-800 hover:bg-amber-500/10 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-200"
                disabled={renumberLocked}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  footnoteNormalizeDuplicateDefinition(hostEditor, {
                    key: nodeKey,
                    ref: duplicateReplacementRef,
                  });
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
              >
                Renumber to [^{duplicateReplacementRef}]
              </Button>
            ) : null}
          </div>
        ) : null}
        {props.children}
      </div>
    </EditorElement>
  );
}

export function FootnoteCombobox({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );

  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="[^"
      triggerPreviousCharPattern={null}
    >
      <FootnoteComboboxContent />
    </InlineCombobox>
  );
}

const footnoteMatchBand = (
  label: string,
  ref: string,
  text: string | undefined,
  foldedQuery: string,
  queryWords: readonly string[]
) => {
  const foldedLabel = foldSearchText(label);
  const foldedRef = foldSearchText(ref);

  if (foldedLabel === foldedQuery || foldedRef === foldedQuery) return 0;
  if (
    foldedLabel.startsWith(foldedQuery) ||
    foldedRef.startsWith(foldedQuery)
  ) {
    return 1;
  }
  if (foldedLabel.includes(foldedQuery) || foldedRef.includes(foldedQuery)) {
    return 2;
  }

  const foldedText = text ? foldSearchText(text) : '';

  if (!foldedText) return null;

  const previewWords = foldedText.split(/\s+/);

  if (foldedText.includes(foldedQuery)) {
    return previewWords.some((word) => word.startsWith(foldedQuery)) ? 3 : 4;
  }

  if (queryWords.length > 1) {
    const last = queryWords.length - 1;
    const matchesWords = queryWords.every((queryWord, index) =>
      previewWords.some((word) =>
        index === last ? word.startsWith(queryWord) : word === queryWord
      )
    );

    if (matchesWords) return 3;
    if (queryWords.every((queryWord) => foldedText.includes(queryWord))) {
      return 4;
    }
  }

  return null;
};

export function FootnoteComboboxContent() {
  const editor = useEditor();
  const numbering = usePluginStore(FootnotePlugin, (state) => state.numbering);
  const numberingFormat = usePluginStore(
    FootnotePlugin,
    (state) => state.numberingFormat
  );
  const query = useInlineComboboxQuery().trim();
  const { footnotes, nextRef } = useEditorSelector<FootnoteOptions>(
    () => ({
      footnotes: footnoteRefs(editor).map((ref: string) => ({
        label: footnoteLabel(editor, { ref }) ?? ref,
        ref,
        text: getDefinitionPreviewText(footnoteDefinition(editor, { ref })),
      })),
      nextRef: footnoteNextRef(editor),
    }),
    { dependsOn: FOOTNOTE_DEPENDENCIES, equalityFn: sameOptions }
  );
  void numbering;
  void numberingFormat;
  const createdRef = CREATABLE_FOOTNOTE_REF.test(query) ? query : '';
  const proposedRef = createdRef || nextRef;
  const lowerQuery = query.toLowerCase();
  const foldedQuery = foldSearchText(query);
  const queryWords = foldedQuery ? foldedQuery.split(/\s+/) : [];
  // Markdown matches labels case-insensitively, so `alpha` and `Alpha` are one
  // footnote.
  const showCreateOption =
    (!query || Boolean(createdRef)) &&
    !footnotes.some(
      ({ ref }) => ref.toLowerCase() === proposedRef.toLowerCase()
    );
  const filteredFootnotes = foldedQuery
    ? footnotes
        .flatMap((footnote) => {
          const band = footnoteMatchBand(
            footnote.label,
            footnote.ref,
            footnote.text,
            foldedQuery,
            queryWords
          );

          return band === null ? [] : [{ band, footnote }];
        })
        .sort((a, b) => a.band - b.band)
        .map(({ footnote }) => footnote)
    : footnotes;

  return (
    <InlineComboboxContent className="my-1.5 w-72">
      <InlineComboboxEmpty>No footnotes</InlineComboboxEmpty>

      <InlineComboboxGroup>
        {showCreateOption ? (
          <InlineComboboxItem
            onSelect={(tx) => {
              if (
                createdRef &&
                footnoteRefs(editor).some(
                  (existing: string) => existing.toLowerCase() === lowerQuery
                )
              ) {
                return false;
              }

              footnoteInsert(tx, {
                focusDefinition: false,
                ...(createdRef ? { ref: createdRef } : {}),
              });
              return undefined;
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
              <span className="font-mono text-muted-foreground">
                [^{proposedRef}]
              </span>
              <span className="truncate">: New footnote...</span>
            </span>
          </InlineComboboxItem>
        ) : null}

        {filteredFootnotes.map(({ label, ref, text }) => (
          <InlineComboboxItem
            key={ref}
            onSelect={(tx) => {
              footnoteInsert(tx, { focusDefinition: false, ref });
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
              <span className="font-mono text-muted-foreground">
                {label === ref ? `[^${ref}]` : `[${label}]`}
              </span>
              {label !== ref ? (
                <span className="font-mono text-xs text-muted-foreground/70">
                  [^{ref}]
                </span>
              ) : null}
              <span className="truncate">
                : {getFootnotePreviewLabel(text)}
              </span>
            </span>
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

export function PageFootnotesBand(props: PagedFootnotesBandProps) {
  return (
    <PagedFootnotesBand
      {...props}
      className={cn('flex w-full flex-col', props.className)}
      dividerClassName={cn(
        'mt-[5px] mb-1.5 w-1/3 max-w-40 border-t border-border/80',
        props.dividerClassName
      )}
      editorClassName={cn('outline-none', props.editorClassName)}
    />
  );
}

export const FootnoteKit = [
  FootnotePlugin.configure({ initialState: { numbering: 'document' } }),
  nodeView({
    component: FootnoteReferenceElement,
    type: 'footnoteReference',
  }),
  slotView('afterEditable', FootnoteCombobox),
  FootnoteDefinitionPlugin,
  nodeView({
    component: FootnoteDefinitionElement,
    type: FootnoteDefinitionPlugin.key,
  }),
];
