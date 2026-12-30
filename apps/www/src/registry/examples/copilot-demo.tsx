'use client';

import { cn } from 'cn';
import { Loader2Icon } from 'lucide-react';
import {
  allBlocks,
  blockOf,
  elementOf,
  getPluginStore,
  isCollapsed,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
} from 'platejs';
import {
  copilotAccept,
  copilotAcceptNextWord,
  CopilotPlugin,
  copilotReject,
  copilotSetBlockSuggestion,
  copilotTriggerSuggestion,
} from 'platejs/ai/react';
import { focusEditor } from 'platejs/dom';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { CopilotKit } from '@/registry/components/editor/copilot';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { EditorKit } from '@/registry/components/editor/plugins';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { copilotInitialSuggestion, copilotValue } from './values/copilot-value';

function CopilotButton({
  children,
  className,
  keys,
  ...props
}: React.ComponentProps<typeof Button> & { keys?: string }) {
  const shortcut = useFormatShortcut()(keys);

  return (
    <Button
      aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
      className={cn('h-11 sm:h-8', className)}
      size="sm"
      // Blurring the editor rejects the suggestion before the click lands.
      onMouseDown={(event) => event.preventDefault()}
      {...props}
    >
      {children}
      {shortcut && (
        <kbd
          aria-hidden
          className="hidden font-sans text-xs opacity-70 sm:inline-flex"
        >
          {shortcut.label.replace('ArrowRight', '→').replace('Escape', 'Esc')}
        </kbd>
      )}
    </Button>
  );
}

const TypedCopilotPlugin = CopilotPlugin as typeof CopilotPlugin & {
  readonly __store?: {
    completion: string;
    debounceDelay: number;
    error: string | null;
    isLoading: boolean;
    suggestionNodeKey: NodeKey | null;
    suggestionNodes: readonly unknown[];
  };
};

function CopilotBar() {
  const editor = useEditor();
  const completion = usePluginStore(TypedCopilotPlugin, 'completion');
  const error = usePluginStore(TypedCopilotPlugin, 'error');
  const isLoading = usePluginStore(TypedCopilotPlugin, 'isLoading');
  const suggestionNodes = usePluginStore(TypedCopilotPlugin, 'suggestionNodes');
  const [request, setRequest] = React.useState<'pending' | 'sent' | null>(null);
  const hasSuggestion = suggestionNodes.length > 0;
  const isSuggesting = isLoading || request === 'pending';
  const failed =
    !isSuggesting &&
    (error !== null || (request === 'sent' && completion === ''));

  React.useEffect(() => {
    if (request !== 'pending') return undefined;

    const store = getPluginStore(editor, TypedCopilotPlugin);
    const unsubscribe = store.subscribe(() => {
      if (store.get('isLoading')) setRequest('sent');
    });
    // Typing or moving the caret during the debounce cancels the request.
    const timer = setTimeout(
      () => setRequest(null),
      store.get('debounceDelay') + 500
    );

    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [editor, request]);

  const accept = (action: 'accept' | 'acceptNextWord') => {
    const key = getPluginStore(editor, TypedCopilotPlugin).get(
      'suggestionNodeKey'
    );

    // One transaction: a separate selection change would reject the suggestion.
    editor.update((tx) => {
      const block = key ? elementOf(tx, key) : null;

      if (block) select(tx, point(block.end, block.root, -1));
      if (action === 'accept') copilotAccept(tx);
      else copilotAcceptNextWord(tx);
    });
  };

  const suggest = () => {
    const range = rangeOf(selectionOf(editor));
    const currentBlock = blockOf(editor);
    const atBlockEnd = Boolean(
      range &&
      isCollapsed(range) &&
      currentBlock &&
      range.focus.pos === currentBlock.end
    );
    if (!atBlockEnd) {
      editor.update((tx) => {
        const block = blockOf(tx) ?? allBlocks(tx).at(-1);
        if (block) select(tx, point(block.end, block.root, -1));
      });
    }
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(pointer: fine)').matches
    ) {
      focusEditor(editor);
    }
    getPluginStore(editor, CopilotPlugin).set({ error: null });
    setRequest('pending');
    void copilotTriggerSuggestion(editor);
  };

  const [status, dot] =
    isSuggesting && hasSuggestion
      ? ['Streaming…', 'border-muted-foreground']
      : hasSuggestion
        ? ['Suggestion ready', 'border-primary bg-primary']
        : failed
          ? ["Couldn't suggest", 'border-destructive bg-destructive']
          : ['Copilot', 'border-muted-foreground'];

  return (
    <div
      className="@container shrink-0 border-b bg-muted/30"
      data-slot="copilot-demo-bar"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] @max-md:flex-col @max-md:items-stretch max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {isSuggesting && hasSuggestion ? (
            <Loader2Icon className="-mx-0.5 size-3 shrink-0 animate-spin" />
          ) : (
            <span
              aria-hidden
              className={cn('size-2 shrink-0 rounded-full border', dot)}
            />
          )}
          <span className="truncate font-medium" role="status">
            {status}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 @max-md:grid @max-md:grid-cols-3">
          {hasSuggestion && (
            <>
              <CopilotButton
                keys="escape"
                variant="ghost"
                onClick={() => copilotReject(editor)}
              >
                Dismiss
              </CopilotButton>
              <CopilotButton
                keys="mod+right"
                variant="secondary"
                onClick={() => accept('acceptNextWord')}
              >
                Next word
              </CopilotButton>
            </>
          )}
          {hasSuggestion ? (
            <CopilotButton
              className="sm:w-36 @max-md:col-start-3"
              keys="tab"
              onClick={() => accept('accept')}
            >
              Accept
            </CopilotButton>
          ) : (
            <CopilotButton
              aria-busy={isSuggesting}
              className="sm:w-36 @max-md:col-start-3"
              disabled={isSuggesting}
              keys={isSuggesting ? undefined : 'ctrl+space'}
              onClick={suggest}
            >
              {isSuggesting ? (
                <>
                  <Loader2Icon className="animate-spin" />
                  Suggesting…
                </>
              ) : (
                'Suggest'
              )}
            </CopilotButton>
          )}
        </div>
      </div>
    </div>
  );
}

export default function CopilotDemo() {
  const editor = useCreateEditor({
    initialValue: copilotValue,
    plugins: [
      ...EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin),
      ...CopilotKit,
    ],
    userId: 'alice',
  });

  React.useEffect(() => {
    editor.update((tx) => {
      const last = allBlocks(tx).at(-1);

      if (last) select(tx, point(last.end, last.root, -1));
      copilotSetBlockSuggestion(tx, {
        text: copilotInitialSuggestion,
      });
    });
  }, [editor]);

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[560px]">
        <CopilotBar />
        <EditorContainer>
          <Editor
            aria-label="Launch brief"
            className="[&_h1]:mt-3 sm:[&_h1]:mt-6"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
