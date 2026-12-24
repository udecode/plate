'use client';

import { cn } from 'cn';
import { PenLineIcon, ShieldCheckIcon } from 'lucide-react';
import {
  blocksInsert,
  type CanTransaction,
  childrenGet,
  type ElementNode,
  focusEditor,
  getEditableElement,
  nodeSchema,
  nodeText,
  pathNext,
  pointsStart,
  property,
  rangesGet,
  selectionSet,
  TrailingBlockPlugin,
} from 'platejs';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  ParagraphPlugin,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { SlashPlugin } from '@/registry/components/editor/slash';

const SIGNATURES = [
  { date: 'Dec 24, 2026', name: 'Maya Lin', role: 'Staff Engineer' },
  { date: 'Dec 24, 2026', name: 'Elena Rostova', role: 'Release Lead' },
  { date: 'Dec 24, 2026', name: 'Tomás Herrera', role: 'QA Lead' },
];

const APPROVALS = [
  { approvedAt: 'Dec 24, 2026 · 14:32 UTC', team: 'Security & Release' },
  { approvedAt: 'Dec 24, 2026 · 14:47 UTC', team: 'Payments Platform' },
];

const SELECTED_RING =
  'ring-offset-card in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-ring in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-offset-2';

type SignatureElementNode = ElementNode & {
  readonly date: string;
  readonly name: string;
  readonly role: string;
  readonly type: 'signoff_signature';
};

type StampElementNode = ElementNode & {
  readonly approvedAt: string;
  readonly team: string;
  readonly type: 'signoff_stamp';
};

const SignaturePlugin = definePlugin({
  build: () => [
    nodeSchema(
      {
        blockContent: true,
        properties: {
          date: property.string(),
          name: property.string(),
          role: property.string(),
        },
        type: 'signoff_signature',
        void: true,
      },
      'signoffSignature'
    ),
  ],
  key: 'signoffSignature',
});

const StampPlugin = definePlugin({
  build: () => [
    nodeSchema(
      {
        blockContent: true,
        properties: {
          approvedAt: property.string(),
          team: property.string(),
        },
        type: 'signoff_stamp',
        void: true,
      },
      'signoffStamp'
    ),
  ],
  key: 'signoffStamp',
});

