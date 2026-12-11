'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { NodeApi } from 'platejs';
import { MarkdownPlugin } from 'platejs/markdown';
import { useEditor } from 'platejs/react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  PAGE_AI_PROVIDERS,
  type PageAiMenuProps,
  usePageAiMenu,
} from '@/registry/components/editor/page-ai-menu-model';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

export type { PageAiMenuProps };

type PageAiEditor = ReturnType<typeof useEditor>;

const serializePage = (editor: PageAiEditor): string => {
  const markdown = editor.plugin(MarkdownPlugin);

  if (markdown.installed) {
    const result = markdown.api.serialize({ projection: 'accepted' });

    if (result.ok) return result.data;
  }

  return editor.read
    .value()
    .children.map((node) => NodeApi.string(node))
    .filter(Boolean)
    .join('\n\n');
};

/**
 * Page actions for a document header: copy the page as Markdown, or take it
 * to an AI assistant. CloudSafe-private or secret-bearing pages keep Copy but
 * turn off every AI path, and say why.
 */
export function PageAiMenu({
  className,
  docMeta,
  frontmatter,
  onAskAi,
  pageTitle,
  pageUrl,
  sections,
}: PageAiMenuProps) {
  const editor = useEditor();
  const {
    blockedReason,
    cloudSafe,
    copied,
    copyForAi,
    copyPage,
    policy,
    refreshPolicy,
  } = usePageAiMenu({
    docMeta,
    frontmatter,
    getMarkdown: () => serializePage(editor),
    pageTitle,
    pageUrl,
    sections,
  });

  return (
    <div
      className={cn('flex items-center gap-1', className)}
      data-cloudsafe-blocked={cloudSafe.allowed ? undefined : 'true'}
      data-slot="page-ai-menu"
    >
      <Button
        aria-label={copied ? 'Copied page contents' : 'Copy page contents'}
        className="h-8 gap-1.5 text-muted-foreground"
        size="sm"
        type="button"
        variant="ghost"
        onClick={() => void copyPage()}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        <span className="hidden sm:inline">
          {copied ? 'Copied' : 'Copy page'}
        </span>
      </Button>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) refreshPolicy();
        }}
      >
        <DropdownMenuTrigger>
          <Button
            className="h-8 gap-1.5"
            data-cloudsafe={cloudSafe.allowed ? undefined : 'blocked'}
            data-slot="page-ai-menu-trigger"
            size="sm"
            type="button"
            variant="outline"
          >
            {cloudSafe.allowed ? (
              <PlateAiIcon />
            ) : (
              <ShieldCheckIcon className="text-amber-600 dark:text-amber-400" />
            )}
            Use with AI
            <ChevronDownIcon className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuGroup>
            {blockedReason ? (
              <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-amber-700 dark:text-amber-400">
                <ShieldCheckIcon className="size-3.5" />
                {blockedReason} · AI sharing is off
              </DropdownMenuLabel>
            ) : null}
            {onAskAi ? (
              <DropdownMenuItem
                disabled={!policy?.allowCopyForAi}
                onSelect={() => {
                  if (policy?.allowCopyForAi) onAskAi(policy.copyMarkdown);
                }}
              >
                <PlateAiIcon />
                Ask AI about this page
              </DropdownMenuItem>
            ) : null}
            {PAGE_AI_PROVIDERS.map((provider) => {
              const url = policy?.providers[provider.id] ?? null;

              return (
                <DropdownMenuItem
                  data-page-ai-provider={provider.id}
                  disabled={!policy?.allowExternalAi || !url}
                  key={provider.id}
                  onSelect={() => {
                    if (url) window.open(url, '_blank', 'noopener,noreferrer');
                  }}
                >
                  <ExternalLinkIcon />
                  {provider.label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!policy?.allowCopyForAi}
            onSelect={() => void copyForAi()}
          >
            <FileTextIcon />
            Copy Markdown for AI
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
