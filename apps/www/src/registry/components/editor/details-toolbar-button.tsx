'use client';

import { ListCollapseIcon } from 'lucide-react';
import { ElementApi } from 'platejs';
import { BaseDetailsPlugin } from 'platejs/details';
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
      const details = innerEditor.plugin(BaseDetailsPlugin);

      if (!details.installed) {
        return { disabled: true, pressed: false };
      }

      const selectedNodes = innerEditor.read.selection.nodes();
      const targetBlocks =
        selectedNodes.length > 0
          ? selectedNodes.filter(
              ([node]) =>
                ElementApi.isElement(node) &&
                innerEditor.read.schema.isBlock(node)
            )
          : innerEditor.read.nodes.blocks();
      const detailsType = details.schema.type;
      const isActive =
        targetBlocks.length > 0 &&
        targetBlocks.every(
          ([node]) =>
            node.type === detailsType ||
            !!innerEditor.read.nodes.above({
              at: innerEditor.key(node),
              type: BaseDetailsPlugin,
            })
        );

      const hasInvalidNodeSelection =
        selectedNodes.length > 0 &&
        !isActive &&
        (selectedNodes.some(
          ([node]) => !innerEditor.read.schema.isBlockContent(node)
        ) ||
          !innerEditor.can((tx) => tx.plugin(BaseDetailsPlugin).toggle()));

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
        if (editor.read.view.isReadOnly()) return;

        editor.plugin(BaseDetailsPlugin).update.toggle();
        editor.api.dom.focus();
      }}
    >
      <ListCollapseIcon data-icon />
    </ToolbarButton>
  );
}
