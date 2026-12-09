import type { JsonNode } from '../../core/change/tokens';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import {
  DEFAULT_BLOCK_BATCH_MAX_BYTES,
  DEFAULT_SKELETON_PAGE_LIMIT,
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  type HydratedDocumentBlock,
  MAX_SKELETON_PAGE_LIMIT,
} from '../../sync/wire/skeleton';
import type { DocId } from '../types';
import { WorkspaceQueryError } from './errors';
import type { NormalizedSchemaConfig } from './schema';
import type {
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryStore,
} from './types';

export type StoreBlockMethodDeps = Readonly<{
  appendChunkedInserts: (
    stmts: SqliteStatement[],
    tableSql: string,
    columnsSql: string,
    colsPerRow: number,
    rows: ReadonlyArray<readonly SqliteValue[]>,
    conflictSql?: string
  ) => void;
  assertOpen: () => void;
  buildSensitivitySqlPredicate: (
    table: 'docs' | 'records',
    alias: string,
    clearances: readonly SensitivityLabel[],
    lattice: SensitivityLattice
  ) => Promise<Readonly<{
    params: readonly SqliteValue[];
    sql: string;
  }> | null>;
  config: NormalizedSchemaConfig;
  docRevocationFence: (
    docId: DocId
  ) => Readonly<{ clear: number; doc: number }>;
  enqueueWrite: <T>(fn: () => Promise<T>) => Promise<T>;
  executeStatements: (
    stmts: readonly SqliteStatement[],
    allowChunkedBatch: boolean
  ) => Promise<void>;
  isClosedOrRebuilding: () => boolean;
  maxBatchParams: number;
  p: string;
  resolveEffectiveClearances: (
    callClearance: SensitivityLabel | undefined,
    callLattice: SensitivityLattice | undefined
  ) => Readonly<{
    clearances: readonly SensitivityLabel[];
    lattice: SensitivityLattice;
  }>;
  runDriverQuery: <T extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly T[]>;
  withReadGuard: <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    options?: Readonly<{ allowWhileRebuilding?: boolean }>
  ) => Promise<T>;
}>;

export const createStoreBlockMethods = (
  deps: StoreBlockMethodDeps
): Pick<
  WorkspaceQueryStore,
  'getDocumentSkeleton' | 'hydrateBlocks' | 'updateBlockHeightHints'
