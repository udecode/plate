import {
  type NotebookTable,
  serializeTableToCsv,
} from './sql-notebook-dataset';
import {
  bindNotebookSqlParams,
  type NotebookFilters,
  type SqlQueryCellValue,
  type SqlQueryResult,
  validateNotebookSql,
} from './sql-notebook-engine';

export type DuckDbRuntimeState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; version: string }>
  | Readonly<{ kind: 'unavailable'; reason: string }>;

type DuckDbArrowTable = Readonly<{
  schema: Readonly<{
    fields: ReadonlyArray<Readonly<{ name: string }>>;
  }>;
  toArray: () => ReadonlyArray<Record<string, unknown>>;
}>;

type DuckDbConnection = Readonly<{
  close: () => Promise<void>;
  query: (sql: string) => Promise<DuckDbArrowTable>;
}>;

type DuckDbInstance = Readonly<{
  connect: () => Promise<DuckDbConnection>;
  instantiate: (mainModule: string, pthreadWorker?: string) => Promise<void>;
  registerFileBuffer: (name: string, buffer: Uint8Array) => Promise<void>;
  registerFileText: (name: string, text: string) => Promise<void>;
  terminate: () => Promise<void>;
}>;

type DuckDbBundle = Readonly<{
  mainModule: string;
  mainWorker: string | null;
  pthreadWorker: string | null;
}>;

type DuckDbModule = Readonly<{
  AsyncDuckDB: new (logger: unknown, worker: Worker) => DuckDbInstance;
  ConsoleLogger?: new () => unknown;
  getJsDelivrBundles: () => Record<string, DuckDbBundle>;
  selectBundle: (
    bundles: Record<string, DuckDbBundle>
  ) => Promise<DuckDbBundle>;
  VoidLogger?: new () => unknown;
}>;

export type DuckDbWasmClient = Readonly<{
  dispose: () => Promise<void>;
  query: (sql: string, filters: NotebookFilters) => Promise<SqlQueryResult>;
  registerParquetBuffer: (
    fileName: string,
    bytes: Uint8Array
  ) => Promise<Readonly<{ rowCount: number }>>;
  registerTable: (table: NotebookTable) => Promise<void>;
}>;

const DUCKDB_ESM_URL =
  'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';

const INIT_TIMEOUT_MS = 12_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(
          error instanceof Error
            ? error
            : new Error('DuckDB-WASM request failed')
        );
      }
    );
  });
}

function decodeArrowInt128(limbs: Uint32Array): number {
  const isNegative = (limbs[3] & 0x80_00_00_00) !== 0;

  if (!isNegative) {
    return (
      limbs[0] +
      limbs[1] * 4_294_967_296 +
      limbs[2] * 18_446_744_073_709_551_616
    );
  }

  const inv0 = ~limbs[0] >>> 0;
  const inv1 = ~limbs[1] >>> 0;
  const carry = inv0 === 0xff_ff_ff_ff ? 1 : 0;

  return -(((inv0 + 1) >>> 0) + (inv1 + carry) * 4_294_967_296);
}

function normalizeCellValue(value: unknown): SqlQueryCellValue {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Uint32Array && value.length === 4) {
    return decodeArrowInt128(value);
  }
  if (ArrayBuffer.isView(value) && value.byteLength >= 16) {
    const view = new Uint32Array(value.buffer, value.byteOffset, 4);

    return decodeArrowInt128(view);
  }

  return '';
}

/**
 * Loads real `@duckdb/duckdb-wasm` in an isolated browser Web Worker from
 * jsDelivr CDN with a strict timeout so offline or restricted CI environments
 * stay instant on the local columnar engine without unhandled errors.
 */
