'use client';

import { FileTextIcon, PilcrowIcon, ScrollTextIcon, XIcon } from 'lucide-react';
import {
  blockOf,
  ends,
  insertBlocks,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  point,
  rangeOf,
  selectionOf,
  span,
  textOf,
} from 'platejs';
import { createEditorAgent } from 'platejs/ai';
import type { AgentSkillSpec } from 'platejs/ai/automations';
import { createPromptCiteSelector, type PromptCite } from 'platejs/ai/prompt';
import {
  type compileWorkspaceAiContext,
  computeWorkspacePageContentSha256,
  type ScheduledAiTask,
  type WorkspaceContextPage,
} from 'platejs/ai/workspace';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { jumpToEditorBlockAnchor } from '@/registry/components/editor/chat-cite-reader';
import type { PromptInlineCitation } from '@/registry/components/editor/chat-inline-citations';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { scrollAndHighlightCite } from '@/registry/components/editor/prompt-cite-dom';
import type {
  PromptCommand,
  PromptContextSource,
  PromptEditorHandle,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  promptAttachmentFiles,
  usePromptComposer,
} from '@/registry/components/editor/use-prompt-composer';
import { getActionModes } from '@/registry/components/editor/workspace-ai-controls';
import {
  type ComposeMode,
  type Message,
  type TaskPlan,
  type WorkspaceAiActionMode,
  type WorkspaceAiAttachment,
  type WorkspaceAiPageAnchor,
  type WorkspaceEntityLabel,
  plural,
  readReply,
  toggleId,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  applyWorkspaceAiEdits,
  parseReplyMarkdownBlocks,
} from '@/registry/components/editor/workspace-ai-edits';
import {
  listPageBlocks,
  pageItem,
} from '@/registry/components/editor/workspace-ai-formatting';
import type { WorkspaceAiDrawerSession } from '@/registry/components/editor/workspace-ai-session';
import { planTask } from '@/registry/components/editor/workspace-ai-turn-runner';

export function useDrawerOpenShortcut({
  embedded,
  onToggle,
  openShortcut,
}: Readonly<{
  embedded: boolean;
  onToggle: () => void;
  openShortcut: string | false;
}>) {
  const toggleOpenFromShortcut = React.useEffectEvent(onToggle);

  React.useEffect(() => {
    if (embedded || openShortcut === false) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.getModifierState?.('AltGraph') ||
        isComposingKeyEvent(event) ||
        !isHotkey(openShortcut, event)
      ) {
        return;
      }
      event.preventDefault();
      toggleOpenFromShortcut();
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, openShortcut]);
}

