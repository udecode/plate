import { TypeTable, type TypeNode } from '@/components/docs-type-table';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  type ApiReferenceQuery,
  getApiSymbolFlags,
  getComponentPropsExports,
  queryApiReferenceSymbols,
} from '@/lib/docs-reference';
import { cn } from '@/lib/utils';

function formatCompactSignature(signature: string) {
  const firstLine = signature.split('\n')[0].trim();

  if (signature.includes('\n')) {
    return `${firstLine} ...`;
  }

  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine;
}

export function ApiReference({
  className,
  entrypoint,
  kind,
  prefix,
  runtimeOnly = false,
  symbols,
}: ApiReferenceQuery & { className?: string }) {
  const entries = queryApiReferenceSymbols({
    entrypoint,
    kind,
    prefix,
    runtimeOnly,
    symbols,
  });

  if (entries.length === 0) return null;

  return (
    <div className={cn('my-6 space-y-3', className)} data-slot="api-reference">
      {entrypoint && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Entrypoint</span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
            {entrypoint}
          </code>
          <span className="ml-auto">
            {entries.length} export{entries.length === 1 ? '' : 's'}
          </span>
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[200px]">Symbol</TableHead>
              <TableHead className="w-[90px]">Kind</TableHead>
              <TableHead className="w-[300px]">Signature</TableHead>
              <TableHead>Description</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => {
              const flags = getApiSymbolFlags(entry);

              return (
                <TableRow key={`${entry.entrypoint}:${entry.name}`}>
                  <TableCell className="align-top whitespace-normal">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <code className="font-mono text-xs font-medium">
                        {entry.name}
                      </code>
                      {!entry.runtime && (
                        <Badge
                          className="rounded-sm px-1 py-0 text-[0.65rem]"
                          variant="secondary"
                        >
                          type
                        </Badge>
                      )}
                      {flags.deprecated && (
                        <Badge
                          className="rounded-sm px-1 py-0 text-[0.65rem]"
                          variant="destructive"
                        >
                          deprecated
                        </Badge>
                      )}
                      {flags.experimental && (
                        <Badge
                          className="rounded-sm px-1 py-0 text-[0.65rem]"
                          variant="outline"
                        >
                          experimental
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="align-top font-mono text-xs whitespace-normal text-muted-foreground">
                    {entry.kind}
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <code className="block max-w-[320px] font-mono text-xs break-words text-muted-foreground">
                      {formatCompactSignature(entry.signature)}
                    </code>
                  </TableCell>
                  <TableCell className="align-top text-xs leading-relaxed break-words whitespace-normal text-muted-foreground">
                    {entry.documentation || '—'}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export function ComponentProps({
  className,
  heading = false,
  name,
}: {
  className?: string;
  heading?: boolean;
  name: string;
}) {
  const exportsList = getComponentPropsExports(name);

  if (exportsList.length === 0) return null;

  return (
    <section
      className={cn('mt-10 space-y-6', className)}
      data-slot="component-props"
    >
      {heading && (
        <h2
          id="props"
          className="mt-10 scroll-m-28 font-heading text-xl font-medium tracking-tight"
        >
          Props
        </h2>
      )}
      {exportsList.map((exp) => {
        const typeRecord: Record<string, TypeNode> = {};

        for (const prop of exp.props) {
          typeRecord[prop.name] = {
            default: prop.default,
            deprecated: prop.deprecated,
            description: prop.description,
            experimental: prop.experimental,
            required: prop.required,
            type: prop.type,
          };
        }

        return (
          <div key={exp.name} className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-heading text-base font-semibold tracking-tight">
                <code>{exp.name}</code>
              </h3>
              {exp.extends?.length ? (
                <span className="text-xs text-muted-foreground">
                  Extends{' '}
                  {exp.extends.map((base, index) => (
                    <span key={base}>
                      {index > 0 ? ', ' : ''}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                        {base}
                      </code>
                    </span>
                  ))}
                </span>
              ) : null}
            </div>
            {exp.description && (
              <p className="text-sm text-muted-foreground">{exp.description}</p>
            )}
            <TypeTable className="my-2" type={typeRecord} />
          </div>
        );
      })}
    </section>
  );
}
