'use client';

import {
  Check,
  Fullscreen,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { siteConfig } from '@/config/site';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import {
  type BlockViewerContext,
  useBlockViewer,
} from './block-viewer-context';

const isInstallable = ({ meta }: BlockViewerContext['item']) =>
  !meta?.src && !meta?.isPro && meta?.registry !== false;

function InstallCommandButton({
  className,
  inline = false,
}: {
  className?: string;
  inline?: boolean;
}) {
  const { item } = useBlockViewer();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const command = getRegistryInstallCommand(item.name);
  const Icon = isCopied ? Check : Terminal;

  return (
    <Button
      className={cn(
        'shadow-none',
        inline
          ? 'size-7 text-muted-foreground'
          : 'max-w-full min-w-0 gap-1.5 px-2.5',
        className
      )}
      size={inline ? 'icon' : 'sm'}
      title={command}
      type="button"
      variant={inline ? 'ghost' : 'outline'}
      onClick={() => {
        copyToClipboard(getRegistryClipboardInstallCommand(item.name));
      }}
    >
      <Icon className={cn('shrink-0', inline ? 'size-3.5' : 'size-3.5')} />
      <span className="sr-only">Copy install command</span>
      {!inline && <span className="truncate font-mono text-xs">{command}</span>}
    </Button>
  );
}

function ProCodeLink({ className }: { className?: string }) {
  const { item } = useBlockViewer();
  const href = item.meta?.descriptionSrc ?? siteConfig.links.spaceTemplate;

  return (
    <Button asChild className={cn('px-2.5 text-xs', className)} size="sm">
      <Link
        href={toLinkHref(href)}
        target={href.startsWith('/') ? undefined : '_blank'}
      >
        Get the code
      </Link>
    </Button>
  );
}

export function BlockViewerToolbar() {
  const { item, resizablePanelRef, setIframeKey, setView, view } =
    useBlockViewer();
  const isPro = item.meta?.isPro;
  const installable = isInstallable(item);
  const previewUrl =
    item.meta?.src?.replace('?iframe=true', '') ?? `/view/${item.name}`;
  const description = item.meta?.descriptionSrc ?? previewUrl;

  const hasDescription = Boolean(item.description);

  return (
    <div className="flex w-full items-center gap-2 sm:pl-2 md:pr-6">
      <Tabs
        className="hidden shrink-0 sm:flex"
        value={view}
        onValueChange={(value) => {
          setView(value as 'code' | 'preview');
        }}
      >
        <TabsList
          className={cn(
            'h-8! items-center rounded-lg p-1 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2 *:data-[slot=tabs-trigger]:text-xs',
            !isPro && 'grid grid-cols-2'
          )}
        >
          <TabsTrigger value="preview">Preview</TabsTrigger>

          {!isPro && <TabsTrigger value="code">Code</TabsTrigger>}
        </TabsList>
      </Tabs>

      {hasDescription ? (
        <>
          <Separator
            orientation="vertical"
            className="mx-2 hidden h-4! sm:flex"
          />

          <Link
            className="min-w-0 truncate text-sm font-medium underline-offset-2 hover:underline"
            href={toLinkHref(description)}
            target={description.startsWith('/') ? '_self' : '_blank'}
          >
            {item.description}
          </Link>
        </>
      ) : null}

      <div
        className={cn(
          'flex min-w-0 items-center gap-2',
          hasDescription ? 'ml-auto' : 'w-full sm:ml-auto sm:w-auto'
        )}
      >
        <div className="hidden h-8 items-center gap-1.5 rounded-md border p-[3px] shadow-none lg:flex">
          <ToggleGroup
            className="gap-1 *:data-[slot=toggle-group-item]:size-6! *:data-[slot=toggle-group-item]:rounded-sm!"
            defaultValue="100"
            onValueChange={(value) => {
              setView('preview');

              if (resizablePanelRef?.current) {
                resizablePanelRef.current.resize(`${value}%`);
              }
            }}
            type="single"
          >
            <ToggleGroupItem value="100" title="Desktop">
              <Monitor />
            </ToggleGroupItem>
            <ToggleGroupItem value="60" title="Tablet">
              <Tablet />
            </ToggleGroupItem>
            <ToggleGroupItem value="30" title="Mobile">
              <Smartphone />
            </ToggleGroupItem>
            <Separator orientation="vertical" className="h-4!" />
            <Button
              asChild
              size="icon"
              variant="ghost"
              className="size-6 rounded-sm p-0"
              title="Open in New Tab"
            >
              <Link href={toLinkHref(previewUrl)} target="_blank">
                <span className="sr-only">Open in New Tab</span>
                <Fullscreen />
              </Link>
            </Button>
            <Separator orientation="vertical" className="h-4!" />
            <Button
              size="icon"
              variant="ghost"
              className="size-6 rounded-sm p-0"
              title="Refresh Preview"
              onClick={() => {
                setIframeKey((key) => key + 1);
              }}
            >
              <RotateCw />
              <span className="sr-only">Refresh Preview</span>
            </Button>
          </ToggleGroup>
        </div>

        {(installable || isPro) && (
          <Separator
            orientation="vertical"
            className="mx-1 hidden h-4! lg:flex"
          />
        )}
        {installable && (
          <InstallCommandButton
            className={cn(!hasDescription && !isPro && 'w-full sm:w-auto')}
          />
        )}
        {isPro && <ProCodeLink />}
      </div>
    </div>
  );
}

export function InlineBlockViewerToolbar() {
  const { item, setIframeKey, setView, view } = useBlockViewer();
  const isPro = item.meta?.isPro;
  const previewUrl =
    item.meta?.src?.replace('?iframe=true', '') ??
    (isPro
      ? siteConfig.links.spaceIframe.replace(/\?(?:embed=1|iframe=true)$/, '')
      : `/blocks/${item.name}`);

  return (
    <div className="flex w-full items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5">
      {isPro ? (
        <span className="font-mono text-[11px] tracking-[0.06em] text-muted-foreground uppercase">
          Preview
        </span>
      ) : (
        <Tabs
          value={view}
          onValueChange={(value) => {
            setView(value as 'code' | 'preview');
          }}
        >
          <TabsList className="grid h-7! grid-cols-2 items-center rounded-md p-0.5 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2.5 *:data-[slot=tabs-trigger]:text-xs">
            <TabsTrigger value="preview">Preview</TabsTrigger>
            <TabsTrigger value="code">Code</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <div className="ml-auto flex items-center gap-1">
        {view === 'preview' && (
          <Button
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground shadow-none"
            size="sm"
            title="Reset preview"
            type="button"
            variant="ghost"
            onClick={() => {
              setIframeKey((key) => key + 1);
            }}
          >
            <RotateCw className="size-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </Button>
        )}

        {isInstallable(item) && <InstallCommandButton inline />}

        {previewUrl && (
          <Button
            asChild
            size="icon"
            variant="ghost"
            className="size-7 text-muted-foreground shadow-none"
            title="Open in new tab"
          >
            <Link href={toLinkHref(previewUrl)} target="_blank">
              <Fullscreen className="size-3.5" />
              <span className="sr-only">Open in new tab</span>
            </Link>
          </Button>
        )}

        {isPro && <ProCodeLink className="ml-1 h-7" />}
      </div>
    </div>
  );
}
