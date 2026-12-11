'use client';

import type { PluginReference } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';
import * as React from 'react';

import {
  AIAssistantCard,
  BlockMenuCard,
  BoardCard,
  ExpandFirstDetails,
  FindReplaceCard,
  InkMarkupCard,
  LintCard,
  MarkdownOutputCard,
  ReviewCard,
  SinkFixedToolbarButtons,
  SinkFloatingToolbarButtons,
  SlashCommandCard,
} from '@/components/sink/sink-cards';
import {
  BOARD_VALUE,
  CALLOUT_DETAILS_VALUE,
  CODE_VALUE,
  COLUMN_TOC_VALUE,
  DOC_VALUE,
  FOOTNOTE_VALUE,
  INK_VALUE,
  LINT_VALUE,
  MATH_VALUE,
  MEDIA_VALUE,
  SUGGESTION_VALUE,
  TABLE_VALUE,
} from '@/components/sink/sink-values';

import {
  LinkFloatingCard,
  SelectEditorCard,
  TablePickerCard,
} from './create-sink-cards';
import type {
  CreateSinkKit,
  SinkEmojiPick,
  SinkSelectEditorComponent,
} from './create-sink-types';

export type { CreateSinkKit } from './create-sink-types';

const LazyEmojiPickerCard = React.lazy(
  () => import('./create-sink-emoji-card')
);

function useAsyncResource<T>(load: () => Promise<T>): T | null {
  const [value, setValue] = React.useState<T | null>(null);

  React.useEffect(() => {
    let active = true;

    void load().then((loaded) => {
      if (active) setValue(() => loaded);
    });

    return () => {
      active = false;
    };
  }, [load]);

  return value;
}

function CardPlaceholder({
  minHeight,
  title,
}: {
  minHeight: number;
  title?: string;
}) {
  return (
    <div
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
      style={{ minHeight }}
    >
      {title && <div className="text-xs font-medium">{title}</div>}
    </div>
  );
}

function DeferredSinkCard({
  children,
  minHeight,
  title,
}: {
  children: React.ReactNode;
  minHeight: number;
  title?: string;
}) {
  const [visible, setVisible] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const node = ref.current;

    if (!node || visible) return undefined;

    let observer: IntersectionObserver | null = null;
    // Defer observation by one frame so the hero editor paints first without
    // secondary card mounts competing on the initial commit.
    const frame = window.requestAnimationFrame(() => {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setVisible(true);
            observer?.disconnect();
          }
        },
        { rootMargin: '40px' }
      );
      observer.observe(node);
    });

    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [visible]);

  if (visible) {
    return <>{children}</>;
  }

  return (
    <div
      ref={ref}
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
      style={{ minHeight }}
    >
      {title && <div className="text-xs font-medium">{title}</div>}
    </div>
  );
}

function CodeEditorCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const { Editor } = kit;
  const codeEditor = useCreateEditor({
    initialValue: CODE_VALUE,
    plugins: [...plugins],
  });

  return (
    <section
      className="cn-card gap-0 overflow-hidden bg-card p-2 text-card-foreground"
      data-slot="card"
    >
      <EditorRoot editor={codeEditor} readOnly>
        <Editor
          className="min-h-0 px-0 py-0 text-xs [&_pre]:my-0"
          variant="none"
        />
      </EditorRoot>
    </section>
  );
}

function CodeEditorCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadCodePlugins);

  if (!plugins) return <CardPlaceholder minHeight={200} />;

  return <CodeEditorCardLoaded kit={kit} plugins={plugins} />;
}

function MathEditorCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const { Editor } = kit;
  const mathEditor = useCreateEditor({
    initialValue: MATH_VALUE,
    plugins: [...plugins],
  });

  return (
    <section
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium">Math &amp; LaTeX</span>
        <span className="text-muted-foreground">Click to edit</span>
      </div>
      <EditorRoot editor={mathEditor}>
        <Editor className="min-h-0 px-0 py-0 text-sm" variant="none" />
      </EditorRoot>
    </section>
  );
}

function MathEditorCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadMathPlugins);

  if (!plugins) return <CardPlaceholder minHeight={140} title="Math & LaTeX" />;

  return <MathEditorCardLoaded kit={kit} plugins={plugins} />;
}

function CalloutDetailsCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const { Editor } = kit;
  const calloutDetailsEditor = useCreateEditor({
    initialValue: CALLOUT_DETAILS_VALUE,
    plugins: [...plugins],
  });

  return (
    <section
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
    >
      <div className="text-xs font-medium">Callouts &amp; details</div>
      <EditorRoot editor={calloutDetailsEditor}>
        <ExpandFirstDetails />
        <Editor className="min-h-0 px-0 py-0 text-sm" variant="none" />
      </EditorRoot>
    </section>
  );
}

function CalloutDetailsCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadCalloutDetailsPlugins);

  if (!plugins) {
    return <CardPlaceholder minHeight={200} title="Callouts & details" />;
  }

  return <CalloutDetailsCardLoaded kit={kit} plugins={plugins} />;
}

function MediaEditorCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const { Editor } = kit;
  const mediaEditor = useCreateEditor({
    initialValue: MEDIA_VALUE,
    plugins: [...plugins],
  });

  return (
    <section
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium">Media &amp; caption</span>
        <span className="text-muted-foreground">MediaKit</span>
      </div>
      <EditorRoot editor={mediaEditor}>
        <Editor className="min-h-0 px-0 py-0 text-sm" variant="none" />
      </EditorRoot>
    </section>
  );
}

function MediaEditorCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadMediaPlugins);

  if (!plugins) {
    return <CardPlaceholder minHeight={220} title="Media & caption" />;
  }

  return <MediaEditorCardLoaded kit={kit} plugins={plugins} />;
}

function DeferredLintCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const lintEditor = useCreateEditor({
    initialValue: LINT_VALUE,
    plugins: [...plugins],
  });

  return <LintCard kit={kit} lintEditor={lintEditor} />;
}

function DeferredLintCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadLintPlugins);

  if (!plugins) return <CardPlaceholder minHeight={180} title="Prose linter" />;

  return <DeferredLintCardLoaded kit={kit} plugins={plugins} />;
}

function DeferredInkCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const inkEditor = useCreateEditor({
    initialValue: INK_VALUE,
    plugins: [...plugins],
    userId: 'alice',
  });

  return <InkMarkupCard inkEditor={inkEditor} kit={kit} />;
}

function DeferredInkCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadInkPlugins);

  if (!plugins) return <CardPlaceholder minHeight={280} title="Pen markup" />;

  return <DeferredInkCardLoaded kit={kit} plugins={plugins} />;
}

function DeferredBoardCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const boardEditor = useCreateEditor({
    initialValue: BOARD_VALUE,
    plugins: [...plugins],
  });

  return <BoardCard boardEditor={boardEditor} kit={kit} />;
}

function DeferredBoardCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadBoardPlugins);

  if (!plugins) return <CardPlaceholder minHeight={340} title="Whiteboard" />;

  return <DeferredBoardCardLoaded kit={kit} plugins={plugins} />;
}

function TableEditorCard({ kit }: { kit: CreateSinkKit }) {
  const { Editor, tablePlugins } = kit;
  const tableEditor = useCreateEditor({
    initialValue: TABLE_VALUE,
    plugins: [...tablePlugins],
  });

  return (
    <section
      className="cn-card gap-0 overflow-hidden bg-card px-3 py-2 text-card-foreground"
      data-slot="card"
    >
      <EditorRoot editor={tableEditor} readOnly>
        <Editor className="min-h-0 px-0 py-0 text-xs" variant="none" />
      </EditorRoot>
    </section>
  );
}

function ColumnTocCardLoaded({
  kit,
  plugins,
}: {
  kit: CreateSinkKit;
  plugins: readonly PluginReference[];
}) {
  const { Editor } = kit;
  const columnTocEditor = useCreateEditor({
    initialValue: COLUMN_TOC_VALUE,
    plugins: [...plugins],
  });

  return (
    <section
      className="cn-card flex flex-col gap-2 overflow-hidden bg-card p-4 text-card-foreground"
      data-slot="card"
    >
      <div className="text-xs font-medium">Outline &amp; columns</div>
      <EditorRoot editor={columnTocEditor} readOnly>
        <Editor
          className="min-h-0 px-0 py-0 text-sm [&_h2]:mt-0 [&_h2]:text-base [&_h3]:mt-0 [&_h3]:text-sm"
          variant="none"
        />
      </EditorRoot>
    </section>
  );
}