export function buildWorkspacePromptCatalog({
  activateMode,
  activeAttached,
  activeMode,
  activePage,
  activeSkillIds,
  agentVisible,
  attachedPageIds,
  documentPages,
  editor,
  entityLabel,
  hideActionModes = false,
  hideActivePageChip,
  instructionPages,
  modeDescriptions,
  setActiveMode,
  setActiveSkillIds,
  skillPages,
  skills,
}: Readonly<{
  activateMode: (next: WorkspaceAiActionMode, toggle?: boolean) => void;
  activeAttached: boolean;
  activeMode: ComposeMode | null;
  activePage: WorkspaceContextPage | undefined;
  activeSkillIds: readonly string[];
  agentVisible: (page: WorkspaceContextPage) => boolean;
  attachedPageIds: readonly string[];
  documentPages: readonly WorkspaceContextPage[];
  editor: Editor | null;
  entityLabel: WorkspaceEntityLabel;
  hideActionModes?: boolean;
  hideActivePageChip: boolean;
  instructionPages: readonly WorkspaceContextPage[];
  modeDescriptions?: Readonly<Partial<Record<WorkspaceAiActionMode, string>>>;
  setActiveMode: React.Dispatch<React.SetStateAction<ComposeMode | null>>;
  setActiveSkillIds: React.Dispatch<React.SetStateAction<string[]>>;
  skillPages: readonly WorkspaceContextPage[];
  skills: readonly AgentSkillSpec[];
}>) {
  const entityTerms = workspaceEntityTerms(entityLabel);
  const promptSources: PromptContextSource[] = [
    {
      icon: <FileTextIcon />,
      id: 'pages',
      items: [
        ...(activePage && agentVisible(activePage)
          ? [pageItem(activePage, `Current ${entityTerms.singular}`)]
          : []),
        ...documentPages.map((page) => pageItem(page, entityTerms.Singular)),
      ],
      label: entityTerms.Plural,
    },
    ...(instructionPages.length > 0 || skillPages.length > 0
      ? [
          {
            icon: <ScrollTextIcon />,
            id: 'instructions',
            items: [
              ...instructionPages.map((page) => ({
                description: 'Instructions',
                label: page.title,
                ref: `instructions:${page.pageId}`,
              })),
              ...skillPages.map((page) => ({
                description: `Skill ${entityTerms.singular}`,
                label: page.trigger ?? page.title,
                ref: `skill-page:${page.pageId}`,
              })),
            ],
            label: 'Instructions & skills',
          },
        ]
      : []),
    ...(editor && !hideActivePageChip
      ? [
          {
            icon: <PilcrowIcon />,
            id: 'blocks',
            label: `Blocks in ${activePage?.title ?? `this ${entityTerms.singular}`}`,
            search: (query: string) => listPageBlocks(editor, query),
          },
        ]
      : []),
  ];
  const baseActionModes = hideActionModes ? [] : getActionModes(entityLabel);
  const actionModes = modeDescriptions
    ? baseActionModes.map((mode) => {
        const description = modeDescriptions[mode.value];

        return description ? { ...mode, description } : mode;
      })
    : baseActionModes;
  const modeNames = new Set<string>(actionModes.map((mode) => mode.value));
  const hasActiveModeOrSkill = activeMode !== null || activeSkillIds.length > 0;
  const hasTargetPage = Boolean(
    (activePage && activeAttached) || attachedPageIds.length > 0
  );
  const availableSkills = skills.filter(
    (skill) => skill.id !== 'page-brief' || hasTargetPage
  );
  const promptCommands: PromptCommand[] = [
    ...actionModes.map((mode) => ({
      description: mode.description,
      group: 'Modes',
      icon: mode.icon,
      label: mode.label,
      name: mode.value,
      onRun: () => activateMode(mode.value),
    })),
    ...(hasActiveModeOrSkill
      ? [
          {
            description: 'Turn off the active mode and skills',
            group: 'Modes',
            icon: <XIcon />,
            label: 'Clear mode',
            name: 'clear',
            onRun: () => {
              setActiveMode(null);
              setActiveSkillIds([]);
            },
          },
        ]
      : []),
    ...availableSkills
      .filter((skill) => !modeNames.has(skill.name) && skill.name !== 'clear')
      .map((skill) => ({
        ...(skill.description ? { description: skill.description } : {}),
        group: 'Skills',
        icon: <PlateAiIcon />,
        ...(skill.keywords ? { keywords: skill.keywords } : {}),
        label: skill.label,
        name: skill.name,
        onRun: () =>
          setActiveSkillIds((current) => toggleId(current, skill.id)),
      })),
  ];
  const promptSkills: PromptSkill[] = availableSkills.map((skill) => ({
    ...(skill.description ? { description: skill.description } : {}),
    group: skill.group ?? 'Skills',
    ...(skill.keywords ? { keywords: skill.keywords } : {}),
    label: skill.label,
    name: skill.name,
    ...(skill.template ? { template: skill.template } : {}),
  }));

  return { actionModes, promptCommands, promptSkills, promptSources };
}

function insertBlocksIntoEditor(
  editor: Editor | null,
  blocks: readonly NodeJSON[]
) {
  if (!editor || blocks.length === 0) return false;

  const sel = rangeOf(selectionOf(editor));
  const block = sel ? blockOf(editor, sel.anchor) : null;
  const target = point(block ? block.end : editor.doc.size(), block?.root);

  try {
    editor.update((tx) => {
      insertBlocks(tx, [...blocks], target);
    });
  } catch {
    return false;
  }

  return true;
}

function insertTextIntoEditor(
  editor: Editor | null,
  markdownEditor: Editor,
  text: string,
  onInsertText?: (text: string) => void
) {
  if (onInsertText) {
    onInsertText(text);
    return;
  }
  if (!editor) return;

  const sel = rangeOf(selectionOf(editor));
  const block = sel ? blockOf(editor, sel.anchor) : null;
  const target = point(block ? block.end : editor.doc.size(), block?.root);
  const parsedBlocks = parseReplyMarkdownBlocks(markdownEditor, text);

  if (parsedBlocks.length === 0) return;

  try {
    editor.update((tx) => {
      insertBlocks(tx, [...parsedBlocks], target);
    });
  } catch {
    editor.update((tx) => {
      insertBlocks(
        tx,
        text
          .split(/\n{2,}/)
          .filter((paragraph) => paragraph.trim())
          .map((paragraph) => ({
            children: [{ text: paragraph }],
            type: 'paragraph',
          })),
        target
      );
    });
  }
}

