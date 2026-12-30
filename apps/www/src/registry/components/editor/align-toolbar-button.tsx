'use client';

import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
} from 'lucide-react';
import {
  allBlocks,
  blocksIn,
  caretInto,
  hasPlugin,
  isElementNode,
  selectionOf,
  textAlignClear,
  TextAlignPlugin,
  textAlignSet,
  widthOf,
} from 'platejs';
import { focusEditor, resolveDOMNode } from 'platejs/dom';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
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

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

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
    (current) => selectionOf(current) !== null,
    { dependsOn: ['selection'] }
  );
  const selectedValue = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const blockKey = useEditorSelector(
    (current) => {
      const blocks = selectionOf(current)
        ? blocksIn(current)
        : allBlocks(current);

      return blocks[0]?.key ?? null;
    },
    { dependsOn: ['document', 'selection'] }
  );
  const blockAlign = useEditorSelector(
    (current) => {
      const blocks = selectionOf(current)
        ? blocksIn(current)
        : allBlocks(current);

      return blocks[0] ? (blocks[0].node.textAlign ?? 'default') : undefined;
    },
    { dependsOn: ['document', 'selection'] }
  );
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [rtl, setRtl] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  // Unset, `start` and `end` alignment follow the block's drawn direction,
  // which Plate writes as `dir` on commit, so it is read after the DOM settles.
  useIsomorphicLayoutEffect(() => {
    const dom =
      (blockKey && resolveDOMNode(editor, blockKey)) ?? triggerRef.current;
    const nextRtl =
      !!dom && getOwnerWindow(dom)?.getComputedStyle(dom).direction === 'rtl';

    setRtl((prev) => (prev === nextRtl ? prev : nextRtl));
  }, [blockKey, editor]);

  if (!installed) return null;

  const value = hasSelection ? selectedValue : blockAlign;
  const explicit = items.find((item) => item.value === value)?.value;
  const physical =
    explicit ??
    (value === 'end' ? (rtl ? 'left' : 'right') : rtl ? 'right' : 'left');
  const icon = items.find((item) => item.value === physical)?.icon;

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !selectionOf(editor)) {
      const firstBlock = allBlocks(editor)[0];

      if (firstBlock && !editor.readOnly) {
        editor.update((tx) => {
          caretInto(
            tx,
            firstBlock.at + widthOf(tx.state, firstBlock.node),
            firstBlock.root,
            -1
          );
        });
        focusEditor(editor);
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
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <DropdownMenuRadioGroup
          value={value === 'default' ? value : (explicit ?? '')}
          onValueChange={(newValue) => {
            if (editor.readOnly) return;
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
