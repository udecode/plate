import {
  type CodecEntry,
  type DocxTableRow,
  definePlugin,
  docxRule,
  htmlRule,
  markdownRule,
  plainTextRule,
  pluginStoreFacet,
  property,
  provide,
  schemaContribution,
} from 'platejs';
import {
  type DataSourceDefinition,
  formatCellDisplay,
  type LinkedViewSpec,
  resolveLinkedView,
} from 'platejs/database/records';

export const LINKED_VIEW_TYPE = 'linkedDatabaseView' as const;

export type LinkedViewPluginState = Readonly<{
  sources: readonly DataSourceDefinition[];
}>;

export function parseLinkedViewSpecJson(raw: string): LinkedViewSpec | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { id?: unknown }).id === 'string' &&
      typeof (parsed as { title?: unknown }).title === 'string' &&
      Array.isArray((parsed as { tabs?: unknown }).tabs)
    ) {
      return parsed as LinkedViewSpec;
    }
    return null;
  } catch {
    return null;
  }
}

function projectLinkedViewToGrid(
  specJson: string,
  pluginState: LinkedViewPluginState | undefined
): Readonly<{
  caption: string;
  header: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
}> {
  const spec = parseLinkedViewSpecJson(specJson);
  if (!spec) {
    return {
      caption: 'Linked View',
      header: ['Source'],
      rows: [],
    };
  }
  const resolved = resolveLinkedView(pluginState?.sources ?? [], spec);
  const header =
    resolved.columns.length > 0
      ? ['Source', ...resolved.columns.map((c) => c.name)]
      : ['Source', 'Row'];
  const rows = resolved.rows.map((row) =>
    resolved.columns.length > 0
      ? [
          row.sourceName,
          ...resolved.columns.map((col) =>
            formatCellDisplay(row.cells[col.id])
          ),
        ]
      : [row.sourceName, row.rowId]
  );
  return {
    caption: `${spec.title} (${resolved.activeTab.name})`,
    header,
    rows,
  };
}

export const BaseLinkedViewPlugin = definePlugin({
  key: LINKED_VIEW_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            spec: property.string({ default: '' }),
          },
          void: 'block',
        },
      },
      LINKED_VIEW_TYPE
    ),
    provide(pluginStoreFacet, {
      initialState: {
        sources: [] as readonly DataSourceDefinition[],
      },
      key: LINKED_VIEW_TYPE,
    }),
    docxRule(LINKED_VIEW_TYPE, {
      encode: ({
        node,
        pluginState,
      }: Readonly<{
        node: Readonly<{ spec?: string }>;
        pluginState?: LinkedViewPluginState;
      }>) => {
        const grid = projectLinkedViewToGrid(node.spec ?? '', pluginState);
        const toRow = (
          cells: readonly string[],
          isHeader: boolean
        ): DocxTableRow => ({
          cells: cells.map((text) => ({
            children: [
              {
                children: [
                  isHeader
                    ? { bold: true, kind: 'text' as const, text }
                    : { kind: 'text' as const, text },
                ],
                kind: 'paragraph' as const,
              },
            ],
            ...(isHeader ? { header: true } : {}),
          })),
        });
        return {
          kind: 'table' as const,
          rows: [
            toRow(grid.header, true),
            ...grid.rows.map((r) => toRow(r, false)),
          ],
        };
      },
    } as unknown as CodecEntry),
    htmlRule(LINKED_VIEW_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        const spec = element.getAttribute('data-editor-html-linked-view-spec');
        if (spec === null) return undefined;
        preserve('data-editor-html-linked-view-spec');
        return {
          children: [{ text: '' }],
          spec,
        };
      },
      encode: ({
        content,
        node,
        pluginState,
        preserve,
      }: Readonly<{
        content: unknown;
        node: Readonly<{ spec?: unknown }>;
        pluginState?: LinkedViewPluginState;
        preserve: (...keys: string[]) => void;
      }>) => {
        const spec = typeof node.spec === 'string' ? node.spec : '';
        const grid = projectLinkedViewToGrid(spec, pluginState);
        preserve('spec');
        return {
          attributes: {
            'data-editor-html-linked-view-spec': spec,
            'data-editor-linked-view': 'true',
          },
          children: [
            {
              children: [
                { children: [{ text: grid.caption }], tag: 'caption' },
                {
                  children: [
                    {
                      children: grid.header.map((text) => ({
                        children: [{ text }],
                        tag: 'th',
                      })),
                      tag: 'tr',
                    },
                  ],
                  tag: 'thead',
                },
                {
                  children: grid.rows.map((row) => ({
                    children: row.map((text) => ({
                      children: [{ text }],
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
          attributes: { 'data-editor-html-linked-view-spec': true },
          tag: 'div',
        },
      ],
    } as unknown as CodecEntry),
    markdownRule(LINKED_VIEW_TYPE, {
      decode: ({
        node,
      }: Readonly<{ node: Readonly<{ lang?: string; value?: string }> }>) => {
        if (node.lang !== 'linked-view') return undefined;
        return {
          children: [{ text: '' }],
          spec: node.value ?? '',
          type: LINKED_VIEW_TYPE,
        };
      },
      encode: ({
        node,
        preserve,
      }: Readonly<{
        node: Readonly<{ spec?: string }>;
        preserve: (...keys: string[]) => void;
      }>) => {
        preserve('spec');
        return {
          lang: 'linked-view',
          type: 'code',
          value: node.spec ?? '',
        };
      },
      node: 'code',
      priority: 10,
    } as unknown as CodecEntry),
    plainTextRule(LINKED_VIEW_TYPE, {
      encode: ({
        node,
        pluginState,
      }: Readonly<{
        node: Readonly<{ spec?: string }>;
        pluginState?: LinkedViewPluginState;
      }>) => {
        const grid = projectLinkedViewToGrid(node.spec ?? '', pluginState);
        return [grid.header, ...grid.rows]
          .map((row) => row.join('\t'))
          .join('\n');
      },
    } as unknown as CodecEntry),
  ],
});

export function createLinkedViewNode(spec: LinkedViewSpec) {
  return {
    children: [{ text: '' }],
    spec: JSON.stringify(spec),
    type: LINKED_VIEW_TYPE,
  };
}
