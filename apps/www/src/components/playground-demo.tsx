'use client';

import {
  CodeBlockPlugin,
  deleteRange,
  insertSlice,
  insertText,
  isElementNode,
  isTextNode,
  span,
  valueOf,
} from 'platejs';
import { authoredEditor, authoredPropose } from 'platejs/authored';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { useLocale } from '@/hooks/useLocale';
import { getI18nValues } from '@/i18n/getI18nValues';
import { BoardImageKit, BoardKit } from '@/registry/components/editor/board';
import { CodeBlockElement } from '@/registry/components/editor/code-block';
import { createCodeBlockPlugin } from '@/registry/components/editor/code-block-container';
import { withDiagrams } from '@/registry/components/editor/code-block-diagram';
import { flowchartRenderer } from '@/registry/components/editor/code-block-diagram-flowchart';
import { graphvizRenderer } from '@/registry/components/editor/code-block-diagram-graphviz';
import { mermaidRenderer } from '@/registry/components/editor/code-block-diagram-mermaid';
import { createCommentValue } from '@/registry/components/editor/comment';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const PLAYGROUND_USERS = {
  [aiUser.id]: aiUser,
  alice: {
    id: 'alice',
    name: 'Alice',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=alice6',
  },
  bob: {
    id: 'bob',
    name: 'Bob',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=bob4',
  },
  charlie: {
    id: 'charlie',
    name: 'Charlie',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=charlie2',
  },
};

const diagramCodeBlockPlugin = createCodeBlockPlugin(
  withDiagrams(CodeBlockElement, {
    renderers: [mermaidRenderer, graphvizRenderer, flowchartRenderer],
  })
);