export function useWorkspaceAiEditorActions({
  activePage,
  activePageId,
  editor,
  entityLabel,
  markdownEditor,
  onInsertText,
  onOpenPage,
  promptEditorRef,
  setToolsOpen,
  threadRef,
}: Readonly<{
  activePage: WorkspaceContextPage | undefined;
  activePageId: string;
  editor: Editor | null;
  entityLabel: WorkspaceEntityLabel;
  markdownEditor: Editor;
  onInsertText?: (text: string) => void;
  onOpenPage?: (pageId: string, anchor?: WorkspaceAiPageAnchor) => void;
  promptEditorRef: React.RefObject<PromptEditorHandle | null>;
  setToolsOpen: (open: boolean) => void;
  threadRef: React.RefObject<HTMLDivElement | null>;
}>) {
  return React.useMemo(() => {
    const entityTerms = workspaceEntityTerms(entityLabel);

    return {
      insertBlocks: (blocks: readonly NodeJSON[]) =>
        insertBlocksIntoEditor(editor, blocks),
      insertText: (text: string) =>
        insertTextIntoEditor(editor, markdownEditor, text, onInsertText),
      jumpToCitation: (citation: PromptInlineCitation) => {
        if (citation.kind === 'web') {
          if (!citation.url) return;
          if (onOpenPage) onOpenPage(citation.url);
          else window.open(citation.url, '_blank', 'noopener,noreferrer');

          return;
        }
        if (!citation.pageId) return;

        const anchor: WorkspaceAiPageAnchor = {
          ...(citation.blockId ? { blockId: citation.blockId } : {}),
          ...((citation.quote ?? citation.snippet)
            ? { quote: citation.quote ?? citation.snippet }
            : {}),
        };

        if (
          citation.pageId === activePageId &&
          editor &&
          jumpToEditorBlockAnchor(editor, anchor)
        ) {
          return;
        }
        if (anchor.blockId || anchor.quote) {
          onOpenPage?.(citation.pageId, anchor);
        } else {
          onOpenPage?.(citation.pageId);
        }
      },
      jumpToCite: (cite: PromptCite) => {
        if (cite.source === 'document' && editor) {
          jumpToEditorBlockAnchor(editor, {
            ...(cite.blockId ? { blockId: cite.blockId } : {}),
            quote: cite.text,
          });

          return;
        }
        scrollAndHighlightCite(threadRef.current, cite);
      },
      quotePageSelection: () => {
        const selRange = editor ? rangeOf(selectionOf(editor)) : null;

        setToolsOpen(false);
        if (!editor || !selRange || isCollapsed(selRange)) return;

        const { from, root, to } = ends(selRange);
        const text = textOf(editor, span(from, to, root)).trim();
        const selector = createPromptCiteSelector(text, 0, text.length);
        const block = blockOf(editor, point(from, root))?.node;

        if (!selector) return;
        promptEditorRef.current?.cite({
          ...selector,
          ...(isElementNode(block) && typeof block.id === 'string'
            ? { blockId: block.id }
            : {}),
          label: activePage?.title ?? entityTerms.Singular,
          source: 'document',
          sourceId: activePageId,
        });
      },
    };
  }, [
    activePage?.title,
    activePageId,
    editor,
    entityLabel,
    markdownEditor,
    onInsertText,
    onOpenPage,
    promptEditorRef,
    setToolsOpen,
    threadRef,
  ]);
}

