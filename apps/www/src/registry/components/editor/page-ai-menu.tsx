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
import * as React from 'react';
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type AiBlockContextSection,
  evaluatePageAiChromePolicy,
  type EvaluatePageAiChromePolicyResult,
  inspectAiBlockCloudSafe,
} from '@/registry/lib/ai-block-engine';

export type PageAiMenuProps = {
  className?: string;
  /** Page metadata checked for CloudSafe markers such as `private` or `noAi`. */
  docMeta?: Readonly<Record<string, unknown>> | null;
  /** Raw YAML or TOML frontmatter, checked the same way. */
  frontmatter?: string | null;
  pageTitle: string;
  /** Public `https:` link sent to external assistants; private links are dropped. */
  pageUrl?: string | null;
  /**
   * Sections the viewer may share. When given, Copy and Use with AI use only
   * these instead of the whole document.
   */
  sections?: readonly AiBlockContextSection[];
  /** Adds an "Ask AI" item that hands the page Markdown to the host's assistant. */
  onAskAi?: (markdown: string) => void;
};

const PROVIDERS = [
  { id: 'chatgpt', label: 'Ask in ChatGPT' },
  { id: 'claude', label: 'Ask in Claude' },
] as const;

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

const writeClipboard = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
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
  const [copied, setCopied] = React.useState(false);
  const [policy, setPolicy] =
    React.useState<EvaluatePageAiChromePolicyResult | null>(null);
  const cloudSafe = inspectAiBlockCloudSafe({ docMeta, frontmatter });

  React.useEffect(() => {
    if (!copied) return undefined;

    const timer = setTimeout(() => setCopied(false), 1600);

    return () => clearTimeout(timer);
  }, [copied]);

  const evaluate = () =>
    evaluatePageAiChromePolicy({
      docMeta,
      frontmatter,
      markdown: sections ? undefined : serializePage(editor),
      pageTitle,
      pageUrl,
      sections,
    });

  const copyPage = async () => {
    const markdown = evaluate().copyMarkdown;

    if (await writeClipboard(markdown)) {
      setCopied(true);
    } else {
      toast.error('Clipboard access was blocked. Copy from the page instead.');
    }
  };

  const blockedReason = policy?.cloudSafeBlocked
    ? 'CloudSafe-private page'
    : policy?.secretTaintBlocked
      ? 'Page contains a secret'
      : null;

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
          if (open) setPolicy(evaluate());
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
            {PROVIDERS.map((provider) => {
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
            onSelect={() => {
              if (!policy?.allowCopyForAi) return;
              void writeClipboard(policy.copyMarkdown).then((ok) =>
                ok
                  ? toast.success('Markdown copied for AI')
                  : toast.error('Clipboard access was blocked.')
              );
            }}
          >
            <FileTextIcon />
            Copy Markdown for AI
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
