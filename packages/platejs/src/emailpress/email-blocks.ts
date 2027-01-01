// What the blocks of a newsletter say, for each renderer that puts them in its own markup.
import { isPlainRecord } from '../internal/engine-kit';
import { pruneForAudience } from './audience';
import {
  type BentoCardStyle,
  type CompileRssHtmlOptions,
  DEFAULT_TIER_ORDER,
  type EmailPressChannel,
  type EmailPressDocument,
  type EmailPressJsonNode,
  EmailPressUnprojectedAuthoredError,
  type EmailPressWarning,
  formatUnknownUrlSnippet,
  hasUnprojectedAuthoredMarks,
  isBentoCardStyle,
  type PruneForAudienceResult,
  sanitizeEmailUrl,
} from './email-model';

export type BlockContext = Readonly<{
  accentColor: string;
  allowHttpUrls: boolean;
  allowedLinkHosts?: readonly string[];
  allowedMediaHosts?: readonly string[];
  warnings: EmailPressWarning[];
}>;

export const childrenOf = (node: unknown): readonly EmailPressJsonNode[] =>
  isPlainRecord(node) && Array.isArray(node.children) ? node.children : [];
export const bentoOf = ({
  bentoCard,
}: EmailPressJsonNode): BentoCardStyle | undefined =>
  isBentoCardStyle(bentoCard) ? bentoCard : undefined;
/** The text of a field, or another one when it is blank. */
export const textOr = (value: unknown, blank: string): string =>
  (typeof value === 'string' && value.trim()) || blank;

/** What kind of list a block is an item of, or null for a block outside of lists. */
export function listKindOf(
  node: EmailPressJsonNode
): 'bulleted' | 'numbered' | 'task' | null {
  const { listStyleType, listType } = node;
  const name = typeof listType === 'string' ? listType : listStyleType;
  if (typeof name !== 'string' || !name) return null;
  if (name === 'task' || name === 'todo') return 'task';
  return name === 'numbered' || name === 'decimal' ? 'numbered' : 'bulleted';
}
/** The paragraphs from an index on that are one list. */
export function listAt(nodes: readonly EmailPressJsonNode[], from: number) {
  const kindAt = (i: number) => {
    const node = nodes[i];
    const isParagraph =
      isPlainRecord(node) && (node.type === 'paragraph' || node.type === 'p');
    return isParagraph ? listKindOf(node) : null;
  };
  const kind = kindAt(from);
  if (!kind) return null;
  let to = from + 1;
  while (kindAt(to) === kind) to += 1;
  return { items: nodes.slice(from, to), kind };
}

const linkOf = (url: unknown, ctx: BlockContext) =>
  sanitizeEmailUrl(url, {
    allowHttp: ctx.allowHttpUrls,
    allowMailto: true,
    allowedHosts: ctx.allowedLinkHosts,
  });
/** Warns of a block that is left out, since it has no address that anybody may open. */
const leaveOut = ({ warnings }: BlockContext, why: string, url: unknown) => {
  warnings.push({
    code: 'UNSAFE_URL_STRIPPED',
    detail: `${why}: ${formatUnknownUrlSnippet(url)}`,
    severity: 'warning',
  });
  return null;
};
export function ctaOf(node: EmailPressJsonNode, ctx: BlockContext) {
  const url = linkOf(node.url, ctx);
  return url
    ? { label: textOr(node.label, 'Continue reading'), url }
    : leaveOut(ctx, 'Stripped CTA button with disallowed URL', node.url);
}
export const paywallOf = (node: EmailPressJsonNode, ctx: BlockContext) => ({
  body: textOr(
    node.body,
    'Upgrade your subscription to unlock the rest of this issue.'
  ),
  heading: textOr(node.heading, 'Paid subscribers only'),
  label: textOr(node.ctaLabel, 'Upgrade subscription'),
  url: linkOf(node.ctaUrl, ctx),
});
export function imageOf(node: EmailPressJsonNode, ctx: BlockContext) {
  const src = node.url ?? node.src;
  const url = sanitizeEmailUrl(src, {
    allowHttp: ctx.allowHttpUrls,
    allowMailto: false,
    allowedHosts: ctx.allowedMediaHosts,
  });
  return url
    ? { alt: textOr(node.alt, ''), url }
    : leaveOut(ctx, 'Blocked unsafe or data: image URL', src);
}

/** What the readers of one channel get to see. A caller that has pruned the document itself keeps all of it. */
export function documentFor(
  channel: EmailPressChannel,
  document: EmailPressDocument,
  options: Pick<
    CompileRssHtmlOptions,
    'paywallBehavior' | 'prePruned' | 'tier' | 'tierOrder'
  >
): PruneForAudienceResult {
  if (!options.prePruned) {
    const { paywallBehavior = 'cta', tier = 'public', tierOrder } = options;
    return pruneForAudience(document, {
      channel,
      paywallBehavior,
      tier,
      tierOrder: tierOrder ?? DEFAULT_TIER_ORDER,
    });
  }
  if (hasUnprojectedAuthoredMarks(document)) {
    throw new EmailPressUnprojectedAuthoredError();
  }
  return {
    document: { children: document.children },
    stats: {
      paywallTruncated: false,
      strippedBlockCount: 0,
      strippedChannelBlockCount: 0,
      strippedFootnoteCount: 0,
      strippedMalformedAudienceCount: 0,
      strippedTierBlockCount: 0,
    },
  };
}
