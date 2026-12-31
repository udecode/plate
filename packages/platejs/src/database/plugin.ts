import {
  blockOf,
  defineFacet,
  definePlugin,
  docxRule,
  type Editor,
  type ElementNode,
  insertBlocks,
  markdownRule,
  nodeSchema,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
  replace,
  type TextNode,
  type Transaction,
} from '../core';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import type { PendingHistoryCoordinator } from '../history';
import type { DatabaseExportTable } from './clipboard';
import {
  type AutofillRequest,
  type AutofillResult,
  type DatabaseId,
  databaseId,
  type RecordSource,
} from './contract';
import { recordBudgetPlugin, type RecordLimits } from './document';
import type {
  DatabaseRowTemplate,
  DatabaseSummary,
  DatabaseView,
  SchemaChange,
} from './schema';
import type { DatabaseViewPatch } from './view-config';

type TemplateValues = Partial<Omit<DatabaseRowTemplate, 'id'>>;
/** Changes of a table besides its rows. The host records the undo of each in its history. */
export interface DatabaseEdit {
  changeSchema(change: SchemaChange): void;
  setView(viewId: string, patch: DatabaseViewPatch): void;
  reorderViews(viewIds: readonly string[]): void;
  /** Null when the host refused it. */
  createView(
    view: Pick<DatabaseView, 'layout'> &
      Partial<Pick<DatabaseView, 'groupBy' | 'name'>>
  ): Promise<DatabaseView | null>;
  duplicateView(viewId: string): Promise<DatabaseView | null>;
  deleteView(viewId: string): Promise<boolean>;
  /** Only there when the rows are pages. */
  readonly templates?: Readonly<{
    create(
      template: Pick<DatabaseRowTemplate, 'name'> & TemplateValues
    ): Promise<DatabaseRowTemplate | null>;
    update(
      templateId: string,
      values: TemplateValues
    ): Promise<DatabaseRowTemplate | null>;
    remove(templateId: string): Promise<boolean>;
  }>;
}
/** Where the tables of an app come from. */
export interface DatabaseHost {
  /** The same source for as long as the table is open. Null while there is none. */
  source(id: DatabaseId): RecordSource | null;
  /** Calls back when `source`, `edit` or `databases` gives something else. Until then, each gives the same object. */
  subscribe?(listener: () => void): () => void;
  /** Holds the undo order of writes to tables on a server. A table in a document has the undo of its document. */
  readonly history?: PendingHistoryCoordinator;
  /** For a source that has no `autofill` of its own. */
  readonly autofill?: (
    source: RecordSource,
    request: AutofillRequest
  ) => Promise<AutofillResult>;
  /** Null for a reader. */
  edit?(id: DatabaseId): DatabaseEdit | null;
  /** What a linked view can show. */
  databases?(): readonly DatabaseSummary[];
  openPage?(id: string): void;
}
/** The host that the plugin of an editor has. A `DatabaseProvider` around the editor comes before it. */
export const databaseHostFacet =
  /*#__PURE__*/
  defineFacet<DatabaseHost, DatabaseHost | null>(
    'databaseHost',
    ([host = null]) => host
  );

/** Configuration options for DatabasePlugin. */
export interface DatabasePluginOptions {
  readonly host?: DatabaseHost;
  /** Writes the rows into HTML, Markdown and Word. Pass `buildDatabaseExportTable`. Without it, they get a reference. */
  readonly exportTable?: (
    source: RecordSource,
    viewId?: string
  ) => DatabaseExportTable | null;
  /** What tables inside of the document may cost. */
  readonly limits?: RecordLimits;
}
/** Document element node representing an embedded database block. */
export interface DatabaseElementNode extends ElementNode {
  readonly type: 'database';
  readonly databaseId: string;
  readonly viewId?: string;
}
const KEY = 'database';
const DEFAULT_OPTIONS: DatabasePluginOptions = {};
type Encoded = Readonly<{ node: ElementNode | TextNode }>;
const textOf = (value: unknown) =>
  typeof value === 'string' ? value : undefined;

