'use client';

import { cn } from 'cn';
import {
  blockOf,
  BulletedListRules,
  definePlugin,
  HeadingPlugin,
  InsertBreak,
  isElementNode,
  ListPlugin,
  type NodeJSON,
  type NodeKey,
  override,
  ParagraphPlugin,
  PLUGINS,
  setProps,
  TaskListRules,
} from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { MarkdownKit } from '@/registry/components/editor/markdown';

import { optionIdOf } from './editable-ai-reply-model';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type MarkdownProjectionContextValue = Readonly<{
  pulsedIds: ReadonlySet<string>;
}>;

export const MarkdownProjectionContext =
  React.createContext<MarkdownProjectionContextValue>({
    pulsedIds: new Set(),
  });

type ProjectionWrapperProps = EditorElementProps;

const LINE_CLASS =
  'relative flex min-h-9 items-center border-b border-border/60 pe-4 font-mono text-sm leading-5 transition-colors duration-150 md:min-h-[clamp(2.75rem,8vh,6rem)] md:pe-5 md:text-[15px] md:leading-6 lg:text-[17px]';

/**
 * Ensures pressing Enter inside a task item always starts the new trailing
 * row unchecked (`checked: false`) while preserving `listType: 'task'`.
 */
export const EditableTaskContinuationPlugin = definePlugin({
  key: 'editableReplyTaskContinuation',
  build: () => [
    override(InsertBreak, ({ next, tx }) => {
      const beforeBlock = blockOf(tx);
      const wasTask = beforeBlock?.node.listType === 'task';

      const result = next();

      if (!wasTask || !beforeBlock) return result;

      const afterBlock = blockOf(tx);
      if (!afterBlock || afterBlock.key === beforeBlock.key) return result;

      if (
        afterBlock.node.listType === 'task' &&
        (afterBlock.node.checked === true ||
          afterBlock.node.listStyle !== 'no-strikethrough')
      ) {
        setProps(tx, afterBlock.key, {
          checked: false,
          listStyle: 'no-strikethrough',
        });
      }

      return result;
    }),
  ],
});

function useIsActiveElement(nodeKey: NodeKey): boolean {
  return useEditorSelector((editor) => blockOf(editor)?.key === nodeKey, {
    equalityFn: Object.is,
  });
}

function MarkdownHeadingRow(props: ProjectionWrapperProps) {
  const readOnly = useEditorReadOnly();
  const level =
    typeof props.element.level === 'number' ? props.element.level : 2;
  const isActive = useIsActiveElement(props.nodeKey) && !readOnly;
  const hashes = '#'.repeat(Math.min(Math.max(level, 1), 6));

  return (
    <div
      className={cn(
        LINE_CLASS,
        'ps-12 text-base font-semibold tracking-tight text-foreground md:ps-15 md:text-lg lg:ps-17 lg:text-[22px]',
        isActive && 'bg-foreground/[0.04]'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-slot="markdown-heading-row"
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute start-4 top-0 flex h-full items-center font-normal select-none transition-colors duration-150 md:start-5',
          isActive
            ? 'text-[#C82B11] dark:text-[#FF5A3D]'
            : 'text-muted-foreground'
        )}
        contentEditable={false}
      >
        {hashes}
      </span>
      <div className="min-w-0 flex-1">{props.children}</div>
    </div>
  );
}

