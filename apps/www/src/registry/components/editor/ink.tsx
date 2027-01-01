'use client';

import { provide, slotFacet } from 'platejs';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import { type SlotProps, slotView, useViewStore } from 'platejs/react';
import type * as React from 'react';

import { InkDock } from '@/registry/components/editor/ink-dock';

function InkLayerContent(props: SlotProps) {
  const tool = useViewStore(InkPlugin, (state) => state.tool);

  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
      style={
        tool && tool.type !== 'lasso'
          ? ({ '--ink-cursor': 'none' } as React.CSSProperties)
          : undefined
      }
    >
      {props.children}
    </InkContent>
  );
}

export const InkKit = [
  InkPlugin,
  slotView('afterEditable', InkDock),
  provide(slotFacet, InkLayerContent, { precedence: 'lowest' }),
];
