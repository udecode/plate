'use no memo';

import { type EditorElementProps, EditorElement } from 'platejs/static';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { BaseAiBlockPlugin } from './ai-block-plugin';

const SCOPE_LABELS: Record<string, string> = {
  page: 'Whole page',
  section: 'This section',
  tab: 'This tab',
};

export function AiBlockElementStatic(props: EditorElementProps) {
  const { element } = props;
  const prompt = typeof element.prompt === 'string' ? element.prompt : '';

  return (
    <EditorElement
      {...props}
      className="my-2 overflow-hidden rounded-lg border border-border bg-card"
      data-slot="ai-block"
    >
      <div
        className="flex items-center gap-2 border-b border-border/80 bg-muted/30 px-3 py-1.5 text-sm"
        contentEditable={false}
      >
        <PlateAiIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-foreground/90">
          {prompt || 'AI block'}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {SCOPE_LABELS[
            typeof element.contextScope === 'string'
              ? element.contextScope
              : 'page'
          ] ?? 'Whole page'}
        </span>
      </div>
      <div className="px-3 py-1.5">{props.children}</div>
    </EditorElement>
  );
}

export const AiBlockStaticKit = [
  BaseAiBlockPlugin.configure({ component: AiBlockElementStatic }),
] as const;
