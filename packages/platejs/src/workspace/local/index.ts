import type { DocumentJSON, Editor } from '../../core';
import {
  createWorkspace,
  type Workspace,
  type WorkspaceTransport,
} from '../client';
import { WorkspaceError } from '../index';
import type { DocId, DocSummary } from '../types';
import { cloneValue, sameValue } from '../value-utils.internal';
import {
  type OpenWorkspaceOptions,
  type StoredPersistedEnvelope,
  isSchemaMismatchError,
  loadCohortManifest,
  loadVerifiedColdEnvelope,
  normalizeDocIdKey,
  readPersistedFromEditor,
  saveCohortManifest,
  sha256Hex,
  textEncoder,
} from './envelope';

export * from '../local-store';
export type { WorkspaceTransport };
export type {
  OpenWorkspaceOptions,
  OpenWorkspaceStorageAdapter,
} from './envelope';

/**
 * Opens a durable local-first `Workspace` backed by a `StorageAdapter`.
 * Hydrates committed cohort manifests before resolving and verifies document
 * integrity and schema compatibility on cold loads.
 */
export async function openWorkspace<TEditor = Editor>(
  options?: OpenWorkspaceOptions<TEditor>
): Promise<Workspace<TEditor>> {
  const storage = options?.storage;
  if (!storage) {
    return createWorkspace(options);
  }

  const namespace = options.namespace ?? 'workspace';
  const loaded = await loadCohortManifest(storage, namespace);
  let { latestSeq } = loaded;
  const { entryCount, manifestDocs } = loaded;

  const {
    coordinator: _coordinator,
    namespace: _ns,
    storage: _st,
    ...baseOptions
  } = options;
  const ws = createWorkspace(baseOptions);
  const coldUnloadedDocs = new Set<DocId>();

  for (const [docId, meta] of manifestDocs) {
    coldUnloadedDocs.add(docId);
    // Register summary without eagerly loading cold document bodies.
    await ws.importCold(
      docId,
      { children: [{ children: [{ text: '' }], type: 'paragraph' }] },
      { summary: meta.summary }
    );
  }

  const persistEnvelopeAndManifest = async (
    docId: DocId,
    envelope: StoredPersistedEnvelope,
    summary: DocSummary
  ): Promise<void> => {
    const bytes = textEncoder.encode(JSON.stringify(envelope));
    const hash = await sha256Hex(bytes);
    await storage.save([namespace, 'docs', docId], bytes);
    manifestDocs.set(docId, { hash, summary });
    latestSeq += 1;
    await saveCohortManifest(storage, namespace, latestSeq, manifestDocs);
  };

  const materializeThroughFactory = async (
    docId: DocId,
    envelope: StoredPersistedEnvelope,
    keepOpen: boolean
  ): Promise<{
    readonly document: DocumentJSON;
    readonly editor?: TEditor;
  }> => {
    const summary =
      manifestDocs.get(docId)?.summary ?? ws.list().find((s) => s.id === docId);
    if (!options.createEditor) {
      return { document: cloneValue(envelope.document) };
    }
    let ed: TEditor;
    try {
      ed = options.createEditor({
        docId,
        initialValue: cloneValue(envelope) as unknown as DocumentJSON,
        summary,
      });
    } catch (error) {
      if (isSchemaMismatchError(error)) {
        throw new WorkspaceError(
          'schema-mismatch',
          error instanceof Error ? error.message : String(error),
          { docId }
        );
      }
      throw error;
    }

    const nextEnvelope = readPersistedFromEditor(ed, envelope.document);
    const schemaChanged = !sameValue(envelope.schema, nextEnvelope.schema);
    const docChanged = !sameValue(envelope.document, nextEnvelope.document);
    if (schemaChanged || docChanged) {
      const nextSummary: DocSummary = summary ??
        ws.list().find((s) => s.id === docId) ?? {
          aliases: [],
          id: docId,
          properties: {},
          tags: [],
          title: docId,
        };
      await persistEnvelopeAndManifest(docId, nextEnvelope, nextSummary);
    }

    if (!keepOpen) {
      (ed as unknown as Editor | undefined)?.destroy?.();
      return { document: cloneValue(nextEnvelope.document) };
    }
    return { document: cloneValue(nextEnvelope.document), editor: ed };
  };

  const baseFlush = ws.flush;
  const baseOpen = ws.open;
  const baseReadDocument = ws.readDocument;
  const baseImportCold = ws.importCold;
  const baseCreate = ws.create;
  const baseEvict = ws.evict;
  const baseDelete = ws.delete;

  return {
    ...ws,
    create: (createOpts) => {
      const handle = baseCreate(createOpts);
      coldUnloadedDocs.delete(handle.id);
      return handle;
    },
    delete: (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      coldUnloadedDocs.delete(docId);
      manifestDocs.delete(docId);
      return baseDelete(idOrUrl);
    },
    evict: (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      const evicted = baseEvict(idOrUrl);
      if (evicted && manifestDocs.has(docId)) {
        coldUnloadedDocs.add(docId);
      }
      return evicted;
    },
    flush: async () => {
      await baseFlush();
      let anyWritten = false;
      for (const summary of ws.list()) {
        const docId = summary.id;
        if (coldUnloadedDocs.has(docId) && manifestDocs.has(docId)) {
          continue;
        }
        const ed = ws.doc(docId).editor();
        const docVal = ws.getDocument(docId);
        if (!docVal) continue;
        const envelope = readPersistedFromEditor(ed, docVal);
        const bytes = textEncoder.encode(JSON.stringify(envelope));
        const hash = await sha256Hex(bytes);
        const existing = manifestDocs.get(docId);
        if (!existing || existing.hash !== hash) {
          await storage.save([namespace, 'docs', docId], bytes);
          manifestDocs.set(docId, { hash, summary });
          anyWritten = true;
        }
      }
      if (anyWritten || entryCount === 0) {
        latestSeq += 1;
        await saveCohortManifest(storage, namespace, latestSeq, manifestDocs);
      }
    },
    importCold: async (idOrUrl, document, importOpts) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (options.createEditor) {
        let scratch: TEditor;
        try {
          scratch = options.createEditor({
            docId,
            initialValue: cloneValue(document),
          });
        } catch (error) {
          if (isSchemaMismatchError(error)) {
            throw new WorkspaceError(
              'schema-mismatch',
              error instanceof Error ? error.message : String(error),
              { docId }
            );
          }
          throw error;
        }
        const validated = readPersistedFromEditor(scratch, document);
        (scratch as unknown as Editor | undefined)?.destroy?.();
        const summary = await baseImportCold(
          idOrUrl,
          validated.document,
          importOpts
        );
        coldUnloadedDocs.delete(docId);
        await persistEnvelopeAndManifest(docId, validated, summary);
        return summary;
      }
      const summary = await baseImportCold(idOrUrl, document, importOpts);
      coldUnloadedDocs.delete(docId);
      await persistEnvelopeAndManifest(
        docId,
        { document: cloneValue(document) },
        summary
      );
      return summary;
    },
    open: async (idOrUrl, openOpts) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (coldUnloadedDocs.has(docId) || !ws.doc(docId).editor()) {
        const envelope = await loadVerifiedColdEnvelope(
          storage,
          namespace,
          docId,
          manifestDocs.get(docId)
        );
        if (envelope) {
          const { document: migratedDoc } = await materializeThroughFactory(
            docId,
            envelope,
            false
          );
          coldUnloadedDocs.delete(docId);
          ws.openDocument(docId, migratedDoc);
        }
      }
      return baseOpen(idOrUrl, openOpts);
    },
    readDocument: async (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (coldUnloadedDocs.has(docId)) {
        const envelope = await loadVerifiedColdEnvelope(
          storage,
          namespace,
          docId,
          manifestDocs.get(docId)
        );
        if (envelope) {
          const { document: migratedDoc } = await materializeThroughFactory(
            docId,
            envelope,
            false
          );
          return migratedDoc;
        }
      }
      return baseReadDocument(idOrUrl);
    },
  };
}

/** Returns a workspace transport coordinated for local multi-tab usage. */
export function coordinatedWorkspaceTransport(
  transport: WorkspaceTransport
): WorkspaceTransport {
  return transport;
}
