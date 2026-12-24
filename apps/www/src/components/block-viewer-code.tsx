'use client';

import {
  Check,
  ChevronRight,
  Clipboard,
  File,
  Folder,
  Package,
} from 'lucide-react';
import * as React from 'react';

import { CopyNpmCommandButton } from '@/components/copy-button';
import { getIconForLanguageExtension } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Sidebar,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarProvider,
} from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { toShellPackageArguments } from '@/lib/registry-install';
import type { FileTree } from '@/lib/rehype-utils';
import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import { useBlockViewer } from './block-viewer-context';

export function BlockViewerCode({
  inline,
  size,
}: {
  inline?: boolean;
  size?: 'default' | 'sm';
}) {
  const { activeFile, dependencies, highlightedFiles, isLoading } =
    useBlockViewer();
  const deps = toShellPackageArguments(dependencies);

  const file = highlightedFiles?.find(
    (innerFile) => innerFile.target === activeFile
  );

  const containerClassName = cn(
    'flex flex-col overflow-hidden bg-code text-code-foreground group-data-[view=preview]/block-view-wrapper:hidden sm:flex-row md:h-(--height)',
    !inline && 'mr-[14px] rounded-xl border'
  );

  if (!file?.content && isLoading) {
    return (
      <div className={containerClassName}>
        <BlockViewerFileTree size={size} />
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center">
          <Spinner />
        </div>
      </div>
    );
  }
  if (!file) {
    return null;
  }

  const language = file.path.split('.').pop() ?? 'tsx';

  return (
    <div className={containerClassName}>
      <BlockViewerFileTree size={size} />
      <figure
        className={cn(
          'mx-0! mt-0 flex min-w-0 flex-1 flex-col border-none',
          !inline && 'rounded-xl'
        )}
        data-rehype-pretty-code-figure=""
      >
        <figcaption
          className="flex h-12 shrink-0 items-center gap-2 border-b px-4 py-2 text-code-foreground [&_svg]:size-4 [&_svg]:text-code-foreground [&_svg]:opacity-70"
          data-language={language}
        >
          {getIconForLanguageExtension(language)}
          <MiddleTruncate className="flex-1">
            {file.target ?? ''}
          </MiddleTruncate>
          <div className="flex items-center gap-2">
            {dependencies.length > 0 && (
              <CopyNpmCommandButton
                className="size-7 rounded-lg bg-transparent p-0 text-code-foreground shadow-none hover:bg-muted-foreground/15 hover:text-code-foreground focus:bg-muted-foreground/15 focus:text-code-foreground focus-visible:bg-muted-foreground/15 focus-visible:text-code-foreground active:bg-muted-foreground/15 active:text-code-foreground [&>svg]:size-3"
                commands={{
                  __bunCommand__: `bun add ${deps}`,
                  __npmCommand__: `npm install ${deps}`,
                  __pnpmCommand__: `pnpm add ${deps}`,
                  __yarnCommand__: `yarn add ${deps}`,
                }}
                icon={<Package />}
              />
            )}

            <BlockCopyCodeButton />
          </div>
        </figcaption>
        {file.highlightedContent ? (
          <div
            key={file.path}
            className="no-scrollbar overflow-y-auto"
            // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] The registry highlighter owns and escapes this generated HTML before it reaches the viewer.
            dangerouslySetInnerHTML={{ __html: file.highlightedContent }}
          />
        ) : (
          <pre
            key={file.path}
            className="no-scrollbar overflow-auto p-4 font-mono text-xs leading-relaxed"
          >
            <code>{file.content ?? ''}</code>
          </pre>
        )}
      </figure>
    </div>
  );
}

function BlockViewerFileTree({ size }: { size?: 'default' | 'sm' }) {
  const { highlightedFiles, tree } = useBlockViewer();

  if (!tree || highlightedFiles?.length === 1) {
    return null;
  }

  return (
    <div className={cn('shrink-0 sm:w-72', size === 'sm' && 'sm:w-64')}>
      <SidebarProvider className="flex min-h-full! flex-col border-b sm:border-r sm:border-b-0">
        <Sidebar
          className="min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto"
          collapsible="none"
        >
          <SidebarGroupLabel className="h-12 rounded-none border-b px-4 text-sm">
            Files
          </SidebarGroupLabel>
          <SidebarGroup className="p-0">
            <SidebarGroupContent>
              <SidebarMenu className="translate-x-0 gap-1">
                {tree.map((file) => (
                  <Tree key={file.name} index={1} item={file} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </Sidebar>
      </SidebarProvider>
    </div>
  );
}

function Tree({ index, item }: { index: number; item: FileTree }) {
  const { activeFile, setActiveFile } = useBlockViewer();

  if (!item.children) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          className={cn(
            'gap-1.5 whitespace-nowrap rounded-none pr-2 pl-(--index) hover:bg-muted-foreground/15 focus:bg-muted-foreground/15 focus-visible:bg-muted-foreground/15 active:bg-muted-foreground/15 data-[active=true]:bg-muted-foreground/15'
          )}
          style={
            {
              '--index': `${1 + (index - 1) * 0.75}rem`,
            } as React.CSSProperties
          }
          onClick={() => item.path && setActiveFile(item.path)}
          data-index={index}
          isActive={item.path === activeFile}
        >
          <File className="size-4 shrink-0 text-muted-foreground" />
          <MiddleTruncate>{item.name}</MiddleTruncate>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <Collapsible
        className="group/collapsible [&[data-state=open]>button>svg:first-child]:rotate-90"
        defaultOpen
      >
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            className={cn(
              'gap-1.5 whitespace-nowrap rounded-none pr-2 pl-(--index) hover:bg-muted-foreground/15 focus:bg-muted-foreground/15 focus-visible:bg-muted-foreground/15 active:bg-muted-foreground/15 data-[active=true]:bg-muted-foreground/15 data-[state=open]:hover:bg-muted-foreground/15'
            )}
            style={
              {
                '--index': `${0.5 + (index - 1) * 0.75}rem`,
              } as React.CSSProperties
            }
          >
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform" />
            <Folder className="size-4 shrink-0 text-muted-foreground" />
            <MiddleTruncate>{item.name}</MiddleTruncate>
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub className="m-0 w-full translate-x-0 border-none p-0">
            {item.children.map((subItem, key) => (
              <Tree key={key} index={index + 1} item={subItem} />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </Collapsible>
    </SidebarMenuItem>
  );
}

function BlockCopyCodeButton() {
  const { activeFile, highlightedFiles } = useBlockViewer();
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const file = highlightedFiles?.find(
    (innerFile2) => innerFile2.target === activeFile
  );

  const content = file?.content;

  if (!content) {
    return null;
  }

  return (
    <Button
      size="icon"
      variant="ghost"
      className="size-7 shrink-0 rounded-lg p-0 hover:bg-muted-foreground/15 focus:bg-muted-foreground/15 focus-visible:bg-muted-foreground/15 active:bg-muted-foreground/15 data-[active=true]:bg-muted-foreground/15 [&>svg]:size-3"
      onClick={() => {
        copyToClipboard(content);
      }}
    >
      {isCopied ? <Check /> : <Clipboard />}
    </Button>
  );
}
