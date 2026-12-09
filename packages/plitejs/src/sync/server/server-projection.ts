import { DocumentChange } from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { cloneValue } from '../../core/clone';
import { isEditorLens } from '../../core/lens';
import { projectDocumentWithLens } from '../../core/lens-change-project';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import {
  getSchemaLensGraphValidator,
  translateDocumentChangeWithSchemaLens,
  translateDocumentWithSchemaLens,
} from '../../core/schema-lens';
import type { SensitivityLattice } from '../../core/sensitivity';
import { createSensitivityLens } from '../../core/sensitivity-lens';
import type { AnyEditor } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { SchemaLens, SchemaLensGraph } from '../../interfaces/schema-lens';
import { capabilityScopeToLens, composeLenses } from '../wire/capability-lens';
import { utf8ByteLength } from '../wire/chunking';
import {
  documentOf,
  type SyncEntry,
  type SyncServerMessage,
} from '../wire/protocol';
import { type SyncClock, uuidForClock } from '../wire/transport';
import type { SyncGrant } from './grant';
import { attempt, entryOf, entrySchemaAt } from './server-helpers';
import type {
  LoadedRoom,
  Peer,
  RoomHistoryResult,
  SyncLensContext,
  TranslateDocResult,
} from './server-types';
import type { SyncStorage } from './storage';

export type ServerProjectionDeps = Readonly<{
  effectiveReadBytes: number;
  historyOf: (
    room: LoadedRoom,
    base: number
  ) => Promise<RoomHistoryResult | null> | RoomHistoryResult | null;
  projectRead?: (
    document: JsonEditorValue,
    grant: SyncGrant
  ) => JsonEditorValue;
  projectionKey?: (grant: SyncGrant, context: SyncLensContext) => string;
  resolveLensBetween: (
    fromSchema: string,
    toSchema: string
  ) => SchemaLens | null;
  resolveLensOption?: (
    grant: SyncGrant,
    context: SyncLensContext
  ) => EditorLens | null;
  resolvedMaxDocumentBytes: number;
  schemaLenses?: SchemaLensGraph;
  sensitivityLattice: SensitivityLattice;
  serverClock: SyncClock;
  storage: SyncStorage;
  translateDocForPeer: (
    room: LoadedRoom,
    canonicalDoc: JsonEditorValue,
    peerSchema: string
  ) => TranslateDocResult;
}>;

