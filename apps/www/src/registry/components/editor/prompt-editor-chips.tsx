'use client';

import { PencilIcon, QuoteIcon, XIcon } from 'lucide-react';
import {
  type Descendant,
  focusEditor,
  isTextNode,
  nodesGet,
  nodesPath,
  nodesRemove,
  nodeText,
  pointsAfter,
  selectionSet,
} from 'platejs';
import {
  promptChipPrefix,
  promptCiteLabel,
  resolvePromptChipKind,
} from 'platejs/ai/prompt';
import { CopilotPlugin } from 'platejs/ai/react';
import type { MentionPlugin } from 'platejs/mention';
import {
  PROMPT_CITE_TYPE,
  type PromptCiteElement as PromptCiteNode,
  promptEditorRemoveCite,
  promptEditorUpdateCiteComment,
} from 'platejs/prompt-editor';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { MentionElement } from './mention';
import { PromptCiteCommentPopover } from './prompt-cite';
import { findPromptCiteSourceAnchor } from './prompt-cite-dom';
import {
  type PromptEditorCallbacks,
  PromptEditorRuntimeContext,
} from './prompt-editor-types';
import {
  PROMPT_COMPOSER_CHIP_BASE_CLASS,
  PromptCiteChipShell,
} from './prompt-token-chip';

export function PromptGhostText() {
  const suggestionNodes = usePluginStore(CopilotPlugin, 'suggestionNodes');

  if (suggestionNodes.length === 0) return null;

  const text = (suggestionNodes as readonly Descendant[])
    .map((node) => nodeText(node))
    .join('');

  if (!text) return null;

  return (
    <span
      className="pointer-events-none text-muted-foreground/70 select-none"
      contentEditable={false}
      data-copilot-ghost=""
      data-slot="prompt-ghost-text"
    >
      {text}
    </span>
  );
}

export const PromptCitePlugin = toReactPlugin(
  definePlugin({
    build: () => [],
    key: PROMPT_CITE_TYPE,
  })
);

