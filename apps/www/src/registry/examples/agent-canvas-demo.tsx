'use client';

import * as React from 'react';

import { AgentCanvasWorkspace } from '@/registry/components/editor/agent-canvas';
import { AGENT_CANVAS_THREAD } from '@/registry/examples/values/agent-canvas-presets';

export default function AgentCanvasDemo() {
  return (
    <div className="w-full" data-slot="agent-canvas-demo">
      <div className="mx-auto w-full max-w-7xl p-2 sm:p-4">
        <AgentCanvasWorkspace thread={AGENT_CANVAS_THREAD} />
      </div>
    </div>
  );
}
