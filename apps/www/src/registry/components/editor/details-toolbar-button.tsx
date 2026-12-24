'use client';

import { ListCollapseIcon } from 'lucide-react';
import {
  isElementNode,
  focusEditor,
  nodesAbove,
  nodesBlocks,
  selectionNodeEntries,
  hasPlugin,
  pluginElementType,
} from 'platejs';
import { BaseDetailsPlugin, detailsToggle } from 'platejs/details';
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
      if (!hasPlugin(innerEditor, BaseDetailsPlugin)) {
        return { disabled: true, pressed: false };
      }

      const selectedNodes = selectionNodeEntries(innerEditor);
      const targetBlocks =
        selectedNodes.length > 0
          ? selectedNodes.filter(
              ([node]) =>
                isElementNode(node) && innerEditor.state.schema.isBlock(node)
            )
          : nodesBlocks(innerEditor);
      const detailsType = pluginElementType(innerEditor, BaseDetailsPlugin);
      const isActive =
        targetBlocks.length > 0 &&
        targetBlocks.every(
          ([node]) =>
            node.type === detailsType ||
            !!nodesAbove(innerEditor, {
              at: innerEditor.key(node),
              type: BaseDetailsPlugin,
            })
        );

      const hasInvalidNodeSelection =
        selectedNodes.length > 0 &&
        !isActive &&
        (selectedNodes.some(
          ([node]) => !innerEditor.state.schema.isBlockContent(node)
        ) ||
          !innerEditor.can((tx) => detailsToggle(tx)));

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
        if (editor.state.readOnly) return;

        detailsToggle(editor);
        focusEditor(editor);
      }}
    >
      <ListCollapseIcon className="[&:dir(rtl)]:-scale-x-100" data-icon />
    </ToolbarButton>
  );
}