export function PromptCiteElement(props: EditorElementProps<PromptCiteNode>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const [chipElement, setChipElement] = React.useState<HTMLSpanElement | null>(
    null
  );
  const { cite } = props.element;
  const citeKey = props.element.citeKey ?? '';
  const openTarget =
    runtime && citeKey && runtime.openCiteComment?.citeKey === citeKey
      ? runtime.openCiteComment
      : null;

  const focusAfterChip = () => {
    if (editor.state.readOnly) return;

    const path = nodesPath(editor, props.element);

    if (path) {
      editor.update({ history: 'skip' }, (tx) => {
        const after = pointsAfter(tx, path);

        if (!after) return;

        const nextNode = nodesGet(tx, after.path)?.[0];
        const nextText = isTextNode(nextNode) ? nextNode.text : '';
        const targetPoint =
          nextText.startsWith(' ') && after.offset === 0
            ? { offset: 1, path: after.path }
            : after;

        selectionSet(tx, { anchor: targetPoint, focus: targetPoint });
      });
    }
    focusEditor(editor);
  };

  const removeChip = (removeSurrounding?: {
    addedLeadingSpace: boolean;
    addedTrailingSpace: boolean;
  }) => {
    if (promptEditorRemoveCite(editor, props.element, removeSurrounding)) {
      focusEditor(editor);
    }
  };

  const saveComment = (comment: string) => {
    promptEditorUpdateCiteComment(editor, props.element, comment);
  };

  const label = promptCiteLabel(cite, 40);
  const resolvedSourceAnchor =
    openTarget?.sourceAnchor ??
    (openTarget
      ? (findPromptCiteSourceAnchor(
          runtime?.citeContainerRef?.current ?? null,
          cite
        ) ?? undefined)
      : undefined);

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected mx-0.5 inline-block max-w-[min(18rem,calc(100%-0.25rem))] align-baseline"
    >
      <PromptCiteChipShell
        ref={setChipElement}
        hasComment={Boolean(cite.comment)}
        sourceKind={cite.source}
      >
        <button
          aria-label={`Jump to cited text: ${label}`}
          className="inline-flex min-w-0 items-baseline gap-1 rounded-xs text-start text-inherit outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          data-slot="prompt-cite-jump"
          title={cite.text}
          type="button"
          onClick={() => runtime?.onJumpToCite?.(cite)}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <QuoteIcon
            aria-hidden
            className="size-3 shrink-0 self-center text-muted-foreground"
          />
          <span className="min-w-0 truncate overflow-clip">{label}</span>
        </button>
        {readOnly ? null : (
          <>
            <button
              aria-label={
                cite.comment
                  ? 'Edit citation comment'
                  : 'Add comment to citation'
              }
              className="extend-touch-target inline-flex size-4 shrink-0 items-center justify-center self-center rounded-xs text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              data-slot="prompt-cite-comment-trigger"
              title={cite.comment ? 'Edit comment' : 'Add comment'}
              type="button"
              onClick={() => {
                runtime?.setOpenCiteComment((current) =>
                  current?.citeKey === citeKey ? null : { citeKey }
                );
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <PencilIcon className="size-2.5" />
            </button>
            <button
              aria-label="Remove citation"
              className="extend-touch-target inline-flex size-4 shrink-0 items-center justify-center self-center rounded-xs text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              data-slot="prompt-cite-remove"
              title="Remove citation"
              type="button"
              onClick={() => {
                if (openTarget) runtime?.setOpenCiteComment(null);
                removeChip();
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <XIcon className="size-3" />
            </button>
          </>
        )}
      </PromptCiteChipShell>
      {openTarget ? (
        <PromptCiteCommentPopover
          key={`${citeKey}:${cite.comment ?? ''}`}
          chipElement={chipElement}
          cite={cite}
          open
          sourceAnchor={resolvedSourceAnchor}
          onCancel={() => {
            const removeSpec = openTarget.removeOnCancel;

            runtime?.setOpenCiteComment(null);
            if (removeSpec) {
              removeChip(removeSpec);
            } else {
              focusAfterChip();
            }
          }}
          onClose={() => {
            runtime?.setOpenCiteComment(null);
            focusAfterChip();
          }}
          onSave={saveComment}
          onSaveAndSend={(comment) => {
            saveComment(comment);
            runtime?.setOpenCiteComment(null);
            runtime?.onSubmitCiteAndSend();
          }}
        />
      ) : null}
      {props.children}
    </EditorElement>
  );
}

const resolvePromptChipIcon = (
  runtime: PromptEditorCallbacks | null,
  ref: string,
  group: string | undefined,
  kind?: unknown
) => {
  if (!runtime) return undefined;
  if (resolvePromptChipKind(ref, kind) === 'skill') {
    return runtime.skills.find((skill) => `skill:${skill.name}` === ref)?.icon;
  }

  return [...runtime.sources, ...runtime.refSources].find(
    (source) =>
      source.label === group || source.items?.some((entry) => entry.ref === ref)
  )?.icon;
};

export function PromptMentionElement(
  props: EditorElementProps<typeof MentionPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const runtime = React.useContext(PromptEditorRuntimeContext);
  const item = runtime?.findChipItem(props.element.ref);
  const chipKind = resolvePromptChipKind(props.element.ref, props.element.kind);
  const chipPrefix = promptChipPrefix(chipKind);
  const icon = resolvePromptChipIcon(
    runtime,
    props.element.ref,
    item?.group,
    props.element.kind
  );
  const hasPreview = Boolean(
    item?.preview ||
    item?.description ||
    item?.group ||
    runtime?.loadChipPreview
  );

  const removeChip = (close: () => void) => {
    close();
    if (editor.state.readOnly) return;

    const path = nodesPath(editor, props.element);

    if (path) {
      editor.update((tx) => {
        nodesRemove(tx, { at: path });
      });
    }
    focusEditor(editor);
  };

  const previewDescription =
    item?.description &&
    !(
      item.preview &&
      item.group &&
      item.group.toLowerCase() === `${item.description.toLowerCase()}s`
    )
      ? item.description
      : undefined;

  return (
    <MentionElement
      {...props}
      className={PROMPT_COMPOSER_CHIP_BASE_CLASS}
      icon={icon}
      loadPreview={runtime?.loadChipPreview}
      prefix={chipPrefix}
      previewTrigger="click"
      renderPreview={
        hasPreview
          ? (element, { close }) => (
              <div className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {item?.group ? (
                      <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        {item.group}
                      </div>
                    ) : null}
                    <div className="truncate text-sm font-medium text-foreground">
                      {element.label ?? element.ref}
                    </div>
                  </div>
                  {readOnly ? null : (
                    <button
                      aria-label={`Remove ${element.label ?? element.ref}`}
                      className="extend-touch-target inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      type="button"
                      onClick={() => removeChip(close)}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  )}
                </div>
                {previewDescription ? (
                  <p className="text-xs [overflow-wrap:anywhere] break-words text-muted-foreground">
                    {previewDescription}
                  </p>
                ) : null}
                {item?.preview ? (
                  <div className="max-h-36 overflow-auto rounded-md bg-muted/60 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
                    {item.preview}
                  </div>
                ) : null}
              </div>
            )
          : undefined
      }
    />
  );
}
