'use client';

import { cn } from 'cn';
import { SparklesIcon } from 'lucide-react';
import { AIPlugin } from 'platejs/ai/react';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

/** Opens inline Ask AI; renders a sparkle and "Ask AI" when given no children. */
export function AIToolbarButton({
  children,
  className,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const ai = editor.plugin(AIPlugin);
  const guard = useEditorActionGuard();
  const shortcutProps = useShortcutProps(
    props,
    ai.installed ? ai.shortcuts.show?.keys : undefined
  );

  if (!ai.installed) return null;

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      className={cn(
        '[&_svg]:text-purple-600 dark:[&_svg]:text-purple-400',
        children === undefined && 'gap-1.5 px-2',
        className
      )}
      data-slot="ai-toolbar-button"
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly || (guard && !guard('ai'))) return;

        ai.api.show();
      }}
    >
      {children ?? (
        <>
          <SparklesIcon />
          Ask AI
        </>
      )}
    </ToolbarButton>
  );
}
