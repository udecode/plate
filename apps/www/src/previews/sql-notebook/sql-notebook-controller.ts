import {
  type Editor,
  elementOf,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  replace,
  setProps,
  span,
  valueOf,
  widthOf,
} from 'platejs';

import { SqlNotebookPlugin } from './sql-notebook-blocks';
import * as data from './sql-notebook-datasets';
import { bootDuckDb } from './sql-notebook-duckdb';
import * as model from './sql-notebook-model';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const TypedSqlNotebookPlugin = SqlNotebookPlugin as typeof SqlNotebookPlugin & {
  readonly __store?: model.NotebookState;
};

const topBlockKeys = (editor: Editor) => {
  const keys: Array<
    ReturnType<typeof editor.doc.nodes> extends Iterable<infer T>
      ? T extends readonly [infer K, ...unknown[]]
        ? K
        : never
      : never
  > = [];
  let pos = 0;
  for (const child of valueOf(editor).children) {
    const [hit] = editor.doc.nodes(span(pos, pos + 1));
    if (hit) keys.push(hit[0]);
    pos += widthOf(editor.state, child);
  }
  return keys;
};

export function createNotebookController(editor: Editor) {
  const store = getPluginStore(editor, TypedSqlNotebookPlugin);
  const patch = (state: Partial<model.NotebookState>) => store.set(state);
  const dag = model.createNotebookDag();
  const stale = new Set<string>();
  let boot: ReturnType<typeof bootDuckDb>;
  let loaded: data.OpenTable = model.INITIAL_STATE;
  let written = loaded;
  let [mounts, landed, runs] = [0, 0, 0];

  function writeDocument() {
    const [before, prose] = [written, loaded].map(data.proseFor);
    const cells = data.cellsFor(loaded.table.columns);
    const keys = topBlockKeys(editor);
    editor.update(
      (tx) => {
        valueOf(editor).children.forEach((node, i) => {
          const key = keys[i];
          if (!key) return;
          const cell = isElementNode(node)
            ? cells.find(({ id }) => id === node.cellId)
            : undefined;
          if (cell) setProps(tx, key, { sql: cell.sql });
          const text = nodeText(node);
          const role = (['title', 'note'] as const).find(
            (k) => before[k] === text && prose[k] !== text
          );
          const block = role ? elementOf(tx, key) : null;
          if (role && block) {
            replace(tx, block.start, block.end, block.root, [
              { text: prose[role] },
            ]);
          }
        });
      },
      { save: false }
    );
    written = loaded;
  }

  async function run(cellId?: string) {
    if (landed !== mounts) return;
    const filters = store.get('filters');
    const cells = valueOf(editor)
      .children.filter((n) => isElementNode(n) && n.type === 'sqlQueryCell')
      .map((n) => ({
        id: isElementNode(n) && typeof n.cellId === 'string' ? n.cellId : '',
        sql: isElementNode(n) && typeof n.sql === 'string' ? n.sql : '',
      }));
    const changed = dag.sync(cells, filters, landed);
    if (cellId) changed.push(cellId);
    if (!changed.length) return;
    changed.forEach((id) => stale.add(id));
    runs += 1;
    const turn = runs;
    const client = await boot;
    for (const { id, sql } of cells) {
      if (!stale.has(id)) continue;
      const result = await client.run(sql, filters);
      if (turn !== runs) return;
      stale.delete(id);
      patch({
        results: { ...store.get('results'), [id]: result },
        summary: dag.setResult(id, result),
      });
    }
  }

  async function mount(source: data.PresetId | File) {
    const isPreset = typeof source === 'string';
    const dataset = isPreset ? source : 'custom';
    const loading = isPreset ? data.PRESETS[source].fileName : source.name;
    mounts += 1;
    const turn = mounts;
    let notice: string | null = null;
    let status: model.NotebookState['status'] = 'offline';
    patch({ dataset, loading, notice });
    try {
      const client = await boot;
      status = 'ready';
      loaded = { dataset, table: await client.mount(source) };
    } catch (error) {
      notice = `Could not open ${loading}. ${error instanceof Error ? error.message : ''}`;
    }
    if (turn !== mounts) return;
    if (loaded !== written) {
      writeDocument();
      if (loaded.dataset === 'custom') {
        patch({ filters: model.INITIAL_STATE.filters });
      }
    }
    patch({ ...loaded, loading: null, notice });
    if (status === 'ready') {
      landed = turn;
      await run();
    }
    if (turn === mounts) patch({ status });
  }

  return {
    mount,
    patch,
    start() {
      boot = bootDuckDb();
      patch({
        controls: {
          patch(state) {
            patch(state);
            void run();
          },
          runCell(cellId, sql) {
            if (landed !== mounts) return;
            const idx = valueOf(editor).children.findIndex(
              (n) => isElementNode(n) && n.cellId === cellId
            );
            const key = idx !== -1 ? topBlockKeys(editor)[idx] : null;
            if (key) editor.update((tx) => setProps(tx, key, { sql }));
            if (!stale.has(cellId)) void run(cellId);
          },
        },
      });
      const unsubscribe = editor.subscribe(() => void run());
      void mount('parquet');
      const timer = setTimeout(() => {
        if (store.get('status') === 'booting') patch({ status: 'offline' });
      }, 15_000);
      return () => {
        clearTimeout(timer);
        unsubscribe();
        mounts += 1;
        void boot.then((c) => c.dispose()).catch(() => undefined);
      };
    },
  };
}
