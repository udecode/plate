'use client';

import { cn } from 'cn';
import {
  BulletedListRules,
  InsertBreak,
  isElementNode,
  nodesGet,
  nodesSet,
  nodeText,
  override,
  PLUGINS,
  provide,
  selectionGet,
  slotFacet,
  TaskListRules,
} from 'platejs';
import {
  definePlugin,
  ListPlugin,
  type RenderNodeWrapperProps,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { MarkdownKit } from '@/registry/components/editor/markdown';

export type MarkdownProjectionContextValue = Readonly<{
  pulsedIds: ReadonlySet<string>;
}>;

export const MarkdownProjectionContext =
  React.createContext<MarkdownProjectionContextValue>({
    pulsedIds: new Set(),
  });

type ProjectionWrapperProps = RenderNodeWrapperProps<typeof ListPlugin>;

/**
 * Ensures pressing Enter inside a task item always starts the new trailing
 * row unchecked (`checked: false`) while preserving `listType: 'task'`.
 */
export const EditableTaskContinuationPlugin = definePlugin({
  key: 'editableReplyTaskContinuation',
  build: () => [
    override(InsertBreak, ({ next, tx }) => {
      const beforeSel = tx.selection();
      const beforeBlockPath =
        beforeSel?.kind === 'text' ? beforeSel.focus.path.slice(0, -1) : null;
      const beforeNode = beforeBlockPath
        ? nodesGet(tx, beforeBlockPath, beforeSel?.root)?.[0]
        : null;
      const wasTask =
        Boolean(beforeNode) &&
        isElementNode(beforeNode) &&
        beforeNode.listType === 'task';

      const result = next();

      if (!wasTask) return result;

      const afterSel = tx.selection();
      const afterBlockPath =
        afterSel?.kind === 'text' ? afterSel.focus.path.slice(0, -1) : null;

      if (!afterBlockPath || !beforeBlockPath) return result;

      const movedToNewBlock =
        afterBlockPath.length !== beforeBlockPath.length ||
        afterBlockPath.some((seg, idx) => seg !== beforeBlockPath[idx]);

      if (!movedToNewBlock) return result;

      const afterNode = nodesGet(tx, afterBlockPath, afterSel?.root)?.[0];
      if (
        afterNode &&
        isElementNode(afterNode) &&
        afterNode.listType === 'task' &&
        (afterNode.checked === true ||
          afterNode.listStyle !== 'no-strikethrough')
      ) {
        nodesSet(
          tx,
          { checked: false, listStyle: 'no-strikethrough' },
          { at: afterBlockPath, root: afterSel?.root }
        );
      }

      return result;
    }),
  ],
});

function useIsActiveElement(elementId: string | undefined): boolean {
  return useEditorSelector(
    (editor) => {
      if (!elementId) return false;
      const sel = selectionGet(editor);
      if (sel?.kind !== 'text') return false;
      const blockPath = sel.focus.path.slice(0, 1);
      const entry = nodesGet(editor, blockPath, sel.root);
      const node = entry?.[0];

      return isElementNode(node) && node.id === elementId;
    },
    { equalityFn: Object.is }
  );
}

function MarkdownHeadingRow(props: ProjectionWrapperProps) {
  const level =
    typeof props.element.level === 'number' ? props.element.level : 2;
  const elementId =
    typeof props.element.id === 'string' ? props.element.id : undefined;
  const isActive = useIsActiveElement(elementId);
  const hashes = '#'.repeat(Math.min(Math.max(level, 1), 6));

  return (
    <div
      className={cn(
        'relative flex min-h-11 items-center rounded-t-lg ps-8 pe-2 font-mono transition-colors duration-150',
        isActive && 'bg-foreground/[0.04]'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-slot="markdown-heading-row"
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute start-2 top-0 flex h-full items-center font-mono text-[15px] font-normal select-none transition-colors duration-150',
          isActive
            ? 'text-[#E8391D] dark:text-[#FF5A3D]'
            : 'text-muted-foreground/55'
        )}
        contentEditable={false}
      >
        {hashes}
      </span>
      <div className="min-w-0 flex-1 text-[15px] leading-snug font-semibold tracking-tight text-foreground">
        {props.children}
      </div>
    </div>
  );
}

function MarkdownTaskRow(props: ProjectionWrapperProps) {
  const readOnly = useEditorReadOnly();
  const { pulsedIds } = React.useContext(MarkdownProjectionContext);
  const elementId =
    typeof props.element.id === 'string' ? props.element.id : undefined;
  const isActive = useIsActiveElement(elementId);
  const checked = props.element.checked === true;
  const isPulsed = Boolean(elementId && pulsedIds.has(elementId));
  const label = nodeText(props.element).trim();
  const toggleLabel = label
    ? `${checked ? 'Uncheck' : 'Check'} ${label}`
    : checked
      ? 'Uncheck option'
      : 'Check option';

  const handleToggle = () => {
    if (readOnly || props.editor.state.readOnly) return;
    props.editor.update({ history: 'new-batch' }, (tx) => {
      nodesSet(tx, { checked: !checked }, { at: props.element });
    });
  };

  return (
    <div
      className={cn(
        'relative flex min-h-12 items-center border-t border-border/50 ps-[4.5rem] pe-2.5 font-mono text-[15px] leading-6 transition-colors duration-200',
        isActive && !isPulsed && 'bg-foreground/[0.04]',
        isPulsed &&
          'border-t-[#E8391D]/35 bg-[#E8391D]/10 ring-1 ring-inset ring-[#E8391D]/40 dark:border-t-[#FF5A3D]/40 dark:bg-[#FF5A3D]/14 dark:ring-[#FF5A3D]/45'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-checked={checked ? 'true' : 'false'}
      data-just-toggled={isPulsed ? 'true' : undefined}
      data-option-id={elementId}
      data-slot="markdown-task-row"
    >
      <div
        className="absolute start-1.5 top-0 flex h-full items-center select-none"
        contentEditable={false}
      >
        <button
          aria-checked={checked}
          aria-label={toggleLabel}
          className={cn(
            'inline-flex h-7 items-center rounded px-1 font-mono text-[15px] leading-none tracking-tight transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#E8391D]/70',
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
              isActive ? 'text-muted-foreground' : 'text-muted-foreground/65'
            )}
          >
            * [
          </span>
          <span
            className={cn(
              'mx-px inline-flex min-w-[1.2ch] items-center justify-center rounded-[3px] px-0.5 font-bold text-[#E8391D] transition-[background-color,box-shadow] duration-200 dark:text-[#FF5A3D]',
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
              isActive ? 'text-muted-foreground' : 'text-muted-foreground/65'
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
  const elementId =
    typeof props.element.id === 'string' ? props.element.id : undefined;
  const isActive = useIsActiveElement(elementId);

  return (
    <div
      className={cn(
        'relative flex min-h-12 items-center border-t border-border/50 ps-8 pe-2.5 font-mono text-[15px] leading-6 transition-colors duration-150',
        isActive && 'bg-foreground/[0.04]'
      )}
      data-active-line={isActive ? 'true' : undefined}
      data-slot="markdown-bulleted-row"
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute start-2.5 top-0 flex h-full items-center font-mono text-[15px] select-none transition-colors',
          isActive ? 'text-muted-foreground' : 'text-muted-foreground/65'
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
      className="flex min-h-11 items-center px-4 py-2 font-mono text-[15px] leading-6 text-foreground"
      data-slot="markdown-paragraph-row"
    >
      <div className="min-w-0 flex-1">{props.children}</div>
    </div>
  );
}

const MarkdownProjectionWrapper = (props: ProjectionWrapperProps) => {
  if (props.element.type === 'heading') {
    return function MarkdownHeadingProjection(
      innerProps: ProjectionWrapperProps
    ) {
      return <MarkdownHeadingRow {...innerProps} />;
    };
  }

  if (props.element.listType === 'task') {
    return function MarkdownTaskProjection(innerProps: ProjectionWrapperProps) {
      return <MarkdownTaskRow {...innerProps} />;
    };
  }

  if (props.element.listType === 'bulleted') {
    return function MarkdownBulletedProjection(
      innerProps: ProjectionWrapperProps
    ) {
      return <MarkdownBulletedRow {...innerProps} />;
    };
  }

  if (props.element.type === 'paragraph') {
    return function MarkdownParagraphProjection(
      innerProps: ProjectionWrapperProps
    ) {
      return <MarkdownParagraphRow {...innerProps} />;
    };
  }

  return undefined;
};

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
  provide(slotFacet, {
    component: MarkdownProjectionWrapper,
    name: 'wrapNodeChildren',
    pluginKey: ListPlugin.key,
  }),
] as const;

/** Right-pane Plate plugin kit: shares the exact structured AST without left wrappers. */
export const EditableAiReplyRightKit = [
  ...BasicNodesKit,
  ...MarkdownKit,
  ListPlugin.configure({
    targetPlugins: [PLUGINS.paragraph, PLUGINS.heading],
  }),
] as const;
