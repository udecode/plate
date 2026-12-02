import {
  type DocxTableRow,
  type EditorDocumentValue,
  definePlugin,
  property,
} from 'platejs';
import { getMarkdownFrontmatter } from 'platejs/markdown';

import {
  type BasesEvalOptions,
  type WorkspaceFileMeta,
  type WorkspaceRecord,
  type WorkspaceRecordResult,
  evaluateBasesQuery,
  formatFormulaScalar,
  parseBasesQuerySpec,
  parseFrontmatterRecord,
} from './records-engine';

export const RECORDS_QUERY_TYPE = 'recordsQuery' as const;

export type RecordsQueryPluginState = Readonly<{
  currentRecord: WorkspaceRecord | null;
  records: readonly WorkspaceRecord[];
}>;

/**
 * Extracts a typed `WorkspaceRecord` from a Plate `EditorDocumentValue` using
 * Plate's `getMarkdownFrontmatter(document)` and the zero-dep frontmatter parser.
 */
export function parseDocumentFrontmatterRecord(
  document: EditorDocumentValue,
  options?: Readonly<{
    file?: Partial<WorkspaceFileMeta>;
    id?: string;
  }>
): WorkspaceRecordResult {
  const frontmatter = getMarkdownFrontmatter(document);
  return parseFrontmatterRecord({
    file: options?.file,
    frontmatter: frontmatter ?? null,
    id: options?.id,
  });
}

function evaluateQueryForExport(
  source: string,
  pluginState: RecordsQueryPluginState,
  options?: Pick<BasesEvalOptions, 'viewName'>
) {
  const parsed = parseBasesQuerySpec(source);
  return evaluateBasesQuery(parsed.spec, pluginState.records, {
    currentRecord: pluginState.currentRecord,
    viewName: options?.viewName,
  });
}

/**
 * Server-safe `recordsQuery` void block plugin supporting Obsidian-Bases
 * ```` ```base ```` Markdown round-trip (at priority 10 above `BaseCodeBlockPlugin`)
 * and real-table HTML, DOCX, and plain-text export from `pluginState.records`.
 *
 * Note: Installing this plugin registers a second `code` Markdown decoder, which
 * disables Markdown streaming's single-decoder fast path and falls back to normal parse.
 */
export const BaseRecordsQueryPlugin = definePlugin(RECORDS_QUERY_TYPE, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node, pluginState }) => {
          const result = evaluateQueryForExport(node.source ?? '', pluginState);
          if (result.columns.length === 0) {
            return {
              children: [{ kind: 'text' as const, text: result.view.name }],
              kind: 'paragraph' as const,
            };
          }
          const rows: DocxTableRow[] = [
            {
              cells: result.columns.map((col) => ({
                children: [
                  {
                    children: [
                      {
                        bold: true,
                        kind: 'text' as const,
                        text: result.columnLabels[col] ?? col,
                      },
                    ],
                    kind: 'paragraph' as const,
                  },
                ],
                header: true,
              })),
            },
            ...result.rows.map((row) => ({
              cells: result.columns.map((col) => ({
                children: [
                  {
                    children: [
                      {
                        kind: 'text' as const,
                        text: formatFormulaScalar(row.values[col] ?? null),
                      },
                    ],
                    kind: 'paragraph' as const,
                  },
                ],
              })),
            })),
          ];
          return { kind: 'table' as const, rows };
        },
      },
      html: {
        decode: ({ element, preserve }) => {
          const source = element.getAttribute(
            'data-editor-html-records-query-source'
          );
          if (source === null) return undefined;
          preserve('data-editor-html-records-query-source');
          return {
            children: [{ text: '' }],
            source,
          };
        },
        encode: ({ content, node, pluginState, preserve }) => {
          const source = node.source ?? '';
          const result = evaluateQueryForExport(source, pluginState);
          preserve('source');
          return {
            attributes: {
              'data-editor-html-records-query-source': source,
              'data-editor-records-query': 'true',
              'data-view': result.view.name,
            },
            children: [
              {
                children: [
                  {
                    children: [
                      {
                        children: result.columns.map((col) => ({
                          children: [{ text: result.columnLabels[col] ?? col }],
                          tag: 'th',
                        })),
                        tag: 'tr',
                      },
                    ],
                    tag: 'thead',
                  },
                  {
                    children: result.rows.map((row) => ({
                      children: result.columns.map((col) => ({
                        children: [
                          {
                            text: formatFormulaScalar(row.values[col] ?? null),
                          },
                        ],
                        tag: 'td',
                      })),
                      tag: 'tr',
                    })),
                    tag: 'tbody',
                  },
                ],
                tag: 'table',
              },
              content,
            ],
            tag: 'div',
          };
        },
        match: [
          {
            attributes: { 'data-editor-html-records-query-source': true },
            tag: 'div',
          },
        ],
      },
      markdown: {
        decode: ({ node }) => {
          if (node.lang !== 'base') return undefined;
          return {
            children: [{ text: '' }],
            source: node.value ?? '',
            type,
          };
        },
        encode: ({ node, preserve }) => {
          preserve('source');
          return {
            lang: 'base',
            type: 'code',
            value: node.source ?? '',
          };
        },
        node: 'code',
        priority: 10,
      },
      plainText: {
        encode: ({ node, pluginState }) => {
          const result = evaluateQueryForExport(node.source ?? '', pluginState);
          const header = result.columns
            .map((col) => result.columnLabels[col] ?? col)
            .join('\t');
          const lines = result.rows.map((row) =>
            result.columns
              .map((col) => formatFormulaScalar(row.values[col] ?? null))
              .join('\t')
          );
          return [header, ...lines].join('\n');
        },
      },
    }),
  initialState: {
    currentRecord: null as WorkspaceRecord | null,
    records: [] as readonly WorkspaceRecord[],
  },
  schema: {
    element: {
      properties: {
        source: property.string({ default: '' }),
      },
      void: 'block',
    },
  },
});

export function createRecordsQueryNode(source: string) {
  return {
    children: [{ text: '' }],
    source,
    type: RECORDS_QUERY_TYPE,
  };
}