export function useWorkspaceAiComposerBridge({
  busy,
  onPendingAskHandled,
  pendingAsk,
  promptEditorRef,
  resetQueueRef,
  send,
  setToolsOpen,
  setToolsView,
  stop,
  toolsOpen,
}: Readonly<{
  busy: boolean;
  onPendingAskHandled?: (id: number) => void;
  pendingAsk?: Readonly<{
    id: number;
    mode?: 'draft' | 'send';
    pageIds?: readonly string[];
    query: string;
  }> | null;
  promptEditorRef: React.RefObject<PromptEditorHandle | null>;
  resetQueueRef: React.RefObject<() => void>;
  send: (
    raw: string,
    options?: Readonly<{
      base?: readonly Message[];
      branchId?: string;
      files?: readonly File[];
      pageIds?: readonly string[];
    }>
  ) => Promise<void>;
  setToolsOpen: (open: boolean) => void;
  setToolsView: (view: 'pages' | 'root') => void;
  stop: () => void;
  toolsOpen: boolean;
}>) {
  const pendingMentionRef = React.useRef(false);

  React.useEffect(() => {
    if (!toolsOpen && pendingMentionRef.current) {
      pendingMentionRef.current = false;
      promptEditorRef.current?.insertText('@', { typed: true });
    }
  }, [promptEditorRef, toolsOpen]);

  const startMention = () => {
    setToolsView('root');
    if (toolsOpen) {
      pendingMentionRef.current = true;
      setToolsOpen(false);
    } else {
      promptEditorRef.current?.insertText('@', { typed: true });
    }
  };

  const promptQueue = usePromptComposer({
    status: busy ? 'streaming' : 'ready',
    onFocus: () => promptEditorRef.current?.focus(),
    onSend: (item, steer) => {
      if (steer) stop();
      void send(item.message, {
        files: promptAttachmentFiles(item.attachments),
      });
    },
  });
  React.useLayoutEffect(() => {
    resetQueueRef.current = promptQueue.reset;
  });

  const handledAskIdRef = React.useRef<number | null>(null);
  const sendPendingAsk = React.useEffectEvent(
    (ask: NonNullable<typeof pendingAsk>) => {
      onPendingAskHandled?.(ask.id);

      if (ask.mode === 'draft') {
        promptQueue.setDraft(ask.query);
        promptEditorRef.current?.focus();

        return;
      }

      void send(ask.query, { pageIds: ask.pageIds });
    }
  );

  React.useEffect(() => {
    if (!pendingAsk || busy || handledAskIdRef.current === pendingAsk.id) {
      return;
    }

    handledAskIdRef.current = pendingAsk.id;
    sendPendingAsk(pendingAsk);
  }, [busy, pendingAsk]);

  const attachments: readonly WorkspaceAiAttachment[] = React.useMemo(
    () =>
      promptQueue.attachments.flatMap((item): WorkspaceAiAttachment[] => {
        if (!item.file) return [];
        const image = item.mimeType.startsWith('image/');
        return [
          {
            file: item.file,
            id: item.id,
            kind: image ? 'image' : 'file',
            name: item.name,
            ...(item.dataUrl ? { previewUrl: item.dataUrl } : {}),
            size: item.sizeBytes,
            type: item.mimeType,
          },
        ];
      }),
    [promptQueue.attachments]
  );

  return {
    addFiles: (files: FileList | readonly File[] | null) => {
      if (files && files.length > 0) void promptQueue.addFiles(files);
    },
    attachments,
    draft: promptQueue.draft,
    promptQueue,
    removeAttachment: (attachment: WorkspaceAiAttachment) =>
      promptQueue.removeAttachment(attachment.id),
    setDraft: promptQueue.setDraft,
    startMention,
  };
}