export const createServerProjectionController = (
  deps: ServerProjectionDeps
) => {
  const {
    effectiveReadBytes,
    historyOf,
    projectRead,
    projectionKey,
    resolveLensBetween,
    resolveLensOption,
    resolvedMaxDocumentBytes,
    schemaLenses,
    sensitivityLattice,
    serverClock,
    storage,
    translateDocForPeer,
  } = deps;

  const catchUpOf = async (
    room: LoadedRoom,
    version: number | null,
    peerSchema: string = room.schema
  ): Promise<SyncServerMessage | 'schema-refused' | null> => {
    if (version === room.head) return null;
    const isForeignPeer = peerSchema !== room.schema;
    const hasBoundaries = room.schemaBoundaries.length > 0;

    if (
      version !== null &&
      version >= Math.max(room.floor, room.upgradeVersion) &&
      version < room.head &&
      version >= (await storage.reach(room.name, effectiveReadBytes))
    ) {
      const entries = await storage.entries(room.name, version);

      if (!isForeignPeer && !hasBoundaries) {
        const mapped = entries.map(entryOf);
        const candidate: SyncServerMessage = {
          entries: mapped,
          from: version,
          type: 'entries',
        };
        const candidateBytes = utf8ByteLength(JSON.stringify(candidate));

        if (candidateBytes <= resolvedMaxDocumentBytes) {
          return candidate;
        }
      } else {
        const startHist = await historyOf(room, version);

        if (startHist) {
          let canonicalDoc = startHist.baseValue;
          const initialPeer = translateDocForPeer(
            room,
            canonicalDoc,
            peerSchema
          );

          if (!initialPeer.ok) return 'schema-refused';

          let peerDoc = initialPeer.document;
          const peerValidator =
            isForeignPeer && schemaLenses
              ? getSchemaLensGraphValidator(schemaLenses, peerSchema)
              : null;
          const translatedEntries: SyncEntry[] = [];
          let ok = true;

          for (const entry of entries) {
            const eSchema = entrySchemaAt(
              room.schemaBoundaries,
              room.schema,
              entry.version
            );
            const rawChange = attempt(() =>
              DocumentChange.fromJSON(entry.change)
            );

            if (!rawChange) {
              ok = false;
              break;
            }

            if (eSchema === peerSchema) {
              const nextPeer = attempt(() =>
                documentOf(rawChange.apply(peerDoc))
              );

              if (!nextPeer) {
                ok = false;
                break;
              }
              if (eSchema !== room.schema) {
                const toCanonical = resolveLensBetween(eSchema, room.schema);
                const canonicalDelta =
                  toCanonical &&
                  attempt(() =>
                    translateDocumentChangeWithSchemaLens({
                      base: peerDoc,
                      change: rawChange,
                      lens: toCanonical,
                      targetBase: canonicalDoc,
                    })
                  );

                if (!canonicalDelta) {
                  ok = false;
                  break;
                }
                const nextCanonical = attempt(() =>
                  documentOf(canonicalDelta.apply(canonicalDoc))
                );

                if (!nextCanonical) {
                  ok = false;
                  break;
                }
                canonicalDoc = nextCanonical;
              } else {
                canonicalDoc = nextPeer;
              }
              peerDoc = nextPeer;
              translatedEntries.push(entryOf(entry));
              continue;
            }

            const lensToPeer = resolveLensBetween(eSchema, peerSchema);

            if (!lensToPeer) {
              ok = false;
              break;
            }

            let entryBaseDoc = canonicalDoc;

            if (eSchema !== room.schema) {
              const canonicalToEntry = resolveLensBetween(room.schema, eSchema);
              const derived =
                canonicalToEntry &&
                attempt(() =>
                  documentOf(
                    translateDocumentWithSchemaLens(
                      canonicalDoc,
                      canonicalToEntry
                    )
                  )
                );

              if (!derived) {
                ok = false;
                break;
              }
              entryBaseDoc = derived;
            }

            const translatedChange = attempt(() =>
              translateDocumentChangeWithSchemaLens({
                base: entryBaseDoc,
                change: rawChange,
                lens: lensToPeer,
                targetBase: peerDoc,
              })
            );

            if (!translatedChange) {
              ok = false;
              break;
            }
            const nextPeer = attempt(() =>
              documentOf(translatedChange.apply(peerDoc))
            );

            if (
              !nextPeer ||
              (peerValidator && !peerValidator.validateDocument(nextPeer))
            ) {
              ok = false;
              break;
            }

            let canonicalStep: DocumentChange | null = rawChange;

            if (eSchema !== room.schema) {
              const entryToCanonical = resolveLensBetween(eSchema, room.schema);

              canonicalStep =
                entryToCanonical &&
                attempt(() =>
                  translateDocumentChangeWithSchemaLens({
                    base: entryBaseDoc,
                    change: rawChange,
                    lens: entryToCanonical,
                    targetBase: canonicalDoc,
                  })
                );
            }

            const nextCanonical =
              canonicalStep &&
              attempt(() => documentOf(canonicalStep.apply(canonicalDoc)));

            if (!nextCanonical) {
              ok = false;
              break;
            }
            canonicalDoc = nextCanonical;
            peerDoc = nextPeer;
            translatedEntries.push({
              change: translatedChange.toJSON(),
              seq: entry.seq,
              version: entry.version,
              writer: entry.writer,
            });
          }

          if (ok) {
            const candidate: SyncServerMessage = {
              entries: translatedEntries,
              from: version,
              type: 'entries',
            };

            if (
              utf8ByteLength(JSON.stringify(candidate)) <=
              resolvedMaxDocumentBytes
            ) {
              return candidate;
            }
          }
          if (!ok && isForeignPeer) return 'schema-refused';
        }
      }
    }

    const snap = translateDocForPeer(room, documentOf(room.value), peerSchema);

    if (!snap.ok) return 'schema-refused';

    return {
      document: snap.document,
      type: 'snapshot',
      version: room.head,
    };
  };

  const MAX_PROJECTED_RING = 64;

  const makeProjectionToken = () =>
    `ln_${uuidForClock(serverClock).replaceAll('-', '').slice(0, 16)}`;

  const recordPeerLensMapping = (
    peer: Peer,
    projectedVersion: number,
    canonicalVersion: number
  ) => {
    const prevCanonical = peer.projectedToCanonical.get(projectedVersion);

    if (
      prevCanonical !== undefined &&
      prevCanonical !== canonicalVersion &&
      peer.canonicalToProjected.get(prevCanonical) === projectedVersion
    ) {
      peer.canonicalToProjected.delete(prevCanonical);
    }
    peer.projectedToCanonical.delete(projectedVersion);
    peer.projectedToCanonical.set(projectedVersion, canonicalVersion);
    peer.canonicalToProjected.set(canonicalVersion, projectedVersion);
    if (peer.projectedToCanonical.size > MAX_PROJECTED_RING) {
      const oldestKey = peer.projectedToCanonical.keys().next().value;

      if (oldestKey !== undefined) {
        const oldestCanonical = peer.projectedToCanonical.get(oldestKey);

        peer.projectedToCanonical.delete(oldestKey);
        if (
          oldestCanonical !== undefined &&
          peer.canonicalToProjected.get(oldestCanonical) === oldestKey
        ) {
          peer.canonicalToProjected.delete(oldestCanonical);
        }
      }
    }
  };

  const resetPeerLensState = (peer: Peer) => {
    peer.lastCanonicalProjected = null;
    peer.lens = null;
    peer.lensVersion = 0;
    peer.needsRestoredPresenceSeed = false;
    peer.projectionToken = null;
    peer.projectedToCanonical.clear();
    peer.canonicalToProjected.clear();
    peer.lastDeliveredPresence.clear();
    peer.pendingColdLeaves.clear();
  };

  const compiledScopeLensCache = new WeakMap<SyncGrant, EditorLens | null>();

  const getCompiledScopeLens = (grant: SyncGrant): EditorLens | null => {
    if (!grant.scope) return null;
    if (compiledScopeLensCache.has(grant)) {
      return compiledScopeLensCache.get(grant) ?? null;
    }
    const compiled = capabilityScopeToLens(grant.scope, grant.access, {
      sensitivityLattice,
    });

    compiledScopeLensCache.set(grant, compiled);

    return compiled;
  };

  const resolveGrantLens = (
    roomName: string,
    grant: SyncGrant | null
  ):
    | Readonly<{ lens: EditorLens | null; ok: true; usedUserLens: boolean }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!grant) {
      return { lens: null, ok: true, usedUserLens: false };
    }
    if (!resolveLensOption && !grant.scope) {
      return { lens: null, ok: true, usedUserLens: false };
    }
    let userLens: EditorLens | null = null;

    if (resolveLensOption) {
      try {
        const resolved = resolveLensOption(grant, { room: roomName });

        if (resolved !== null && resolved !== undefined) {
          if (!isEditorLens(resolved)) {
            return {
              error: new TypeError(
                'SyncServerOptions.lens must return an EditorLens created with defineLens()/composeLenses() or null.'
              ),
              ok: false,
            };
          }
          userLens = resolved;
        }
      } catch (error) {
        return { error, ok: false };
      }
    }

    // Named lens capability requires a matching host EditorLens (fail closed).
    if (
      grant.scope?.lens !== undefined &&
      (!userLens || userLens.name !== grant.scope.lens)
    ) {
      return {
        error: new Error(
          `SyncGrant.scope.lens "${grant.scope.lens}" requires a matching EditorLens from SyncServerOptions.lens.`
        ),
        ok: false,
      };
    }

    const scopeLens = getCompiledScopeLens(grant);
    const combined =
      userLens && scopeLens
        ? composeLenses(userLens, scopeLens)
        : (scopeLens ?? userLens);

    return {
      lens: combined,
      ok: true,
      usedUserLens: userLens !== null,
    };
  };

  const shouldApplyProjectReadOverLens = (
    roomName: string,
    grant: SyncGrant
  ): boolean => {
    if (!projectRead || grant.access !== 'read' || !grant.scope) return false;
    const resolved = resolveGrantLens(roomName, grant);

    return resolved.ok && !resolved.usedUserLens && resolved.lens !== null;
  };

  const isReadOnlyProjectedGrant = (
    roomName: string,
    grant: SyncGrant | null
  ): boolean => {
    if (!projectRead || !grant || grant.access !== 'read') return false;
    if (!resolveLensOption && !grant.scope) return true;
    const resolved = resolveGrantLens(roomName, grant);

    return resolved.ok && resolved.lens === null;
  };

  const isProjectedGrant = (
    grant: SyncGrant | null,
    roomName?: string
  ): boolean => {
    if (!grant) return false;
    if ((resolveLensOption || grant.scope) && roomName !== undefined) {
      const resolved = resolveGrantLens(roomName, grant);

      if (!resolved.ok || resolved.lens !== null) return true;
    }

    return Boolean(projectRead && grant.access === 'read');
  };

  const rotateRoomProjectionCache = (room: LoadedRoom) => {
    if (room.projectionCacheVersion === room.head) return;
    if (room.projectionCacheVersion === room.head - 1) {
      room.prevProjectionCache = room.projectionCache;
      room.prevProjectionCacheVersion = room.projectionCacheVersion;
      room.projectionCache = new Map();
    } else {
      room.prevProjectionCache.clear();
      room.prevProjectionCacheVersion = -1;
      room.projectionCache.clear();
    }
    room.projectionCacheVersion = room.head;
  };

  const cacheKeyForGrant = (
    roomName: string,
    grant: SyncGrant,
    prefix: 'lens' | 'read'
  ):
    | Readonly<{ key: string; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    try {
      const raw = projectionKey
        ? projectionKey(grant, { room: roomName })
        : JSON.stringify(grant);
      const scopeSuffix =
        projectionKey && grant.scope !== undefined
          ? `\0scope:${JSON.stringify(grant.scope)}`
          : '';
      const latticeSuffix =
        grant.scope?.clearance !== undefined
          ? `\0lattice:${sensitivityLattice.fingerprint}`
          : '';

      return {
        key: `${prefix}:${raw}${scopeSuffix}${latticeSuffix}`,
        ok: true,
      };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectDocument = (
    editor: AnyEditor,
    doc: JsonEditorValue,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(doc), ok: true };
    }
    try {
      const projected = projectRead(cloneValue(documentOf(doc)), grant);

      if (typeof projected !== 'object' || projected === null) {
        return {
          error: new TypeError(
            'SyncServerOptions.projectRead must return a document object.'
          ),
          ok: false,
        };
      }
      let canonical = documentOf(projected);

      editor.read.schema.assertDocument(canonical);
      if (grant.scope?.clearance !== undefined) {
        const clearanceGuard = createSensitivityLens({
          clearance: grant.scope.clearance,
          lattice: sensitivityLattice,
        });

        canonical = documentOf(
          projectDocumentWithLens(editor, canonical, clearanceGuard).document
        );
      }

      return { document: canonical, ok: true };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectLensForRoom = (
    room: LoadedRoom,
    grant: SyncGrant,
    activeLens: EditorLens
  ):
    | Readonly<{
        document: JsonEditorValue;
        ok: true;
        snapshot: LensProjectionSnapshot;
      }>
    | Readonly<{ error: unknown; ok: false }> => {
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'lens');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached?.snapshot) {
      return {
        document: cached.document,
        ok: true,
        snapshot: cached.snapshot,
      };
    }

    try {
      const projected = projectDocumentWithLens(
        room.editor,
        room.value,
        activeLens
      );
      let canonical = documentOf(projected.document);

      if (shouldApplyProjectReadOverLens(room.name, grant)) {
        const redacted = projectDocument(room.editor, canonical, grant);

        if (!redacted.ok) return redacted;
        canonical = redacted.document;
        if (grant.scope?.clearance !== undefined) {
          const clearanceGuard = createSensitivityLens({
            clearance: grant.scope.clearance,
            lattice: sensitivityLattice,
          });
          canonical = documentOf(
            projectDocumentWithLens(room.editor, canonical, clearanceGuard)
              .document
          );
        }
      }

      room.projectionCache.set(keyResult.key, {
        document: canonical,
        snapshot: projected.snapshot,
      });

      return {
        document: canonical,
        ok: true,
        snapshot: projected.snapshot,
      };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectForRoom = (
    room: LoadedRoom,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(room.value), ok: true };
    }
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'read');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached !== undefined) {
      return { document: cached.document, ok: true };
    }

    const computed = projectDocument(room.editor, room.value, grant);

    if (computed.ok) {
      room.projectionCache.set(keyResult.key, { document: computed.document });
    }

    return computed;
  };

  return {
    cacheKeyForGrant,
    catchUpOf,
    getCompiledScopeLens,
    isProjectedGrant,
    isReadOnlyProjectedGrant,
    makeProjectionToken,
    projectDocument,
    projectForRoom,
    projectLensForRoom,
    recordPeerLensMapping,
    resetPeerLensState,
    resolveGrantLens,
    rotateRoomProjectionCache,
    shouldApplyProjectReadOverLens,
  };
};
