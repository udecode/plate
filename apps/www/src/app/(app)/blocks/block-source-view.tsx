'use client';

import { Check, Copy, RotateCw } from 'lucide-react';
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
    files: 'Files',
    http: (status: number) => `The source request failed (HTTP ${status}).`,
    network: 'A network error stopped the source from loading.',
    retry: 'Retry',
    timeout: 'The source took too long to load.',
  },
} as const;

const getExtension = (path: string) => path.split('.').pop() ?? 'tsx';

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
  const fileName = fullPath.split('/').pop() ?? fullPath;

  return (
    <div className={cn(frameClassName, 'flex-col sm:flex-row')}>
      {source.files.length > 1 && (
        <SourceFileList
          activePath={file.path}
          files={source.files}
          label={copy.files}
          onSelect={(path) => {
            reset();
            selectFile(path);
          }}
        />
      )}
      <figure
        className="mx-0! mt-0 flex min-h-0 min-w-0 flex-1 flex-col rounded-none border-none"
        data-rehype-pretty-code-figure=""
      >
        <figcaption
          className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 pl-4 text-code-foreground [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
          data-language={extension}
        >
          {getIconForLanguageExtension(extension)}
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs sm:hidden"
            title={fullPath}
          >
            {fileName}
          </span>
          <MiddleTruncate className="hidden flex-1 font-mono text-xs sm:inline-flex">
            {fullPath}
          </MiddleTruncate>
          <Button
            aria-label={isCopied ? copy.copied : copy.copyCode}
            className="extend-touch-target h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:bg-muted-foreground/15 hover:text-code-foreground has-[>svg]:px-2"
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
  files,
  label,
  onSelect,
}: {
  activePath: string;
  files: readonly SourceFile[];
  label: string;
  onSelect: (path: string) => void;
}) {
  const [hasMoreBelow, setHasMoreBelow] = React.useState(false);
  const listRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const list = listRef.current;

    if (!list) return undefined;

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
    <div className="flex shrink-0 flex-col border-b bg-background text-foreground sm:min-h-0 sm:w-64 sm:border-r sm:border-b-0 lg:w-72">
      <div className="flex h-9 shrink-0 items-center justify-between border-b px-4 text-xs font-medium sm:h-11">
        <span>{label}</span>
        <span className="font-normal text-muted-foreground tabular-nums">
          {files.length}
        </span>
      </div>
      <div className="relative sm:flex sm:min-h-0 sm:flex-1 sm:flex-col">
        <nav
          ref={listRef}
          aria-label={label}
          className="flex max-h-28 flex-col overflow-y-auto p-2 max-sm:py-1 sm:max-h-none sm:min-h-0 sm:flex-1"
        >
          {files.map((item) => {
            const name = item.target ?? item.path;

            return (
              <button
                key={item.path}
                aria-current={item.path === activePath ? 'true' : undefined}
                className="flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-left font-mono text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=true]:bg-muted aria-[current=true]:font-medium aria-[current=true]:text-foreground pointer-coarse:h-10 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                title={name}
                type="button"
                onClick={() => onSelect(item.path)}
              >
                {getIconForLanguageExtension(getExtension(item.path))}
                <MiddleTruncate title="">
                  {name.split('/').pop() ?? name}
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
    </div>
  );
}
