'use client';

import {
  type Descendant,
  type EditorDocumentValue,
  NodeApi,
  TextApi,
} from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  type ReferenceWorkspaceDocument,
  type UnlinkedMention,
  BacklinksPanel,
  createReferenceWorkspaceStore,
  ReferenceKit,
  ReferenceWorkspaceProvider,
} from '@/registry/components/editor/reference';

const INITIAL_WORKSPACE_DOCS: readonly ReferenceWorkspaceDocument[] = [
  {
    blocks: [
      {
        id: 'arch-overview',
        label: 'Overview',
        text: 'Customer sync rooms enforce server redaction before bytes leave the worker.',
      },
    ],
    document: {
      children: [
        {
          children: [{ text: 'Architecture Spec' }],
          id: 'arch-h1',
          level: 1,
          type: 'heading',
        },
        {
          children: [
            { text: 'All sync rooms must follow ' },
            {
              children: [{ text: '' }],
              label: 'Security Policy',
              ref: 'doc-security-policy',
              type: 'reference',
            },
            { text: ' and enforce ' },
            {
              alias: 'Residency Clause',
              blockId: 'clause-4',
              children: [{ text: '' }],
              label: 'Security Policy # Clause 4',
              quote:
                'Customer data must remain within customer-owned infrastructure.',
              ref: 'doc-security-policy',
              revision: 'v1',
              type: 'reference',
            },
            { text: '. Type [[ to link another page or clause.' },
          ],
          id: 'arch-overview',
          type: 'paragraph',
        },
        {
          children: [
            {
              text: 'Before shipping, check the Release Runbook for pre-flight steps.',
            },
          ],
          id: 'arch-unlinked',
          type: 'paragraph',
        },
      ],
    },
    id: 'doc-arch-spec',
    revision: 'v1',
    title: 'Architecture Spec',
  },
  {
    blocks: [
      {
        id: 'clause-4',
        label: 'Clause 4 — Data Residency',
        text: 'Customer data must remain within customer-owned infrastructure.',
      },
    ],
    document: {
      children: [
        {
          children: [{ text: 'Security Policy' }],
          id: 'policy-h1',
          level: 1,
          type: 'heading',
        },
        {
          children: [
            {
              text: 'Customer data must remain within customer-owned infrastructure.',
            },
          ],
          id: 'clause-4',
          type: 'paragraph',
        },
        {
          children: [
            { text: 'Implemented by ' },
            {
              children: [{ text: '' }],
              label: 'Architecture Spec',
              ref: 'doc-arch-spec',
              type: 'reference',
            },
            { text: '.' },
          ],
          id: 'policy-impl',
          type: 'paragraph',
        },
      ],
    },
    id: 'doc-security-policy',
    revision: 'v1',
    title: 'Security Policy',
  },
  {
    blocks: [
      {
        id: 'runbook-step-1',
        label: 'Step 1 — Verify Policy',
        text: 'Confirm every policy citation is current before tagging a release.',
      },
    ],
    document: {
      children: [
        {
          children: [{ text: 'Release Runbook' }],
          id: 'runbook-h1',
          level: 1,
          type: 'heading',
        },
        {
          children: [
            { text: 'Verify citations against ' },
            {
              children: [{ text: '' }],
              label: 'Security Policy',
              ref: 'doc-security-policy',
              type: 'reference',
            },
            { text: ' and review ' },
            {
              children: [{ text: '' }],
              label: 'Architecture Spec',
              ref: 'doc-arch-spec',
              type: 'reference',
            },
            { text: '.' },
          ],
          id: 'runbook-step-1',
          type: 'paragraph',
        },
      ],
    },
    id: 'doc-release-runbook',
    revision: 'v1',
    title: 'Release Runbook',
  },
];

