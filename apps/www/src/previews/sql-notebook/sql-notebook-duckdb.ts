import * as data from './sql-notebook-datasets';

export type SqlRow = Record<string, number | string>;
export type SqlQueryResult = {
  columns: readonly string[];
  elapsedMs: number;
  error?: string;
  rows: readonly SqlRow[];
  sql?: string;
};

type DuckField = {
  name: string;
  type?: { scale?: number; toString: () => string };
};
type DuckDb = {
  connect: () => Promise<{
    close: () => Promise<void>;
    query: (sql: string) => Promise<{
      schema: { fields: readonly DuckField[] };
      toArray: () => ReadonlyArray<Record<string, unknown>>;
    }>;
  }>;
  dropFile: (name: string) => Promise<unknown>;
  instantiate: (module: string) => Promise<unknown>;
  registerFileBuffer: (name: string, bytes: Uint8Array) => Promise<void>;
  terminate: () => Promise<void>;
};

const CDN_URL = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';
const NUMBER_TYPE_RE =
  /^(?:U?(?:TINY|SMALL|BIG|HUGE)INT|U?INTEGER|FLOAT|DOUBLE|DECIMAL)/;

function plainValue(value: unknown, type: DuckField['type']): number | string {
  const scaled = (n: bigint) => Number(n) / 10 ** (type?.scale ?? 0);
  if (typeof value === 'bigint') return scaled(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    if (!/^(?:Date|Timestamp)/.test(type?.toString() ?? '')) return value;
    const [day, time] = new Date(value).toISOString().split('T');
    return time.startsWith('00:00:00') ? day : `${day} ${time.slice(0, 5)}`;
  }
  if (ArrayBuffer.isView(value) && value.byteLength >= 16) {
    const view = new DataView(value.buffer, value.byteOffset, 16);
    return scaled(
      (view.getBigInt64(8, true) << 64n) + view.getBigUint64(0, true)
    );
  }
  return ['boolean', 'string'].includes(typeof value) ? String(value) : '';
}

export function createDuckDbClient(
  db: DuckDb,
  connection: Awaited<ReturnType<DuckDb['connect']>>
) {
  let queue: Promise<unknown> = Promise.resolve();
  let uploads = 0;
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };
  const query = async (sql: string) => {
    const table = await connection.query(sql);
    const { fields } = table.schema;
    return {
      columns: fields.map((f) => f.name),
      rows: table
        .toArray()
        .map((rec): SqlRow =>
          Object.fromEntries(
            fields.map(({ name, type }) => [name, plainValue(rec[name], type)])
          )
        ),
    };
  };

  async function mountFile(file: File): Promise<data.NotebookTable> {
    const isParquet = file.name.toLowerCase().endsWith('.parquet');
    // Decoding first turns a CSV that is not UTF-8 into text DuckDB accepts.
    const bytes = isParquet
      ? new Uint8Array(await file.arrayBuffer())
      : new TextEncoder().encode(await file.text());
    if (isParquet && String.fromCharCode(...bytes.subarray(0, 4)) !== 'PAR1') {
      throw new Error('It has no PAR1 Parquet header.');
    }
    uploads += 1;
    const path = `upload_${uploads}.${isParquet ? 'parquet' : 'csv'}`;
    const reader = isParquet ? `'${path}'` : `read_csv('${path}', header=true)`;
    await db.registerFileBuffer(path, bytes);
    try {
      await query(`CREATE OR REPLACE TABLE sales AS SELECT * FROM ${reader}`);
    } finally {
      await db.dropFile(path).catch(() => undefined);
    }
    const described = await query('DESCRIBE sales');
    const columns = described.rows.map((row): data.TableColumn => ({
      kind: NUMBER_TYPE_RE.test(`${row.column_type}`) ? 'number' : 'string',
      name: `${row.column_name}`,
    }));
    const distinctFilters: Record<string, string[]> = {};
    for (const name of data.FILTER_DIMENSIONS) {
      if (!columns.some((c) => c.name === name)) continue;
      const { rows } = await query(
        `SELECT DISTINCT ${name} AS v FROM sales WHERE ${name} IS NOT NULL ORDER BY 1 LIMIT 6`
      );
      distinctFilters[name] = rows.map((row) => `${row.v}`).filter(Boolean);
    }
    const count = await query('SELECT COUNT(*) AS n FROM sales');
    return {
      columns,
      distinctFilters,
      fileName: file.name,
      rowCount: Number(count.rows[0].n),
    };
  }

  return {
    dispose: () =>
      enqueue(() =>
        connection
          .close()
          .catch(() => undefined)
          .then(() => db.terminate())
      ),
    mount: (source: data.PresetId | File) =>
      enqueue(async () => {
        if (typeof source !== 'string') return mountFile(source);
        await query(data.presetSql(source));
        return data.presetTable(source);
      }),
    run: (source: string, filters: data.NotebookFilters) =>
      enqueue(async (): Promise<SqlQueryResult> => {
        const start = performance.now();
        try {
          const bound = data.compileSql(source, (key) => filters[key]);
          if (bound.error) throw new Error(bound.error);
          return {
            ...(await query(bound.sql)),
            elapsedMs: performance.now() - start,
            sql: bound.sql,
          };
        } catch (error) {
          return {
            columns: [],
            elapsedMs: 0,
            error: error instanceof Error ? error.message : 'Query failed',
            rows: [],
          };
        }
      }),
  };
}

export async function bootDuckDb() {
  const duckdb = (await import(
    /* webpackIgnore: true */
    CDN_URL
  )) as {
    AsyncDuckDB: new (logger: unknown, worker: Worker) => DuckDb;
    getJsDelivrBundles: () => unknown;
    selectBundle: (bundles: unknown) => Promise<Record<string, string>>;
  };
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const script = `const { open } = XMLHttpRequest.prototype;\nXMLHttpRequest.prototype.open = function (m, u, ...r) { if (!String(u).startsWith('https://extensions.duckdb.org/')) throw new Error('Network reads are off'); open.call(this, m, u, ...r); };\nimportScripts(${JSON.stringify(bundle.mainWorker)});`;
  const url = URL.createObjectURL(new Blob([script]));
  const worker = new Worker(url);
  try {
    const db = new duckdb.AsyncDuckDB({ log: () => undefined }, worker);
    await db.instantiate(bundle.mainModule);
    return createDuckDbClient(db, await db.connect());
  } catch (error) {
    worker.terminate();
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}
