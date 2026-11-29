'use client';

import { AIPlugin } from 'platejs/ai/react';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function AIToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const { api } = useEditor().plugin(AIPlugin);

  return (
    <ToolbarButton
      {...props}
      onClick={() => {
        api.show();
      }}
    />
  );
}
