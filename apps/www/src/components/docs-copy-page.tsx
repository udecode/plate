'use client';

import {
  Bot,
  Check,
  ChevronDown,
  Code2,
  Copy,
  FileText,
  Link2,
  MessageSquareText,
  MessagesSquare,
  Terminal,
} from 'lucide-react';
import * as React from 'react';
import type { ComponentPropsWithoutRef, Ref } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

const DOCS_GITHUB_BRANCH = process.env.NEXT_PUBLIC_DOCS_BRANCH || 'next';

const TRAILING_SLASH_OR_MD_REGEX = /(?:\.md)?\/?$/;

const getMarkdownUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    const normalizedPath = parsed.pathname.replace(
      TRAILING_SLASH_OR_MD_REGEX,
      ''
    );

    return `${parsed.origin}${normalizedPath}.md`;
  } catch {
    const withoutQueryOrHash = url.split(/[?#]/, 1)[0] ?? url;

    return `${withoutQueryOrHash.replace(TRAILING_SLASH_OR_MD_REGEX, '')}.md`;
  }
};

const getGitHubSourceUrl = (sourcePath: string | undefined) =>
  sourcePath
    ? `https://github.com/udecode/plate/blob/${DOCS_GITHUB_BRANCH}/content/docs/${sourcePath
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`
    : undefined;

const DISCORD_URL = 'https://discord.gg/mAZRuBzGM3';

const getLLMPromptUrl = (
  baseUrl: string,
  { product, url }: DocsCopyPageItemContext,
  queryParam = 'q'
) =>
  `${baseUrl}?${new URLSearchParams({
    [queryParam]: `I'm looking at this ${product} documentation: ${getMarkdownUrl(url)}.
Help me understand how to use it. Be ready to explain concepts, give examples, or help debug based on it.`,
  })}`;

const menuItems = [
  {
    getHref: ({ url }: DocsCopyPageItemContext) => getMarkdownUrl(url),
    icon: FileText,
    key: 'markdown',
    label: 'View as Markdown',
  },
  {
    getHref: ({ sourcePath }: DocsCopyPageItemContext) =>
      getGitHubSourceUrl(sourcePath),
    icon: Code2,
    key: 'source',
    label: 'View Source',
  },
  {
    getHref: (context: DocsCopyPageItemContext) =>
      getLLMPromptUrl('https://cursor.com/link/prompt', context, 'text'),
    icon: Terminal,
    key: 'cursor',
    label: 'Ask in Cursor',
  },
  {
    getHref: (context: DocsCopyPageItemContext) =>
      getLLMPromptUrl('https://chatgpt.com', context),
    icon: Bot,
    key: 'chatgpt',
    label: 'Ask in ChatGPT',
  },
  {
    getHref: (context: DocsCopyPageItemContext) =>
      getLLMPromptUrl('https://claude.ai/new', context),
    icon: MessageSquareText,
    key: 'claude',
    label: 'Ask in Claude',
  },
  {
    getHref: () => DISCORD_URL,
    icon: MessagesSquare,
    key: 'discord',
    label: 'Ask in Discord',
  },
] as const;

type DocsCopyPageItemContext = {
  product: string;
  sourcePath?: string;
  url: string;
};

function DocsCopyPageItem({
  context,
  item,
  ref,
  ...props
}: ComponentPropsWithoutRef<'a'> & {
  context: DocsCopyPageItemContext;
  item: (typeof menuItems)[number];
  ref?: Ref<HTMLAnchorElement>;
}) {
  const Icon = item.icon;
  const href = item.getHref(context);

  if (!href) return null;

  return (
    <a
      {...props}
      ref={ref}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Icon />
      <span>{item.label}</span>
    </a>
  );
}

function DocsCopyPageTrigger({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      size="sm"
      variant="secondary"
      className={cn(
        'extend-touch-target size-8 shadow-none focus-visible:relative focus-visible:z-10 md:size-7 pointer-coarse:after:-left-1',
        className
      )}
    >
      <ChevronDown />
      <span className="sr-only">Open page options</span>
    </Button>
  );
}

export function DocsCopyPage({
  page,
  product,
  sourcePath,
  url,
}: {
  page: string;
  product: string;
  sourcePath?: string;
  url: string;
}) {
  const [popoverOpen, setPopoverOpen] = React.useState(false);
  const {
    copyToClipboard,
    isCopied,
    reset: resetPageCopied,
  } = useCopyToClipboard();
  const {
    copyToClipboard: copyUrlToClipboard,
    isCopied: isUrlCopied,
    reset: resetUrlCopied,
  } = useCopyToClipboard();
  const markdownUrl = getMarkdownUrl(url);
  const context = { product, sourcePath, url };
  const visibleMenuItems = menuItems.filter((item) => item.getHref(context));

  const handleCopyPage = () => {
    resetUrlCopied();
    copyToClipboard(page);
  };

  const handleCopyMarkdownUrl = () => {
    resetPageCopied();
    copyUrlToClipboard(markdownUrl);
    setPopoverOpen(false);
  };

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <PopoverAnchor asChild>
        <div className="group/buttons relative flex rounded-lg bg-secondary *:[[data-slot=button]]:focus-visible:relative *:[[data-slot=button]]:focus-visible:z-10">
          <Button
            size="sm"
            variant="secondary"
            className="extend-touch-target h-8 shadow-none md:h-7 md:text-[0.8rem]"
            onClick={handleCopyPage}
          >
            {isCopied || isUrlCopied ? <Check /> : <Copy />}
            {isUrlCopied ? (
              'Copied URL'
            ) : (
              <span>
                Copy<span className="max-sm:sr-only"> Page</span>
              </span>
            )}
          </Button>
          <Separator
            orientation="vertical"
            className="my-auto h-5! bg-foreground/10 md:h-4!"
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild className="hidden sm:flex">
              <DocsCopyPageTrigger />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="animate-none! rounded-lg shadow-none"
            >
              <DropdownMenuItem onSelect={handleCopyMarkdownUrl}>
                {isUrlCopied ? <Check /> : <Link2 />}
                <span>
                  {isUrlCopied ? 'Copied .md URL' : 'Copy Markdown URL'}
                </span>
              </DropdownMenuItem>
              {visibleMenuItems.map((item) => (
                <DropdownMenuItem key={item.key} asChild>
                  <DocsCopyPageItem context={context} item={item} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <PopoverTrigger asChild className="flex sm:hidden">
            <DocsCopyPageTrigger />
          </PopoverTrigger>
          <PopoverContent
            align="end"
            collisionPadding={16}
            className="w-56 animate-none! rounded-lg p-1 shadow-none"
          >
            <Button
              size="lg"
              variant="ghost"
              className="w-full justify-start text-base font-normal *:[svg]:text-muted-foreground"
              onClick={handleCopyMarkdownUrl}
            >
              {isUrlCopied ? <Check /> : <Link2 />}
              <span>
                {isUrlCopied ? 'Copied .md URL' : 'Copy Markdown URL'}
              </span>
            </Button>
            {visibleMenuItems.map((item) => (
              <Button
                key={item.key}
                asChild
                size="lg"
                variant="ghost"
                className="w-full justify-start text-base font-normal *:[svg]:text-muted-foreground"
                onClick={() => setPopoverOpen(false)}
              >
                <DocsCopyPageItem context={context} item={item} />
              </Button>
            ))}
          </PopoverContent>
        </div>
      </PopoverAnchor>
    </Popover>
  );
}
