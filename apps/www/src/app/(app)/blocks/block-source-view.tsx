'use client';

import { Check, ChevronDown, Copy, RotateCw } from 'lucide-react';
import * as React from 'react';

import { getIconForLanguageExtension } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import { type SourceFile, useBlockSource } from './use-block-source';

const COPY = {
  cn: {
    copied: '已复制',
    copy: '复制',
    copyCode: '复制代码',
    empty: '这个区块没有可显示的源码文件。',
    fileCount: (count: number) => `${count} 个文件`,
    files: '文件',
    http: (status: number) => `源码请求失败（HTTP ${status}）。`,
    network: '网络错误，无法加载源码。',
    retry: '重试',
    timeout: '源码加载超时。',
  },
  en: {
    copied: 'Copied',
    copy: 'Copy',
    copyCode: 'Copy code',
    empty: 'This block has no source files to show.',
    fileCount: (count: number) => `${count} files`,
    files: 'Files',
    http: (status: number) => `The source request failed (HTTP ${status}).`,
    network: 'A network error stopped the source from loading.',
    retry: 'Retry',
    timeout: 'The source took too long to load.',
  },
} as const;

const getExtension = (path: string) => path.split('.').pop() ?? 'tsx';

const getFileName = (path: string) => path.split('/').pop() ?? path;

function getSourceFileLabels(
  files: ReadonlyArray<Pick<SourceFile, 'path' | 'target'>>
): Map<string, string> {
  const entries = files.map((file) => {
    const fullPath = file.target ?? file.path;

    return {
      fullPath,
      key: file.path,
      segments: fullPath.split('/').filter(Boolean),
    };
  });

  const depths = new Map(entries.map((entry) => [entry.key, 1]));

  let changed = true;
  while (changed) {
    changed = false;
    const groups = new Map<string, typeof entries>();

    for (const entry of entries) {
      const depth = depths.get(entry.key) ?? 1;
      const label = entry.segments.slice(-depth).join('/') || entry.fullPath;
      const group = groups.get(label);

      if (group) {
        group.push(entry);
      } else {
        groups.set(label, [entry]);
      }
    }

    for (const group of groups.values()) {
      if (group.length < 2) continue;

      for (const entry of group) {
        const depth = depths.get(entry.key) ?? 1;

        if (depth < entry.segments.length) {
          depths.set(entry.key, depth + 1);
          changed = true;
        }
      }
    }
  }

  return new Map(
    entries.map((entry) => {
      const depth = depths.get(entry.key) ?? 1;

      return [
        entry.key,
        entry.segments.slice(-depth).join('/') || entry.fullPath,
      ];
    })
  );
}

