'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import {
  property,
  type Value,
  nodesFind,
  SetNodes,
  schemaContribution,
} from 'platejs';
import {
  type EditorElementProps,
  definePlugin,
  EditorElement,
  EditorRoot,
  useCreateEditor,
  useEditorHistory,
  useEditorSelector,
  useForeignSurface,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FloatingToolbarKit } from '@/registry/components/editor/floating-toolbar-buttons';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';

import { editableVoidsValue } from './values/editable-voids-value';

const RISKS = [
  { label: 'Low', value: 'low' },
  { label: 'Medium', value: 'medium' },
  { label: 'High', value: 'high' },
] as const;

const TextKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...LinkKit,
  ...FloatingToolbarKit,
];

export const EditableVoidPlugin = definePlugin({
  key: 'editableVoid',
  build() {
    return [
      schemaContribution(
        {
          element: {
            properties: {
              approved: property.boolean(),
              approvedAt: property.string(),
              owner: property.string(),
              question: property.string(),
              rationale: property.json<Value>(),
              risk: property.enum(['low', 'medium', 'high']),
            },
            void: 'block',
          },
        },
        'editableVoid'
      ),
    ];
  },
});

export function EditableVoidElement({
  children,
  ...props
}: EditorElementProps<typeof EditableVoidPlugin>) {
  const { editor, element } = props;
  const { approved, approvedAt, owner = '', question, risk } = element;
  const id = React.useId();
  const questionId = `${id}-question`;
  const ownerId = `${id}-owner`;
  const riskLabelId = `${id}-risk`;
  const rationaleLabelId = `${id}-rationale`;

  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
    // Arrow keys bubble up from the nested editor and must not leave the card.
    onExit: () => true,
    undo: { focusPolicy: 'preserve', mode: 'host' },
  });
  const rationaleEditor = useCreateEditor({
    initialValue: element.rationale,
    plugins: TextKit,
  });

  return (
    // Firefox mishandles some input types inside a contentEditable parent.
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
    >
      <div
        {...surfaceProps}
        ref={attach}
        aria-labelledby={questionId}
        className="my-3 rounded-lg border bg-card text-card-foreground shadow-xs"
        data-editor-root-chrome-ignore="true"
        role="group"
      >
        <div className="flex items-start justify-between gap-3 px-4 pt-4">
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted-foreground uppercase">
              Decision
            </div>
            <div
              className="mt-1 text-lg leading-snug font-semibold text-balance"
              id={questionId}
            >
              {question}
            </div>
          </div>
          <Badge
            className={
              approved
                ? 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'text-muted-foreground'
            }
            variant="outline"
          >
            {approved && <CheckIcon />}
            {approved ? 'Approved' : 'Pending'}
          </Badge>
        </div>

        <div className="grid gap-4 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={ownerId}>Owner</Label>
              <Input
                autoComplete="off"
                className="h-11 text-base sm:h-9 sm:text-sm"
                id={ownerId}
                placeholder="Add an owner"
                value={owner}
                onChange={(event) => {
                  editor.update((tx) => {
                    tx.run(SetNodes, {
                      options: { at: element },
                      props: { owner: event.target.value },
                    });
                  });
                }}
              />
            </div>
            <div className="grid gap-2">
              <Label id={riskLabelId}>Risk</Label>
              <RadioGroup
                aria-labelledby={riskLabelId}
                className="grid-cols-3 gap-0 rounded-md bg-muted p-0.5"
                value={risk}
                onValueChange={(value) => {
                  const next = RISKS.find((option) => option.value === value);

                  if (!next) return;

                  editor.update({ history: 'new-batch' }, (tx) => {
                    tx.run(SetNodes, {
                      options: { at: element },
                      props: { risk: next.value },
                    });
                  });
                }}
              >
                {RISKS.map(({ label, value }) => (
                  <Label
                    key={value}
                    className={cn(
                      'relative h-11 cursor-pointer justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50 sm:h-8',
                      risk === value &&
                        'bg-background text-foreground shadow-xs'
                    )}
                  >
                    <RadioGroupItem className="sr-only" value={value} />
                    {label}
                  </Label>
                ))}
              </RadioGroup>
            </div>
          </div>

          <div className="grid gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <Label id={rationaleLabelId}>Rationale</Label>
              <span className="text-xs text-muted-foreground">
                Nested editor · select text to format
              </span>
            </div>
            <EditorRoot
              editor={rationaleEditor}
              onValueChange={({ value }) => {
                editor.update({ history: 'skip' }, (tx) => {
                  tx.run(SetNodes, {
                    options: { at: element },
                    props: { rationale: value },
                  });
                });
              }}
            >
              <EditorFrame className="h-auto rounded-md border border-input bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                <EditorContainer>
                  <Editor
                    aria-labelledby={rationaleLabelId}
                    className="min-h-24 px-3 py-2 text-base sm:text-sm"
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {approved
              ? `Approved by ${owner.trim() || 'owner'}, ${approvedAt}`
              : 'Awaiting sign-off'}
          </span>
          <Button
            className="h-11 w-full sm:h-9 sm:w-auto"
            variant={approved ? 'outline' : 'default'}
            onClick={() => {
              editor.update({ history: 'new-batch' }, (tx) => {
                tx.run(SetNodes, {
                  options: { at: element },
                  props: {
                    approved: !approved,
                    approvedAt: approved ? undefined : 'just now',
                  },
                });
              });
            }}
          >
            {approved ? 'Reopen' : 'Approve launch'}
          </Button>
        </div>
      </div>
      {children}
    </EditorElement>
  );
}

function DecisionBar() {
  const { canRedo, canUndo, redo, undo } = useEditorHistory({
    focusPolicy: 'preserve',
  });
  const status = useEditorSelector(
    (editor) => {
      const decision = nodesFind(editor, {
        at: [],
        type: EditableVoidPlugin,
      });

      if (!decision) return 'Removed';

      return decision[0].approved === true ? 'Approved' : 'Pending';
    },
    { dependsOn: 'document' }
  );

  return (
    <div
      className="shrink-0 border-b bg-muted/30"
      data-slot="editable-voids-bar"
    >
      <div className="flex items-center justify-between gap-3 px-3 py-1.5 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            aria-hidden
            className={cn(
              'size-2 shrink-0 rounded-full border border-muted-foreground',
              status === 'Approved' && 'border-primary bg-primary'
            )}
          />
          <span className="truncate font-medium" role="status">
            Decision · {status}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            className="h-11 sm:h-8"
            disabled={!canUndo}
            size="sm"
            variant="ghost"
            onClick={undo}
            onMouseDown={(event) => event.preventDefault()}
          >
            Undo
          </Button>
          <Button
            className="h-11 sm:h-8"
            disabled={!canRedo}
            size="sm"
            variant="ghost"
            onClick={redo}
            onMouseDown={(event) => event.preventDefault()}
          >
            Redo
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function EditableVoidsDemo() {
  const editor = useCreateEditor({
    initialValue: editableVoidsValue,
    plugins: [
      ...TextKit,
      EditableVoidPlugin,
      nodeView({
        component: EditableVoidElement,
        hydrate: 'eager',
        type: EditableVoidPlugin.key,
      }),
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame>
        <DecisionBar />
        <EditorContainer>
          <Editor
            aria-label="Launch review"
            className="pb-16 max-lg:pointer-coarse:pe-3 [&_h1]:mt-3 sm:[&_h1]:mt-6"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
