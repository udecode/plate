'use client';

import { ListCollapseIcon } from 'lucide-react';
import {
  type Block,
  blocksIn,
  DetailsPlugin,
  detailsToggle,
  elementOf,
  findAbove,
  hasPlugin,
  pluginElementType,
  point,
  selectionOf,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function DetailsToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { disabled, pressed } = useEditorSelector(
    (innerEditor) => {
      if (!hasPlugin(innerEditor, DetailsPlugin)) {
        return { disabled: true, pressed: false };
      }

      const selection = selectionOf(innerEditor);
      const selectedNodes =
        selection?.kind === 'node'
          ? selection.keys
              .map((key) => elementOf(innerEditor, key))
              .filter((entry): entry is Block => entry !== null)
          : [];
      const targetBlocks =
        selectedNodes.length > 0
          ? selectedNodes.filter(
              (block) =>
                innerEditor.state.schema.nodes[block.node.type]?.inline !== true
            )
          : blocksIn(innerEditor);
      const detailsType = pluginElementType(innerEditor, DetailsPlugin);
      const isActive =
        targetBlocks.length > 0 &&
        targetBlocks.every(
          (block) =>
            block.node.type === detailsType ||
            !!findAbove(
              innerEditor,
              (n) => n.type === detailsType,
              point(block.start, block.root)
            )
        );

      const hasInvalidNodeSelection =
        selectedNodes.length > 0 &&
        !isActive &&
        (selectedNodes.some(
          (block) =>
            innerEditor.state.schema.nodes[block.node.type]?.inline === true
        ) ||
          !innerEditor.can((tx) => {
            if (!detailsToggle(tx)) tx.refuse('details-toggle');
          }));

      return {
        disabled: hasInvalidNodeSelection,
        pressed: isActive,
      };
    },
    {
      dependsOn: ['document', 'selection'],
      equalityFn: (a, b) =>
        a.disabled === b.disabled && a.pressed === b.pressed,
    }
  );

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly || disabled}
      pressed={pressed}
      tooltip="Details"
      onClick={() => {
        if (editor.readOnly) return;

        detailsToggle(editor);
        focusEditor(editor);
      }}
    >
      <ListCollapseIcon className="[&:dir(rtl)]:-scale-x-100" data-icon />
    </ToolbarButton>
  );
}