> => {
  const {
    appendChunkedInserts,
    assertOpen,
    buildSensitivitySqlPredicate,
    config,
    docRevocationFence,
    enqueueWrite,
    executeStatements,
    isClosedOrRebuilding,
    maxBatchParams: MAX_BATCH_PARAMS,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  } = deps;

  const readClearedSkeletonRow = async (
    docId: DocId
  ): Promise<
    | Readonly<{
        block_count: SqliteValue;
        schema: SqliteValue;
        view_revision: SqliteValue;
      }>
    | undefined
  > => {
    const { clearances, lattice } = resolveEffectiveClearances(
      undefined,
      undefined
    );
    const sensPred = await buildSensitivitySqlPredicate(
      'docs',
      'd',
      clearances,
      lattice
    );

    if (sensPred) {
      const [row] = await runDriverQuery<{
        block_count: SqliteValue;
        schema: SqliteValue;
        view_revision: SqliteValue;
      }>(
        `SELECT s.view_revision, s.block_count, s.schema FROM "${p}doc_skeletons" s INNER JOIN "${p}docs" d ON d.doc_id = s.doc_id WHERE s.doc_id = ? AND ${sensPred.sql} LIMIT 1`,
        [docId, ...sensPred.params]
      );

      return row;
    }

    const [row] = await runDriverQuery<{
      block_count: SqliteValue;
      schema: SqliteValue;
      view_revision: SqliteValue;
    }>(
      `SELECT view_revision, block_count, schema FROM "${p}doc_skeletons" WHERE doc_id = ? LIMIT 1`,
      [docId]
    );

    return row;
  };

  return {
    getDocumentSkeleton: async (
      docId: DocId,
      skeletonOptions?: Readonly<{
        expectedRevision?: string;
        layoutKey?: string;
        limit?: number;
        signal?: AbortSignal;
        start?: number;
      }>
    ): Promise<DocumentSkeleton | null> => {
      assertOpen();
      if (!config.storeBlocks) return null;

      return withReadGuard(skeletonOptions?.signal, async () => {
        const fenceBefore = docRevocationFence(docId);
        const skelRow = await readClearedSkeletonRow(docId);

        if (!skelRow) return null;
        const blockCount = Number(skelRow.block_count ?? 0);
        const viewRevision = String(skelRow.view_revision ?? '');
        const schema =
          typeof skelRow.schema === 'string' ? skelRow.schema : undefined;
        const start =
          skeletonOptions?.start !== undefined &&
          Number.isSafeInteger(skeletonOptions.start) &&
          skeletonOptions.start >= 0
            ? Math.min(skeletonOptions.start, blockCount)
            : 0;
        const limit =
          skeletonOptions?.limit !== undefined &&
          Number.isSafeInteger(skeletonOptions.limit) &&
          skeletonOptions.limit > 0
            ? Math.min(skeletonOptions.limit, MAX_SKELETON_PAGE_LIMIT)
            : DEFAULT_SKELETON_PAGE_LIMIT;
        const layoutKey = skeletonOptions?.layoutKey;

        const blockRows =
          layoutKey !== undefined
            ? await runDriverQuery<{
                block_hash: SqliteValue;
                block_id: SqliteValue;
                block_index: SqliteValue;
                block_type: SqliteValue;
                byte_length: SqliteValue;
                height_hint: SqliteValue;
              }>(
                `SELECT b.block_index, b.block_id, b.block_type, b.block_hash, b.byte_length, h.height_hint FROM "${p}doc_blocks" b LEFT JOIN "${p}doc_block_heights" h ON h.doc_id = b.doc_id AND h.layout_key = ? AND h.block_id = b.block_id AND h.block_hash = b.block_hash WHERE b.doc_id = ? AND b.block_index >= ? ORDER BY b.block_index ASC LIMIT ?`,
                [layoutKey, docId, start, limit]
              )
            : await runDriverQuery<{
                block_hash: SqliteValue;
                block_id: SqliteValue;
                block_index: SqliteValue;
                block_type: SqliteValue;
                byte_length: SqliteValue;
                height_hint?: SqliteValue;
              }>(
                `SELECT block_index, block_id, block_type, block_hash, byte_length FROM "${p}doc_blocks" WHERE doc_id = ? AND block_index >= ? ORDER BY block_index ASC LIMIT ?`,
                [docId, start, limit]
              );

        const fenceAfter = docRevocationFence(docId);

        if (
          fenceAfter.clear !== fenceBefore.clear ||
          fenceAfter.doc !== fenceBefore.doc
        ) {
          return null;
        }

        const blocks: DocumentSkeletonBlock[] = blockRows.map((row) => {
          const hint =
            typeof row.height_hint === 'number' &&
            Number.isFinite(row.height_hint) &&
            row.height_hint > 0
              ? row.height_hint
              : undefined;

          return Object.freeze({
            byteLength: Number(row.byte_length ?? 0),
            hash: String(row.block_hash ?? ''),
            ...(hint === undefined ? {} : { heightHint: hint }),
            id: String(row.block_id ?? ''),
            type: String(row.block_type ?? 'paragraph'),
          });
        });
        const nextStart =
          start + blocks.length < blockCount
            ? start + blocks.length
            : undefined;

        return Object.freeze({
          blockCount,
          blocks: Object.freeze(blocks),
          ...(nextStart === undefined ? {} : { nextStart }),
          ...(schema === undefined ? {} : { schema }),
          start,
          viewRevision,
        });
      });
    },
    hydrateBlocks: async (
      docId: DocId,
      query: DocumentBlockQuery,
      hydrateOptions?: Readonly<{ signal?: AbortSignal }>
    ): Promise<DocumentBlockBatch | null> => {
      assertOpen();
      if (!config.storeBlocks) return null;

      return withReadGuard(hydrateOptions?.signal, async () => {
        const fenceBefore = docRevocationFence(docId);
        const skelRow = await readClearedSkeletonRow(docId);

        if (!skelRow) return null;
        const viewRevision = String(skelRow.view_revision ?? '');
        const blockCount = Number(skelRow.block_count ?? 0);

        if (
          query.expectedRevision !== undefined &&
          query.expectedRevision !== viewRevision
        ) {
          return Object.freeze({
            blocks: Object.freeze([]),
            missingIds: Object.freeze([]),
            revisionMismatch: true as const,
            unchangedIds: Object.freeze([]),
            viewRevision,
          });
        }

        const maxBytes =
          query.maxBytes !== undefined &&
          Number.isSafeInteger(query.maxBytes) &&
          query.maxBytes > 0
            ? query.maxBytes
            : DEFAULT_BLOCK_BATCH_MAX_BYTES;
        const known = query.knownHashes;
        const blocks: HydratedDocumentBlock[] = [];
        const unchangedIds: string[] = [];
        const missingIds: string[] = [];
        let bytesUsed = 0;
        let nextIndex: number | undefined;

        if ('range' in query) {
          const start = Math.max(
            0,
            Math.min(blockCount, Math.floor(query.range.start))
          );
          const end = Math.max(
            start,
            Math.min(blockCount, Math.floor(query.range.end))
          );
          const rows =
            end > start
              ? await runDriverQuery<{
                  block_hash: SqliteValue;
                  block_id: SqliteValue;
                  block_index: SqliteValue;
                  block_json: SqliteValue;
                  byte_length: SqliteValue;
                }>(
                  `SELECT block_index, block_id, block_hash, byte_length, block_json FROM "${p}doc_blocks" WHERE doc_id = ? AND block_index >= ? AND block_index < ? ORDER BY block_index ASC`,
                  [docId, start, end]
                )
              : [];

          for (const row of rows) {
            const id = String(row.block_id ?? '');
            const hash = String(row.block_hash ?? '');
            const index = Number(row.block_index ?? 0);
            const byteLength = Number(row.byte_length ?? 0);

            if (known && known[id] === hash) {
              unchangedIds.push(id);
              continue;
            }
            if (blocks.length > 0 && bytesUsed + byteLength > maxBytes) {
              nextIndex = index;
              break;
            }
            blocks.push(
              Object.freeze({
                hash,
                id,
                index,
                node: JSON.parse(String(row.block_json)) as JsonNode,
              })
            );
            bytesUsed += byteLength;
          }
        } else {
          const uniqueIds = [...new Set(query.blockIds)];
          const foundById = new Map<
            string,
            Readonly<{
              byteLength: number;
              hash: string;
              index: number;
              json: string;
            }>
          >();

          for (let i = 0; i < uniqueIds.length; i += MAX_BATCH_PARAMS - 1) {
            const slice = uniqueIds.slice(i, i + MAX_BATCH_PARAMS - 1);
            const placeholders = slice.map(() => '?').join(', ');
            const rows = await runDriverQuery<{
              block_hash: SqliteValue;
              block_id: SqliteValue;
              block_index: SqliteValue;
              block_json: SqliteValue;
              byte_length: SqliteValue;
            }>(
              `SELECT block_index, block_id, block_hash, byte_length, block_json FROM "${p}doc_blocks" WHERE doc_id = ? AND block_id IN (${placeholders})`,
              [docId, ...slice]
            );

            for (const row of rows) {
              const id = String(row.block_id ?? '');

              foundById.set(id, {
                byteLength: Number(row.byte_length ?? 0),
                hash: String(row.block_hash ?? ''),
                index: Number(row.block_index ?? 0),
                json: String(row.block_json ?? '{}'),
              });
            }
          }

          for (const id of uniqueIds) {
            const entry = foundById.get(id);

            if (!entry) {
              missingIds.push(id);
              continue;
            }
            if (known && known[id] === entry.hash) {
              unchangedIds.push(id);
              continue;
            }
            if (blocks.length > 0 && bytesUsed + entry.byteLength > maxBytes) {
              break;
            }
            blocks.push(
              Object.freeze({
                hash: entry.hash,
                id,
                index: entry.index,
                node: JSON.parse(entry.json) as JsonNode,
              })
            );
            bytesUsed += entry.byteLength;
          }
        }

        const fenceAfter = docRevocationFence(docId);

        if (
          fenceAfter.clear !== fenceBefore.clear ||
          fenceAfter.doc !== fenceBefore.doc
        ) {
          return null;
        }

        return Object.freeze({
          blocks: Object.freeze(blocks),
          missingIds: Object.freeze(missingIds),
          ...(nextIndex === undefined ? {} : { nextIndex }),
          unchangedIds: Object.freeze(unchangedIds),
          viewRevision,
        });
      });
    },
    updateBlockHeightHints: async (
      docId: DocId,
      layoutKey: string,
      hints: Readonly<Record<string, number>>
    ): Promise<number> => {
      assertOpen();
      if (!config.storeBlocks) return 0;
      if (typeof layoutKey !== 'string' || layoutKey.length === 0) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'layoutKey must be a non-empty string.'
        );
      }
      const entries = Object.entries(hints).filter(
        ([id, h]) =>
          id.length > 0 && typeof h === 'number' && Number.isFinite(h) && h > 0
      );

      if (entries.length === 0) return 0;
      const fenceBefore = docRevocationFence(docId);

      return enqueueWrite(async () => {
        if (isClosedOrRebuilding()) return 0;
        const fenceNow = docRevocationFence(docId);

        if (
          fenceNow.clear !== fenceBefore.clear ||
          fenceNow.doc !== fenceBefore.doc
        ) {
          return 0;
        }
        const skel = await readClearedSkeletonRow(docId);

        if (!skel) return 0;

        const hashById = new Map<string, string>();
        const ids = entries.map(([id]) => id);

        for (let i = 0; i < ids.length; i += MAX_BATCH_PARAMS - 1) {
          const slice = ids.slice(i, i + MAX_BATCH_PARAMS - 1);
          const placeholders = slice.map(() => '?').join(', ');
          const rows = await runDriverQuery<{
            block_hash: SqliteValue;
            block_id: SqliteValue;
          }>(
            `SELECT block_id, block_hash FROM "${p}doc_blocks" WHERE doc_id = ? AND block_id IN (${placeholders})`,
            [docId, ...slice]
          );

          for (const row of rows) {
            hashById.set(String(row.block_id), String(row.block_hash));
          }
        }

        const heightRows: Array<readonly SqliteValue[]> = [];

        for (const [id, height] of entries) {
          const hash = hashById.get(id);

          if (hash !== undefined) {
            heightRows.push([docId, layoutKey, id, hash, height]);
          }
        }
        if (heightRows.length === 0) return 0;

        const stmts: SqliteStatement[] = [];

        appendChunkedInserts(
          stmts,
          `"${p}doc_block_heights"`,
          'doc_id, layout_key, block_id, block_hash, height_hint',
          5,
          heightRows,
          ' ON CONFLICT(doc_id, layout_key, block_id) DO UPDATE SET block_hash = excluded.block_hash, height_hint = excluded.height_hint'
        );
        // Never bump index_generation or notify live IVM views on viewport height writes.
        await executeStatements(stmts, false);

        return heightRows.length;
      });
    },
  };
};
