import { definePlugin, defineStateField, type EditorCommit } from 'plitejs';
import { history } from 'plitejs/history';
import {
  EditorContent,
  EditorRoot,
  ReactUpdatePolicy,
  useEditor,
  useEditorSelector,
  useSetStateField,
  useCreateEditor,
  useStateFieldValue,
} from 'plitejs/react';
import { type ChangeEvent, type KeyboardEvent, useRef } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

const documentTitle = defineStateField({
  key: 'document.title',
  collab: 'shared',
  history: 'push',
  initial: () => 'Q2 Planning Brief',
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

const spellcheck = defineStateField({
  key: 'document.settings.spellcheck',
  collab: 'shared',
  history: 'push',
  initial: () => true,
  persist: {
    decode: (value) => {
      if (typeof value !== 'boolean') {
        throw new TypeError('Expected a boolean spellcheck flag.');
      }

      return value;
    },
    encode: (value) => value,
    version: 1,
  },
});

const HistoryPlugin = history();
const DocumentStatePlugin = definePlugin('documentState', {
  stateFields: [documentTitle, spellcheck],
});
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

const formatCommit = (commit: EditorCommit | null) => {
  if (!commit) {
    return 'commit:none;changed:none;state:none;tags:none';
  }

  return [
    `commit:${commit.version}`,
    `changed:${formatList(
      changedKinds.filter((kind) => commit.changed.has(kind))
    )}`,
    `state:${formatList(commit.dirtyStateKeys)}`,
    `tags:${formatList(commit.tags)}`,
  ].join(';');
};

const getHistoryShortcut = (event: KeyboardEvent<HTMLInputElement>) => {
  if (typeof event.key !== 'string') return null;
  const key = event.key.toLowerCase();
  const modifier = event.metaKey || event.ctrlKey;

  if (!modifier || event.altKey) {
    return null;
  }

  if (key === 'z') {
    return event.shiftKey ? 'redo' : 'undo';
  }

  if (key === 'y' && !event.shiftKey) {
    return 'redo';
  }

  return null;
};

const DocumentStatePanel = () => {
  const editor = useEditor();
  const historyPortal = editor.plugin(HistoryPlugin);
  const title = useStateFieldValue(documentTitle);
  const setTitle = useSetStateField(documentTitle);
  const spellcheckEnabled = useStateFieldValue(spellcheck);
  const setSpellcheckEnabled = useSetStateField(spellcheck);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const commitSummary = useEditorSelector((current) =>
    formatCommit(current.read.lastCommit())
  );

  const updateTitle = (event: ChangeEvent<HTMLInputElement>) => {
    setTitle(event.currentTarget.value);
  };

  const restoreTitleFocus = () => {
    const input = titleInputRef.current;

    if (!input) {
      return;
    }

    const focusInput = () => {
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
      }
    };

    queueMicrotask(focusInput);
    requestAnimationFrame(focusInput);
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const direction = getHistoryShortcut(event);

    if (!direction) {
      return;
    }

    const hasHistoryBatch =
      direction === 'undo'
        ? historyPortal.read.hasUndo()
        : historyPortal.read.hasRedo();

    event.preventDefault();
    event.stopPropagation();

    if (!hasHistoryBatch) {
      restoreTitleFocus();
      return;
    }

    if (direction === 'undo') {
      historyPortal.api.undo();
    } else {
      historyPortal.api.redo();
    }
    restoreTitleFocus();
  };

  const receiveRemoteTitle = () => {
    editor.update(
      {
        history: 'skip',
        tags: [
          ...ReactUpdatePolicy.preserveSelection.tags,
          'collaboration',
          'remote-state',
        ],
      },
      (tx) => {
        tx.setField(documentTitle, 'Remote Q2 Brief');
      }
    );
  };

  return (
    <div className="editor-document-state-panel">
      <div className="editor-document-state-top-bar">
        <Label className="editor-document-state-title-label">
          Document title
          <Input
            aria-label="Document title"
            onChange={updateTitle}
            onKeyDown={handleTitleKeyDown}
            ref={titleInputRef}
            value={title}
          />
        </Label>
        <span className="editor-document-state-toggle-label">
          <Switch
            aria-label="Enable spellcheck"
            checked={spellcheckEnabled}
            id="document-state-spellcheck-toggle"
            onCheckedChange={(checked) => {
              setSpellcheckEnabled(Boolean(checked));
            }}
          />
          <Label htmlFor="document-state-spellcheck-toggle">Spellcheck</Label>
        </span>
      </div>
      <div className="editor-document-state-controls">
        <Button
          onClick={() => {
            setTitle('Q3 Launch Brief');
          }}
          type="button"
          variant="outline"
        >
          Set Q3 title
        </Button>
        <Button
          onClick={() => {
            historyPortal.api.undo();
          }}
          type="button"
          variant="outline"
        >
          Undo document change
        </Button>
        <Button
          onClick={() => {
            historyPortal.api.redo();
          }}
          type="button"
          variant="outline"
        >
          Redo document change
        </Button>
        <Button onClick={receiveRemoteTitle} type="button" variant="outline">
          Receive remote title
        </Button>
      </div>
      <div className="editor-document-state-status">
        <Badge id="document-state-title" variant="default">
          title:{title}
        </Badge>
        <Badge id="document-state-spellcheck" variant="default">
          spellcheck:{spellcheckEnabled ? 'on' : 'off'}
        </Badge>
        <Badge id="document-state-commit" variant="default">
          {commitSummary}
        </Badge>
      </div>
      <div
        className="editor-document-state-editor-surface"
        id="document-state-editor-surface"
      >
        <EditorContent
          className="editor-document-state-editor"
          id="document-state"
          spellCheck={spellcheckEnabled}
        />
      </div>
    </div>
  );
};

const DocumentStateExample = () => {
  const editor = useCreateEditor({
    plugins: [HistoryPlugin, DocumentStatePlugin],
    initialValue: {
      children: [
        {
          type: 'paragraph',
          children: [{ text: 'The body is still normal Plite content.' }],
        },
        {
          type: 'paragraph',
          children: [{ text: 'Title changes never need invisible nodes.' }],
        },
      ],
    },
  });

  return (
    <EditorRoot editor={editor}>
      <DocumentStatePanel />
    </EditorRoot>
  );
};

export default DocumentStateExample;
