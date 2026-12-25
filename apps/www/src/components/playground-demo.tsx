'use client';

import {
  type Descendant,
  isElementNode,
  isTextNode,
  nodeAt,
  valueGet,
} from 'platejs';
import type { AuthoredMark } from 'platejs/authored';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { CodeBlockPlugin, createEditor, EditorRoot } from 'platejs/react';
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

// A suggestion's review mark on a node and everything inside it, as the
// authored plugin records an insertion or deletion.
const marked = <T extends Descendant>(node: T, mark: AuthoredMark): T => ({
  ...node,
  authored: [mark],
  ...(isElementNode(node)
    ? { children: node.children.map((child) => marked(child, mark)) }
    : {}),
});

export default function PlaygroundDemo({ className }: { className?: string }) {
  const locale = useLocale();
  const value = React.useMemo(() => getI18nValues(locale).playground, [locale]);
  const [createdAt] = React.useState(() => Date.now());
  const session = React.useMemo(() => {
    const browserUploads =
      process.env.NODE_ENV === 'production' ? createBrowserUploadKit() : null;
    const initialValue = structuredClone(value);
    const root = { children: initialValue.children, type: '' };
    const paragraph = nodeAt(root, [3]);
    const leadingText = nodeAt(root, [3, 0]);
    const suggestion = nodeAt(root, [3, 1]);
    const sentence = nodeAt(root, [3, 2]);
    const discussionTail = nodeAt(root, [3, 4]);
    const addedText =
      locale === 'cn' ? ' 像这样添加文本' : ' like this added text';
    const deletedText =
      locale === 'cn' ? '标记要删除的文本' : 'mark text for removal';
    const overlapText = locale === 'cn' ? '重叠的' : 'overlapping ';

    if (
      !isElementNode(paragraph) ||
      !isElementNode(suggestion) ||
      !isTextNode(leadingText) ||
      !isTextNode(sentence) ||
      !isTextNode(discussionTail)
    ) {
      throw new Error('Invalid playground suggestion fixture.');
    }

    const overlapOffset = discussionTail.text.indexOf(overlapText);

    const mark = (
      change: string,
      author: string,
      age: number,
      kind: 'delete' | 'insert'
    ): AuthoredMark => ({ at: createdAt - age, author, change, kind });
    const added = mark('playground1', 'alice', 900_000, 'insert');
    const removed = mark('playground2', 'bob', 800_000, 'delete');
    const overlapChangeId = 'playground3';
    const overlapped = mark(overlapChangeId, 'charlie', 700_000, 'insert');
    const addedStart = sentence.text.indexOf(addedText);
    const addedEnd = addedStart + addedText.length;
    const removedStart = sentence.text.indexOf(deletedText);
    const removedEnd = removedStart + deletedText.length;
    const pieces = (
      text: typeof sentence,
      cuts: ReadonlyArray<
        readonly [start: number, end: number, mark: AuthoredMark | null]
      >
    ) =>
      cuts.flatMap(([start, end, pieceMark]) => {
        const piece = { ...text, text: text.text.slice(start, end) };

        if (!piece.text) return [];
        return [pieceMark ? marked(piece, pieceMark) : piece];
      });
    const review = {
      ...initialValue,
      children: initialValue.children.map((node, index) =>
        index === 3
          ? {
              ...paragraph,
              children: [
                leadingText,
                marked(suggestion, added),
                ...pieces(sentence, [
                  [0, addedStart, null],
                  [addedStart, addedEnd, added],
                  [addedEnd, removedStart, null],
                  [removedStart, removedEnd, removed],
                  [removedEnd, sentence.text.length, null],
                ]),
                ...paragraph.children.slice(3, 4),
                ...pieces(discussionTail, [
                  [0, overlapOffset, null],
                  [
                    overlapOffset,
                    overlapOffset + overlapText.length,
                    overlapped,
                  ],
                  [
                    overlapOffset + overlapText.length,
                    discussionTail.text.length,
                    null,
                  ],
                ]),
                ...paragraph.children.slice(5),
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
      initialValue: review,
    });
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
    const reviewBlock = review.children[3];
    const reviewChildren =
      reviewBlock &&
      'children' in reviewBlock &&
      Array.isArray(reviewBlock.children)
        ? reviewBlock.children
        : [];
    const commented = reviewChildren.indexOf(paragraph.children[3]);
    const discussion1 = encodeCommentAnchor(current, {
      anchor: { path: [3, commented, 0], offset: 0 },
      focus: {
        path: [3, commented + 1],
        offset: discussionTail.text.indexOf(locale === 'cn' ? '。' : '.'),
      },
    });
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
      initialValue: valueGet(current),
    });

    return { dispose: browserUploads?.dispose, editor };
  }, [createdAt, locale, value]);
  React.useEffect(() => session.dispose, [session]);
  const { editor } = session;

  return (
    <UserDirectoryProvider initialUsers={PLAYGROUND_USERS}>
      <EditorRoot editor={editor} key={editor.id} authored={{ intent: 'edit' }}>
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