export function BlockSourceView({
  className,
  locale,
  slug,
}: {
  className: string;
  locale: 'cn' | 'en';
  slug: string;
}) {
  const copy = COPY[locale];
  const { activeFile: file, retry, selectFile, source } = useBlockSource(slug);
  const { copyToClipboard, isCopied, reset } = useCopyToClipboard();
  const [filesOpen, setFilesOpen] = React.useState(false);
  const filesId = React.useId();
  const filesToggleRef = React.useRef<HTMLButtonElement>(null);

  const frameClassName = cn(
    'flex overflow-hidden rounded-xl border border-border/80 bg-code text-code-foreground shadow-xs',
    className
  );

  if (source.status !== 'ready' || !file) {
    return (
      <div
        className={cn(frameClassName, 'items-center justify-center')}
        data-state={source.status}
      >
        {source.status === 'error' ? (
          <div
            className="flex max-w-sm flex-col items-center gap-3 px-6 text-center"
            role="alert"
          >
            <p className="text-sm text-pretty text-muted-foreground">
              {typeof source.reason === 'number'
                ? copy.http(source.reason)
                : copy[source.reason]}
            </p>
            <Button
              className="h-8 gap-1.5 shadow-none pointer-coarse:h-10"
              size="sm"
              type="button"
              variant="outline"
              onClick={retry}
            >
              <RotateCw />
              {copy.retry}
            </Button>
          </div>
        ) : (
          <Spinner className="text-muted-foreground" />
        )}
      </div>
    );
  }

  const extension = getExtension(file.path);
  const fullPath = file.target ?? file.path;
  const hasFileList = source.files.length > 1;
  const fileLabels = getSourceFileLabels(source.files);
  const activeLabel = fileLabels.get(file.path) ?? getFileName(fullPath);
  const openFile = (path: string) => {
    reset();
    selectFile(path);
  };

  return (
    <div className={cn(frameClassName, 'flex-col sm:flex-row')}>
      {hasFileList && (
        <div className="flex min-h-0 w-64 shrink-0 flex-col border-r bg-background max-sm:hidden lg:w-72">
          <div className="flex h-11 shrink-0 items-center justify-between border-b px-4 text-xs font-medium text-foreground">
            <span>{copy.files}</span>
            <span className="font-normal text-foreground/75 tabular-nums">
              {source.files.length}
            </span>
          </div>
          <SourceFileList
            activePath={file.path}
            className="min-h-0 flex-1"
            fileLabels={fileLabels}
            files={source.files}
            label={copy.files}
            onSelect={openFile}
          />
        </div>
      )}
      <figure
        className="mx-0! mt-0 flex min-h-0 min-w-0 flex-1 flex-col rounded-none border-none"
        data-rehype-pretty-code-figure=""
      >
        <figcaption
          className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 pl-4 text-code-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
          data-language={extension}
        >
          {hasFileList && (
            <button
              ref={filesToggleRef}
              aria-controls={filesOpen ? filesId : undefined}
              aria-expanded={filesOpen}
              className="group -ml-2 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors outline-none hover:bg-muted-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:hidden pointer-coarse:h-11 [&>svg]:text-muted-foreground"
              title={fullPath}
              type="button"
              onClick={() => setFilesOpen((open) => !open)}
            >
              {getIconForLanguageExtension(extension)}
              <MiddleTruncate className="font-mono" title="">
                {activeLabel}
              </MiddleTruncate>
              <span className="ml-auto flex shrink-0 items-center gap-1 text-code-foreground/75 tabular-nums">
                {copy.fileCount(source.files.length)}
                <ChevronDown
                  aria-hidden="true"
                  className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-aria-expanded:rotate-180 motion-reduce:transition-none"
                />
              </span>
            </button>
          )}
          <span
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 [&>svg]:text-muted-foreground',
              hasFileList && 'max-sm:hidden'
            )}
          >
            {getIconForLanguageExtension(extension)}
            <MiddleTruncate className="font-mono text-xs">
              {fullPath}
            </MiddleTruncate>
          </span>
          <Button
            aria-label={isCopied ? copy.copied : copy.copyCode}
            className="extend-touch-target h-7 gap-1.5 px-2 text-xs text-code-foreground/75 hover:bg-muted-foreground/15 hover:text-code-foreground has-[>svg]:px-2"
            size="sm"
            title={isCopied ? copy.copied : copy.copyCode}
            type="button"
            variant="ghost"
            onClick={() => copyToClipboard(file.content)}
          >
            {isCopied ? (
              <Check className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
            <span className="max-sm:hidden">
              {isCopied ? copy.copied : copy.copy}
            </span>
          </Button>
        </figcaption>
        {hasFileList && filesOpen && (
          <SourceFileList
            activePath={file.path}
            className="shrink-0 border-b bg-background sm:hidden"
            fileLabels={fileLabels}
            files={source.files}
            id={filesId}
            label={copy.files}
            onSelect={(path) => {
              openFile(path);
              setFilesOpen(false);
              filesToggleRef.current?.focus({ preventScroll: true });
            }}
          />
        )}
        {file.highlightedContent ? (
          <div
            key={file.path}
            className="no-scrollbar min-h-0 flex-1 overflow-auto"
            // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] The registry highlighter owns and escapes this generated HTML before it reaches the viewer.
            dangerouslySetInnerHTML={{ __html: file.highlightedContent }}
          />
        ) : (
          <div
            key={file.path}
            className="no-scrollbar min-h-0 flex-1 overflow-auto"
          >
            <pre className="no-scrollbar min-w-0 overflow-x-auto px-4 py-3.5 font-mono text-xs leading-relaxed outline-none">
              <code>{file.content}</code>
            </pre>
          </div>
        )}
      </figure>
    </div>
  );
}

function SourceFileList({
  activePath,
  className,
  fileLabels,
  files,
  id,
  label,
  onSelect,
}: {
  activePath: string;
  className: string;
  fileLabels: ReadonlyMap<string, string>;
  files: readonly SourceFile[];
  id?: string;
  label: string;
  onSelect: (path: string) => void;
}) {
  const [hasMoreBelow, setHasMoreBelow] = React.useState(false);
  const listRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const list = listRef.current;

    if (!list) return undefined;

    const active = list.querySelector<HTMLElement>('[aria-current="true"]');

    // The phone list mounts on each open, so start it at the file being read.
    if (active) {
      list.scrollTop =
        active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    }

    const update = () =>
      setHasMoreBelow(
        list.scrollTop + list.clientHeight < list.scrollHeight - 1
      );

    update();

    const observer = new ResizeObserver(update);

    observer.observe(list);
    list.addEventListener('scroll', update, { passive: true });

    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', update);
    };
  }, [files.length]);

  return (
    <div className={cn('relative flex flex-col', className)} id={id}>
      <nav
        ref={listRef}
        aria-label={label}
        className="flex max-h-60 min-h-0 flex-1 flex-col overflow-y-auto p-2 max-sm:overscroll-contain sm:max-h-none"
      >
        {files.map((item) => {
          const name = item.target ?? item.path;

          return (
            <button
              key={item.path}
              aria-current={item.path === activePath ? 'true' : undefined}
              className="flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left font-mono text-xs text-foreground/75 transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=true]:bg-muted aria-[current=true]:font-medium aria-[current=true]:text-foreground pointer-coarse:h-10 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
              title={name}
              type="button"
              onClick={() => onSelect(item.path)}
            >
              {getIconForLanguageExtension(getExtension(item.path))}
              <MiddleTruncate title="">
                {fileLabels.get(item.path) ?? getFileName(name)}
              </MiddleTruncate>
            </button>
          );
        })}
      </nav>
      {hasMoreBelow && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-t from-background to-transparent"
        />
      )}
    </div>
  );
}
