'use no memo';

import { getPluginStore } from 'platejs';
import {
  type ConditionalColorToken,
  type DataSourceDefinition,
  formatCellDisplay,
  type MapViewProjection,
  resolveLinkedView,
} from 'platejs/database/records';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import {
  BaseLinkedViewPlugin,
  parseLinkedViewSpecJson,
} from './records-autofill-views-plugin';

const COLOR_ROW_CLASSES: Record<ConditionalColorToken, string> = {
  amber: 'bg-amber-500/10',
  blue: 'bg-blue-500/10',
  gray: 'bg-muted/50',
  green: 'bg-emerald-500/10',
  pink: 'bg-pink-500/10',
  purple: 'bg-purple-500/10',
  red: 'bg-red-500/10',
};

const COLOR_BADGE_CLASSES: Record<ConditionalColorToken, string> = {
  amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-200',
  blue: 'bg-blue-500/15 text-blue-800 dark:text-blue-200',
  gray: 'bg-muted text-muted-foreground',
  green: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  pink: 'bg-pink-500/15 text-pink-800 dark:text-pink-200',
  purple: 'bg-purple-500/15 text-purple-800 dark:text-purple-200',
  red: 'bg-red-500/15 text-red-800 dark:text-red-200',
};

const MAP_PIN_HEX: Record<ConditionalColorToken, string> = {
  amber: '#d97706',
  blue: '#2563eb',
  gray: '#64748b',
  green: '#16a34a',
  pink: '#db2777',
  purple: '#9333ea',
  red: '#dc2626',
};

