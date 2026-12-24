'use client';

import { cn } from 'cn';
import { RefreshCwIcon, RotateCcwIcon } from 'lucide-react';
import {
  type ListType,
  isElementNode,
  focusEditor,
  getEditableElement,
  pointsStart,
  resolveNode,
  resolveWindow,
  selectionIntersects,
  selectionNodeMode,
  selectionSet,
  listContinue,
  listRestart,
  listSet,
} from 'platejs';
import {
  type Editor,
  ListPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  BULLET_STYLE_ITEMS,
  BULLETED_PRESETS,
  BulletPresetGlyph,
  ListAffixForm,
  ListPresetGrid,
  ListStartAtForm,
  NUMBERED_PRESETS,
  NUMBERED_STYLE_ITEMS,
  readActivePresetId,
  readSharedListStyle,
} from '@/registry/components/editor/list-presets';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';

type MarkerHit = Readonly<{
  listType: Exclude<ListType, 'task'>;
  node: ReturnType<Editor['api']['dom']['resolveNode']>;
}>;

const isPointInListMarker = (
  blockEl: HTMLElement,
  listType: Exclude<ListType, 'task'>,
  indentValue: unknown,
  clientX: number,
  clientY: number
): boolean => {
  const olEl =
    listType === 'numbered'
      ? blockEl.querySelector<HTMLElement>(':scope > ol')
      : null;
  const contentBox =
    (listType === 'numbered'
      ? blockEl.querySelector<HTMLElement>(':scope > ol > li')
      : null) ?? blockEl;
  const rect = contentBox.getBoundingClientRect();

  if (rect.height <= 0) return false;

  const view = blockEl.ownerDocument.defaultView;
  const computed = view?.getComputedStyle(contentBox);
  const parsedLineHeight = computed
    ? Number.parseFloat(computed.lineHeight)
    : Number.NaN;
  const parsedFontSize = computed
    ? Number.parseFloat(computed.fontSize)
    : Number.NaN;
  const lineHeight = Number.isFinite(parsedLineHeight)
    ? parsedLineHeight
    : (Number.isFinite(parsedFontSize) ? parsedFontSize : 16) * 1.5;
  const paddingTop = computed ? Number.parseFloat(computed.paddingTop) || 0 : 0;
  const bandTop = rect.top - 2;
  const bandBottom = Math.min(
    rect.bottom + 2,
    rect.top + paddingTop + lineHeight + 6
  );

  if (clientY < bandTop || clientY > bandBottom) return false;

  const indent =
    typeof indentValue === 'number' && indentValue > 0 ? indentValue : 1;
  const olPadding =
    olEl && view
      ? Number.parseFloat(view.getComputedStyle(olEl).paddingInlineStart) || 0
      : 0;
  const gutterWidth = Math.max(40, Math.min(indent * 24, 96) + olPadding + 12);
  const isRtl = computed?.direction === 'rtl';

  return isRtl
    ? clientX >= rect.right - 2 && clientX <= rect.right + gutterWidth
    : clientX >= rect.left - gutterWidth && clientX <= rect.left + 2;
};

const resolveListMarkerHit = (
  editor: Editor,
  editable: HTMLElement,
  event: MouseEvent
): MarkerHit | null => {
  const target =
    event.target instanceof Element
      ? event.target
      : event.target instanceof Node
        ? event.target.parentElement
        : null;

  if (!target || !editable.contains(target)) return null;
  if (target.closest('[data-editor="true"]') !== editable) return null;

  const tryBlock = (blockEl: HTMLElement): MarkerHit | null => {
    const node = resolveNode(editor, blockEl);

    if (
      !isElementNode(node) ||
      (node.listType !== 'bulleted' && node.listType !== 'numbered')
    ) {
      return null;
    }

    if (
      !isPointInListMarker(
        blockEl,
        node.listType,
        node.indent,
        event.clientX,
        event.clientY
      )
    ) {
      return null;
    }

    return { listType: node.listType, node };
  };

  const direct = target.closest<HTMLElement>('[data-editor-node="element"]');

  if (direct && editable.contains(direct)) {
    const hit = tryBlock(direct);

    if (hit) return hit;
  }

  for (const blockEl of editable.querySelectorAll<HTMLElement>(
    '[data-editor-node="element"]'
  )) {
    if (blockEl === direct) continue;
    if (blockEl.closest('[data-editor="true"]') !== editable) continue;

    const hit = tryBlock(blockEl);

    if (hit) return hit;
  }

  return null;
};

