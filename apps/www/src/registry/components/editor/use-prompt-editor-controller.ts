'use client';

import {
  blockOf,
  type Editor as BaseEditor,
  getPluginStore,
  isCollapsed,
  MentionPlugin,
  rangeOf,
  selectionOf,
  textOf,
  valueOf,
} from 'platejs';
import type { PromptEditorItem } from 'platejs/agent/prompt';
import {
  type CopilotCompleteOptions,
  CopilotPlugin,
  copilotAccept,
  copilotAcceptNextWord,
  copilotReject,
  copilotStop,
  copilotTriggerSuggestion,
} from 'platejs/ai/react';
import { focusEditor } from 'platejs/dom';
import { HtmlPlugin } from 'platejs/html';
import {
  PromptEditorPlugin,
  promptEditorInsertCite,
  promptEditorInsertMention,
  promptEditorInsertText,
  promptEditorIsTriggerActive,
  promptEditorMessage,
  promptEditorSubmit,
  promptEditorSyncValue,
  splitPromptMessageAtPoint,
} from 'platejs/labs/prompt-editor';
import {
  LiveMarkdownPlugin,
  isLiveMarkdownCodeContext,
  liveMarkdownSetMode,
} from 'platejs/markdown';
import {
  getActiveCombobox,
  nodeView,
  openComboboxTrigger,
  slotView,
  type Editor,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- Enter presses Send in the same keydown, so a form that reads its own state must have rendered the text first.
import { flushSync } from 'react-dom';

import {
  PromptCiteElement,
  PromptCitePlugin,
  PromptGhostText,
  PromptMentionElement,
} from './prompt-editor-chips';
import { PromptEditorCombobox } from './prompt-editor-menus';
import {
  DEFAULT_COMPLETION_DEBOUNCE_MS,
  DEFAULT_SEARCH_TIMEOUT_MS,
  EMPTY_COMMANDS,
  EMPTY_ITEMS,
  EMPTY_PINNED_SKILLS,
  EMPTY_SKILLS,
  EMPTY_SLOTS,
  EMPTY_SOURCES,
  getFunctionId,
  type OpenCiteCommentState,
  type PromptCompletionProvider,
  type PromptEditorCallbacks,
  type PromptEditorHandle,
  type PromptEditorProps,
} from './prompt-editor-types';

export const isPromptComboboxOpen = (editor: BaseEditor) =>
  Boolean(getActiveCombobox(editor)?.match);

export const isPromptMenuShowing = (editor: BaseEditor) => {
  const active = getActiveCombobox(editor);

  return Boolean(active?.open && (active.busy || active.hasOptions));
};

const NOOP_COPILOT_COMPLETE: CopilotCompleteOptions = {
  complete: () => null,
};

const hasCopilotComplete = (editor: Editor) =>
  getPluginStore(editor, CopilotPlugin).get('completeOptions') !==
  NOOP_COPILOT_COMPLETE;

const canTriggerPromptCompletion = (editor: Editor) => {
  if (
    !hasCopilotComplete(editor) ||
    getPluginStore(editor, PromptEditorPlugin).get('isReceiving') ||
    editor.readOnly ||
    promptEditorIsTriggerActive(editor) ||
    isLiveMarkdownCodeContext(editor)
  ) {
    return false;
  }

  const selRange = rangeOf(selectionOf(editor));

  if (!selRange || !isCollapsed(selRange)) {
    return false;
  }

  const block = blockOf(editor, selRange.focus);

  if (!block || selRange.focus.pos < block.end) {
    return false;
  }

  return textOf(editor, block.key).length > 0;
};

export function usePromptEditorController({
  citeContainerRef,
  commands,
  complete,
  completionDebounceMs = DEFAULT_COMPLETION_DEBOUNCE_MS,
  disabled,
  items,
  loadChipPreview,
  markdownReveal,
  menuPlacement = 'bottom',
  pinnedSkills,
  ref,
  refSources,
  searchTimeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  skills,
  slots,
  sources,
  value,
  onChange,
  onJumpToCite,
  onKeyDown,
  onPinSkill,
}: PromptEditorProps) {
  const editor = useCreateEditor(
    {
      plugins: [
        HtmlPlugin,
        MentionPlugin,
        nodeView({
          component: PromptMentionElement,
          type: MentionPlugin.key,
        }),
        slotView('afterEditable', PromptEditorCombobox),
        PromptCitePlugin,
        nodeView({
          component: PromptCiteElement,
          type: PromptCitePlugin.key,
        }),
        CopilotPlugin.configure({
          autoTriggerQuery: ({ editor: ed }: { readonly editor: Editor }) => {
            const suggestionNodes = getPluginStore(ed, CopilotPlugin).get(
              'suggestionNodes'
            );
            return (
              Array.isArray(suggestionNodes) &&
              suggestionNodes.length === 0 &&
              canTriggerPromptCompletion(ed)
            );
          },
          completeOptions: NOOP_COPILOT_COMPLETE,
          debounceDelay: DEFAULT_COMPLETION_DEBOUNCE_MS,
          getPrompt: ({ editor: ed }: { readonly editor: Editor }) => {
            const selRange = rangeOf(selectionOf(ed));
            if (!selRange || !isCollapsed(selRange)) return '';
            const { prefix, suffix } = splitPromptMessageAtPoint(
              ed,
              selRange.anchor
            );
            if (!prefix.trim()) return '';
            return suffix
              ? `<prefix>${prefix}</prefix><suffix>${suffix}</suffix>`
              : `<prefix>${prefix}</prefix>`;
          },
          lens: 'allow-all',
          renderGhostText: PromptGhostText,
          shortcuts: {
            accept: null,
            promptAccept: {
              handler: ({ editor: ed }) =>
                isPromptComboboxOpen(ed) ? false : copilotAccept(ed),
              keys: 'tab',
              priority: 20,
            },
            promptAcceptNextWord: {
              handler: ({ editor: ed }) =>
                isPromptComboboxOpen(ed) ? false : copilotAcceptNextWord(ed),
              keys: 'mod+right',
            },
            promptReject: {
              handler: ({ editor: ed }) =>
                isPromptComboboxOpen(ed) ? false : copilotReject(ed),
              keys: 'escape',
            },
            promptTriggerSuggestion: {
              handler: ({ editor: ed }) => {
                if (!canTriggerPromptCompletion(ed)) {
                  return false;
                }
                void copilotTriggerSuggestion(ed);
                return true;
              },
              keys: 'ctrl+space',
            },
            reject: null,
          },
          triggerQuery: ({ editor: ed }: { readonly editor: Editor }) =>
            canTriggerPromptCompletion(ed),
        }),
        LiveMarkdownPlugin.configure({
          commands: false,
          defaultMode: markdownReveal ? 'live' : 'source',
          reveal: 'always',
          syntax: { highlight: false, math: false, wikilink: false },
        }),
        PromptEditorPlugin.configure({
          initialState: {
            isCodeContext: isLiveMarkdownCodeContext,
            isMenuOpen: isPromptMenuShowing,
            isTriggerActive: isPromptComboboxOpen,
            slots: slots ?? EMPTY_SLOTS,
          },
        }),
      ],
    },
    []
  );

  const promptStore = getPluginStore(editor, PromptEditorPlugin);
  const copilotStore = getPluginStore(editor, CopilotPlugin);
  const completionProviderRef = React.useRef<PromptCompletionProvider | null>(
    typeof complete === 'function' ? complete : null
  );
  const providerCompleteOptions = React.useMemo<CopilotCompleteOptions>(
    () => ({
      complete: ({ editor: currentEditor, signal }) => {
        const provider = completionProviderRef.current;

        if (!provider) return null;

        const selRange = rangeOf(selectionOf(currentEditor));

        if (!selRange || !isCollapsed(selRange)) {
          return null;
        }

        const { message, prefix, suffix } = splitPromptMessageAtPoint(
          currentEditor,
          selRange.anchor
        );

        return provider({ message, prefix, signal, suffix });
      },
    }),
    []
  );
  const [openCiteComment, setOpenCiteComment] =
    React.useState<OpenCiteCommentState | null>(null);
  const resolvedItemsRef = React.useRef(new Map<string, PromptEditorItem>());
  const insertedChipsRef = React.useRef(new Set<string>());
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);

  const sourcesSignature = [
    ...(sources ?? EMPTY_SOURCES),
    ...(refSources ?? EMPTY_SOURCES),
  ]
    .map(
      (source) =>
        `${source.id}:${getFunctionId(source.search)}:${(source.items ?? EMPTY_ITEMS).map((item) => `${item.ref}=${item.label}`).join(',')}`
    )
    .join('\0');

  React.useLayoutEffect(() => {
    resolvedItemsRef.current.clear();
  }, [sourcesSignature]);

  const staticCatalogMap = React.useMemo(() => {
    const map = new Map<string, PromptEditorItem>();

    for (const item of items ?? EMPTY_ITEMS) map.set(item.ref, item);
    for (const source of [
      ...(sources ?? EMPTY_SOURCES),
      ...(refSources ?? EMPTY_SOURCES),
    ]) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        if (!map.has(item.ref)) {
          map.set(item.ref, { ...item, group: item.group ?? source.label });
        }
      }
    }
    for (const skill of skills ?? EMPTY_SKILLS) {
      const refKey = `skill:${skill.name}`;

      if (!map.has(refKey)) {
        map.set(refKey, {
          description: skill.description,
          group: skill.group ?? 'Skills',
          label: skill.label,
          ref: refKey,
        });
      }
    }

    return map;
  }, [items, refSources, skills, sources]);

  const runtimeCallbacks = React.useMemo<PromptEditorCallbacks>(
    () => ({
      citeContainerRef,
      commands: commands ?? EMPTY_COMMANDS,
      findChipItem: (chipRef) =>
        staticCatalogMap.get(chipRef) ?? resolvedItemsRef.current.get(chipRef),
      isKnownChip: (chipRef, chipLabel) => {
        if (insertedChipsRef.current.has(`${chipRef}\0${chipLabel}`)) {
          return true;
        }
        const hit =
          staticCatalogMap.get(chipRef) ??
          resolvedItemsRef.current.get(chipRef);

        return Boolean(hit && hit.label === chipLabel);
      },
      items: items ?? EMPTY_ITEMS,
      loadChipPreview,
      menuPlacement,
      onJumpToCite,
      onPinSkill,
      onSubmitCiteAndSend: () => {
        promptEditorSubmit(editor);
      },
      openCiteComment,
      pinnedSkills: pinnedSkills ?? EMPTY_PINNED_SKILLS,
      recordResolvedItems: (resolved) => {
        for (const item of resolved) {
          if (resolvedItemsRef.current.size > 500) {
            const oldest = resolvedItemsRef.current.keys().next().value;

            if (oldest !== undefined) resolvedItemsRef.current.delete(oldest);
          }
          resolvedItemsRef.current.set(item.ref, item);
        }
      },
      refSources: refSources ?? EMPTY_SOURCES,
      searchTimeoutMs,
      setOpenCiteComment,
      skills: skills ?? EMPTY_SKILLS,
      sources: sources ?? EMPTY_SOURCES,
    }),
    [
      citeContainerRef,
      commands,
      editor,
      items,
      loadChipPreview,
      menuPlacement,
      onJumpToCite,
      onPinSkill,
      openCiteComment,
      pinnedSkills,
      refSources,
      searchTimeoutMs,
      skills,
      sources,
      staticCatalogMap,
    ]
  );

  const report = () => {
    const message = promptEditorMessage(editor);

    onChange?.(message);
    if (value !== undefined) renderAgain();
  };
  const reportRef = React.useRef(report);
  const onKeyDownRef = React.useRef(onKeyDown);

  React.useImperativeHandle(
    ref,
    (): PromptEditorHandle => ({
      cite: (cite, options) => {
        if (disabled) return false;
        const result = promptEditorInsertCite(editor, cite);

        if (!result) return false;
        if (options?.openComment === false) {
          setOpenCiteComment(null);
          focusEditor(editor);
        } else {
          setOpenCiteComment({
            citeKey: result.citeKey,
            removeOnCancel: {
              addedLeadingSpace: result.addedLeadingSpace,
              addedTrailingSpace: result.addedTrailingSpace,
            },
            sourceAnchor: options?.sourceAnchor,
          });
        }

        return true;
      },
      focus: () => focusEditor(editor),
      insertMention: (item, options) => {
        if (disabled) return false;
        const inserted = promptEditorInsertMention(editor, item, {
          trailingSpace: options?.trailingSpace,
        });

        if (!inserted) return false;
        const effectiveLabel = item.label?.trim() ? item.label : item.ref;

        insertedChipsRef.current.add(`${item.ref}\0${effectiveLabel}`);
        if (options?.focus !== false) focusEditor(editor);

        return true;
      },
      insertText: (text, options) => {
        if (disabled || editor.readOnly || text.length === 0) {
          return false;
        }
        if (options?.typed) {
          const before = valueOf(editor).children;
          if (openComboboxTrigger(editor, text)) return true;
          if (valueOf(editor).children !== before) {
            if (options.focus !== false) focusEditor(editor);
            return true;
          }
        }
        const inserted = promptEditorInsertText(editor, text);
        if (inserted && options?.focus !== false) focusEditor(editor);
        return inserted;
      },
    }),
    [disabled, editor]
  );

  React.useLayoutEffect(() => {
    reportRef.current = report;
    onKeyDownRef.current = onKeyDown;
    completionProviderRef.current =
      typeof complete === 'function' ? complete : null;
  });

  React.useLayoutEffect(() => {
    promptStore.set({
      isKnownChip: runtimeCallbacks.isKnownChip,
      onBeforeSubmit: () => {
        flushSync(() => reportRef.current());
      },
      slots: slots ?? EMPTY_SLOTS,
    });
  }, [promptStore, runtimeCallbacks.isKnownChip, slots]);

  React.useLayoutEffect(() => {
    liveMarkdownSetMode(editor, markdownReveal ? 'live' : 'source');
  }, [editor, markdownReveal]);

  const canSyncCopilot = () => {
    copilotStore.set({
      completeOptions:
        typeof complete === 'function'
          ? providerCompleteOptions
          : (complete ?? NOOP_COPILOT_COMPLETE),
      debounceDelay: completionDebounceMs,
    });
    if (!complete) {
      copilotStop(editor);
      copilotReject(editor);
    }
  };
  React.useLayoutEffect(canSyncCopilot, [
    complete,
    completionDebounceMs,
    copilotStore,
    editor,
    providerCompleteOptions,
  ]);

  React.useLayoutEffect(() => {
    if (value === undefined) return;
    promptEditorSyncValue(editor, value);
  });

  return {
    editor,
    onKeyDownRef,
    report,
    reportRef,
    runtimeCallbacks,
  };
}
