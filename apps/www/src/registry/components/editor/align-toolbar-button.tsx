'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
} from 'lucide-react';
import {
  isElementNode,
  focusEditor,
  nodesBlocks,
  pointsEnd,
  resolveDOMNode,
  selectionGet,
  selectionSet,
  hasPlugin,
} from 'platejs';
import {
  TextAlignPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useSelectionFragmentProp,
  textAlignClear,
  textAlignSet,
} from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { getOwnerWindow } from '@/registry/components/editor/toolbar-overlay';

const items = [
  { icon: <AlignLeftIcon />, label: 'Left', value: 'left' },
  { icon: <AlignCenterIcon />, label: 'Center', value: 'center' },
  { icon: <AlignRightIcon />, label: 'Right', value: 'right' },
  { icon: <AlignJustifyIcon />, label: 'Justify', value: 'justify' },
] as const;

export function AlignToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const installed = hasPlugin(editor, TextAlignPlugin);
  const hasSelection = useEditorSelector(
    (current) => selectionGet(current) !== null,
    { dependsOn: ['selection'] }
  );
  const selectedValue = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const block = useEditorSelector(
    (current) => {
      const blocks = nodesBlocks(
        current,
        selectionGet(current) ? { mode: 'lowest' } : { at: [0], mode: 'lowest' }
      );

      return blocks[0]?.[0] ?? null;
    },
    { dependsOn: ['document', 'selection'] }
  );
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [rtl, setRtl] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  // Unset, `start` and `end` alignment follow the block's drawn direction,
  // which Plite writes as `dir` on commit, so it is read after the DOM settles.
  useIsomorphicLayoutEffect(() => {
    const dom = (block && resolveDOMNode(editor, block)) ?? triggerRef.current;

    setRtl(
      !!dom && getOwnerWindow(dom)?.getComputedStyle(dom).direction === 'rtl'
    );
  }, [block, editor]);

  if (!installed) return null;

  const value = hasSelection
    ? selectedValue
    : block && isElementNode(block)
      ? (block.textAlign ?? 'default')
      : undefined;
  const explicit = items.find((item) => item.value === value)?.value;
  const physical =
    explicit ??
    (value === 'end' ? (rtl ? 'left' : 'right') : rtl ? 'right' : 'left');
  const icon = items.find((item) => item.value === physical)?.icon;

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !selectionGet(editor)) {
      const firstBlock = nodesBlocks(editor, {
        at: [0],
        mode: 'lowest',
      })[0];
      const point = firstBlock && pointsEnd(editor, firstBlock[1]);

      if (point && !editor.state.readOnly) {
        editor.update((tx) => {
          selectionSet(tx, point);
        });
        focusEditor(editor, { preventScroll: true });
      }
    }

    setOpen(nextOpen);
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger ref={triggerRef} disabled={readOnly}>
        <ToolbarButton
          data-align={physical}
          disabled={readOnly}
          pressed={open}
          tooltip="Align"
          isDropdown
        >
          {icon}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="min-w-0"
        align="start"
        data-editor-keep-selection-visible=""
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <DropdownMenuRadioGroup
          value={value === 'default' ? value : (explicit ?? '')}
          onValueChange={(newValue) => {
            if (editor.state.readOnly) return;
            if (newValue === 'default') {
              textAlignClear(editor);

              return;
            }

            const alignment = items.find(
              (item) => item.value === newValue
            )?.value;

            if (alignment) textAlignSet(editor, alignment);
          }}
        >
          <DropdownMenuRadioItem className="min-w-[160px]" value="default">
            <span aria-hidden="true" className="size-4 shrink-0" />
            Default
          </DropdownMenuRadioItem>
          {items.map((item) => (
            <DropdownMenuRadioItem
              key={item.value}
              className="min-w-[160px]"
              value={item.value}
            >
              {item.icon}
              {item.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