function MarkdownTaskRow(props: ProjectionWrapperProps) {
  const readOnly = useEditorReadOnly();
  const { pulsedIds } = React.useContext(MarkdownProjectionContext);
  const optionId = optionIdOf(props.nodeKey, props.element);
  const isActive = useIsActiveElement(props.nodeKey) && !readOnly;
  const checked = props.element.checked === true;
  const isPulsed = pulsedIds.has(optionId);
  const label = nodeText(props.element).trim();
  const toggleLabel = label
    ? `${checked ? 'Uncheck' : 'Check'} ${label}`
    : checked
      ? 'Uncheck option'
      : 'Check option';

  const handleToggle = () => {
    if (readOnly || props.editor.readOnly) return;
    props.editor.update((tx) => {
      setProps(tx, props.nodeKey, { checked: !checked });
    });
  };

  return (
    <div
      className={cn(
        LINE_CLASS,
        'ps-20 md:ps-23 lg:ps-24',
        isActive && !isPulsed && 'bg-foreground/[0.04]',
        isPulsed &&
          'bg-[#E8391D]/10 ring-1 ring-inset ring-[#E8391D]/40 dark:bg-[#FF5A3D]/14 dark:ring-[#FF5A3D]/45'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-checked={checked ? 'true' : 'false'}
      data-just-toggled={isPulsed ? 'true' : undefined}
      data-option-id={optionId}
      data-slot="markdown-task-row"
    >
      <div
        className="absolute start-3 top-0 flex h-full items-center select-none md:start-4"
        contentEditable={false}
      >
        <button
          aria-checked={checked}
          aria-label={toggleLabel}
          className={cn(
            'inline-flex h-9 items-center rounded px-1 leading-none tracking-tight transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#E8391D]/70',
            readOnly
              ? 'cursor-default'
              : 'cursor-pointer hover:bg-foreground/[0.07]'
          )}
          data-checked={checked ? 'true' : 'false'}
          data-slot="markdown-task-marker"
          disabled={readOnly}
          role="checkbox"
          type="button"
          onClick={handleToggle}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        >
          <span
            className={cn(
              'transition-colors',
              isActive ? 'text-foreground/80' : 'text-muted-foreground'
            )}
          >
            * [
          </span>
          <span
            className={cn(
              'mx-px inline-flex min-w-[1.2ch] items-center justify-center rounded-[3px] px-0.5 font-bold text-[#C82B11] transition-[background-color,box-shadow] duration-200 dark:text-[#FF5A3D]',
              checked &&
                isPulsed &&
                'bg-[#E8391D]/15 shadow-[0_0_0_2px_rgba(232,57,29,0.28)] dark:bg-[#FF5A3D]/20 dark:shadow-[0_0_0_2px_rgba(255,90,61,0.34)]'
            )}
            data-slot="markdown-task-glyph"
          >
            {checked ? 'x' : '\u00A0'}
          </span>
          <span
            className={cn(
              'transition-colors',
              isActive ? 'text-foreground/80' : 'text-muted-foreground'
            )}
          >
            ]
          </span>
        </button>
      </div>
      <div className="min-w-0 flex-1 text-foreground">{props.children}</div>
    </div>
  );
}

function MarkdownBulletedRow(props: ProjectionWrapperProps) {
  const readOnly = useEditorReadOnly();
  const isActive = useIsActiveElement(props.nodeKey) && !readOnly;

  return (
    <div
      className={cn(
        LINE_CLASS,
        'ps-9 md:ps-10',
        isActive && 'bg-foreground/[0.04]'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-slot="markdown-bulleted-row"
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute start-4 top-0 flex h-full items-center select-none transition-colors md:start-5',
          isActive ? 'text-foreground/80' : 'text-muted-foreground'
        )}
        contentEditable={false}
      >
        *
      </span>
      <div className="min-w-0 flex-1 text-foreground">{props.children}</div>
    </div>
  );
}

function MarkdownParagraphRow(props: ProjectionWrapperProps) {
  return (
    <div
      className={cn(LINE_CLASS, 'ps-4 text-foreground md:ps-5')}
      data-slot="markdown-paragraph-row"
    >
      <div className="min-w-0 flex-1">{props.children}</div>
    </div>
  );
}

function MarkdownHeadingNodeView(props: EditorElementProps) {
  return (
    <EditorElement {...props}>
      <MarkdownHeadingRow {...props} />
    </EditorElement>
  );
}

function MarkdownParagraphNodeView(props: EditorElementProps) {
  return (
    <EditorElement {...props}>
      {props.element.listType === 'task' ? (
        <MarkdownTaskRow {...props} />
      ) : props.element.listType === 'bulleted' ? (
        <MarkdownBulletedRow {...props} />
      ) : (
        <MarkdownParagraphRow {...props} />
      )}
    </EditorElement>
  );
}

/**
 * Left-pane Plate plugin kit: ordinary structured task & heading AST rendered
 * as crisp editable GFM Markdown with Bear-style active syntax reveal.
 */
export const EditableAiReplyMarkdownKit = [
  ...BasicNodesKit,
  ...MarkdownKit,
  ListPlugin.configure({
    inputRules: [
      TaskListRules.markdown({ checked: false }),
      TaskListRules.markdown({ checked: true }),
      BulletedListRules.markdown({ variant: '*' }),
      BulletedListRules.markdown({ variant: '-' }),
    ],
    targetPlugins: [PLUGINS.paragraph, PLUGINS.heading],
  }),
  EditableTaskContinuationPlugin,
  nodeView({ component: MarkdownHeadingNodeView, type: HeadingPlugin.key }),
  nodeView({ component: MarkdownParagraphNodeView, type: ParagraphPlugin.key }),
] as const;

/** Right-pane Plate plugin kit: shares the exact structured AST without left wrappers. */
export const EditableAiReplyRightKit = [
  ...BasicNodesKit,
  ...MarkdownKit,
  ListPlugin.configure({
    targetPlugins: [PLUGINS.paragraph, PLUGINS.heading],
  }),
] as const;
