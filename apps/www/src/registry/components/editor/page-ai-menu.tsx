'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { hasPlugin, isElementNode, type NodeJSON, valueOf } from 'platejs';
import { MarkdownPlugin, serializeMarkdown } from 'platejs/markdown';
import { useEditor } from 'platejs/react';
import type * as React from 'react';
import { toast } from 'sonner';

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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type { PageAiMenuProps };

type PageAiEditor = ReturnType<typeof useEditor>;

const serializePage = (editor: PageAiEditor): string => {
  if (hasPlugin(editor, MarkdownPlugin)) {
    const result = serializeMarkdown(editor, { projection: 'accepted' });

    if (result.ok) return result.data;
  }

  return valueOf(editor)
    .children.map((node) => nodeText(node))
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
  menuFooter,
  onAskAi,
  pageTitle,
  pageUrl,
  sections,
}: PageAiMenuProps & { menuFooter?: React.ReactNode }) {
  const editor = useEditor();
  const { cloudSafe, copied, copyPage, policy, refreshPolicy } = usePageAiMenu({
    docMeta,
    frontmatter,
    getMarkdown: () => serializePage(editor),
    pageTitle,
    pageUrl,
    sections,
  });
  const secretBlocked = Boolean(policy?.secretTaintBlocked);
  const allowCopyForAi = cloudSafe.allowed && Boolean(policy?.allowCopyForAi);
  const allowExternalAi = cloudSafe.allowed && Boolean(policy?.allowExternalAi);

  return (
    <div
      className={cn('flex items-center gap-1', className)}
      data-cloudsafe-blocked={cloudSafe.allowed ? undefined : 'true'}
      data-slot="page-ai-menu"
    >
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) refreshPolicy();
        }}
      >
        <DropdownMenuTrigger>
          <Button
            className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
            data-cloudsafe={cloudSafe.allowed ? undefined : 'blocked'}
            data-slot="page-ai-menu-trigger"
            size="sm"
            type="button"
            variant="ghost"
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
            {secretBlocked ? (
              <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-amber-700 dark:text-amber-400">
                <ShieldCheckIcon className="size-3.5" />
                Page contains a secret · AI blocked
              </DropdownMenuLabel>
            ) : null}
            {onAskAi ? (
              <DropdownMenuItem
                disabled={!allowCopyForAi}
                onSelect={() => {
                  if (allowCopyForAi && policy) onAskAi(policy.copyMarkdown);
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
                  disabled={!allowExternalAi || !url}
                  key={provider.id}
                  onSelect={() => {
                    if (allowExternalAi && url) {
                      window.open(url, '_blank', 'noopener,noreferrer');
                    }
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
            onSelect={() => {
              void copyPage().then((ok) => {
                if (ok) toast.success('Page copied as Markdown');
              });
            }}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? 'Copied Markdown' : 'Copy page as Markdown'}
          </DropdownMenuItem>
          {menuFooter}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
