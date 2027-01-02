'use client';

import {
  evaluatePageAiChromePolicy,
  type EvaluatePageAiChromePolicyResult,
} from 'platejs/agent/policy';
import {
  type AiBlockContextSection,
  inspectAiBlockCloudSafe,
} from 'platejs/ai';
import * as React from 'react';
import { toast } from 'sonner';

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

export const PAGE_AI_PROVIDERS = [
  { id: 'chatgpt', label: 'Ask in ChatGPT' },
  { id: 'claude', label: 'Ask in Claude' },
] as const;

export const writePageAiClipboard = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
};

/**
 * Shared CloudSafe policy evaluation and clipboard actions for editor-backed
 * and static preview Page AI menus without importing `platejs/react` or
 * `platejs/markdown`.
 */
export function usePageAiMenu({
  docMeta,
  frontmatter,
  getMarkdown,
  markdown,
  pageTitle,
  pageUrl,
  sections,
}: Pick<
  PageAiMenuProps,
  'docMeta' | 'frontmatter' | 'pageTitle' | 'pageUrl' | 'sections'
> & {
  getMarkdown?: () => string;
  markdown?: string;
}) {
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
      markdown: sections ? undefined : (markdown ?? getMarkdown?.()),
      pageTitle,
      pageUrl,
      sections,
    });

  const refreshPolicy = () => {
    const next = evaluate();
    setPolicy(next);
    return next;
  };

  const copyPage = async () => {
    const nextMarkdown = evaluate().copyMarkdown;

    if (await writePageAiClipboard(nextMarkdown)) {
      setCopied(true);
      return true;
    }

    toast.error('Clipboard access was blocked. Copy from the page instead.');
    return false;
  };

  const copyForAi = async () => {
    if (!policy?.allowCopyForAi) return;
    const ok = await writePageAiClipboard(policy.copyMarkdown);
    if (ok) {
      toast.success('Markdown copied for AI');
    } else {
      toast.error('Clipboard access was blocked.');
    }
  };

  const blockedReason = policy?.cloudSafeBlocked
    ? 'CloudSafe-private page'
    : policy?.secretTaintBlocked
      ? 'Page contains a secret'
      : null;

  return {
    blockedReason,
    cloudSafe,
    copied,
    copyForAi,
    copyPage,
    policy,
    refreshPolicy,
  };
}
