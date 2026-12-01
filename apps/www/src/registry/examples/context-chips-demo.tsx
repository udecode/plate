'use client';

import {
  ArrowUpIcon,
  BookOpenCheck,
  Check,
  Code2,
  FileCodeIcon,
  FileTextIcon,
  Search,
  SparklesIcon,
  Users,
} from 'lucide-react';
import { MentionPlugin } from 'platejs/mention/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  CommandBar,
  type CommandBarAction,
  CommandBarPlugin,
} from '@/registry/components/editor/command-bar';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  type MentionContextSource,
  MentionCombobox,
  MentionElement,
} from '@/registry/components/editor/mention';
import {
  type PromptCommand,
  type PromptContextSource,
  PromptEditor,
} from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';
import {
  SlashPlugin,
  type SlashItem,
} from '@/registry/components/editor/slash';

const CONTEXT_SOURCES: readonly PromptContextSource[] = [
  {
    icon: <FileCodeIcon className="size-3.5" />,
    id: 'files',
    items: [
      {
        description:
          'packages/platejs/src/features/mention/lib/BaseMentionPlugin.ts',
        group: 'Files',
        label: 'BaseMentionPlugin.ts',
        preview:
          'export const BaseMentionPlugin = definePlugin(PLUGINS.mention, { /* ref + label */ });',
        ref: 'file:packages/platejs/src/features/mention/lib/BaseMentionPlugin.ts',
      },
      {
        description:
          'apps/www/src/registry/components/editor/prompt-editor.tsx',
        group: 'Files',
        label: 'prompt-editor.tsx',
        preview: 'Multi-source @ context chips and parameterized / commands.',
        ref: 'file:apps/www/src/registry/components/editor/prompt-editor.tsx',
      },
    ],
    label: 'Files',
  },
  {
    icon: <Code2 className="size-3.5" />,
    id: 'diffs',
    items: [
      {
        description: 'feat/context-chips · +142 -18',
        group: 'Diffs',
        label: 'HEAD~1..HEAD',
        preview:
          '+ CommandArgumentPopover (single-step undo)\n+ CommandBar (Cmd+K / Cmd+Shift+K)',
        ref: 'diff:HEAD~1..HEAD',
      },
    ],
    label: 'Diffs',
  },
  {
    icon: <FileTextIcon className="size-3.5" />,
    id: 'docs',
    items: [
      {
        description: 'Architecture specification · v2 beta',
        group: 'Docs',
        label: 'Context Chips Spec',
        preview:
          'Chips store { ref, label } only; servers re-resolve refs through ACLs before LLM handoff.',
        ref: 'doc:context-chips-spec',
      },
    ],
    label: 'Docs',
  },
  {
    icon: <Users className="size-3.5" />,
    id: 'people',
    items: [
      {
        description: 'Editor Architecture',
        group: 'People',
        label: 'Ada Lovelace',
        preview: 'Maintainer · Plate v2 runtime & combobox owner.',
        ref: 'person:ada',
      },
      {
        description: 'Security & CI',
        group: 'People',
        label: 'Lin Chen',
        preview: 'Maintainer · Business security kernel & plate verify CI.',
        ref: 'person:lin',
      },
    ],
    label: 'People',
  },
];

const ALL_CONTEXT_ITEMS = CONTEXT_SOURCES.flatMap(
  (source) => source.items ?? []
);

const DOC_SOURCES: readonly MentionContextSource[] = CONTEXT_SOURCES.map(
  (source) => ({
    icon: source.icon,
    id: source.id,
    items: source.items ?? [],
    label: source.label,
  })
);

function DocMentionCombobox(
  props: React.ComponentProps<typeof MentionCombobox>
) {
  return <MentionCombobox {...props} sources={DOC_SOURCES} />;
}

function DocCommandBarButton() {
  const editor = useEditor();

  return (
    <Button
      size="sm"
      type="button"
      variant="outline"
      onClick={() => editor.plugin(CommandBarPlugin).api.open()}
    >
      <Search className="me-1.5 size-3.5" />
      Cmd+Shift+K
    </Button>
  );
}