type MarkerMenuState = Readonly<{
  listType: Exclude<ListType, 'task'>;
  x: number;
  y: number;
}>;

function ListMarkerContextMenuBody({
  listType,
  onClose,
}: {
  listType: Exclude<ListType, 'task'>;
  onClose: (refocus?: boolean) => void;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, listType)
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(
            current,
            listType,
            listType === 'bulleted' ? BULLETED_PRESETS : NUMBERED_PRESETS
          )
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );
  const canRestart = useEditorSelector(
    (current) =>
      listType === 'numbered' &&
      !readOnly &&
      current.can((tx) => {
        listRestart(tx);
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const canContinue = useEditorSelector(
    (current) =>
      listType === 'numbered' &&
      !readOnly &&
      current.can((tx) => {
        listContinue(tx);
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const styleOptions =
    listType === 'bulleted' ? BULLET_STYLE_ITEMS : NUMBERED_STYLE_ITEMS;

  return (
    <div aria-label="List marker options" className="flex flex-col" role="menu">
      <div className="px-2 py-1.5">
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
          Marker style
        </div>
        <TooltipProvider>
          <div
            aria-label="Quick marker styles"
            className={cn(
              'grid gap-1',
              listType === 'bulleted' ? 'grid-cols-3' : 'grid-cols-6'
            )}
            role="group"
          >
            {styleOptions.map((item) => {
              const active = activeStyle === item.value;

              return (
                <Tooltip key={item.value}>
                  <TooltipTrigger
                    aria-label={item.label}
                    aria-pressed={active}
                    className={cn(
                      'flex h-7 cursor-pointer items-center justify-center rounded-md border text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
                      active
                        ? 'border-foreground/30 bg-accent text-accent-foreground ring-1 ring-ring/25'
                        : 'border-border/70 bg-background text-foreground hover:bg-accent/60'
                    )}
                    data-slot="list-marker-style-option"
                    data-state={active ? 'on' : 'off'}
                    disabled={readOnly}
                    type="button"
                    onClick={() => {
                      if (editor.state.readOnly) return;

                      listSet(editor, {
                        style: item.value,
                        type: listType,
                      });
                      onClose(true);
                    }}
                  >
                    {'glyph' in item ? (
                      <BulletPresetGlyph marker={item.glyph} />
                    ) : (
                      <span className="tabular-nums">{item.short}</span>
                    )}
                  </TooltipTrigger>
                  <TooltipContent className="z-60" side="bottom">
                    {item.label}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </TooltipProvider>
      </div>

      <hr className="my-1 border-0 border-t border-border" />

      <ListPresetGrid
        activePresetId={activePresetId}
        disabled={readOnly}
        label={listType === 'bulleted' ? 'Bullet presets' : 'Numbering presets'}
        presets={listType === 'bulleted' ? BULLETED_PRESETS : NUMBERED_PRESETS}
        onSelect={(preset) => {
          if (editor.state.readOnly) return;

          listSet(editor, {
            levels: preset.levels,
            style: null,
            type: listType,
          });
          onClose(true);
        }}
      />

      {listType === 'numbered' && (
        <>
          <hr className="my-1 border-0 border-t border-border" />
          <div className="flex flex-col gap-0.5 px-1">
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              disabled={!canRestart}
              role="menuitem"
              type="button"
              onClick={() => {
                if (editor.state.readOnly) return;

                listRestart(editor);
                onClose(true);
              }}
            >
              <RotateCcwIcon className="size-3.5 shrink-0 text-muted-foreground" />
              Restart numbering
            </button>
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              disabled={!canContinue}
              role="menuitem"
              type="button"
              onClick={() => {
                if (editor.state.readOnly) return;

                listContinue(editor);
                onClose(true);
              }}
            >
              <RefreshCwIcon className="size-3.5 shrink-0 text-muted-foreground" />
              Continue previous numbering
            </button>
          </div>
          <hr className="my-1 border-0 border-t border-border" />
          <ListStartAtForm
            disabled={readOnly}
            editor={editor}
            onApplied={() => onClose(true)}
          />
          <hr className="my-1 border-0 border-t border-border" />
          <ListAffixForm
            disabled={readOnly}
            editor={editor}
            onSaved={() => onClose(true)}
          />
        </>
      )}
    </div>
  );
}

export function ListMarkerContextMenu() {
  const editor = useEditor();
  const [menuState, setMenuState] = React.useState<MarkerMenuState | null>(
    null
  );

  React.useEffect(() => {
    const doc =
      resolveWindow(editor)?.document ??
      getEditableElement(editor)?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    const resolveHit = (event: MouseEvent) => {
      if (editor.state.readOnly || !editor.plugin(ListPlugin).installed) {
        return null;
      }

      const editable = getEditableElement(editor);

      if (!editable) return null;

      return resolveListMarkerHit(editor, editable, event);
    };

    const handleSecondaryDown = (event: MouseEvent) => {
      if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return;

      const hit = resolveHit(event);

      if (!hit || !isElementNode(hit.node)) return;

      event.preventDefault();
      event.stopPropagation();
    };

    const handleContextMenu = (event: MouseEvent) => {
      const hit = resolveHit(event);

      if (!hit || !isElementNode(hit.node)) return;

      event.preventDefault();
      event.stopPropagation();

      if (
        selectionNodeMode(editor) !== null ||
        !selectionIntersects(editor, hit.node)
      ) {
        const point = pointsStart(editor, hit.node);

        if (point && !editor.state.readOnly) {
          editor.update((tx) => {
            selectionSet(tx, point);
          });
        }
      }

      setMenuState({
        listType: hit.listType,
        x: event.clientX,
        y: event.clientY,
      });
    };

    doc.addEventListener('pointerdown', handleSecondaryDown, true);
    doc.addEventListener('mousedown', handleSecondaryDown, true);
    doc.addEventListener('contextmenu', handleContextMenu, true);

    return () => {
      doc.removeEventListener('pointerdown', handleSecondaryDown, true);
      doc.removeEventListener('mousedown', handleSecondaryDown, true);
      doc.removeEventListener('contextmenu', handleContextMenu, true);
    };
  }, [editor]);

  const virtualAnchor = React.useMemo(() => {
    if (!menuState) return null;

    const { x, y } = menuState;
    const contextElement = getEditableElement(editor) ?? undefined;

    return {
      ...(contextElement && { contextElement }),
      getBoundingClientRect: () => ({
        bottom: y,
        height: 0,
        left: x,
        right: x,
        toJSON: () => ({}),
        top: y,
        width: 0,
        x,
        y,
      }),
    };
  }, [editor, menuState]);

  if (!menuState || !virtualAnchor) return null;

  const closeMenu = (refocus = false) => {
    setMenuState(null);
    if (refocus) focusEditor(editor);
  };

  return (
    <FloatingPopover
      open
      onOpenChange={(next) => {
        if (!next) closeMenu(false);
      }}
    >
      <FloatingPopoverAnchor element={virtualAnchor} />
      <FloatingPopoverContent
        align="start"
        className="z-50 max-h-[min(var(--floating-popover-available-height,78dvh),78dvh)] w-72 animate-none! overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md transition-none! outline-none data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
        data-editor-keep-selection-visible=""
        data-slot="list-marker-context-menu"
        side="bottom"
        sideOffset={4}
      >
        <ListMarkerContextMenuBody
          key={`${menuState.listType}:${menuState.x}:${menuState.y}`}
          listType={menuState.listType}
          onClose={closeMenu}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