function ColumnTocCard({ kit }: { kit: CreateSinkKit }) {
  const plugins = useAsyncResource(kit.loadColumnTocPlugins);

  if (!plugins) {
    return <CardPlaceholder minHeight={200} title="Outline & columns" />;
  }

  return <ColumnTocCardLoaded kit={kit} plugins={plugins} />;
}

function DeferredSelectEditorCard({ kit }: { kit: CreateSinkKit }) {
  const SelectEditor = useAsyncResource<SinkSelectEditorComponent>(
    kit.loadSelectEditor
  );

  if (!SelectEditor) {
    return <CardPlaceholder minHeight={140} title="Document tags" />;
  }

  return <SelectEditorCard SelectEditor={SelectEditor} />;
}

export function CreateSink({ kit }: { kit: CreateSinkKit }) {
  const {
    Avatar,
    AvatarFallback,
    AvatarGroup,
    Button,
    docPlugins,
    Editor,
    FixedToolbar,
    footnotePlugins,
    suggestionPlugins,
    Toolbar,
    TooltipProvider,
  } = kit;

  const [published, setPublished] = React.useState(false);

  const docEditor = useCreateEditor({
    initialValue: DOC_VALUE,
    plugins: [...docPlugins],
    userId: 'alice',
  });
  const footnoteEditor = useCreateEditor({
    initialValue: FOOTNOTE_VALUE,
    plugins: [...footnotePlugins],
  });
  const suggestionEditor = useCreateEditor({
    initialValue: SUGGESTION_VALUE,
    plugins: [...suggestionPlugins],
    userId: 'alice',
  });

  const appendParagraph = React.useCallback(
    (text: string) => {
      docEditor.update.nodes.insert(
        { children: [{ text }], type: 'paragraph' },
        { at: [docEditor.read.children().length] }
      );
    },
    [docEditor]
  );

  const handlePickEmoji = React.useCallback(
    (pick: SinkEmojiPick) => {
      appendParagraph(`${pick.emoji} ${pick.label}`);
    },
    [appendParagraph]
  );

  const handleInsertLink = React.useCallback(
    (url: string, text: string) => {
      docEditor.update.nodes.insert(
        {
          children: [
            { text: 'Reference: ' },
            { children: [{ text }], type: 'link', url },
          ],
          type: 'paragraph',
        },
        { at: [docEditor.read.children().length] }
      );
    },
    [docEditor]
  );

  const handleInsertTable = React.useCallback(
    (rowCount: number, colCount: number) => {
      docEditor
        .plugin(TablePlugin)
        .update.insert(
          { columns: colCount, header: true, rows: rowCount },
          { at: [docEditor.read.children().length] }
        );
    },
    [docEditor]
  );

  const handlePickCommand = React.useCallback(
    (label: string) => {
      if (label === 'Heading 1') {
        docEditor.update.nodes.insert(
          { children: [{ text: 'New section' }], level: 2, type: 'heading' },
          { at: [docEditor.read.children().length] }
        );
        return;
      }

      if (label === 'Callout') {
        docEditor.update.nodes.insert(
          {
            children: [
              {
                children: [{ text: 'Inserted from the Slash command menu.' }],
                type: 'paragraph',
              },
            ],
            icon: '✨',
            type: 'callout',
            variant: 'info',
          },
          { at: [docEditor.read.children().length] }
        );
        return;
      }

      if (label === 'Equation') {
        docEditor.update.nodes.insert(
          {
            children: [{ text: '' }],
            latex: 'E = mc^2',
            type: 'equation',
          },
          { at: [docEditor.read.children().length] }
        );
        return;
      }

      appendParagraph(`Inserted ${label.toLowerCase()} block.`);
    },
    [appendParagraph, docEditor]
  );

  return (
    <TooltipProvider>
      <div
        className="min-h-screen bg-muted/40 p-4 pb-20 sm:p-5 sm:pb-20 dark:bg-background"
        data-slot="create-sink"
      >
        <EditorRoot editor={docEditor}>
          <div className="mx-auto flex max-w-[1520px] flex-col gap-4">
            <div
              className="cn-card gap-0 overflow-hidden bg-card py-0 text-card-foreground"
              data-slot="card"
            >
              <FixedToolbar className="rounded-none border-b-0 bg-transparent px-1.5 py-1">
                <SinkFixedToolbarButtons kit={kit} />
              </FixedToolbar>
            </div>

            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
              <div className="flex flex-col gap-4">
                <section
                  className="cn-card flex flex-col gap-0 overflow-hidden bg-card py-0 text-card-foreground"
                  data-slot="card"
                >
                  <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <AvatarGroup className="-space-x-1">
                        <Avatar className="ring-2 ring-background" size="sm">
                          <AvatarFallback className="bg-muted text-xs font-medium text-muted-foreground">
                            A
                          </AvatarFallback>
                        </Avatar>
                        <Avatar className="ring-2 ring-background" size="sm">
                          <AvatarFallback className="bg-muted text-xs font-medium text-muted-foreground">
                            B
                          </AvatarFallback>
                        </Avatar>
                      </AvatarGroup>
                      <span className="truncate text-xs font-medium text-muted-foreground">
                        Q4 Release Spec
                      </span>
                    </div>
                    <Button
                      onClick={() => setPublished((prev) => !prev)}
                      size="xs"
                      type="button"
                      variant={published ? 'secondary' : 'default'}
                    >
                      {published ? 'Published' : 'Publish'}
                    </Button>
                  </div>
                  <div className="px-5 py-4">
                    <Editor
                      className="min-h-0 px-0 py-0 text-sm [&_h1]:mt-0 [&_h1]:text-xl [&_h1]:font-semibold"
                      variant="none"
                    />
                  </div>
                </section>

                <DeferredSinkCard minHeight={200}>
                  <CodeEditorCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={140} title="Math & LaTeX">
                  <MathEditorCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={200} title="Callouts & details">
                  <CalloutDetailsCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={220} title="Media & caption">
                  <MediaEditorCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={180} title="Prose linter">
                  <DeferredLintCard kit={kit} />
                </DeferredSinkCard>
              </div>

              <div className="flex flex-col gap-4">
                <div className="flex justify-center">
                  <Toolbar className="no-scrollbar max-w-full overflow-x-auto rounded-lg border bg-popover p-1 whitespace-nowrap shadow-md">
                    <SinkFloatingToolbarButtons kit={kit} />
                  </Toolbar>
                </div>

                <section
                  className="cn-card flex flex-col gap-2 bg-card p-4 text-card-foreground"
                  data-slot="card"
                >
                  <div className="text-xs font-medium">Footnotes</div>
                  <EditorRoot editor={footnoteEditor} readOnly>
                    <Editor
                      className="min-h-0 px-0 py-1 text-sm"
                      variant="none"
                    />
                  </EditorRoot>
                </section>

                <DeferredSinkCard minHeight={280} title="Pen markup">
                  <DeferredInkCard kit={kit} />
                </DeferredSinkCard>

                <AIAssistantCard kit={kit} onInsert={appendParagraph} />

                <DeferredSinkCard minHeight={380}>
                  <SlashCommandCard
                    kit={kit}
                    onPickCommand={handlePickCommand}
                  />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={320}>
                  <React.Suspense
                    fallback={
                      <div className="cn-card h-80 bg-card" data-slot="card" />
                    }
                  >
                    <LazyEmojiPickerCard
                      kit={kit}
                      onPickEmoji={handlePickEmoji}
                    />
                  </React.Suspense>
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={160} title="Find & replace">
                  <FindReplaceCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={170} title="Insert table">
                  <TablePickerCard onInsertTable={handleInsertTable} />
                </DeferredSinkCard>
              </div>

              <div className="flex flex-col gap-4 md:col-span-2 lg:col-span-1">
                <ReviewCard kit={kit} suggestionEditor={suggestionEditor} />

                <DeferredSinkCard minHeight={340} title="Whiteboard">
                  <DeferredBoardCard kit={kit} />
                </DeferredSinkCard>

                <BlockMenuCard kit={kit} />

                <DeferredSinkCard minHeight={140}>
                  <LinkFloatingCard kit={kit} onInsertLink={handleInsertLink} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={180}>
                  <TableEditorCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={200} title="Outline & columns">
                  <ColumnTocCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={200} title="Live Markdown">
                  <MarkdownOutputCard kit={kit} />
                </DeferredSinkCard>

                <DeferredSinkCard minHeight={140} title="Document tags">
                  <DeferredSelectEditorCard kit={kit} />
                </DeferredSinkCard>
              </div>
            </div>
          </div>
        </EditorRoot>
      </div>
    </TooltipProvider>
  );
}
