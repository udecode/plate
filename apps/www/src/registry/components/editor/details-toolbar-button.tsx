'use client';

import { ListCollapseIcon } from 'lucide-react';
import { PathApi } from 'platejs';
import { BaseDetailsPlugin } from 'platejs/details';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function DetailsToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { disabled, pressed } = useEditorSelector((innerEditor) => {
    const selectedNodes = innerEditor.read.selection.nodes();
    const targetBlocks =
      selectedNodes.length > 0
        ? innerEditor.read.nodes.blocks({ mode: 'highest' })
        : innerEditor.read.nodes.blocks();
    const detailsType = innerEditor.plugin(BaseDetailsPlugin).schema.type;
    const isActive =
      targetBlocks.length > 0 &&
      targetBlocks.every(
        ([node, path]) =>
          node.type === detailsType ||
          !!innerEditor.read.nodes.above({
            at: path,
            type: BaseDetailsPlugin,
          })
      );
    const leafEntries = innerEditor.read.nodes.blocks({ mode: 'lowest' });
    const hasContainerNodeSelection = selectedNodes.some(([, selectedPath]) =>
      leafEntries.some(([, path]) => PathApi.isAncestor(selectedPath, path))
    );
    return {
      disabled: hasContainerNodeSelection && !isActive,
      pressed: isActive,
    };
  });

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly || disabled}
      pressed={pressed}
      tooltip="Details"
      onClick={() => {
        editor.plugin(BaseDetailsPlugin).update.toggle();
        editor.api.dom.focus();
      }}
    >
      <ListCollapseIcon data-icon />
    </ToolbarButton>
  );
}
