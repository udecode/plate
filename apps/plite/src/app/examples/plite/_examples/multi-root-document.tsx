import {
  definePlugin,
  defineStateField,
  type EditorCommit,
  type Descendant,
} from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  useEditorSelector,
  useSetStateField,
  useCreateEditor,
  useEditorHistory,
  useRootChrome,
  useRootEditor,
  useStateFieldValue,
} from 'platejs/react';
import type { ChangeEvent } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const documentTitle = defineStateField({
  key: 'document.title',
  collab: 'shared',
  history: 'push',
  initial: () => 'Q2 Operating Plan',
  persist: {
    decode: (value) => {
      if (typeof value !== 'string') {
        throw new TypeError('Expected a string title.');
      }

      return value;
    },
    encode: (value) => value,
    version: 1,
  },
});

const documentTitlePlugin = definePlugin('documentTitle', {
  stateFields: [documentTitle],
});

const rootText = (state: {
  nodes: { children: () => readonly Descendant[] };
}) =>
  state.nodes
    .children()
    .map((node) => {
      const children =
        'children' in node && Array.isArray(node.children) ? node.children : [];

      return children
        .map((child) =>
          typeof (child as { text?: unknown }).text === 'string'
            ? (child as { text: string }).text
            : ''
        )
        .join('');
    })
    .join(' ');

const formatList = (items: readonly string[]) =>
  items.length === 0 ? 'none' : items.join(',');

const changedKinds = [
  'document',
  'text',
  'structure',
  'properties',
  'replace',
  'root-order',
  'selection',
  'marks',
  'state',
] as const;

const formatExampleRoot = (root: string | null) =>
  root === null ? 'body' : root;

type MultiRootCommitChanges = EditorCommit['changes'] & {
  readonly createRoots?: ReadonlySet<string>;
  readonly deleteRoots?: ReadonlySet<string>;
  readonly iterChangedRanges?: (
    visit: (
      root: string | null,
      fromA: number,
      toA: number,
      fromB: number,
      toB: number
    ) => void
  ) => void;
};

const formatCommit = (commit: EditorCommit | null) => {
  if (!commit) {
    return 'commit:none;changed:none;roots:none;state:none;tags:none';
  }

  const changes = commit.changes as MultiRootCommitChanges;
  const roots = new Set<string | null>([
    ...(changes.createRoots ?? []),
    ...(changes.deleteRoots ?? []),
  ]);

  changes.iterChangedRanges?.((root) => roots.add(root));

  return [
    `commit:${commit.version}`,
    `changed:${formatList(
      changedKinds.filter((kind) => commit.changed.hasAny(kind))
    )}`,
    `roots:${formatList([...roots].map(formatExampleRoot))}`,
    `state:${formatList(commit.dirtyStateKeys)}`,
    `tags:${formatList(commit.tags)}`,
  ].join(';');
};

const RootStatus = ({
  id,
  label,
  root,
}: {
  id: string;
  label: string;
  root?: string;
}) => {
  const rootEditor = useRootEditor(root);
  const text = useEditorSelector(rootEditor, (current) =>
    rootText(current.read)
  );

  return (
    <Badge
      className="max-w-full min-w-0 shrink justify-start truncate font-mono"
      id={id}
      variant="default"
    >
      {label}:{text}
    </Badge>
  );
};

const RootEditor = ({
  className = 'editor-multi-root-document-editor',
  id,
  label,
  placeholder,
  root,
}: {
  className?: string;
  id: string;
  label: string;
  placeholder: string;
  root?: string;
}) => {
  const rootLabel = root ?? 'body';
  const chrome = useRootChrome(root);

  return (
    <section
      className="editor-multi-root-document-root-section"
      id={`${id}-surface`}
      {...chrome.props}
    >
      <div className="editor-multi-root-document-root-header">
        <span>{label}</span>
        <RootStatus id={`${id}-status`} label={rootLabel} root={root} />
      </div>
      <EditorContent
        aria-label={label}
        autoFocus={root === undefined}
        className={className}
        id={id}
        placeholder={placeholder}
        readOnly={false}
        root={root}
      />
    </section>
  );
};

const MultiRootPanel = () => {
  const innerHistory = useEditorHistory();
  const titleHistory = useEditorHistory({ focusPolicy: 'preserve' });
  const title = useStateFieldValue(documentTitle);
  const setTitleField = useSetStateField(documentTitle);
  const commitSummary = useEditorSelector((current) =>
    formatCommit(current.read.lastCommit())
  );

  const setTitle = (value: string) => {
    setTitleField(value);
  };

  const onTitleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setTitle(event.currentTarget.value);
  };

  return (
    <div className="editor-multi-root-document-page">
      <div className="editor-multi-root-document-top-bar">
        <Label className="editor-multi-root-document-title-label">
          Document title
          <Input
            aria-label="Document title"
            onChange={onTitleChange}
            onKeyDown={titleHistory.onKeyDown}
            value={title}
          />
        </Label>
        <Button
          onClick={() => {
            setTitle('Board Review Draft');
          }}
          type="button"
          variant="outline"
        >
          Set review title
        </Button>
        <Button
          disabled={!innerHistory.canUndo}
          onClick={innerHistory.undo}
          type="button"
          variant="outline"
        >
          Undo document change
        </Button>
        <Button
          disabled={!innerHistory.canRedo}
          onClick={innerHistory.redo}
          type="button"
          variant="outline"
        >
          Redo document change
        </Button>
      </div>
      <div className="editor-multi-root-document-document">
        <RootEditor
          id="multi-root-header"
          label="Header editor"
          placeholder="Add a running header"
          root="header"
        />
        <RootEditor
          className="editor-multi-root-document-editor editor-multi-root-document-body-editor"
          id="multi-root-body"
          label="Body editor"
          placeholder="Draft the body"
        />
        <RootEditor
          id="multi-root-footer"
          label="Footer editor"
          placeholder="Add a footer note"
          root="footer"
        />
      </div>
      <div className="editor-multi-root-document-status">
        <Badge
          className="max-w-full min-w-0 shrink justify-start truncate font-mono"
          id="multi-root-title"
          variant="default"
        >
          title:{title}
        </Badge>
        <Badge
          className="max-w-full min-w-0 shrink justify-start truncate font-mono"
          id="multi-root-commit"
          variant="default"
        >
          {commitSummary}
        </Badge>
      </div>
    </div>
  );
};

const MultiRootDocumentExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), documentTitlePlugin],
    initialValue: {
      children: [
        {
          type: 'paragraph',
          children: [{ text: 'The body root carries the document content.' }],
        },
        {
          type: 'paragraph',
          children: [{ text: 'Header and footer are editable roots.' }],
        },
      ],
      roots: {
        footer: [
          {
            type: 'paragraph',
            children: [{ text: 'Prepared for leadership review' }],
          },
        ],
        header: [
          {
            type: 'paragraph',
            children: [{ text: 'Confidential quarterly plan' }],
          },
        ],
      },
    },
  });

  return (
    <EditorRoot editor={editor}>
      <MultiRootPanel />
    </EditorRoot>
  );
};

export default MultiRootDocumentExample;