export function LinkedViewMapSvgStatic({
  map,
  title = 'Map view',
}: {
  map: MapViewProjection;
  title?: string;
}) {
  const { clusters, height, width } = map;
  return (
    <svg
      aria-label={title}
      className="h-auto w-full rounded-md border border-border bg-muted/20"
      data-slot="linked-view-map-svg"
      role="img"
      viewBox={`0 0 ${width} ${height}`}
    >
      <title>{title}</title>
      {[1, 2, 3, 4].map((i) => (
        <line
          key={`v-${i}`}
          stroke="currentColor"
          strokeDasharray="3 4"
          strokeOpacity="0.14"
          x1={Math.round((width / 5) * i)}
          x2={Math.round((width / 5) * i)}
          y1={0}
          y2={height}
        />
      ))}
      {[1, 2, 3].map((i) => (
        <line
          key={`h-${i}`}
          stroke="currentColor"
          strokeDasharray="3 4"
          strokeOpacity="0.14"
          x1={0}
          x2={width}
          y1={Math.round((height / 4) * i)}
          y2={Math.round((height / 4) * i)}
        />
      ))}
      {clusters.map((cluster) => {
        const fill = MAP_PIN_HEX[cluster.color] ?? MAP_PIN_HEX.blue;
        const r = cluster.count > 1 ? 13 : 8;
        const shortLabel =
          cluster.label.length > 26
            ? `${cluster.label.slice(0, 25)}...`
            : cluster.label;
        return (
          <g data-cluster-id={cluster.id} key={cluster.id}>
            <circle
              cx={cluster.x}
              cy={cluster.y}
              fill={fill}
              fillOpacity="0.18"
              r={r + 4}
            />
            <circle
              cx={cluster.x}
              cy={cluster.y}
              fill={fill}
              r={r}
              stroke="#ffffff"
              strokeWidth="2"
            />
            {cluster.count > 1 && (
              <text
                fill="#ffffff"
                fontSize="10"
                fontWeight="700"
                textAnchor="middle"
                x={cluster.x}
                y={cluster.y + 4}
              >
                {cluster.count}
              </text>
            )}
            <text
              className="fill-foreground"
              fontSize="11"
              fontWeight="500"
              textAnchor="middle"
              x={cluster.x}
              y={Math.max(14, cluster.y - r - 6)}
            >
              {shortLabel}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function LinkedViewStatic(
  props: EditorElementProps & {
    sources?: readonly DataSourceDefinition[];
  }
) {
  const spec = parseLinkedViewSpecJson(
    typeof props.element.spec === 'string' ? props.element.spec : ''
  );
  const stateSources =
    props.sources ??
    (
      getPluginStore(props.editor, BaseLinkedViewPlugin).get() as
        | { sources?: readonly DataSourceDefinition[] }
        | undefined
    )?.sources ??
    [];

  if (!spec) {
    return (
      <EditorElement {...props}>
        <div
          className="my-3 rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground"
          data-slot="linked-view-static"
        >
          Invalid linked view spec
        </div>
      </EditorElement>
    );
  }

  const resolved = resolveLinkedView(stateSources, spec);

  return (
    <EditorElement {...props}>
      <section
        aria-label={spec.title}
        className="my-4 overflow-hidden rounded-lg border border-border bg-background text-sm"
        data-slot="linked-view-static"
        data-view-type={resolved.activeTab.viewType}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2">
          <div className="font-medium text-foreground">{spec.title}</div>
          <div className="text-xs text-muted-foreground">
            {resolved.activeTab.name} · {resolved.rows.length} rows
          </div>
        </div>

        <div className="p-3">
          {resolved.activeTab.viewType === 'map' && resolved.map ? (
            <LinkedViewMapSvgStatic map={resolved.map} title={spec.title} />
          ) : resolved.activeTab.viewType === 'feed' && resolved.feed ? (
            <div className="space-y-2">
              {resolved.feed.map((item) => (
                <article
                  className={`rounded-md border border-border p-3 ${item.color.rowColor ? COLOR_ROW_CLASSES[item.color.rowColor] : ''}`}
                  key={item.rowKey}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {item.title}
                    </span>
                    {item.status && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {item.status}
                      </span>
                    )}
                  </div>
                  {item.excerpt && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {item.excerpt}
                    </p>
                  )}
                </article>
              ))}
            </div>
          ) : resolved.activeTab.viewType === 'dashboard' &&
            resolved.dashboard ? (
            <div className="grid grid-cols-12 gap-3">
              {resolved.dashboard.widgets.map((widget) => (
                <div
                  className="col-span-12 rounded-md border border-border bg-card p-3 sm:col-span-6"
                  key={widget.id}
                >
                  <div className="text-xs font-medium text-muted-foreground">
                    {widget.title}
                  </div>
                  {widget.kind === 'kpi' && (
                    <div className="mt-1 text-2xl font-semibold text-foreground">
                      {widget.formattedValue}
                    </div>
                  )}
                  {widget.kind === 'bar_chart' && (
                    <div className="mt-2 space-y-1.5">
                      {widget.buckets.map((bucket) => (
                        <div
                          className="flex items-center gap-2 text-xs"
                          key={bucket.key}
                        >
                          <span className="w-24 truncate text-muted-foreground">
                            {bucket.label}
                          </span>
                          <div className="h-2 flex-1 rounded bg-muted">
                            <div
                              className="h-2 rounded bg-primary"
                              style={{
                                width: `${widget.maxValue > 0 ? Math.max(4, Math.round((Math.abs(bucket.value) / widget.maxValue) * 100)) : 0}%`,
                              }}
                            />
                          </div>
                          <span className="w-10 text-right font-mono">
                            {bucket.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {widget.kind === 'map' && (
                    <div className="mt-2">
                      <LinkedViewMapSvgStatic
                        map={widget.map}
                        title={widget.title}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    {resolved.sourcesUsed.length > 1 && (
                      <th className="px-2 py-1.5 font-medium">Source</th>
                    )}
                    {resolved.columns.map((col) => (
                      <th className="px-2 py-1.5 font-medium" key={col.id}>
                        {col.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {resolved.rows.map((row) => (
                    <tr
                      className={`border-b border-border/60 last:border-b-0 ${row.color.rowColor ? COLOR_ROW_CLASSES[row.color.rowColor] : ''}`}
                      key={row.rowKey}
                    >
                      {resolved.sourcesUsed.length > 1 && (
                        <td className="px-2 py-1.5 text-muted-foreground">
                          {row.sourceName}
                        </td>
                      )}
                      {resolved.columns.map((col) => {
                        const cellColor = row.color.cellColors[col.id];
                        return (
                          <td className="px-2 py-1.5" key={col.id}>
                            {cellColor ? (
                              <span
                                className={`inline-block rounded px-1.5 py-0.5 font-medium ${COLOR_BADGE_CLASSES[cellColor]}`}
                              >
                                {formatCellDisplay(row.cells[col.id])}
                              </span>
                            ) : (
                              formatCellDisplay(row.cells[col.id])
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </EditorElement>
  );
}

export const LinkedViewStaticKit = [
  BaseLinkedViewPlugin.configure({
    component: LinkedViewStatic,
  }),
];
