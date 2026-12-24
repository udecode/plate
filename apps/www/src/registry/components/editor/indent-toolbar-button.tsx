'use client';

import { IndentIcon, OutdentIcon } from 'lucide-react';
import {
  type ElementNode,
  isElementNode,
  focusEditor,
  nodeGet,
  nodesBlocks,
  pointsEnd,
  selectionGet,
  selectionSet,
} from 'platejs';
import {
  type Editor,
  IndentPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  indentClear,
  indentDecrease,
  indentIncrease,
  indentSetParagraphIndent,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';

type SpecialIndentMode = 'first-line' | 'hanging' | 'none';

const PX_PER_PT = 4 / 3;
const DEFAULT_SPECIAL_INDENT_PT = '18';

const pxToPtDisplay = (px: number | undefined): string => {
  if (px === undefined || !Number.isFinite(px) || px === 0) return '';
  const pt = Math.round((Math.abs(px) / PX_PER_PT) * 10) / 10;

  return String(pt);
};

const parseNonNegativePtToPx = (raw: string): number | null | undefined => {
  const trimmed = raw.trim();

  if (trimmed === '') return null;
  const pt = Number(trimmed);

  if (!Number.isFinite(pt) || pt < 0) return undefined;
  if (pt === 0) return 0;

  return Math.round(pt * PX_PER_PT * 100) / 100;
};

const getColdOpenTargetPath = (editor: Editor) =>
  selectionGet(editor)
    ? undefined
    : nodesBlocks(editor, { at: [0], mode: 'lowest' })[0]?.[1];

const getTargetBlocks = (editor: Editor) =>
  selectionGet(editor)
    ? nodesBlocks(editor, { mode: 'lowest' })
    : nodesBlocks(editor, { at: [0], mode: 'lowest' }).slice(0, 1);

const ensureSelection = (editor: Editor) => {
  if (selectionGet(editor)) return;

  const block = getTargetBlocks(editor)[0];
  const point = block && pointsEnd(editor, block[1]);

  if (point && !editor.state.readOnly) {
    editor.update((tx) => {
      selectionSet(tx, point);
    });
  }
};

const isLockedTarget = (node: unknown): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(isLockedTarget));

const isIndentTargetBlock = (editor: Editor, block: ElementNode): boolean => {
  if (editor.state.schema.property(block.type, 'indent')) return true;
  if (editor.state.schema.element(block.type)) return false;

  return Boolean(block.listType || block.listStyleType);
};

const getNormalizedTargetBlocks = (editor: Editor): ElementNode[] => {
  const root = selectionGet(editor)?.root;

  return getTargetBlocks(editor).flatMap(([rawNode, rawPath]) => {
    if (!isElementNode(rawNode)) return [];

    if (rawNode.type === 'summary' && rawPath.length > 1) {
      const parent = nodeGet(editor, rawPath.slice(0, -1), root);

      if (parent && isElementNode(parent) && parent.type === 'details') {
        return [parent];
      }
    }

    return [rawNode];
  });
};

const noopSubscribe = () => () => undefined;

const useCanShiftIndent = (direction: 'decrease' | 'increase') => {
  const editor = useEditor();
  const indentStore = editor.plugin(IndentPlugin).store;
  const indentMax = React.useSyncExternalStore(
    indentStore?.subscribe ?? noopSubscribe,
    () => indentStore?.get?.()?.indentMax,
    () => indentStore?.get?.()?.indentMax
  );
  const offset = React.useSyncExternalStore(
    indentStore?.subscribe ?? noopSubscribe,
    () => indentStore?.get?.()?.offset,
    () => indentStore?.get?.()?.offset
  );

  return useEditorSelector(
    (current) => {
      if (!current.plugin(IndentPlugin).installed || current.state.readOnly) {
        return false;
      }

      void indentMax;
      void offset;

      const blocks = getNormalizedTargetBlocks(current).filter(
        (block) => isIndentTargetBlock(current, block) && !isLockedTarget(block)
      );

      if (blocks.length === 0) return false;

      if (direction === 'decrease') {
        return blocks.some(
          (node) =>
            Boolean(node.listType || node.listStyleType) ||
            (typeof node.indent === 'number' && node.indent > 0) ||
            (typeof node.indentStart === 'number' && node.indentStart > 0)
        );
      }

      const storeState = current.plugin(IndentPlugin).store.get();
      const maxIndent = storeState?.indentMax;
      const stepOffset = storeState?.offset ?? 24;

      if (maxIndent == null) return true;

      return blocks.some((node) => {
        const isList = Boolean(node.listType || node.listStyleType);

        if (
          !isList &&
          typeof node.indentStart === 'number' &&
          node.indentStart >= maxIndent * stepOffset
        ) {
          return false;
        }

        const level =
          typeof node.indentStart === 'number'
            ? Math.floor(node.indentStart / stepOffset)
            : Math.max(
                isList ? 1 : 0,
                typeof node.indent === 'number' ? node.indent : 0
              );

        return level < maxIndent;
      });
    },
    {
      dependsOn: ['selection', 'structure', 'properties', 'readOnly'],
    }
  );
};