const DOC_SLASH_ITEMS: readonly SlashItem[] = [
  {
    arguments: [
      {
        defaultValue: 'fr',
        label: 'Language',
        name: 'language',
        options: [
          { label: 'French', value: 'fr' },
          { label: 'Spanish', value: 'es' },
          { label: 'Japanese', value: 'ja' },
        ],
        required: true,
        type: 'select',
      },
      {
        defaultValue: 'concise',
        label: 'Tone',
        name: 'tone',
        options: [
          { label: 'Concise', value: 'concise' },
          { label: 'Formal', value: 'formal' },
        ],
        type: 'select',
      },
    ],
    description: 'Insert a parameterized translation directive',
    group: 'Commands',
    icon: () => <BookOpenCheck className="size-4" />,
    keywords: ['tr', 'i18n'],
    label: 'Translate',
    onRun: (_editor, tx, args) => {
      tx.text.insert(
        `[Translate -> ${args.language.toUpperCase()} (${args.tone})] `
      );
    },
  },
  {
    arguments: [
      {
        label: 'Reviewer',
        name: 'reviewer',
        placeholder: 'Ada Lovelace',
        required: true,
        type: 'text',
      },
      {
        defaultValue: 'approved',
        label: 'Status',
        name: 'status',
        options: [
          { label: 'Approved', value: 'approved' },
          { label: 'Changes requested', value: 'changes' },
        ],
        required: true,
        type: 'select',
      },
    ],
    description: 'Insert a structured review sign-off line',
    group: 'Commands',
    icon: () => <Check className="size-4" />,
    keywords: ['approve', 'signoff'],
    label: 'Review stamp',
    onRun: (_editor, tx, args) => {
      tx.text.insert(`[${args.status.toUpperCase()} by ${args.reviewer}] `);
    },
  },
];