export function useWorkspaceAiTaskPreviews({
  compile,
  contextPages,
  defaultTasks,
  entityLabel,
  pageById,
  session,
  sessionRef,
}: Readonly<{
  compile: (
    pageId: string | null,
    attached: readonly string[],
    instructions: readonly string[],
    skills: readonly string[]
  ) => ReturnType<typeof compileWorkspaceAiContext>;
  contextPages: readonly WorkspaceContextPage[];
  defaultTasks: readonly ScheduledAiTask[];
  entityLabel: WorkspaceEntityLabel;
  pageById: (pageId: string) => WorkspaceContextPage | undefined;
  session: WorkspaceAiDrawerSession;
  sessionRef: React.RefObject<WorkspaceAiDrawerSession>;
}>) {
  const {
    access,
    activePageId,
    editLens = 'allow-all',
    editor,
    members,
    model,
    policy,
    recordProviders,
    respond,
  } = session;
  const entityTerms = workspaceEntityTerms(entityLabel);
  const [tasks, setTasks] = React.useState(defaultTasks);
  const [plans, setPlans] = React.useState<Record<string, TaskPlan>>({});
  const [taskNotes, setTaskNotes] = React.useState<Record<string, string>>({});
  const [runsToday, setRunsToday] = React.useState<Record<string, number>>({});

  React.useEffect(() => {
    let cancelled = false;

    void Promise.all(
      tasks.map(
        async (task) =>
          [
            task.taskId,
            await planTask(task, {
              access,
              members,
              pages: contextPages,
              policy,
              runsToday: runsToday[task.taskId] ?? 0,
            }),
          ] as const
      )
    ).then((entries) => {
      if (!cancelled) setPlans(Object.fromEntries(entries));
    });

    return () => {
      cancelled = true;
    };
  }, [access, contextPages, members, policy, runsToday, tasks]);

  const pinLinkedPages = async (task: ScheduledAiTask) => {
    const linked = [...task.instructionPageIds, ...task.skillPageIds].flatMap(
      (id) => pageById(id) ?? []
    );
    const digests = await Promise.all(
      linked.map(async (page) => ({
        contentSha256: await computeWorkspacePageContentSha256(page),
        kind:
          page.kind === 'skill'
            ? ('skill' as const)
            : ('instructions' as const),
        pageId: page.pageId,
        revision: page.revision,
      }))
    );

    setTasks((current) =>
      current.map((item) =>
        item.taskId === task.taskId
          ? {
              ...item,
              pinnedContextDigests: digests,
              revision: item.revision + 1,
            }
          : item
      )
    );
    setTaskNotes((current) => ({
      ...current,
      [task.taskId]: `Approved ${plural(digests.length, `linked ${entityTerms.singular}`)}.`,
    }));
  };

  const runPreview = async (task: ScheduledAiTask) => {
    const note = (text: string) =>
      setTaskNotes((current) => ({ ...current, [task.taskId]: text }));
    const plan = await planTask(task, {
      access,
      members,
      pages: contextPages,
      policy,
      runsToday: runsToday[task.taskId] ?? 0,
    });

    if (!plan.allowed) {
      note(plan.reason);
      return;
    }
    if (task.targetPageId !== activePageId || !editor) {
      note(
        `Open ${pageById(task.targetPageId)?.title ?? `the target ${entityTerms.singular}`} to preview this run.`
      );
      return;
    }

    const target = editor;
    const context = await compile(
      task.targetPageId,
      task.attachedPageIds,
      task.instructionPageIds,
      task.skillPageIds
    );
    const taskReadAgent = createEditorAgent(target, {
      authorId: access.agentId,
      lens: editLens,
      ...(recordProviders ? { recordProviders } : {}),
    });
    const taskReadRes = taskReadAgent.executeSync('editor_read', {});
    taskReadAgent.dispose();
    const workspaceSnapshot =
      taskReadRes.ok && taskReadRes.kind === 'read'
        ? {
            blocks: taskReadRes.blocks,
            recordRefs: taskReadRes.recordRefs ?? [],
            revision: taskReadRes.postRevision,
          }
        : {
            blocks: [],
            recordRefs: [],
            revision: taskReadRes.postRevision,
          };
    const reply = await readReply(
      respond({
        approvalMode: task.approvalMode,
        blocks: workspaceSnapshot.blocks,
        context,
        model,
        page: pageById(task.targetPageId) ?? null,
        query: task.prompt,
        recordRefs: workspaceSnapshot.recordRefs,
        revision: workspaceSnapshot.revision,
        source: 'task',
      }),
      () => {}
    );

    if (
      sessionRef.current.editor !== target ||
      sessionRef.current.activePageId !== task.targetPageId
    ) {
      note(
        `Open ${pageById(task.targetPageId)?.title ?? `the target ${entityTerms.singular}`} to preview this run.`
      );
      return;
    }

    const count = applyWorkspaceAiEdits(target, reply?.edits ?? [], {
      access: 'suggest',
      authorId: access.agentId,
      lens: editLens,
      mode: 'suggest',
      ...(reply?.reason ? { reason: reply.reason } : {}),
    });

    setRunsToday((current) => ({
      ...current,
      [task.taskId]: (current[task.taskId] ?? 0) + 1,
    }));
    note(
      `Preview proposed ${plural(count, 'tracked change')}. Scheduled runs will ${
        plan.effectiveAccess === 'edit' ? 'edit directly' : 'suggest'
      }.`
    );
  };

  return { pinLinkedPages, plans, runPreview, taskNotes, tasks };
}