function SignatureElement(props: EditorElementProps<SignatureElementNode>) {
  const { date, name, role } = props.element;

  return (
    <EditorElement {...props} className="group/selected py-2">
      <div
        className={cn('max-w-sm cursor-default rounded-sm', SELECTED_RING)}
        contentEditable={false}
      >
        <div className="px-0.5 pb-1 font-serif text-[1.75rem] leading-tight tracking-tight italic">
          {name}
        </div>
        <div className="flex items-baseline justify-between gap-3 border-t border-foreground/25 px-0.5 pt-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            <span className="font-medium text-foreground">{name}</span>, {role}
          </span>
          <span className="shrink-0 tabular-nums">{date}</span>
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

function StampElement(props: EditorElementProps<StampElementNode>) {
  const { approvedAt, team } = props.element;

  return (
    <EditorElement {...props} className="group/selected py-2">
      <div
        className={cn(
          'flex w-fit max-w-full cursor-default items-center gap-2.5 rounded-lg border border-emerald-600/30 bg-emerald-500/5 py-2 pr-3.5 pl-2.5 dark:border-emerald-400/25 dark:bg-emerald-400/10',
          SELECTED_RING
        )}
        contentEditable={false}
      >
        <ShieldCheckIcon
          aria-hidden
          className="size-6 shrink-0 stroke-[1.75] text-emerald-600 dark:text-emerald-400"
        />
        <div className="min-w-0">
          <div className="truncate text-sm/5 font-medium">
            <span className="text-emerald-700 dark:text-emerald-300">
              Approved
            </span>{' '}
            by {team}
          </div>
          <div className="truncate text-xs text-muted-foreground tabular-nums">
            {approvedAt}
          </div>
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

function SignOffParagraph(props: EditorElementProps<typeof ParagraphPlugin>) {
  const isLast = useEditorSelector(
    (editor) => childrenGet(editor).at(-1) === props.element,
    { dependsOn: 'document' }
  );

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-placeholder':
          isLast && !nodeText(props.element)
            ? 'Type / to sign or approve'
            : undefined,
      }}
      className="py-1 data-placeholder:before:pointer-events-none data-placeholder:before:absolute data-placeholder:before:text-muted-foreground data-placeholder:has-[br]:before:content-[attr(data-placeholder)] print:data-placeholder:before:hidden"
    />
  );
}

const paragraph = (text = ''): ElementNode => ({
  children: [{ text }],
  type: 'paragraph',
});

const heading = (level: number, text: string): ElementNode => ({
  children: [{ text }],
  level,
  type: 'heading',
});

/** Inserts the next unused record as a block and moves the caret below it. */
const insertNext = (
  tx: CanTransaction,
  type: string,
  records: ReadonlyArray<Readonly<Record<string, string>>>
) => {
  const used = childrenGet(tx).filter((node) => node.type === type).length;
  const path = blocksInsert(
    tx,
    { ...records[used % records.length], children: [{ text: '' }], type },
    { replaceEmpty: true }
  );
  if (!Array.isArray(path)) return false;

  const below = pathNext(path);
  if (!pointsStart(tx, below)) blocksInsert(tx, paragraph(), { at: below });
  selectionSet(tx, pointsStart(tx, below));
  return true;
};

export default function SlashCommandItemsDemo() {
  const editor = useCreateEditor({
    initialValue: [
      heading(2, 'v2.4 Production Release'),
      paragraph('Atlas Payments · Dec 24, 2026 · Maya\u00A0Lin'),
      paragraph(
        'v2.4 moves card settlement to the new ledger and retires the nightly batch job. Refunds and payouts keep their current path.'
      ),
      paragraph(
        'Migration checks passed on staging and the 5% canary. Zero open P1 blockers, and rollback takes one deploy.'
      ),
      heading(3, 'Sign-off'),
      {
        ...SIGNATURES[0],
        children: [{ text: '' }],
        type: 'signoff_signature',
      },
      paragraph(),
    ],
    plugins: [
      ...BasicBlocksKit,
      ParagraphPlugin.configure({ component: SignOffParagraph }),
      TrailingBlockPlugin,
      SignaturePlugin.configure({ component: SignatureElement }),
      StampPlugin.configure({ component: StampElement }),
      SlashPlugin.configure({
        initialState: {
          items: [
            {
              description: 'Signed name, role, and date',
              group: 'Sign-off',
              icon: () => <PenLineIcon />,
              keywords: ['sign', 'initials', 'signer'],
              label: 'Signature',
              onSelect: (_editor, tx) =>
                insertNext(tx, 'signoff_signature', SIGNATURES),
            },
            {
              description: 'Timestamped approval badge',
              group: 'Sign-off',
              icon: () => <ShieldCheckIcon />,
              keywords: ['approve', 'stamp', 'lgtm', 'verified'],
              label: 'Approval stamp',
              onSelect: (_editor, tx) =>
                insertNext(tx, 'signoff_stamp', APPROVALS),
            },
          ],
        },
      }),
    ],
  });

  const openSignOffMenu = () => {
    editor.update((tx) => {
      const children = childrenGet(tx);
      const last = children.at(-1);
      // Selecting an unfinished `/query` lets the typed slash replace it.
      const reuse =
        last?.type === 'paragraph' && /^(?:\/\w*)?$/.test(nodeText(last));
      const at = [reuse ? children.length - 1 : children.length];

      if (!reuse) blocksInsert(tx, paragraph(), { at });
      selectionSet(tx, rangesGet(tx, at));
    });
    focusEditor(editor);

    // The slash menu opens on typed input only, once the editor holds focus.
    requestAnimationFrame(() => {
      getEditableElement(editor)?.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data: '/',
          inputType: 'insertText',
        })
      );
    });
  };

  return (
    <div className="flex min-h-full w-full items-start justify-center px-4 py-6 sm:px-6 sm:py-10">
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3 sm:px-6">
          <p className="min-w-0 truncate text-sm font-medium">
            <span className="mr-1 font-mono text-xs font-normal text-muted-foreground tabular-nums">
              REL-418
            </span>{' '}
            Release sign-off
          </p>
          <Button size="sm" type="button" onClick={openSignOffMenu}>
            Add sign-off
          </Button>
        </div>
        <EditorRoot editor={editor}>
          <EditorFrame className="h-auto">
            <EditorContainer>
              <Editor
                aria-label="Release sign-off"
                className="min-h-[260px] px-4 pt-4 pb-10 text-base tabular-nums sm:px-6 sm:pt-5 sm:pb-12 sm:text-[15px] [&_h2]:mt-0 [&_h2]:text-balance [&_h2+*]:mb-2 [&_h2+*]:text-sm [&_h2+*]:text-muted-foreground"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </div>
    </div>
  );
}
