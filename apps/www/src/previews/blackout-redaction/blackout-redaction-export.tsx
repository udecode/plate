'use client';

import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { renderStaticHtml } from 'platejs/static';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { EditorStatic } from '@/registry/components/editor/editor-shell';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import { plural } from '../preview-utils';
import { ClientCopyKit } from './blackout-redaction-kit';
import {
  type ClientProjection,
  serializeClientPlainText,
} from './blackout-redaction-model';

export const TOOL_CLASS =
  'h-10 w-9 gap-1.5 p-0 text-xs font-medium sm:h-7 sm:w-auto sm:px-2';

async function downloadClientCopy(client: ClientProjection['document']) {
  const reactServerMod = await import('react-dom/server');
  const renderToStaticMarkup =
    reactServerMod.renderToStaticMarkup ??
    (
      reactServerMod as unknown as {
        default?: Pick<typeof reactServerMod, 'renderToStaticMarkup'>;
      }
    ).default?.renderToStaticMarkup;
  const { data } = await renderStaticHtml(client, {
    component: EditorStatic,
    plugins: ClientCopyKit,
    renderToStaticMarkup,
  });
  const page = `<!doctype html><meta charset="utf-8">${data}`;
  const url = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'client-copy.html';
  link.click();
  URL.revokeObjectURL(url);
}

export function BlackoutExportPopover({
  exposure,
  projection,
}: {
  exposure: string | null;
  projection: ClientProjection;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton aria-label="Clean export" className={TOOL_CLASS}>
          <LockIcon className="size-3.5" />
          <span className="hidden sm:inline">Clean export</span>
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-72 flex-col gap-3 p-3 text-xs"
        data-slot="blackout-export"
      >
        <div className="flex flex-col gap-0.5">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            {exposure ? (
              <TriangleAlertIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
            ) : (
              <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            )}
            {exposure ?? '0 sensitive bytes'}
          </p>
          <p className="text-muted-foreground">
            {plural(projection.redactedSpanCount, 'passage')} blacked out,{' '}
            {plural(projection.droppedBlockCount, 'block')} removed.
          </p>
        </div>
        <div className="flex gap-1.5">
          <Button
            className="flex-1"
            onClick={() =>
              copyToClipboard(serializeClientPlainText(projection.document))
            }
            size="sm"
            variant="outline"
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
            {isCopied ? 'Copied' : 'Copy text'}
          </Button>
          <Button
            className="flex-1"
            onClick={() => downloadClientCopy(projection.document)}
            size="sm"
            variant="outline"
          >
            <DownloadIcon />
            Export HTML
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