const extractDemoBlocks = (
  document: EditorDocumentValue,
  existingBlocks?: ReferenceWorkspaceDocument['blocks']
) => {
  const existingLabelById = new Map(
    (existingBlocks ?? []).map((block) => [block.id, block.label])
  );
  return document.children
    .filter((node) => {
      if (!('id' in node) || typeof node.id !== 'string') return false;
      if (
        'type' in node &&
        node.type === 'heading' &&
        'level' in node &&
        node.level === 1
      ) {
        return false;
      }
      return true;
    })
    .map((node) => {
      const { id } = node as { id: string };
      const text = NodeApi.string(node).replace(/\s+/g, ' ').trim();
      return {
        id,
        label: existingLabelById.get(id) ?? (text.slice(0, 48) || id),
        text,
      };
    })
    .filter((block) => block.text.length > 0);
};

function DocumentEditorPane({
  doc,
  externalVersion,
  focusBlockId,
  focusSeq,
  onChange,
}: {
  doc: ReferenceWorkspaceDocument;
  externalVersion: number;
  focusBlockId?: string;
  focusSeq: number;
  onChange: (value: EditorDocumentValue) => void;
}) {
  const editor = useCreateEditor(
    {
      initialValue: doc.document.children,
      plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ReferenceKit],
    },
    [doc.id, externalVersion]
  );

  React.useEffect(() => {
    if (!focusBlockId || focusSeq === 0) return undefined;
    const entry = editor.read.nodes.byId(focusBlockId);
    if (!entry) return undefined;
    const start = editor.read.points.start(entry.path);
    if (!start) return undefined;
    editor.update((tx) => {
      tx.selection.set({ anchor: start, focus: start, kind: 'text' });
    });
    editor.api.dom.focus();
    return editor.api.dom.scrollIntoView(start, { scrollMode: 'if-needed' });
  }, [editor, focusBlockId, focusSeq]);

  return (
    <EditorRoot
      editor={editor}
      onValueChange={() => {
        onChange(editor.read.value());
      }}
    >
      <EditorFrame className="h-[320px] rounded-lg border bg-background">
        <EditorContainer>
          <Editor
            className="px-5 py-4 text-sm"
            placeholder="Type [[ to insert a wikilink or pinned clause..."
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function ReferenceDemo() {
  const [store] = React.useState(() =>
    createReferenceWorkspaceStore(INITIAL_WORKSPACE_DOCS)
  );
  const docs = React.useSyncExternalStore(
    store.subscribe,
    store.listDocuments,
    store.listDocuments
  );
  const [activeId, setActiveId] = React.useState('doc-arch-spec');
  const [externalVersion, setExternalVersion] = React.useState(0);
  const [pendingNav, setPendingNav] = React.useState<{
    blockId: string;
    docId: string;
    seq: number;
  } | null>(null);

  const activeDoc = docs.find((doc) => doc.id === activeId) ?? docs[0];

  const handleRename = (nextTitle: string) => {
    if (!activeDoc) return;
    store.renameDocument(activeDoc.id, nextTitle);
  };

  const handleSimulateClauseEdit = () => {
    const policy = store.getDocument('doc-security-policy');
    if (!policy) return;
    const nextRevision = policy.revision === 'v1' ? 'v2' : 'v1';
    const nextClauseText =
      nextRevision === 'v2'
        ? 'Customer data must remain within customer-owned EU infrastructure.'
        : 'Customer data must remain within customer-owned infrastructure.';

    const nextDocument: EditorDocumentValue = {
      ...policy.document,
      children: policy.document.children.map((node) =>
        'id' in node && node.id === 'clause-4'
          ? { ...node, children: [{ text: nextClauseText }] }
          : node
      ),
    };

    store.setDocument({
      ...policy,
      blocks: extractDemoBlocks(nextDocument, policy.blocks),
      document: nextDocument,
      revision: nextRevision,
    });
    if (activeId === 'doc-security-policy') {
      setExternalVersion((v) => v + 1);
    }
  };

  if (!activeDoc) return null;

  const handleLinkMention = (mention: UnlinkedMention) => {
    const sourceDoc = store.getDocument(mention.sourceDocumentId);
    if (!sourceDoc || !activeDoc) return;
    const title = activeDoc.title.trim();
    if (!title) return;

    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, 'i');
    let replaced = false;

    const replaceInChildren = (
      children: readonly Descendant[]
    ): Descendant[] => {
      const next: Descendant[] = [];
      for (const child of children) {
        if (!replaced && TextApi.isText(child)) {
          const match = pattern.exec(child.text);
          if (match) {
            replaced = true;
            const before = child.text.slice(0, match.index);
            const after = child.text.slice(match.index + match[0].length);
            if (before) next.push({ ...child, text: before });
            next.push({
              children: [{ text: '' }],
              label: activeDoc.title,
              ref: activeDoc.id,
              type: 'reference',
            });
            if (after) next.push({ ...child, text: after });
            continue;
          }
        }
        next.push(child);
      }
      return next;
    };

    const nextDocument: EditorDocumentValue = {
      ...sourceDoc.document,
      children: sourceDoc.document.children.map((node) => {
        if (
          replaced ||
          (mention.sourceBlockId &&
            (!('id' in node) || node.id !== mention.sourceBlockId))
        ) {
          return node;
        }
        if ('children' in node && Array.isArray(node.children)) {
          return {
            ...node,
            children: replaceInChildren(node.children),
          };
        }
        return node;
      }),
    };

    if (!replaced) return;
    store.setDocument({
      ...sourceDoc,
      blocks: extractDemoBlocks(nextDocument, sourceDoc.blocks),
      document: nextDocument,
    });
    if (mention.sourceDocumentId === activeId) {
      setExternalVersion((v) => v + 1);
    }
  };

  const policyDoc = docs.find((doc) => doc.id === 'doc-security-policy');
  const isClauseDrifted = policyDoc?.revision === 'v2';

  return (
    <ReferenceWorkspaceProvider
      currentDocumentId={activeDoc.id}
      store={store}
      onNavigate={(ref, blockId) => {
        setActiveId(ref);
        if (blockId) {
          setPendingNav((prev) => ({
            blockId,
            docId: ref,
            seq: (prev?.seq ?? 0) + 1,
          }));
        }
      }}
    >
      <div
        className="flex flex-col gap-4 p-4 sm:p-5"
        data-slot="reference-demo"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {docs.map((doc) => (
              <Button
                key={doc.id}
                size="sm"
                variant={doc.id === activeDoc.id ? 'default' : 'outline'}
                onClick={() => setActiveId(doc.id)}
              >
                {doc.title}
              </Button>
            ))}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={handleSimulateClauseEdit}
          >
            {isClauseDrifted
              ? 'Revert Clause 4 edit'
              : 'Simulate Clause 4 drift'}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label
            className="shrink-0 text-xs font-medium text-muted-foreground"
            htmlFor="reference-demo-title"
          >
            Document title (rename-safe):
          </label>
          <Input
            id="reference-demo-title"
            className="h-8 max-w-xs text-sm"
            value={activeDoc.title}
            onChange={(event) => handleRename(event.target.value)}
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]">
          <DocumentEditorPane
            key={`${activeDoc.id}:${externalVersion}`}
            doc={activeDoc}
            externalVersion={externalVersion}
            focusBlockId={
              pendingNav?.docId === activeDoc.id
                ? pendingNav.blockId
                : undefined
            }
            focusSeq={pendingNav?.docId === activeDoc.id ? pendingNav.seq : 0}
            onChange={(nextValue) => {
              const latest = store.getDocument(activeDoc.id) ?? activeDoc;
              store.setDocument({
                ...latest,
                blocks: extractDemoBlocks(nextValue, latest.blocks),
                document: nextValue,
              });
            }}
          />
          <BacklinksPanel
            documentId={activeDoc.id}
            onLinkMention={handleLinkMention}
          />
        </div>
      </div>
    </ReferenceWorkspaceProvider>
  );
}
