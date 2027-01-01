'use client';

import { MessageSquareTextIcon, MessagesSquareIcon } from 'lucide-react';
import type { DocumentJSON, NodeJSON } from 'platejs';
import { authoredEditor, authoredSetView } from 'platejs/authored';
import { useAuthoredChanges } from 'platejs/authored/react';
import {
  type CommentThread,
  commentsAttachment,
  commentsGetThreads,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThreads,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { getEditableElement } from 'platejs/dom';
import {
  createEditor,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { createCommentValue } from '@/registry/components/editor/comment';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX,
  DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH,
} from '@/registry/components/editor/discussion-shared';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const reviewer = (id: string, name: string) => ({
  avatarUrl: `https://api.dicebear.com/9.x/glass/svg?seed=${id}`,
  id,
  name,
});

const demoUsers = {
  [aiUser.id]: aiUser,
  david: reviewer('david', 'David'),
  elena: reviewer('elena', 'Elena'),
  maya: reviewer('maya', 'Maya'),
  priya: reviewer('priya', 'Priya'),
};

const documentKits = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...SuggestionKit,
  ...DiscussionKit,
];

const DEMO_COLUMN_CLASS =
  'px-3 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] xl:ps-[max(clamp(24px,12.5%,64px),calc(50%-384px))]! xl:pe-[max(clamp(52px,12.5%,64px),calc(50%-316px))]!';

/** Opens the launch date review only when natural right-margin space is available. */
function InitialDesktopReview() {
  const editor = useEditor();

  React.useEffect(() => {
    const editable = getEditableElement(editor);
    const view = editable?.ownerDocument.defaultView;

    if (
      editable &&
      view &&
      view.innerWidth >= DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH &&
      Number.parseFloat(view.getComputedStyle(editable).paddingRight) >=
        DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX
    ) {
      authoredSetView(editor, { activeId: 'launch-date' });
    }
  }, [editor]);

  return null;
}

function OpenReviewSummary() {
  const editor = useEditor();
  const suggestionCount = useAuthoredChanges({ state: 'pending' }).length;
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const stopSnapshot = commentsSubscribeSnapshot(editor, onChange);
      const stopAttachments = commentsSubscribeAttachments(editor, onChange);
      const stopThreads = commentsSubscribeThreads(editor, onChange);

      return () => {
        stopSnapshot();
        stopAttachments();
        stopThreads();
      };
    },
    [editor]
  );
  const countRangeComments = () =>
    commentsGetThreads(editor).filter((thread) => {
      if (thread.resolution !== null) return false;
      const attachment = commentsAttachment(editor, thread.id);

      return attachment?.type === 'range' && attachment.status === 'attached';
    }).length;
  const rangeCommentCount = React.useSyncExternalStore(
    subscribe,
    countRangeComments,
    countRangeComments
  );
  const open = suggestionCount + rangeCommentCount;

  return (
    <AllCommentsButton className="h-7 shrink-0 gap-1.5 rounded-md border border-border/70 bg-background px-2 text-xs font-medium text-foreground shadow-2xs hover:bg-accent">
      <MessagesSquareIcon className="size-3.5 text-muted-foreground" />
      <span className="tabular-nums">{open} open</span>
    </AllCommentsButton>
  );
}

