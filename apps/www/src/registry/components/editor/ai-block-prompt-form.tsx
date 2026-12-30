'use client';

import { cn } from 'cn';
import { ChevronDownIcon } from 'lucide-react';
import { chainAt, isElementNode, rangeOf, selectionOf, span } from 'platejs';
import { listAiBlockHeadingSections } from 'platejs/ai';
import {
  AI_BLOCK_MAX_PROMPT_CHARS,
  type AiBlockContextScope,
  INLINE_TAB_ITEM_TYPE,
} from 'platejs/ai/blocks';
import { isComposingKeyEvent } from 'platejs/dom';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { AI_BLOCK_TYPE } from './ai-block-plugin';

export const AI_BLOCK_SCOPE_LABELS: Record<AiBlockContextScope, string> = {
  page: 'Whole page',
  section: 'This section',
  tab: 'This tab',
};

const HEADING_VALUE_PREFIX = 'heading:';

const PROMPT_STARTERS = [
  {
    label: 'Summarize',
    prompt: 'Summarize the key points in concise bullets.',
  },
  {
    label: 'Action items',
    prompt: 'Extract action items with owners and dates.',
  },
  { label: 'Key risks', prompt: 'List the main risks and open questions.' },
];

export type AiBlockPromptConfig = {
  contextScope: AiBlockContextScope;
  contextTargetId: string | undefined;
  prompt: string;
};

export function AiBlockPromptForm({
  blockId,
  editing,
  hasBody = true,
  onCancel,
  onExitSurface,
  onSubmit,
  prompt,
  scope,
  targetId,
}: {
  blockId: string;
  /** The user opened the form, as opposed to a block that has no prompt yet. */
  editing: boolean;
  hasBody?: boolean;
  prompt: string;
  scope: AiBlockContextScope;
  targetId: string | undefined;
  onExitSurface?: () => boolean;
  onSubmit: (next: AiBlockPromptConfig) => void;
  onCancel?: () => void;
}) {
  const editor = useEditor();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = React.useState(prompt);
  const [context, setContext] = React.useState<string>(
    targetId ? `${HEADING_VALUE_PREFIX}${targetId}` : scope
  );
  // The form mounts when it opens, so the page is read once per open.
  const [page] = React.useState(() => {
    const selRange = rangeOf(selectionOf(editor));
    const selected = selRange
      ? [...chainAt(editor, selRange.focus)]
          .reverse()
          .find((blk) => blk.node.type === AI_BLOCK_TYPE)?.node
      : undefined;
    let blockAt: ReturnType<typeof rangeOf> extends infer _
      ? Parameters<typeof chainAt>[1] | null
      : never = null;
    const size = editor.state.doc.size();
    if (size > 0) {
      for (const [, at, node] of editor.state.doc.nodes(span(0, size))) {
        if (
          isElementNode(node) &&
          node.type === AI_BLOCK_TYPE &&
          node.blockId === blockId
        ) {
          blockAt = at;
          break;
        }
      }
    }

    return {
      headings: listAiBlockHeadingSections(editor, blockId),
      insideTab:
        blockAt !== null &&
        chainAt(editor, blockAt).some(
          (blk) => blk.node.type === INLINE_TAB_ITEM_TYPE
        ),
      // A block the slash menu just inserted holds the selection.
      takesFocus:
        editing || (selected !== undefined && selected.blockId === blockId),
    };
  });

  React.useEffect(() => {
    const textarea = textareaRef.current;

    if (!page.takesFocus || !textarea) return;

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [page.takesFocus]);

  const contextHeading = context.startsWith(HEADING_VALUE_PREFIX)
    ? context.slice(HEADING_VALUE_PREFIX.length)
    : undefined;
  const contextTitle = page.headings.find(
    (section) => section.sectionId === contextHeading
  )?.title;

  return (
    <form
      className={cn(
        'flex flex-col gap-2 bg-muted/30 p-3',
        hasBody && 'border-b border-border/80'
      )}
      data-slot="ai-block-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          contextScope: contextHeading
            ? 'section'
            : (context as AiBlockContextScope),
          contextTargetId: contextHeading,
          prompt: draft.trim(),
        });
      }}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <PlateAiIcon className="size-3.5" />
        AI block
      </div>
      <Textarea
        ref={textareaRef}
        aria-label="Prompt"
        className="min-h-20 resize-none bg-background text-sm [@media(pointer:coarse)]:text-base"
        maxLength={AI_BLOCK_MAX_PROMPT_CHARS}
        placeholder="Describe what this AI block should write or keep updated…"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event)) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          } else if (event.key === 'Escape') {
            if (onCancel) {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
              onExitSurface?.();
            } else if (onExitSurface?.()) {
              event.preventDefault();
              event.stopPropagation();
            }
          }
        }}
      />
      {draft.trim() ? null : (
        <div className="flex flex-wrap gap-1.5" data-slot="ai-block-starters">
          {PROMPT_STARTERS.map((starter) => (
            <Button
              key={starter.label}
              className="extend-touch-target h-10 min-h-10 rounded-full px-3 text-xs font-normal text-muted-foreground md:h-7 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                setDraft(starter.prompt);
                textareaRef.current?.focus();
              }}
            >
              {starter.label}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              aria-label="Context"
              className="flex h-10 min-h-10 max-w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 md:h-8 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
              data-value={context}
              type="button"
            >
              <span className="truncate">
                {contextHeading
                  ? `Section · ${contextTitle ?? 'not found'}`
                  : AI_BLOCK_SCOPE_LABELS[context as AiBlockContextScope]}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-w-72 min-w-44 animate-none!"
          >
            <DropdownMenuRadioGroup value={context} onValueChange={setContext}>
              <DropdownMenuRadioItem value="page">
                {AI_BLOCK_SCOPE_LABELS.page}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="section">
                {AI_BLOCK_SCOPE_LABELS.section}
              </DropdownMenuRadioItem>
              {page.insideTab || scope === 'tab' ? (
                <DropdownMenuRadioItem value="tab">
                  {AI_BLOCK_SCOPE_LABELS.tab}
                </DropdownMenuRadioItem>
              ) : null}
              {page.headings.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Heading sections</DropdownMenuLabel>
                  {page.headings.map((section) => (
                    <DropdownMenuRadioItem
                      key={section.sectionId}
                      value={`${HEADING_VALUE_PREFIX}${section.sectionId}`}
                    >
                      <span className="truncate">{section.title}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </>
              ) : null}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ms-auto flex items-center gap-1.5">
          {onCancel ? (
            <Button
              className="h-10 min-h-10 px-3 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10"
              size="sm"
              type="button"
              variant="ghost"
              onClick={onCancel}
            >
              Cancel
            </Button>
          ) : null}
          <Button
            className="h-10 min-h-10 px-3 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10"
            disabled={!draft.trim()}
            size="sm"
            type="submit"
          >
            {prompt.trim() ? 'Update' : 'Generate'}
          </Button>
        </div>
      </div>
    </form>
  );
}
