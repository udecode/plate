import type { ComponentProps, ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

type ParameterNode = {
  description?: ReactNode;
  name: string;
};

export type TypeNode = {
  default?: ReactNode;
  deprecated?: boolean;
  description?: ReactNode;
  example?: {
    href: string;
    label: string;
  };
  experimental?: boolean;
  parameters?: ParameterNode[];
  required?: boolean;
  returns?: ReactNode;
  type: ReactNode;
  typeDescription?: ReactNode;
  typeDescriptionLink?: string;
};

function TypeCell({ item }: { item: TypeNode }) {
  return (
    <div className="space-y-1">
      <div className="font-mono text-[0.85rem]">{item.type}</div>
      {item.typeDescription ? (
        item.typeDescriptionLink ? (
          <a
            className="font-mono text-xs text-muted-foreground underline underline-offset-4"
            href={item.typeDescriptionLink}
          >
            {item.typeDescription}
          </a>
        ) : (
          <div className="font-mono text-xs text-muted-foreground">
            {item.typeDescription}
          </div>
        )
      ) : null}
    </div>
  );
}

function DescriptionCell({ item }: { item: TypeNode }) {
  return (
    <div className="space-y-2">
      {item.description ? <div>{item.description}</div> : null}
      {item.default ? (
        <div className="text-xs text-muted-foreground">
          Default: <span className="font-mono">{item.default}</span>
        </div>
      ) : null}
      {item.parameters?.length ? (
        <div className="space-y-1 text-xs">
          {item.parameters.map((parameter) => (
            <div key={parameter.name}>
              <span className="font-mono">{parameter.name}</span>
              {parameter.description ? (
                <span className="text-muted-foreground">
                  {' '}
                  - {parameter.description}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {item.returns ? (
        <div className="text-xs text-muted-foreground">
          Returns: {item.returns}
        </div>
      ) : null}
      {item.example ? (
        <div className="text-xs text-muted-foreground">
          Example:{' '}
          <a
            className="text-foreground/85 underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
            href={item.example.href}
          >
            {item.example.label}
          </a>
        </div>
      ) : null}
    </div>
  );
}

export function TypeTable({
  className,
  type,
  ...props
}: {
  type: Record<string, TypeNode>;
} & ComponentProps<'div'>) {
  return (
    <div className={cn('my-6 overflow-x-auto', className)} {...props}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[180px]">Prop</TableHead>
            <TableHead className="w-[260px]">Type</TableHead>
            <TableHead>Description</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(type).map(([name, item]) => (
            <TableRow key={name}>
              <TableCell className="align-top whitespace-normal">
                <div className="flex flex-wrap items-center gap-1.5">
                  <code>{name}</code>
                  {item.required ? (
                    <Badge
                      variant="secondary"
                      className="rounded-sm px-1 py-0 text-[0.65rem]"
                    >
                      required
                    </Badge>
                  ) : null}
                  {item.deprecated ? (
                    <Badge
                      variant="destructive"
                      className="rounded-sm px-1 py-0 text-[0.65rem]"
                    >
                      deprecated
                    </Badge>
                  ) : null}
                  {item.experimental ? (
                    <Badge
                      variant="outline"
                      className="rounded-sm px-1 py-0 text-[0.65rem]"
                    >
                      experimental
                    </Badge>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="max-w-[320px] align-top break-words whitespace-normal">
                <TypeCell item={item} />
              </TableCell>
              <TableCell className="align-top break-words whitespace-normal">
                <DescriptionCell item={item} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