export default function DiscussionDemo() {
  const editor = useCreateEditor({
    initialValue: launchBrief,
    plugins: [...documentKits, CommentsPlugin.configure({ initialComments })],
    userId: 'maya',
  });

  return (
    <UserDirectoryProvider initialUsers={demoUsers}>
      <EditorRoot editor={authoredEditor(editor)}>
        <InitialDesktopReview />
        <EditorFrame className="min-h-[650px] in-data-[block-preview]:min-h-0">
          <Toolbar
            className={`shrink-0 flex-nowrap gap-1 border-b bg-background py-1.5 ${DEMO_COLUMN_CLASS}`}
          >
            <CommentToolbarButton className="h-7 w-7 gap-1.5 px-0 text-xs sm:w-auto sm:px-2">
              <MessageSquareTextIcon className="size-3.5" />
              <span className="hidden sm:inline">Comment</span>
            </CommentToolbarButton>
            <div aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
            <UndoToolbarButton aria-label="Undo" />
            <RedoToolbarButton aria-label="Redo" />
            <div className="ms-auto flex items-center gap-1.5">
              <ModeToolbarButton />
              <OpenReviewSummary />
            </div>
          </Toolbar>
          <EditorContainer>
            <Editor
              aria-label="Launch brief"
              className={`min-w-0 pt-2 pb-16 sm:pt-3 [&_h1]:mt-3 sm:[&_h1]:mt-5 ${DEMO_COLUMN_CLASS}`}
              variant="demo"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

const at = (time: string) => `2026-10-06T${time}:00.000Z`;

const thread = (
  id: string,
  excerpt: string,
  messages: Array<[userId: string, time: string, text: string]>,
  target: CommentThread['target'] = { type: 'range' }
): CommentThread => ({
  createdAt: at(messages[0][1]),
  excerpt,
  id,
  messages: messages.map(([userId, time, text], index) => ({
    body: createCommentValue(text),
    createdAt: at(time),
    id: `${id}-${index + 1}`,
    userId,
  })),
  resolution: null,
  target,
  userId: messages[0][0],
});

const soakQuestion =
  'Does the 21st cover the full 72-hour EU staging soak? The last fix only landed Monday.';
const soakAnswer = 'Yes. It starts on the 12th and clears by the 15th.';
const trialQuestion =
  'Does this include enterprise trials? Support needs the account list before we publish.';
const noticeQuestion = 'Can support see this first? Two Business owners asked.';
const noticeAnswer = 'Legal approved it today. Handing it over on Thursday.';

const threads = [
  thread(
    'staging-soak',
    'October 21',
    [
      ['priya', '09:30', soakQuestion],
      ['elena', '09:48', soakAnswer],
    ],
    { id: 'launch-date', type: 'change' }
  ),
  thread('trial-accounts', 'enterprise workspaces', [
    ['priya', '10:15', trialQuestion],
  ]),
  thread('pricing-notice', 'Billing emails the pricing notice', [
    ['priya', '11:05', noticeQuestion],
    ['david', '11:40', noticeAnswer],
  ]),
];

const paragraph = (...children: NodeJSON[]) => ({
  children,
  type: 'paragraph',
});
const bullet = (text: string) => ({
  ...paragraph({ text }),
  indent: 1,
  listType: 'bulleted',
});
const supportText =
  'Support receives the macro pack two days before launch and staffs the migration queue through the first weekend. ';
const pricingText = 'Billing emails the pricing notice';

const nodeWidth = (node: NodeJSON | undefined): number => {
  if (!node) return 0;
  if ('text' in node && typeof node.text === 'string') return node.text.length;
  const children =
    'children' in node && Array.isArray(node.children) ? node.children : [];
  let sum = 2;
  for (const child of children) sum += nodeWidth(child);
  return sum;
};

const datePrefix = 'v3.4 goes live on Wednesday, ';
const dateOld = 'October 14';
const dateNew = 'October 21';
const scopePrefix = 'Wave one opens to ';
const scopeOld = 'all';
const scopeNew = 'enterprise';
const scopeMid = ' workspaces on the new sync engine';
const stepsOld = ', with zero migration steps';

const launchChildren: readonly NodeJSON[] = [
  { children: [{ text: 'v3.4 Launch Brief' }], level: 1, type: 'heading' },
  paragraph({
    text: `${datePrefix}${dateNew} at 09:00 PT. The changelog, status page and in-app banner publish in the same window, and every flag stays off until the release captain clears the staging dashboard.`,
  }),
  paragraph({
    text: `${scopePrefix}${scopeNew}${scopeMid}. Workspaces on the legacy SSO connector follow in wave two, once the identity team finishes the token cutover.`,
  }),
  { children: [{ text: 'Rollout & sign-off' }], level: 2, type: 'heading' },
  paragraph({
    text: `${supportText}${pricingText} to Business plan owners 30 days ahead of any invoice change.`,
  }),
  bullet('Canary at 5% of workspaces for 24 hours, then 25%'),
  bullet('Maya signs off on design QA, David on error budgets'),
  bullet('Rollback owner stays on call for 48 hours after the final wave'),
  { children: [{ text: 'Post-launch checks' }], level: 2, type: 'heading' },
  paragraph({
    text: 'Hold general availability for 24 hours if sync p95 latency exceeds 180 ms or support receives more than five migration tickets in the first wave.',
  }),
];

const block1Start = nodeWidth(launchChildren[0]);
const dateFrom = block1Start + 1 + datePrefix.length;
const block2Start = block1Start + nodeWidth(launchChildren[1]);
const scopeFrom = block2Start + 1 + scopePrefix.length;
const stepsAt = scopeFrom + scopeNew.length + scopeMid.length;

const launchBrief: DocumentJSON = {
  children: launchChildren,
  records: {
    'review-proposals': {
      'launch-date': {
        author: 'elena',
        createdAt: Date.parse(at('09:12')),
        id: 'launch-date',
        ops: [
          { at: dateFrom, kind: 'delete', nodes: [{ text: dateOld }] },
          { from: dateFrom, kind: 'insert', to: dateFrom + dateNew.length },
        ],
        order: 0,
      },
      'launch-scope': {
        author: 'elena',
        createdAt: Date.parse(at('09:20')),
        id: 'launch-scope',
        ops: [
          { at: scopeFrom, kind: 'delete', nodes: [{ text: scopeOld }] },
          { from: scopeFrom, kind: 'insert', to: scopeFrom + scopeNew.length },
        ],
        order: 1,
      },
      'no-steps': {
        author: 'david',
        createdAt: Date.parse(at('10:02')),
        id: 'no-steps',
        ops: [{ at: stepsAt, kind: 'delete', nodes: [{ text: stepsOld }] }],
        order: 2,
      },
    },
  },
};

const fixture = createEditor({
  initialValue: launchBrief,
  plugins: documentKits,
  userId: 'maya',
});
const scopeStart = fixture.doc.point([2, 0], scopePrefix.length);
const scopeEnd = fixture.doc.point(
  [2, 0],
  scopePrefix.length + scopeOld.length + ' workspaces'.length
);
const scopeAnchor =
  scopeStart && scopeEnd
    ? encodeCommentAnchor(fixture, { anchor: scopeStart, focus: scopeEnd })
    : null;
const pricingStart = fixture.doc.point([4, 0], supportText.length);
const pricingEnd = fixture.doc.point(
  [4, 0],
  supportText.length + pricingText.length
);
const pricingAnchor =
  pricingStart && pricingEnd
    ? encodeCommentAnchor(fixture, { anchor: pricingStart, focus: pricingEnd })
    : null;
if (!scopeAnchor || !pricingAnchor) {
  throw new Error('Failed to encode the launch brief comment anchors');
}
const initialComments: SavedComments = {
  anchors: { 'pricing-notice': pricingAnchor, 'trial-accounts': scopeAnchor },
  threads,
};
