import { SparklesIcon } from 'lucide-react';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { BaseAiBlockPlugin } from './ai-block-plugin';

const SCOPE_LABELS: Record<string, string> = {
  page: 'Whole page',
  section: 'This section',
  tab: 'This tab',
};

export function AiBlockElementStatic(
  props: EditorElementProps<typeof BaseAiBlockPlugin>
) {
  const { element } = props;
  const prompt = typeof element.prompt === 'string' ? element.prompt : '';

  return (
    <EditorElement
      {...props}
      className="my-2 rounded-lg border border-violet-500/20 bg-violet-500/[0.03]"
      data-slot="ai-block"
    >
      <div
        className="flex items-center gap-2 border-b border-violet-500/15 px-3 py-1.5 text-sm"
        contentEditable={false}
      >
        <SparklesIcon className="size-4 shrink-0 text-violet-600" />
        <span className="min-w-0 flex-1 truncate text-foreground/90">
          {prompt || 'AI block'}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {SCOPE_LABELS[element.contextScope ?? 'page'] ?? 'Whole page'}
        </span>
      </div>
      <div className="px-3 py-1.5">{props.children}</div>
    </EditorElement>
  );
}

export const AiBlockStaticKit = [
  BaseAiBlockPlugin.configure({ component: AiBlockElementStatic }),
] as const;