export default function PlaygroundDemo({ className }: { className?: string }) {
  const locale = useLocale();
  const value = React.useMemo(() => getI18nValues(locale).playground, [locale]);
  const [createdAt] = React.useState(() => Date.now());
  const session = React.useMemo(() => {
    const browserUploads =
      process.env.NODE_ENV === 'production' ? createBrowserUploadKit() : null;
    const initialValue = structuredClone(value);
    const paragraph = initialValue.children[3];
    const leadingText =
      paragraph && isElementNode(paragraph) ? paragraph.children[0] : null;
    const suggestionLink =
      paragraph && isElementNode(paragraph) ? paragraph.children[1] : null;
    const sentence =
      paragraph && isElementNode(paragraph) ? paragraph.children[2] : null;
    const commentsLink =
      paragraph && isElementNode(paragraph) ? paragraph.children[3] : null;
    const discussionTail =
      paragraph && isElementNode(paragraph) ? paragraph.children[4] : null;
    const addedText =
      locale === 'cn' ? ' 像这样添加文本' : ' like this added text';
    const deletedText =
      locale === 'cn' ? '标记要删除的文本' : 'mark text for removal';
    const overlapText = locale === 'cn' ? '重叠的' : 'overlapping ';

    if (
      !paragraph ||
      !isElementNode(paragraph) ||
      !leadingText ||
      !isTextNode(leadingText) ||
      !suggestionLink ||
      !isElementNode(suggestionLink) ||
      !sentence ||
      !isTextNode(sentence) ||
      !commentsLink ||
      !isElementNode(commentsLink) ||
      !discussionTail ||
      !isTextNode(discussionTail)
    ) {
      throw new Error('Invalid playground suggestion fixture.');
    }

    const addedStart = sentence.text.indexOf(addedText);
    const baseSentenceText =
      addedStart !== -1
        ? sentence.text.slice(0, addedStart) +
          sentence.text.slice(addedStart + addedText.length)
        : sentence.text;
    const overlapOffset = discussionTail.text.indexOf(overlapText);
    const baseTailText =
      overlapOffset !== -1
        ? discussionTail.text.slice(0, overlapOffset) +
          discussionTail.text.slice(overlapOffset + overlapText.length)
        : discussionTail.text;
    const baseValue = {
      ...initialValue,
      children: initialValue.children.map((node, index) =>
        index === 3
          ? {
              ...paragraph,
              children: [
                { text: `${leadingText.text}${baseSentenceText}` },
                commentsLink,
                { ...discussionTail, text: baseTailText },
              ],
            }
          : node
      ),
    };

    const plugins = [
      ...EditorKit.map((plugin) =>
        'key' in plugin && plugin.key === CodeBlockPlugin.key
          ? diagramCodeBlockPlugin
          : plugin
      ),
      ...DiscussionKit,
      ...BoardKit,
      ...BoardImageKit,
      ...(browserUploads?.plugins ?? []),
    ];
    const current = createEditor({
      plugins,
      userId: 'alice',
      initialValue: baseValue,
    });
    const overlapChangeId = 'playground3';
    const threads: CommentThread[] = [
      {
        id: 'discussion1',
        createdAt: new Date(createdAt).toISOString(),
        excerpt: 'comments',
        userId: 'charlie',
        resolution: null,
        target: {
          type: 'range',
        },
        messages: [
          {
            id: 'comment1',
            userId: 'charlie',
            createdAt: new Date(createdAt - 600_000).toISOString(),
            body: createCommentValue(
              'Comments are a great way to provide feedback and discuss changes.'
            ),
          },
          {
            id: 'comment2',
            userId: 'bob',
            createdAt: new Date(createdAt - 500_000).toISOString(),
            body: createCommentValue(
              'Agreed! The link to the docs makes it easy to learn more.'
            ),
          },
        ],
      },
      {
        id: 'discussion2',
        createdAt: new Date(createdAt).toISOString(),
        excerpt: 'overlapping',
        userId: 'bob',
        resolution: null,
        target: { id: overlapChangeId, type: 'change' },
        messages: [
          {
            id: 'comment1',
            userId: 'bob',
            createdAt: new Date(createdAt - 300_000).toISOString(),
            body: createCommentValue(
              'Nice demonstration of overlapping annotations with both comments and suggestions!'
            ),
          },
          {
            id: 'comment2',
            userId: 'charlie',
            createdAt: new Date(createdAt - 200_000).toISOString(),
            body: createCommentValue(
              'This helps users understand how powerful the editor can be.'
            ),
          },
        ],
      },
    ];
    const anchorStart = current.doc.point([3, 1, 0], 0);
    const tailStop = Math.max(
      0,
      baseTailText.indexOf(locale === 'cn' ? '。' : '.')
    );
    const anchorEnd = current.doc.point([3, 2], tailStop);
    const discussion1 =
      anchorStart && anchorEnd
        ? encodeCommentAnchor(current, {
            anchor: anchorStart,
            focus: anchorEnd,
          })
        : null;
    if (!discussion1) {
      throw new Error('Failed to encode playground demo anchor');
    }
    const comments: SavedComments = {
      threads,
      anchors: {
        discussion1,
      },
    };

    const editor = createEditor({
      plugins: [
        ...plugins,
        CommentsPlugin.configure({
          initialState: { initialComments: comments },
        }),
      ],
      userId: 'alice',
      initialValue: valueOf(current),
    });

    const leadPoint = editor.doc.point([3, 0], 0);
    if (leadPoint) {
      const insertAt = leadPoint.pos + leadingText.text.length;
      authoredPropose(
        editor,
        (tx) =>
          insertSlice(
            tx,
            {
              openEnd: 0,
              openStart: 0,
              value: { children: [suggestionLink, { text: addedText }] },
            },
            span(insertAt)
          ),
        { data: { authorId: 'alice' }, id: 'playground1' }
      );
      const delIdx = baseSentenceText.indexOf(deletedText);
      if (delIdx !== -1) {
        const delFrom = leadPoint.pos + leadingText.text.length + delIdx;
        authoredPropose(
          editor,
          (tx) => deleteRange(tx, span(delFrom, delFrom + deletedText.length)),
          { data: { authorId: 'bob' }, id: 'playground2' }
        );
      }
    }
    const tailPoint = editor.doc.point([3, 2], 0);
    if (tailPoint && overlapOffset !== -1) {
      authoredPropose(
        editor,
        (tx) =>
          insertText(tx, overlapText, span(tailPoint.pos + overlapOffset)),
        { data: { authorId: 'charlie' }, id: overlapChangeId }
      );
    }

    return { dispose: browserUploads?.dispose, editor };
  }, [createdAt, locale, value]);
  React.useEffect(() => session.dispose, [session]);
  const { editor } = session;

  return (
    <UserDirectoryProvider initialUsers={PLAYGROUND_USERS}>
      <EditorRoot editor={authoredEditor(editor)} key={editor.id}>
        <PlaygroundDemoContent className={className} />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

function PlaygroundDemoContent({ className }: { className?: string }) {
  return (
    <EditorFrame className={className}>
      <EditorContainer>
        <Editor
          variant="demo"
          className="pb-[20vh]"
          placeholder="Type something..."
          spellCheck={false}
        />
      </EditorContainer>
    </EditorFrame>
  );
}
