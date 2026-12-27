import { inspectAiBlockCloudSafe } from './cloud-safe';
import {
  type AiBlockContextSection,
  AI_BLOCK_MAX_EXTERNAL_EXCERPT_CHARS,
} from './refresh';
import {
  detectAiBlockSecretTaint,
  truncateSurrogateSafe,
  sanitizeAiBlockUntrustedText,
} from './text-safety';

/** External consumer AI destinations supported by the Page AI Chrome menu. */
export type PageAiProviderId = 'chatgpt' | 'claude';

/** Page access, CloudSafe metadata, and external AI switches evaluated for page-level AI actions. */
export interface EvaluatePageAiChromePolicyInput {
  readonly canBlockReadersReadSection?: (sectionId: string) => boolean;
  readonly canReadSection?: (sectionId: string) => boolean;
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly markdown?: string;
  readonly pageTitle: string;
  readonly pageUrl?: string | null;
  readonly secretPatterns?: readonly RegExp[];
  readonly sections?: readonly AiBlockContextSection[];
}

/** Resolved UI flags governing copy-for-AI, external AI handoff, and CloudSafe indicators. */
export interface EvaluatePageAiChromePolicyResult {
  readonly allowCopyForAi: boolean;
  readonly allowExternalAi: boolean;
  readonly cloudSafeBlocked: boolean;
  readonly cloudSafeReason?: string;
  readonly copyMarkdown: string;
  readonly providers: Readonly<Record<PageAiProviderId, string | null>>;
  readonly secretTaintBlocked: boolean;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower === '::' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.nip.io') ||
    lower.endsWith('.xip.io')
  ) {
    return true;
  }
  if (
    lower.startsWith('0.') ||
    lower.startsWith('127.') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.') ||
    lower.startsWith('169.254.')
  ) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(lower)) {
    return true;
  }
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(lower)) {
    return true;
  }
  if (lower.startsWith('::ffff:')) {
    return true;
  }
  if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(lower) && lower.includes(':')) {
    return true;
  }
  return false;
}

function validateSafePublicHttpsUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Resolves which Page AI Chrome actions are permitted under page access and CloudSafe rules. */
export function evaluatePageAiChromePolicy(
  input: EvaluatePageAiChromePolicyInput
): EvaluatePageAiChromePolicyResult {
  const pageCloudSafe = inspectAiBlockCloudSafe({
    customDeniedFrontmatterKeys: input.customDeniedFrontmatterKeys,
    docMeta: input.docMeta,
    frontmatter: input.frontmatter,
  });

  // Project authorized sections if supplied so redacted/private sections never leak
  let projectedMarkdown = '';
  if (Array.isArray(input.sections)) {
    const parts: string[] = [];
    for (const section of input.sections) {
      if (!section || section.redacted === true) continue;
      if (typeof input.canReadSection === 'function') {
        try {
          if (!input.canReadSection(section.sectionId)) continue;
        } catch {
          continue;
        }
      }
      if (typeof input.canBlockReadersReadSection === 'function') {
        try {
          if (!input.canBlockReadersReadSection(section.sectionId)) {
            continue;
          }
        } catch {
          continue;
        }
      }
      const secSafe = inspectAiBlockCloudSafe({
        customDeniedFrontmatterKeys: input.customDeniedFrontmatterKeys,
        sectionMeta: section.cloudSafeMeta,
      });
      if (!secSafe.allowed) continue;
      if (section.title) {
        parts.push(`## ${section.title}\n\n${section.markdown}`);
      } else if (section.markdown) {
        parts.push(section.markdown);
      }
    }
    projectedMarkdown = parts.join('\n\n').trim();
  } else {
    projectedMarkdown =
      typeof input.markdown === 'string' ? input.markdown.trim() : '';
  }

  const secretHits = detectAiBlockSecretTaint(
    projectedMarkdown,
    input.secretPatterns
  );
  const secretTaintBlocked = secretHits.length > 0;
  const cloudSafeBlocked = !pageCloudSafe.allowed;

  if (cloudSafeBlocked || secretTaintBlocked) {
    return {
      allowCopyForAi: false,
      allowExternalAi: false,
      cloudSafeBlocked,
      cloudSafeReason: pageCloudSafe.reason,
      copyMarkdown: projectedMarkdown,
      providers: {
        chatgpt: null,
        claude: null,
      },
      secretTaintBlocked,
    };
  }

  const safeUrl = validateSafePublicHttpsUrl(input.pageUrl);
  const safeTitle = truncateSurrogateSafe(
    sanitizeAiBlockUntrustedText(
      input.pageTitle || 'Document'
    ).sanitized.trim() || 'Document',
    160
  );
  const excerpt = truncateSurrogateSafe(
    projectedMarkdown,
    AI_BLOCK_MAX_EXTERNAL_EXCERPT_CHARS
  );
  const queryPrompt = safeUrl
    ? `Help me work with "${safeTitle}" (${safeUrl}).\n\n${excerpt}`.trim()
    : `Help me work with "${safeTitle}".\n\n${excerpt}`.trim();

  const encoded = encodeURIComponent(queryPrompt);

  return {
    allowCopyForAi: true,
    allowExternalAi: true,
    cloudSafeBlocked: false,
    copyMarkdown: projectedMarkdown,
    providers: {
      chatgpt: `https://chatgpt.com/?hints=search&q=${encoded}`,
      claude: `https://claude.ai/new?q=${encoded}`,
    },
    secretTaintBlocked: false,
  };
}
