'use client';

import { cn } from 'cn';
import { ArrowRightToLineIcon, CheckIcon } from 'lucide-react';
import {
  allBlocks,
  definePlugin,
  type ElementNode,
  HistoryPlugin,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  rangeOf,
  select,
  selectionOf,
  setProps,
  span,
  TrailingBlockPlugin,
  valueOf,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { focusEditor, getEditableElement } from 'platejs/dom';
import {
  type Editor as PlateEditor,
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  nodeView,
  TabbablePlugin,
  useCreateEditor,
  useNodeKey,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { TabbableKit } from '@/registry/components/editor/tabbable';

import { tabbableValue } from './values/tabbable-value';

const ROLLOUT_STEPS = [10, 25, 50, 100];

const STOP_CLASS =
  'scroll-my-16 focus:ring-2 focus:ring-foreground focus:ring-offset-2 focus:ring-offset-card focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground';

type ApprovalNode = ElementNode & {
  readonly decision?: 'approved' | 'changes';
  readonly kind: 'approval';
};

type RolloutNode = ElementNode & {
  readonly kind: 'rollout';
  readonly phase: 'live' | 'paused' | 'ready';
  readonly traffic: number;
};

type VoteNode = ElementNode & {
  readonly hold: number;
  readonly kind: 'vote';
  readonly ship: number;
  readonly vote?: 'hold' | 'ship';
};

type CardNode = ApprovalNode | RolloutNode | VoteNode;

type CardProps<TNode extends CardNode> = {
  editor: PlateEditor;
  element: TNode;
  nodeKey: NodeKey | null;
};

const TabbableCardPlugin = definePlugin({
  build: () => [
    nodeSchema(
      {
        group: 'block',
        properties: {
          decision: { kind: 'enum', values: ['approved', 'changes'] },
          hold: { kind: 'number' },
          kind: { kind: 'enum', values: ['approval', 'rollout', 'vote'] },
          phase: { kind: 'enum', values: ['live', 'paused', 'ready'] },
          ship: { kind: 'number' },
          traffic: { kind: 'number' },
          vote: { kind: 'enum', values: ['hold', 'ship'] },
        },
        type: 'tabbableCard',
        void: true,
      },
      'tabbableCard'
    ),
  ],
  key: 'tabbableCard',
});

const isCard = (node: NodeJSON): node is CardNode =>
  isElementNode(node) && node.type === 'tabbableCard';

const updateCard = <TNode extends CardNode>(
  { editor, nodeKey }: CardProps<TNode>,
  patch: Partial<TNode>
) => {
  if (!nodeKey) return;
  editor.update((tx) =>
    setProps(tx, nodeKey, patch as unknown as Readonly<Record<string, Json>>)
  );
};

/** A card control that Tab and `Next control` can land on. */
function StopButton({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      className={cn(
        STOP_CLASS,
        'aria-pressed:border-foreground/30 aria-pressed:bg-accent dark:aria-pressed:bg-accent',
        className
      )}
      data-tab-stop=""
      size="sm"
      type="button"
      variant="outline"
      onClick={(event) => {
        // Safari leaves focus where it was when a button is clicked.
        event.currentTarget.focus();
        onClick?.(event);
      }}
      {...props}
    />
  );
}

function CardLayout({
  children,
  meter,
  status,
  title,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  meter?: number;
  status: string;
  title: string;
  tone?: 'neutral' | 'positive' | 'warning';
}) {
  const toneClassName = {
    neutral: 'bg-muted-foreground',
    positive: 'bg-emerald-600 dark:bg-emerald-500',
    warning: 'bg-amber-500',
  }[tone];

  return (
    <>
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <p className="text-sm/5 font-medium">{title}</p>
          <p
            aria-live="polite"
            className="flex items-center gap-1.5 text-xs/5 text-muted-foreground tabular-nums"
          >
            <span
              aria-hidden
              className={cn('size-1.5 shrink-0 rounded-full', toneClassName)}
            />
            {status}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      </div>
      {meter !== undefined && (
        <div
          aria-hidden
          className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-foreground/10"
        >
          <div
            className={cn(
              'size-full rounded-full transition-transform duration-300 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none',
              toneClassName
            )}
            style={{ transform: `translateX(${meter - 100}%)` }}
          />
        </div>
      )}
    </>
  );
}

function ApprovalCard(props: CardProps<ApprovalNode>) {
  const { decision } = props.element;

  const toggle = (next: 'approved' | 'changes') => {
    updateCard(props, { decision: decision === next ? undefined : next });
  };

  return (
    <CardLayout
      status={
        decision === 'approved'
          ? 'Approved by you'
          : decision === 'changes'
            ? 'Changes requested'
            : 'Pending review'
      }
      title="Release sign-off"
      tone={
        decision === 'approved'
          ? 'positive'
          : decision === 'changes'
            ? 'warning'
            : 'neutral'
      }
    >
      <StopButton
        aria-pressed={decision === 'approved'}
        onClick={() => toggle('approved')}
      >
        Approve
      </StopButton>
      <StopButton
        aria-pressed={decision === 'changes'}
        onClick={() => toggle('changes')}
      >
        Request changes
      </StopButton>
    </CardLayout>
  );
}

function RolloutCard(props: CardProps<RolloutNode>) {
  const { phase, traffic } = props.element;
  const live = phase === 'live';

  return (
    <CardLayout
      meter={traffic}
      status={`${traffic}% traffic · ${{ live: 'Live', paused: 'Paused', ready: 'Ready' }[phase]}`}
      title="Canary rollout"
      tone={live ? 'positive' : phase === 'paused' ? 'warning' : 'neutral'}
    >
      <Select
        value={String(traffic)}
        onValueChange={(value) => updateCard(props, { traffic: Number(value) })}
      >
        <SelectTrigger
          aria-label="Rollout percentage"
          className={cn(STOP_CLASS, 'w-22 bg-background tabular-nums')}
          data-tab-stop=""
          size="sm"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ROLLOUT_STEPS.map((step) => (
            <SelectItem
              key={step}
              className="tabular-nums"
              value={String(step)}
            >
              {step}%
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <StopButton
        className="w-28"
        onClick={() => updateCard(props, { phase: live ? 'paused' : 'live' })}
      >
        {live ? 'Pause rollout' : 'Start rollout'}
      </StopButton>
    </CardLayout>
  );
}

function VoteCard(props: CardProps<VoteNode>) {
  const { element } = props;
  const { vote } = element;
  const ship = element.ship + (vote === 'ship' ? 1 : 0);
  const hold = element.hold + (vote === 'hold' ? 1 : 0);

  const toggle = (next: 'ship' | 'hold') => {
    updateCard(props, { vote: vote === next ? undefined : next });
  };

  return (
    <CardLayout
      meter={(ship / (ship + hold)) * 100}
      status={`${ship} ship · ${hold} hold`}
      title="Go / no-go vote"
      tone={ship > hold ? 'positive' : 'warning'}
    >
      <StopButton aria-pressed={vote === 'ship'} onClick={() => toggle('ship')}>
        Ship <span className="text-muted-foreground tabular-nums">{ship}</span>
      </StopButton>
      <StopButton aria-pressed={vote === 'hold'} onClick={() => toggle('hold')}>
        Hold <span className="text-muted-foreground tabular-nums">{hold}</span>
      </StopButton>
    </CardLayout>
  );
}

function TabbableCardElement(props: EditorElementProps<CardNode>) {
  const { editor, element } = props;
  const nodeKey = useNodeKey();

  return (
    <EditorElement<CardNode> {...props} className="py-1.5">
      <div
        className="cursor-default rounded-lg border border-border px-3.5 py-2.5 transition-colors duration-150 focus-within:bg-muted/50"
        contentEditable={false}
        data-tabbable-card={element.kind}
      >
        {element.kind === 'approval' && (
          <ApprovalCard editor={editor} element={element} nodeKey={nodeKey} />
        )}
        {element.kind === 'rollout' && (
          <RolloutCard editor={editor} element={element} nodeKey={nodeKey} />
        )}
        {element.kind === 'vote' && (
          <VoteCard editor={editor} element={element} nodeKey={nodeKey} />
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

function FocusReadout({
  editor,
  focus,
  sent,
}: {
  editor: PlateEditor;
  focus: number | 'text' | null;
  sent: boolean;
}) {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => editor.subscribe(() => onStoreChange()),
    [editor]
  );
  const blocks = React.useSyncExternalStore(
    subscribe,
    () => valueOf(editor).children,
    () => valueOf(editor).children
  );
  // Labels come from the document because a deleted card takes its stops along.
  const stops = [
    ...blocks.filter(isCard).flatMap((card) => {
      if (card.kind === 'approval') return ['Approve', 'Request changes'];
      if (card.kind === 'vote') return ['Ship', 'Hold'];

      return [
        'Rollout percentage',
        card.phase === 'live' ? 'Pause rollout' : 'Start rollout',
      ];
    }),
    sent ? 'Review sent' : 'Send review',
  ];
  const label = typeof focus === 'number' ? stops[focus] : undefined;

  return (
    <p
      aria-live="polite"
      className="min-w-0 truncate text-sm font-medium"
      data-slot="focus-readout"
    >
      {label ?? (focus === 'text' ? 'In text' : 'Ready')}
      <span className="font-normal text-muted-foreground tabular-nums">
        {label === undefined
          ? ` · ${stops.length} Tab stops`
          : ` · ${Number(focus) + 1} of ${stops.length}`}
      </span>
    </p>
  );
}

export default function TabbableDemo() {
  const editor = useCreateEditor({
    initialValue: tabbableValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...ListKit,
      ...CodeBlockKit,
      HistoryPlugin,
      TrailingBlockPlugin,
      // Lets a press on a card button focus it instead of selecting the card.
      PointerPlugin,
      ...TabbableKit,
      TabbablePlugin.configure({
        initialState: {
          globalEventListener: true,
          insertTabbableEntries: ({ editor: activeEditor }) => {
            const button = getEditableElement(activeEditor)
              ?.closest('[data-tabbable-demo]')
              ?.querySelector<HTMLButtonElement>('[data-tabbable-exit]');
            const lastBlock = allBlocks(activeEditor).at(-1);

            return button && lastBlock
              ? [
                  {
                    at: lastBlock.end + 1,
                    domNode: button,
                    key: lastBlock.key,
                    node: lastBlock.node,
                    root: lastBlock.root,
                  },
                ]
              : [];
          },
        },
      }),
      TabbableCardPlugin,
      nodeView({
        component: TabbableCardElement,
        type: TabbableCardPlugin.key,
      }),
    ],
  });
  const sendReviewRef = React.useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = React.useState<number | 'text' | null>(null);
  const [sent, setSent] = React.useState(false);

  const focusNextControl = () => {
    const root = getEditableElement(editor);
    if (!root) return;

    const { ownerDocument } = root;
    const pressTab = () => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'Tab',
      });
      (ownerDocument.activeElement ?? root).dispatchEvent(event);

      return event.defaultPrevented;
    };
    const inEditor = root.contains(ownerDocument.activeElement);

    if (inEditor && ownerDocument.activeElement?.matches('[data-tab-stop]')) {
      if (!pressTab()) {
        sendReviewRef.current?.focus();
        return;
      }
      if (ownerDocument.activeElement !== root) return;
    }

    // Lists and code blocks claim Tab, so leave text from the next card itself.
    const range = inEditor ? rangeOf(selectionOf(editor)) : null;
    const fromPos = range ? range.focus.pos : 0;
    const nextCard = [
      ...editor.doc.nodes(span(fromPos, editor.doc.size())),
    ].find((entry) => isCard(entry[2]));

    if (!nextCard) {
      sendReviewRef.current?.focus();
      return;
    }
    editor.update((tx) => select(tx, { kind: 'node', keys: [nextCard[0]] }));
    focusEditor(editor);
    pressTab();
  };

  return (
    <div className="flex min-h-full w-full items-start justify-center px-3 py-4 sm:px-6 sm:py-8">
      <div
        className="flex max-h-[calc(var(--block-preview-height,100dvh)-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs sm:max-h-[calc(var(--block-preview-height,100dvh)-4rem)]"
        data-tabbable-demo=""
        onBlurCapture={(event) => {
          // The open percentage list holds focus on behalf of its trigger.
          if (event.target.getAttribute('aria-expanded') !== 'true') {
            setFocus(null);
          }
        }}
        onFocusCapture={(event) => {
          if (!event.currentTarget.contains(event.target)) return;

          const stop = [
            ...event.currentTarget.querySelectorAll('[data-tab-stop]'),
          ].indexOf(event.target);
          setFocus(
            stop !== -1
              ? stop
              : event.target === getEditableElement(editor)
                ? 'text'
                : null
          );
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-4 py-2 sm:px-6">
          <FocusReadout editor={editor} focus={focus} sent={sent} />
          <Button
            size="sm"
            type="button"
            onClick={focusNextControl}
            onMouseDown={(event) => event.preventDefault()}
          >
            Next control
            <ArrowRightToLineIcon aria-hidden className="opacity-70" />
          </Button>
        </div>
        <EditorRoot editor={editor}>
          <EditorFrame className="h-auto flex-1">
            <EditorContainer>
              <Editor
                aria-label="Checkout v2 launch review"
                className="p-4 text-base sm:px-6 sm:text-[15px] [&_h2]:mt-0 [&_h2]:text-balance [&_h2+*]:mb-1 [&_h2+*]:text-sm [&_h2+*]:text-muted-foreground"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-4 py-2 sm:px-6">
          <p
            className="min-w-0 truncate text-sm text-muted-foreground"
            role="status"
          >
            {sent ? 'Sent to Payments team' : null}
          </p>
          <StopButton
            ref={sendReviewRef}
            className="w-32 shrink-0"
            data-tabbable-exit=""
            onClick={() => setSent(true)}
          >
            {sent && <CheckIcon aria-hidden />}
            {sent ? 'Review sent' : 'Send review'}
          </StopButton>
        </div>
      </div>
    </div>
  );
}