export default function ContextChipsDemo() {
  const [draft, setDraft] = React.useState(
    'Review <mention ref="file:apps/www/src/registry/components/editor/prompt-editor.tsx">prompt-editor.tsx</mention> against <mention ref="doc:context-chips-spec">Context Chips Spec</mention> '
  );
  const [commandBarOpen, setCommandBarOpen] = React.useState(false);
  const [log, setLog] = React.useState<string[]>([]);
  const promptRef = React.useRef<{ focus: () => void }>(null);

  const appendLog = React.useCallback((entry: string) => {
    setLog((prev) => [entry, ...prev].slice(0, 6));
  }, []);

  const promptCommands = React.useMemo<readonly PromptCommand[]>(
    () => [
      {
        arguments: [
          {
            defaultValue: 'security',
            label: 'Focus',
            name: 'focus',
            options: [
              { label: 'Security & ACLs', value: 'security' },
              { label: 'Performance', value: 'perf' },
              { label: 'Accessibility', value: 'a11y' },
            ],
            required: true,
            type: 'select',
          },
          {
            label: 'Notes',
            name: 'notes',
            placeholder: 'What should the agent check?',
            required: true,
            type: 'text',
          },
        ],
        description: 'Run a focused agent review over attached @ chips',
        group: 'Agent',
        icon: <Check className="size-4" />,
        keywords: ['audit', 'check'],
        label: 'Review',
        name: 'review',
        onRun: ({ args, insertText }) => {
          insertText(`[Review:${args.focus}] ${args.notes} `);
          appendLog(`/review focus=${args.focus} notes="${args.notes}"`);
        },
      },
      {
        arguments: [
          {
            defaultValue: 'concise',
            label: 'Length',
            name: 'length',
            options: [
              { label: 'Concise bullets', value: 'concise' },
              { label: 'Executive brief', value: 'executive' },
            ],
            required: true,
            type: 'select',
          },
        ],
        description: 'Summarize referenced docs and diffs',
        group: 'Agent',
        icon: <SparklesIcon className="size-4" />,
        keywords: ['tldr', 'brief'],
        label: 'Summarize',
        name: 'summarize',
        onRun: ({ args, insertText }) => {
          insertText(`[Summarize:${args.length}] `);
          appendLog(`/summarize length=${args.length}`);
        },
      },
    ],
    [appendLog]
  );

  const barActions = React.useMemo<readonly CommandBarAction[]>(
    () =>
      promptCommands.map((command) => ({
        arguments: command.arguments,
        description: command.description,
        group: command.group,
        icon: command.icon,
        id: command.name,
        keywords: command.keywords,
        label: command.label,
        onRun: (args) => {
          const summary = Object.entries(args)
            .map(([k, v]) => `${k}=${v}`)
            .join(' ');
          setDraft((prev) => `${prev}[/${command.name} ${summary}] `);
          appendLog(`Cmd+K ${command.label}: ${summary || 'executed'}`);
          promptRef.current?.focus();
        },
      })),
    [appendLog, promptCommands]
  );

  const docEditor = useCreateEditor({
    plugins: [
      ...BasicBlocksKit,
      MentionPlugin.configure({
        component: (props) => {
          const item = ALL_CONTEXT_ITEMS.find(
            (candidate) => candidate.ref === props.element.ref
          );

          return (
            <MentionElement
              {...props}
              renderPreview={
                item
                  ? () => (
                      <div className="flex flex-col gap-1">
                        <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                          {item.group}
                        </div>
                        <div className="text-sm font-medium">{item.label}</div>
                        <div className="font-mono text-xs text-muted-foreground">
                          {item.ref}
                        </div>
                        {item.preview ? (
                          <pre className="mt-1 rounded bg-muted/60 p-2 font-mono text-xs whitespace-pre-wrap">
                            {item.preview}
                          </pre>
                        ) : null}
                      </div>
                    )
                  : undefined
              }
            />
          );
        },
        slots: { afterEditable: DocMentionCombobox },
      }),
      SlashPlugin.configure({
        initialState: { items: DOC_SLASH_ITEMS },
      }),
      CommandBarPlugin,
    ],
    initialValue: [
      {
        children: [
          {
            text: 'Type /Translate or /Review stamp for parameterized document commands, @ for multi-source chips, or press Cmd+Shift+K for the document command bar.',
          },
        ],
        type: 'paragraph',
      },
      { children: [{ text: '' }], type: 'paragraph' },
    ],
  });

  const sentRefs = React.useMemo(
    () =>
      parsePromptMessage(draft).filter(
        (part): part is Extract<typeof part, { type: 'mention' }> =>
          part.type === 'mention'
      ),
    [draft]
  );

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6">
      <div className="grid gap-6 md:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">AI Composer</h2>
              <p className="text-xs text-muted-foreground">
                Click any chip to inspect preview. Type @ to drill into sources,
                or /review for arguments.
              </p>
            </div>
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setCommandBarOpen(true)}
            >
              <Search className="me-1.5 size-3.5" />
              Cmd+K
            </Button>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.trim()) return;
              appendLog(`Sent (${sentRefs.length} chips): ${draft.trim()}`);
              setDraft('');
            }}
          >
            <InputGroup>
              <PromptEditor
                ref={promptRef}
                aria-label="Context composer"
                className="p-3"
                commands={promptCommands}
                placeholder="Type @ to attach files/diffs/docs/people or / for parameterized commands..."
                sources={CONTEXT_SOURCES}
                value={draft}
                onChange={setDraft}
              />
              <InputGroupAddon align="block-end">
                <span className="text-xs text-muted-foreground">
                  {sentRefs.length} chip{sentRefs.length === 1 ? '' : 's'}{' '}
                  attached
                </span>
                <InputGroupButton
                  aria-label="Send prompt"
                  className="ml-auto rounded-full"
                  disabled={!draft.trim()}
                  size="icon-sm"
                  type="submit"
                  variant="default"
                >
                  <ArrowUpIcon />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>

          {log.length > 0 ? (
            <div
              className="flex flex-col gap-1 rounded-md bg-muted/50 p-2.5 font-mono text-xs"
              data-slot="context-chips-log"
            >
              {log.map((entry, idx) => (
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Append-only log preview in demo.
                <div key={idx} className="truncate text-muted-foreground">
                  {entry}
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <EditorRoot editor={docEditor}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">Document Editor</h2>
                <p className="text-xs text-muted-foreground">
                  Try /Translate or /Review stamp with single-step undo, or
                  Cmd+Shift+K for the command bar.
                </p>
              </div>
              <DocCommandBarButton />
            </div>

            <EditorFrame className="h-[220px] rounded-md border">
              <EditorContainer>
                <Editor className="px-4 py-3 text-sm" variant="none" />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </section>
      </div>

      <CommandBar
        commands={barActions}
        items={ALL_CONTEXT_ITEMS}
        open={commandBarOpen}
        onOpenChange={setCommandBarOpen}
        onSelectItem={(item) => {
          setDraft((prev) => `${prev}${formatPromptMention(item)} `);
          appendLog(`Attached @${item.label} via Cmd+K`);
          promptRef.current?.focus();
        }}
      />
    </div>
  );
}