/** The block that shows a table. It holds the id of the table, and an app says in `host` where the rows are. */
export const DatabasePlugin =
  /*#__PURE__*/
  definePlugin({
    key: KEY,
    options: DEFAULT_OPTIONS,
    build: ({ options: { exportTable, host, limits } }) => {
      const tableOf = ({ databaseId: raw, viewId }: ElementNode | TextNode) => {
        const id = databaseId(raw);
        const source = id && host?.source(id);
        return (source && exportTable?.(source, textOf(viewId))) || null;
      };
      return [
        nodeSchema(
          {
            properties: {
              databaseId: { kind: 'string' },
              viewId: { kind: 'string' },
            },
            type: KEY,
            void: true,
          },
          KEY
        ),
        recordBudgetPlugin(limits),
        ...(host ? [provide(databaseHostFacet, host)] : []),
        ...markdownRule(KEY, { tag: KEY }),
        ...markdownRule(KEY, {
          encode: ({
            node,
            preserve,
          }: Encoded & { preserve: (...keys: string[]) => void }) => {
            const table = tableOf(node);
            if (!table) return undefined;
            preserve('databaseId', 'viewId');
            const text = (value: string) => [{ type: 'text', value }];
            return [
              { type: 'heading', depth: 3, children: text(table.title) },
              {
                type: 'table',
                children: [table.columns, ...table.rows].map((row) => ({
                  type: 'tableRow',
                  children: row.map((value) => ({
                    type: 'tableCell',
                    children: text(value),
                  })),
                })),
              },
            ];
          },
          priority: 10,
        }),
        ...docxRule(KEY, {
          encode: ({ node }: Encoded) => {
            const table = tableOf(node);
            const paragraph = (text: string) => ({
              kind: 'paragraph',
              children: [{ kind: 'text', text }],
            });
            if (!table) {
              const id =
                typeof node.databaseId === 'string' ? node.databaseId : '';
              return paragraph(`[Database: ${id}]`);
            }
            const line = (cells: readonly string[], header = false) => ({
              cells: cells.map((text) => ({
                children: [paragraph(text)],
                ...(header && { header }),
              })),
              ...(header && { header }),
            });
            return [
              { ...paragraph(table.title), style: 'Heading3' },
              {
                kind: 'table',
                rows: [
                  line(table.columns, true),
                  ...table.rows.map((row) => line(row)),
                ],
              },
            ];
          },
        }),
        provide(renderStaticFacet, {
          options: {},
          render(node) {
            const name = escapeHtmlAttr(textOf(node.databaseId) ?? '');
            const table = tableOf(node);
            const open = `<section data-database-id="${name}"`;
            if (!table) return `${open}></section>`;
            const line = (values: readonly string[], tag: 'td' | 'th') =>
              `<tr>${values
                .map((value) => `<${tag}>${escapeHtmlText(value)}</${tag}>`)
                .join('')}</tr>`;
            const rows = table.rows.map((row) => line(row, 'td')).join('');
            return `${open} data-status="ready"><table><caption>${escapeHtmlText(table.title)}</caption><thead>${line(table.columns, 'th')}</thead><tbody>${rows}</tbody></table></section>`;
          },
          type: KEY,
        }),
        provide(pluginStoreFacet, {
          /** The block that takes the focus once it is there. */
          initialState: (): { entering: string | null } => ({ entering: null }),
          key: KEY,
        }),
      ];
    },
  });

/** Puts a table at the selection: into an empty block, behind a filled one, or at the end. False when nothing went in. */
export function databaseInsert(
  target: Editor | Transaction,
  {
    databaseId: raw,
    viewId,
  }: Readonly<{ databaseId: DatabaseId; viewId?: string }>
): boolean {
  // The type keeps an empty id out, and data from a dialog or a server can still have one.
  const id = databaseId(raw);
  if (!id) return false;
  const node: ElementNode = {
    type: KEY,
    databaseId: id,
    ...(viewId && { viewId }),
    children: [],
  };
  const run = (tx: Transaction): boolean => {
    const block = blockOf(tx);
    const { doc, schema } = tx.state;
    if (!block) replace(tx, doc.size(), doc.size(), undefined, [node]);
    else if (
      block.start === block.end &&
      !schema.nodes[block.node.type]?.void
    ) {
      replace(tx, block.at, block.end + 1, block.root, [node]);
    } else insertBlocks(tx, [node], block.key, 'after');
    return true;
  };
  if ('step' in target) return run(target);
  const result = target.updateResult(run);
  return result.status !== 'refused' && result.value;
}
