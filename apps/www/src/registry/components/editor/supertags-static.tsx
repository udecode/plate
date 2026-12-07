import { cn } from 'cn';
import { EditorElement, type EditorElementProps } from 'platejs/static';
import * as React from 'react';

import {
  type SupertagBaseViewSpec,
  type SupertagDocumentRecord,
  type SupertagSchemaRegistry,
  evaluateSupertagBaseView,
  normalizeSupertagId,
} from '@/registry/lib/supertags-engine';

import {
  BaseActionButtonPlugin,
  BaseInlineFormulaPlugin,
  BaseSupertagPlugin,
} from './supertags-plugin';

export function SupertagElementStatic(
  props: EditorElementProps<typeof BaseSupertagPlugin>
) {
  const rawTag = typeof props.element.tag === 'string' ? props.element.tag : '';
  const tag = normalizeSupertagId(rawTag) || rawTag;
  return (
    <EditorElement
      {...props}
      as="span"
      className="mx-0.5 inline-block align-baseline"
    >
      <span
        className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/70 px-1.5 py-0.5 align-baseline font-mono text-xs font-medium text-foreground"
        data-slot="supertag-pill"
      >
        <span className="text-muted-foreground">#</span>
        <span>{tag}</span>
      </span>
      {props.children}
    </EditorElement>
  );
}

export function InlineFormulaElementStatic(
  props: EditorElementProps<typeof BaseInlineFormulaPlugin>
) {
  const expression =
    typeof props.element.expression === 'string'
      ? props.element.expression
      : '';
  return (
    <EditorElement
      {...props}
      as="span"
      className="mx-0.5 inline-block align-baseline"
    >
      <span
        className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/60 px-1.5 py-0.5 align-baseline font-mono text-xs text-foreground"
        data-slot="inline-formula-chip"
      >
        <span className="text-muted-foreground">=</span>
        <span>{expression}</span>
      </span>
      {props.children}
    </EditorElement>
  );
}

export function ActionButtonElementStatic(
  props: EditorElementProps<typeof BaseActionButtonPlugin>
) {
  const label =
    typeof props.element.label === 'string' ? props.element.label : '';
  return (
    <EditorElement
      {...props}
      as="span"
      className="mx-0.5 inline-block align-baseline"
    >
      <span
        className="inline-flex items-center gap-1 rounded-md border border-border bg-primary/10 px-2 py-0.5 align-baseline text-xs font-medium text-foreground"
        data-slot="action-button-chip"
      >
        <span>{label}</span>
      </span>
      {props.children}
    </EditorElement>
  );
}

export interface SupertagBaseViewStaticProps {
  readonly className?: string;
  readonly docs: readonly SupertagDocumentRecord[];
  readonly registry: SupertagSchemaRegistry;
  readonly spec: SupertagBaseViewSpec;
}

export function SupertagBaseViewStatic({
  className,
  docs,
  registry,
  spec,
}: SupertagBaseViewStaticProps) {
  const result = evaluateSupertagBaseView(spec, docs, registry);
  return (
    <div
      className={cn(
        'overflow-x-auto rounded-lg border border-border bg-background text-sm',
        className
      )}
      data-slot="supertag-base-view-static"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="font-medium text-foreground">{spec.name}</span>
        <span className="text-xs text-muted-foreground">
          {result.totalCount} records
        </span>
      </div>
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/40 text-muted-foreground">
            <th className="px-3 py-2 font-medium">Document</th>
            <th className="px-3 py-2 font-medium">Tags</th>
            {spec.columns.map((col) => (
              <th key={col} className="px-3 py-2 font-medium">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => (
            <tr
              key={row.docId}
              className="border-b border-border last:border-0"
            >
              <td className="px-3 py-2 font-medium text-foreground">
                {row.title}
              </td>
              <td className="px-3 py-2 font-mono text-muted-foreground">
                {row.supertags.map((t) => `#${t}`).join(' ')}
              </td>
              {spec.columns.map((col) => {
                const raw = row.properties[col];
                const display =
                  raw === null || raw === undefined
                    ? '—'
                    : Array.isArray(raw)
                      ? raw.join(', ')
                      : String(raw);
                return (
                  <td key={col} className="px-3 py-2 text-muted-foreground">
                    {display}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const BaseSupertagsKit = [
  BaseSupertagPlugin.configure({ component: SupertagElementStatic }),
  BaseInlineFormulaPlugin.configure({ component: InlineFormulaElementStatic }),
  BaseActionButtonPlugin.configure({ component: ActionButtonElementStatic }),
];
