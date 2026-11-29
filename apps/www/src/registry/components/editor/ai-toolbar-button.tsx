'use client';

import { AIPlugin } from 'platejs/ai/react';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function AIToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const { api, shortcuts } = useEditor().plugin(AIPlugin);
  const shortcutProps = useShortcutProps(props, shortcuts.show?.keys);

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      onClick={() => {
        api.show();
      }}
    />
  );
}
