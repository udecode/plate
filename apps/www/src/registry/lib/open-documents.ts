import { type DocumentJSON, type Editor, hasEdits, valueOf } from 'platejs';
import {
  createPlateDocProjection,
  type DocCatalog,
  type DocId,
  type DocProjectionSpec,
  type DocSummary,
  type DocSummaryInput,
  runDocProjection,
} from 'platejs/labs/workspace';

interface OpenDocument<TEditor> {
  readonly editor: TEditor | null;
  readonly stop?: () => void;
  readonly summary?: DocSummaryInput;
  /** What the document held when its editor opened. */
  readonly value: DocumentJSON;
}

/** The documents of one page, kept in memory with at most one editor each. */
export interface OpenDocuments<
  TEditor extends Editor = Editor,
> extends DocCatalog<TEditor> {
  /** Adds a document and opens its editor. */
  create(
    document: Readonly<{
      id: DocId;
      summary?: DocSummaryInput;
      value: DocumentJSON;
    }>
  ): TEditor;
  /** Makes an editor of the same kind that is not part of the documents, as for a staged one. */
  createEditor(document: Readonly<{ id: DocId; value: DocumentJSON }>): TEditor;
  delete(id: DocId): void;
  /** Forgets all documents. Editors that a page still shows keep working. */
  destroy(): void;
  /** Stores a document that was read elsewhere. An open editor is replaced by a new one. */
  importCold(id: DocId, value: DocumentJSON): Promise<void>;
  /** The editor of a document, opened now when it has none. Null when the document is unknown. */
  open(id: DocId): TEditor | null;
  readDocument(id: DocId): Promise<DocumentJSON | null>;
}

export function createOpenDocuments<TEditor extends Editor>({
  createEditor,
  projection = createPlateDocProjection(),
}: Readonly<{
  createEditor: (
    document: Readonly<{ id: DocId; value: DocumentJSON }>
  ) => TEditor;
  /** What `list` reads from each document besides its summary. */
  projection?: DocProjectionSpec;
}>): OpenDocuments<TEditor> {
  const documents = new Map<string, OpenDocument<TEditor>>();
  const listeners = new Set<(id: string) => void>();
  const tell = (id: string) => {
    for (const listener of [...listeners]) listener(id);
  };
  const mount = (id: DocId, value: DocumentJSON, summary?: DocSummaryInput) => {
    documents.get(id)?.stop?.();
    const editor = createEditor({ id, value });
    const stop = editor.subscribe((receipt) => {
      if (hasEdits(receipt)) tell(id);
    });
    documents.set(id, { editor, stop, summary, value });
    return editor;
  };
  const valueIn = ({ editor, value }: OpenDocument<TEditor>) =>
    editor ? valueOf(editor) : value;
  const summaryOf = (
    id: DocId,
    document: OpenDocument<TEditor>
  ): DocSummary => {
    const projected = runDocProjection(projection, valueIn(document), id);
    const { summary } = document;
    return {
      aliases: [],
      tags: [],
      ...projected,
      ...summary,
      id,
      properties: { ...projected.properties, ...summary?.properties },
      title: summary?.title || projected.title || '',
    };
  };

  return {
    create: ({ id, summary, value }) => {
      const editor = mount(id, value, summary);
      tell(id);
      return editor;
    },
    createEditor,
    delete: (id) => {
      documents.get(id)?.stop?.();
      if (documents.delete(id)) tell(id);
    },
    destroy: () => {
      for (const { stop } of documents.values()) stop?.();
      documents.clear();
      listeners.clear();
    },
    editor: (id) => documents.get(id)?.editor ?? null,
    importCold: (id, value) => {
      const known = documents.get(id);
      if (known?.editor) mount(id, value, known.summary);
      else documents.set(id, { editor: null, summary: known?.summary, value });
      tell(id);
      return Promise.resolve();
    },
    list: () =>
      [...documents].map(([id, document]) => summaryOf(id as DocId, document)),
    open: (id) => {
      const known = documents.get(id);
      if (!known || known.editor) return known?.editor ?? null;
      return mount(id, known.value, known.summary);
    },
    readDocument: (id) => {
      const known = documents.get(id);
      return Promise.resolve(known ? valueIn(known) : null);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