export async function bootDuckDbWasmClient(
  initialTable: NotebookTable
): Promise<Readonly<{ client: DuckDbWasmClient; version: string }>> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    throw new Error('Web Workers unavailable');
  }

  const mod = await withTimeout(
    import(
      /* webpackIgnore: true */
      DUCKDB_ESM_URL
    ) as Promise<DuckDbModule>,
    INIT_TIMEOUT_MS
  );

  const bundle = await withTimeout(
    mod.selectBundle(mod.getJsDelivrBundles()),
    INIT_TIMEOUT_MS
  );

  if (!bundle.mainWorker) {
    throw new Error('DuckDB-WASM worker bundle unavailable');
  }

  const safeWorkerUrl = bundle.mainWorker
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
  const workerBlob = new Blob([`importScripts('${safeWorkerUrl}');`], {
    type: 'text/javascript',
  });
  const workerUrl = URL.createObjectURL(workerBlob);
  const worker = new Worker(workerUrl);

  const logger = mod.VoidLogger
    ? new mod.VoidLogger()
    : { log: () => undefined };
  const db = new mod.AsyncDuckDB(logger, worker);

  try {
    await withTimeout(
      db.instantiate(bundle.mainModule, bundle.pthreadWorker ?? undefined),
      INIT_TIMEOUT_MS
    );
    URL.revokeObjectURL(workerUrl);
  } catch (error) {
    URL.revokeObjectURL(workerUrl);
    worker.terminate();
    throw error;
  }

  const conn = await db.connect();

  let activeRowCount = initialTable.rowCount;

  const registerTable = async (table: NotebookTable) => {
    const csvText = serializeTableToCsv(table);
    const virtualPath = `${table.name}_${table.version}.csv`;
    await db.registerFileText(virtualPath, csvText);
    await conn.query(
      `CREATE OR REPLACE TABLE ${table.name} AS SELECT * FROM read_csv_auto('${virtualPath}', header=true)`
    );
    activeRowCount = table.rowCount;
  };

  await registerTable(initialTable);

  const versionResult = await conn.query('SELECT version() AS v');
  const versionRows = versionResult.toArray();
  const rawVersion = versionRows[0]?.v;
  const version = typeof rawVersion === 'string' ? rawVersion : '1.1.3';

  const client: DuckDbWasmClient = {
    dispose: async () => {
      try {
        await conn.close();
      } catch {
        // Ignore teardown errors when worker is already terminated
      }
      try {
        await db.terminate();
      } catch {
        worker.terminate();
      }
    },
    query: async (rawSql, filters) => {
      const start = performance.now();
      const validation = validateNotebookSql(rawSql);

      if (!validation.ok) {
        return {
          columns: [],
          elapsedMs: Math.max(
            0.1,
            Number((performance.now() - start).toFixed(1))
          ),
          engine: 'duckdb-wasm',
          error: validation.message,
          policyCode: validation.code,
          rows: [],
          scannedRows: 0,
        };
      }

      const boundSql = bindNotebookSqlParams(validation.normalizedSql, filters);

      try {
        const result = await conn.query(boundSql);
        const columns = result.schema.fields.map((field) => field.name);
        const rows = result.toArray().map((record) => {
          const out: Record<string, SqlQueryCellValue> = {};
          for (const col of columns) {
            out[col] = normalizeCellValue(record[col]);
          }

          return out;
        });

        return {
          columns,
          elapsedMs: Math.max(
            0.2,
            Number((performance.now() - start).toFixed(1))
          ),
          engine: 'duckdb-wasm',
          rows,
          scannedRows: activeRowCount,
        };
      } catch (error) {
        return {
          columns: [],
          elapsedMs: Math.max(
            0.1,
            Number((performance.now() - start).toFixed(1))
          ),
          engine: 'duckdb-wasm',
          error: error instanceof Error ? error.message : 'DuckDB query failed',
          rows: [],
          scannedRows: 0,
        };
      }
    },
    registerParquetBuffer: async (fileName, bytes) => {
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      await db.registerFileBuffer(safeName, bytes);
      await conn.query(
        `CREATE OR REPLACE TABLE sales AS SELECT * FROM read_parquet('${safeName}')`
      );
      const countRes = await conn.query('SELECT COUNT(*) AS n FROM sales');
      const count = Number(countRes.toArray()[0]?.n ?? 0);
      activeRowCount = count;

      return { rowCount: count };
    },
    registerTable,
  };

  return { client, version };
}
