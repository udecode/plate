import Link from 'next/link';

import { CopyButton } from '@/components/copy-button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { hasComponentDocsPage } from '@/lib/docs-routes';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getRegistryTitle } from '@/lib/registry-utils';

export function getToolbarButtonItems() {
  return getRegistryMetadata()
    .items.filter(
      (item) =>
        hasComponentDocsPage(item) && item.name.endsWith('-toolbar-button')
    )
    .map((item) => ({
      command: `npx shadcn@latest add @plate/${item.name}`,
      description: item.description ?? '',
      href: `/docs/components/${item.name}` as const,
      name: item.name,
      title: getRegistryTitle(item),
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function ToolbarButtonsCatalog() {
  const items = getToolbarButtonItems();

  return (
    <div className="my-6 overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-56">Button</TableHead>
            <TableHead>Purpose</TableHead>
            <TableHead className="w-64">Install</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.name}>
              <TableCell className="font-medium whitespace-normal">
                <Link
                  className="underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                  href={item.href}
                >
                  {item.title}
                </Link>
              </TableCell>
              <TableCell className="whitespace-normal text-muted-foreground">
                {item.description}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <div className="flex items-center gap-1.5">
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    @plate/{item.name}
                  </code>
                  <CopyButton
                    className="static size-6 text-muted-foreground hover:text-foreground"
                    value={item.command}
                  />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
