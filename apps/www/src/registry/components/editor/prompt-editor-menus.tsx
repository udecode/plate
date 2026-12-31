'use client';

import { PinIcon } from 'lucide-react';
import {
  allBlocks,
  type Anchor,
  deleteRange,
  type Editor,
  ends,
  insertText,
  mentionInsert,
  point,
  rootsReplace,
  select,
  selectionOf,
  span,
  type Span,
  valueOf,
} from 'platejs';
import { isCurrencySkillQuery } from 'platejs/agent/prompt';
import {
  focusEditor,
  isComposingKeyEvent,
  resolveRangeRect,
} from 'platejs/dom';
import {
  defaultParseValue,
  defaultSerializeValue,
} from 'platejs/labs/prompt-editor';
import { isLiveMarkdownCodeContext } from 'platejs/markdown';
import {
  type ComboboxCompletion,
  getActiveCombobox,
  type SlotProps,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { CommandArgumentPopover } from './command-argument-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';
import { handleMentionSubmenuKeyDown } from './mention';
import {
  PromptCommandOptions,
  PromptEditorOptions,
  PromptRefOptions,
} from './prompt-editor-source-menus';
import {
  EMPTY_PINNED_SKILLS,
  EMPTY_SKILLS,
  MENTION_PREVIOUS_CHAR_PATTERN,
  type PromptCommand,
  type PromptCommandRunContext,
  PromptEditorRuntimeContext,
  type PromptSkill,
  REF_QUERY_PATTERN,
  SKILL_TRIGGERS,
} from './prompt-editor-types';

const isCodeSelection = (ed: Editor) => {
  const sel = selectionOf(ed);
  const start =
    sel?.kind === 'text'
      ? sel.range.anchor.pos <= sel.range.focus.pos
        ? sel.range.anchor
        : sel.range.focus
      : undefined;

  return isLiveMarkdownCodeContext(ed, start);
};

type PendingPromptCommand = {
  anchor: Anchor;
  anchorRect: DOMRect;
  command: PromptCommand;
  inlineArg: string;
};

export function PromptEditorCombobox({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const editor = useEditor();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const menuPlacement = runtime?.menuPlacement ?? 'bottom';
  const [drillState, setDrillState] = React.useState<{
    anchorKey: string;
    sourceId: string;
  } | null>(null);
  const activeSourceRef = React.useRef<string | null>(null);
  const drillSourceRef = React.useRef<((sourceId: string) => void) | null>(
    null
  );
  const queryRef = React.useRef('');
  const [pendingCommand, setPendingCommand] =
    React.useState<PendingPromptCommand | null>(null);
  const pendingCommandRef = React.useRef<PendingPromptCommand | null>(null);

  React.useLayoutEffect(() => {
    pendingCommandRef.current = pendingCommand;
  });

  const createCommandSelect = React.useCallback(
    (
      command: PromptCommand,
      args: Record<string, string> = {}
    ): ComboboxCompletion =>
      (tx) => {
        const context: PromptCommandRunContext = {
          args,
          insertMention: (item) => {
            mentionInsert(tx, item, { trailingSpace: true });
          },
          insertText: (text) => {
            insertText(tx, text);
          },
          message: defaultSerializeValue(valueOf(tx).children, editor),
          setMessage: (next) => {
            rootsReplace(tx, undefined, defaultParseValue(next, editor));
            const last = allBlocks(tx).at(-1);
            if (last) select(tx, point(last.end, last.root));
          },
        };

        command.onRun(context);
      },
    [editor]
  );

  const runParameterizedCommand = React.useCallback(
    (
      command: PromptCommand,
      args: Record<string, string>,
      deleteAnchor: Anchor
    ) => {
      const located = editor.doc.locate(deleteAnchor);
      const range =
        located.deleted.length > 0 ? null : (located.pieces[0] ?? null);

      if (!range || editor.readOnly) return;

      const startPos = Math.min(range.anchor.pos, range.focus.pos);
      const { root } = ends(range);

      editor.update((tx) => {
        deleteRange(tx, range);
        select(tx, span(startPos, startPos, root));
        createCommandSelect(command, args)(tx);
      });
      focusEditor(editor);
    },
    [createCommandSelect, editor]
  );

  const openParameterizedCommand = (
    command: PromptCommand,
    matchRange: Span,
    inlineArg: string
  ) => {
    const caretRect =
      resolveRangeRect(editor, matchRange) ??
      editableRef.current?.getBoundingClientRect() ??
      new DOMRect(0, 0, 0, 0);
    const anchor = editor.doc.anchor(matchRange);

    setPendingCommand({ anchor, anchorRect: caretRect, command, inlineArg });
  };

  const cancelPendingCommand = React.useCallback(() => {
    setPendingCommand(null);
    focusEditor(editor);
  }, [editor]);

  const hasItems = Boolean(runtime?.items.length || runtime?.sources.length);
  const hasCommands = Boolean(runtime?.commands.length);
  const hasSkills = Boolean(runtime?.skills.length);
  const hasRefSources = Boolean(runtime?.refSources.length);

  return (
    <>
      <InlineCombobox
        editableRef={editableRef}
        trigger="@"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={(ed) => hasItems && !isCodeSelection(ed)}
        onKeyDown={(event) =>
          handleMentionSubmenuKeyDown({
            activeSourceId: activeSourceRef.current,
            editable: editableRef.current,
            editor,
            event,
            onDrillSource: (sourceId) => drillSourceRef.current?.(sourceId),
            onExitSubmenu: () => setDrillState(null),
            query: queryRef.current,
          })
        }
      >
        <PromptEditorOptions
          activeSourceRef={activeSourceRef}
          drillSourceRef={drillSourceRef}
          drillState={drillState}
          queryRef={queryRef}
          setDrillState={setDrillState}
        />
      </InlineCombobox>

      <InlineCombobox
        editableRef={editableRef}
        maxQueryLength={200}
        trigger="/"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={(ed) => hasCommands && !isCodeSelection(ed)}
      >
        <PromptCommandOptions
          createCommandSelect={createCommandSelect}
          onOpenParameterized={openParameterizedCommand}
        />
      </InlineCombobox>

      <InlineCombobox
        editableRef={editableRef}
        trigger={SKILL_TRIGGERS}
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={(ed) => hasSkills && !isCodeSelection(ed)}
      >
        <PromptSkillOptions editableRef={editableRef} />
      </InlineCombobox>

      <InlineCombobox
        editableRef={editableRef}
        queryPattern={REF_QUERY_PATTERN}
        trigger="#"
        triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
        triggerQuery={(ed) => hasRefSources && !isCodeSelection(ed)}
      >
        <PromptRefOptions />
      </InlineCombobox>

      {pendingCommand?.command.arguments ? (
        <CommandArgumentPopover
          anchorRect={pendingCommand.anchorRect}
          arguments={pendingCommand.command.arguments}
          description={pendingCommand.command.description}
          inlineArg={pendingCommand.inlineArg}
          open={true}
          side={menuPlacement}
          title={pendingCommand.command.label}
          onCancel={cancelPendingCommand}
          onSubmit={(values) => {
            const current = pendingCommand;

            setPendingCommand(null);
            runParameterizedCommand(current.command, values, current.anchor);
          }}
        />
      ) : null}
    </>
  );
}

function PromptSkillOptions({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) {
  const editor = useEditor();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const skills = runtime?.skills ?? EMPTY_SKILLS;
  const pinnedSkills = runtime?.pinnedSkills ?? EMPTY_PINNED_SKILLS;
  const onPinSkill = runtime?.onPinSkill;
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const isCurrency = isCurrencySkillQuery(query);

  React.useLayoutEffect(() => {
    if (match && isCurrency) dismiss();
  }, [dismiss, isCurrency, match]);

  const matchedSkills = React.useMemo(() => {
    if (isCurrency) return EMPTY_SKILLS;

    return rankOptions(
      skills.map((skill) => ({
        ...skill,
        keywords: [
          skill.name,
          ...(skill.description ? [skill.description] : []),
          ...(skill.group ? [skill.group] : []),
          ...(skill.keywords ?? []),
        ],
      })),
      query
    ).slice(0, 30);
  }, [isCurrency, query, skills]);

  const pinSkillAtMatch = React.useCallback(
    (skill: PromptSkill) => {
      if (!match || !onPinSkill) return;

      const { range } = match;
      const startPos = Math.min(range.anchor.pos, range.focus.pos);

      editor.update((tx) => {
        deleteRange(tx, range);
        select(tx, span(startPos, startPos, ends(range).root));
      });
      dismiss();
      onPinSkill(skill);
      focusEditor(editor);
    },
    [dismiss, editor, match, onPinSkill]
  );

  const onPinAtMatch = React.useEffectEvent(pinSkillAtMatch);

  // Capture-phase Alt+Enter intercepts skill pinning before ComboboxOwner
  // ignores modified keys or PromptEditorPlugin.shortcuts.send runs.
  React.useEffect(() => {
    const editable = editableRef.current;

    if (
      !editable ||
      !match ||
      isCurrency ||
      !onPinSkill ||
      matchedSkills.length === 0
    ) {
      return undefined;
    }

    const doc = editable.ownerDocument;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (
        isComposingKeyEvent(event) ||
        event.key !== 'Enter' ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      if (
        !(event.target instanceof (doc.defaultView?.Node ?? Node)) ||
        !editable.contains(event.target)
      ) {
        return;
      }

      const activeSkillName = getActiveCombobox(editor)?.activeValue;
      const targetSkill =
        (activeSkillName
          ? matchedSkills.find((s) => s.name === activeSkillName)
          : undefined) ?? matchedSkills[0];

      if (!targetSkill) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onPinAtMatch(targetSkill);
    };

    doc.addEventListener('keydown', onCaptureKeyDown, true);

    return () => {
      doc.removeEventListener('keydown', onCaptureKeyDown, true);
    };
  }, [editableRef, editor, isCurrency, match, matchedSkills, onPinSkill]);

  if (isCurrency) return null;

  const comboboxPlacement =
    runtime?.menuPlacement === 'top' ? 'top-start' : 'bottom-start';

  return (
    <InlineComboboxContent className="my-1.5" placement={comboboxPlacement}>
      <InlineComboboxEmpty>No skills</InlineComboboxEmpty>
      <InlineComboboxGroup>
        <InlineComboboxGroupLabel>Skills &amp; Modes</InlineComboboxGroupLabel>
        {matchedSkills.map((skill) => {
          const isPinned = pinnedSkills.includes(skill.name);

          return (
            <InlineComboboxItem
              key={skill.name}
              className="h-auto items-center gap-2 py-1.5"
              value={skill.name}
              onSelect={(tx) => {
                mentionInsert(
                  tx,
                  {
                    kind: 'skill',
                    label: skill.label,
                    ref: `skill:${skill.name}`,
                  },
                  { trailingSpace: true }
                );
                if (skill.template) insertText(tx, skill.template);
              }}
            >
              {skill.icon ? (
                <span className="shrink-0 text-muted-foreground">
                  {skill.icon}
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">${skill.label}</span>
                  {isPinned ? (
                    <span className="rounded bg-primary/15 px-1 py-0.5 text-xs font-medium text-foreground">
                      Pinned
                    </span>
                  ) : null}
                </div>
                {skill.description ? (
                  <div className="line-clamp-2 text-xs leading-snug whitespace-normal text-muted-foreground">
                    {skill.description}
                  </div>
                ) : null}
              </div>
              {onPinSkill ? (
                <button
                  aria-label={`Pin ${skill.label}`}
                  className="extend-touch-target ms-auto inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  title="Pin as Custom Mode (Alt+Enter)"
                  type="button"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    pinSkillAtMatch(skill);
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                >
                  <PinIcon className="size-3.5" />
                </button>
              ) : null}
            </InlineComboboxItem>
          );
        })}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}