export function IndentToolbarButton(
  props: React.ComponentProps<typeof ToolbarSplitButtonPrimary>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);
  const canIncrease = useCanShiftIndent('increase');
  const leftInputId = React.useId();
  const rightInputId = React.useId();
  const specialInputId = React.useId();

  const [open, setOpen] = React.useState(false);
  const [draftLeft, setDraftLeft] = React.useState('');
  const [draftRight, setDraftRight] = React.useState('');
  const [specialMode, setSpecialMode] =
    React.useState<SpecialIndentMode>('none');
  const [draftSpecial, setDraftSpecial] = React.useState('');
  const leftBeforeHangingRef = React.useRef<string | null>(null);

  const indentSnapshot = useEditorSelector(
    (current) => {
      const elementBlocks = getTargetBlocks(current)
        .map(([node]) => node)
        .filter((node) => isElementNode(node));
      const first = elementBlocks[0];

      if (!first) {
        return {
          canClear: false,
          firstLineIndent: undefined as number | undefined,
          indentEnd: undefined as number | undefined,
          indentStartPx: undefined as number | undefined,
          isList: false,
        };
      }

      const { offset = 24 } = current.plugin(IndentPlugin).store.get();
      const isList = elementBlocks.every((block) => Boolean(block.listType));
      const sample = elementBlocks.find((block) => !block.listType) ?? first;
      const indentStartPx =
        !isList && typeof sample.indentStart === 'number'
          ? sample.indentStart
          : !isList && typeof sample.indent === 'number'
            ? sample.indent * offset
            : undefined;
      const indentEnd =
        typeof first.indentEnd === 'number' ? first.indentEnd : undefined;
      const firstLineIndent =
        !isList && typeof sample.firstLineIndent === 'number'
          ? sample.firstLineIndent
          : undefined;
      const at = getColdOpenTargetPath(current);
      const canClear =
        open &&
        !readOnly &&
        current.can((tx) => {
          indentClear(tx, at ? { at } : undefined);
        });

      return { canClear, firstLineIndent, indentEnd, indentStartPx, isList };
    },
    { dependsOn: ['document', 'selection'] }
  );

  if (!indent.installed) return null;

  const isDisabled = Boolean(props.disabled || readOnly);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      ensureSelection(editor);
      focusEditor(editor, { preventScroll: true });
      leftBeforeHangingRef.current = null;
      setDraftLeft(pxToPtDisplay(indentSnapshot.indentStartPx));
      setDraftRight(pxToPtDisplay(indentSnapshot.indentEnd));
      if (
        indentSnapshot.firstLineIndent !== undefined &&
        indentSnapshot.firstLineIndent > 0
      ) {
        setSpecialMode('first-line');
        setDraftSpecial(pxToPtDisplay(indentSnapshot.firstLineIndent));
      } else if (
        indentSnapshot.firstLineIndent !== undefined &&
        indentSnapshot.firstLineIndent < 0
      ) {
        setSpecialMode('hanging');
        setDraftSpecial(pxToPtDisplay(indentSnapshot.firstLineIndent));
      } else {
        setSpecialMode('none');
        setDraftSpecial('');
      }
    }
  };

  const handleApply = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editor.state.readOnly) return;

    const startPx = parseNonNegativePtToPx(draftLeft);
    const endPx = parseNonNegativePtToPx(draftRight);

    if (startPx === undefined || endPx === undefined) return;

    let firstLinePx: number | null = null;

    if (specialMode !== 'none') {
      const magnitude = parseNonNegativePtToPx(draftSpecial);

      if (magnitude === undefined) return;
      if (magnitude && magnitude > 0) {
        firstLinePx = specialMode === 'hanging' ? -magnitude : magnitude;
      }
    }

    indentSetParagraphIndent(editor, {
      ...(indentSnapshot.isList
        ? {}
        : { firstLineIndent: firstLinePx, indentStart: startPx }),
      indentEnd: endPx,
    });
    setOpen(false);
    focusEditor(editor);
  };

  const handleReset = () => {
    if (editor.state.readOnly) return;

    indentClear(editor);
    setDraftLeft('');
    setDraftRight('');
    setSpecialMode('none');
    setDraftSpecial('');
    setOpen(false);
    focusEditor(editor);
  };

  return (
    <ToolbarSplitButton pressed={open}>
      <ToolbarSplitButtonPrimary
        {...props}
        aria-label={props['aria-label'] ?? 'Indent'}
        disabled={isDisabled || !canIncrease}
        title={props.title ?? 'Indent'}
        onClick={() => {
          if (editor.state.readOnly) return;

          ensureSelection(editor);
          indentIncrease(editor);
          focusEditor(editor, { preventScroll: true });
        }}
      >
        <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
        <DropdownMenuTrigger disabled={isDisabled}>
          <ToolbarSplitButtonSecondary
            aria-label="Indentation options"
            disabled={isDisabled}
            title="Indentation options"
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="start"
          alignOffset={-34}
          className="w-64 p-3"
          data-editor-keep-selection-visible=""
          sideOffset={8}
          onFinalFocus={(event) => {
            event.preventDefault();
            focusEditor(editor);
          }}
        >
          <form className="flex flex-col gap-2.5" onSubmit={handleApply}>
            <div className="text-xs font-medium text-muted-foreground">
              Indentation options (pt)
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <label
                  className="text-xs text-muted-foreground"
                  htmlFor={leftInputId}
                >
                  Left
                </label>
                <Input
                  id={leftInputId}
                  className="h-7 px-2 text-xs"
                  disabled={indentSnapshot.isList}
                  min={0}
                  placeholder="0"
                  step="any"
                  type="number"
                  value={draftLeft}
                  onChange={(event) => {
                    leftBeforeHangingRef.current = null;
                    setDraftLeft(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') event.stopPropagation();
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  className="text-xs text-muted-foreground"
                  htmlFor={rightInputId}
                >
                  Right
                </label>
                <Input
                  id={rightInputId}
                  className="h-7 px-2 text-xs"
                  min={0}
                  placeholder="0"
                  step="any"
                  type="number"
                  value={draftRight}
                  onChange={(event) => setDraftRight(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') event.stopPropagation();
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="text-xs text-muted-foreground">Special</div>
              <div
                aria-label="Special indent"
                className="grid grid-cols-3 gap-1"
                role="group"
              >
                {(
                  [
                    ['none', 'None'],
                    ['first-line', 'First line'],
                    ['hanging', 'Hanging'],
                  ] as const
                ).map(([mode, label]) => (
                  <Button
                    key={mode}
                    aria-pressed={specialMode === mode}
                    className="h-7 px-1.5 text-xs"
                    disabled={indentSnapshot.isList}
                    size="xs"
                    type="button"
                    variant={specialMode === mode ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setSpecialMode(mode);
                      if (mode === 'none') {
                        setDraftSpecial('');
                        if (leftBeforeHangingRef.current !== null) {
                          setDraftLeft(leftBeforeHangingRef.current);
                          leftBeforeHangingRef.current = null;
                        }

                        return;
                      }

                      const nextSpecial =
                        draftSpecial || DEFAULT_SPECIAL_INDENT_PT;

                      setDraftSpecial(nextSpecial);
                      if (
                        mode === 'hanging' &&
                        Number(draftLeft) < Number(nextSpecial)
                      ) {
                        if (leftBeforeHangingRef.current === null) {
                          leftBeforeHangingRef.current = draftLeft;
                        }
                        setDraftLeft(nextSpecial);
                      } else if (
                        mode !== 'hanging' &&
                        leftBeforeHangingRef.current !== null
                      ) {
                        setDraftLeft(leftBeforeHangingRef.current);
                        leftBeforeHangingRef.current = null;
                      }
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {specialMode !== 'none' && (
                <div className="flex items-center gap-2 pt-0.5">
                  <label
                    className="text-xs text-muted-foreground"
                    htmlFor={specialInputId}
                  >
                    By (pt)
                  </label>
                  <Input
                    id={specialInputId}
                    className="h-7 flex-1 px-2 text-xs"
                    disabled={indentSnapshot.isList}
                    min={0}
                    placeholder={DEFAULT_SPECIAL_INDENT_PT}
                    step="any"
                    type="number"
                    value={draftSpecial}
                    onChange={(event) => setDraftSpecial(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') event.stopPropagation();
                    }}
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <Button
                className="h-7 px-2.5 text-xs"
                disabled={!indentSnapshot.canClear}
                size="xs"
                type="button"
                variant="ghost"
                onClick={handleReset}
              >
                Reset
              </Button>
              <Button
                className="h-7 px-2.5 text-xs"
                size="xs"
                type="submit"
                variant="default"
              >
                Apply
              </Button>
            </div>
          </form>
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function OutdentToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);
  const canDecrease = useCanShiftIndent('decrease');

  if (!indent.installed) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly || !canDecrease}
      tooltip="Outdent"
      onClick={() => {
        if (editor.state.readOnly) return;

        ensureSelection(editor);
        indentDecrease(editor);
        focusEditor(editor, { preventScroll: true });
      }}
    >
      <OutdentIcon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}
