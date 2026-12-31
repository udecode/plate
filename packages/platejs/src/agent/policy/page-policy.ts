import {
  type AiBlockContextSection,
  type AiBlockSectionAccess,
  canShareAiBlockSection,
  inspectAiBlockCloudSafe,
} from '../../safety/cloud-safe';
import {
  detectSecretTaint,
  publicHttpsUrl,
  sanitizeUntrustedText,
  truncateSurrogateSafe,
} from '../../safety/untrusted';

const MAX_TITLE_CHARS = 160;
/** How much of a page goes into a link to another AI. */
const MAX_EXCERPT_CHARS = 2000;

/** An AI app that a page can open. */
export type PageAiProviderId = 'chatgpt' | 'claude';

/** A page, its safety flags and who is looking at it. */
export interface EvaluatePageAiChromePolicyInput extends AiBlockSectionAccess {
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly markdown?: string;
  readonly pageTitle: string;
  readonly pageUrl?: string | null;
  readonly secretPatterns?: readonly RegExp[];
  readonly sections?: readonly AiBlockContextSection[];
}

/** Which AI actions a page offers, and the text that they take. */
export interface EvaluatePageAiChromePolicyResult {
  readonly allowCopyForAi: boolean;
  readonly allowExternalAi: boolean;
  readonly cloudSafeBlocked: boolean;
  readonly cloudSafeReason?: string;
  readonly copyMarkdown: string;
  readonly providers: Readonly<Record<PageAiProviderId, string | null>>;
  readonly secretTaintBlocked: boolean;
}

/** Only the sections that the viewer may share, where the page has sections. */
function readMarkdown(input: EvaluatePageAiChromePolicyInput): string {
  const { markdown, sections } = input;

  if (!Array.isArray(sections)) {
    return typeof markdown === 'string' ? markdown.trim() : '';
  }

  return (sections as readonly AiBlockContextSection[])
    .filter(
      (section) => section && canShareAiBlockSection(input, section, 'page')
    )
    .map((section) =>
      section.title
        ? `## ${section.title}\n\n${section.markdown}`
        : section.markdown
    )
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

/** Decides whether a page may be copied for an AI or opened in one. A private page and a page with a secret may not. */
export function evaluatePageAiChromePolicy(
  input: EvaluatePageAiChromePolicyInput
): EvaluatePageAiChromePolicyResult {
  const { allowed, reason } = inspectAiBlockCloudSafe({
    customDeniedFrontmatterKeys: input.customDeniedFrontmatterKeys,
    docMeta: input.docMeta,
    frontmatter: input.frontmatter,
  });
  const copyMarkdown = readMarkdown(input);
  const secretTaintBlocked =
    detectSecretTaint(copyMarkdown, input.secretPatterns).length > 0;
  const isAllowed = allowed && !secretTaintBlocked;
  const url = publicHttpsUrl(input.pageUrl);
  const title = truncateSurrogateSafe(
    sanitizeUntrustedText(input.pageTitle || '').sanitized.trim() || 'Document',
    MAX_TITLE_CHARS
  );
  const excerpt = truncateSurrogateSafe(copyMarkdown, MAX_EXCERPT_CHARS);
  const query = encodeURIComponent(
    `Help me work with "${title}"${url ? ` (${url})` : ''}.\n\n${excerpt}`.trim()
  );

  return {
    allowCopyForAi: isAllowed,
    allowExternalAi: isAllowed,
    cloudSafeBlocked: !allowed,
    ...(isAllowed ? {} : { cloudSafeReason: reason }),
    copyMarkdown,
    providers: {
      chatgpt: isAllowed
        ? `https://chatgpt.com/?hints=search&q=${query}`
        : null,
      claude: isAllowed ? `https://claude.ai/new?q=${query}` : null,
    },
    secretTaintBlocked,
  };
}
