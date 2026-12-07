import {
  DEFAULT_TIER_ORDER,
  type EmailPressAudienceChannels,
  type EmailPressChannel,
  type EmailPressDocument,
  type EmailPressJsonNode,
  EmailPressUnprojectedAuthoredError,
  hasUnprojectedAuthoredMarks,
  isBentoCardStyle,
  isEmailPressAudience,
  isPlainRecord,
  MAX_DEFAULT_DEPTH,
  MAX_DEFAULT_NODES,
  type PruneForAudienceOptions,
  type PruneForAudienceResult,
  TIER_NAME_RE,
} from './emailpress-01';

function isLegacySuggestionInsert(node: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(node)) {
    if (!key.startsWith('suggestion_')) continue;
    if (isPlainRecord(value) && value.type === 'insert') return true;
  }
  return false;
}

function stripLegacyReviewMarksFromNodes(
  nodes: readonly EmailPressJsonNode[]
): EmailPressJsonNode[] {
  const out: EmailPressJsonNode[] = [];
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (isLegacySuggestionInsert(node)) continue;
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'comment' ||
        key.startsWith('comment_') ||
        key === 'suggestion' ||
        key.startsWith('suggestion_')
      ) {
        continue;
      }
      if (key === 'children' && Array.isArray(value)) {
        const nextChildren = stripLegacyReviewMarksFromNodes(
          value as readonly EmailPressJsonNode[]
        );
        cleaned.children =
          nextChildren.length === 0 && value.length > 0
            ? [{ text: '' }]
            : nextChildren;
      } else {
        cleaned[key] = value;
      }
    }
    out.push(cleaned);
  }
  return out;
}

function channelMatches(
  ruleChannels: EmailPressAudienceChannels | undefined,
  targetChannel: EmailPressChannel
): boolean {
  if (!ruleChannels || ruleChannels === 'both') return true;
  if (ruleChannels === 'web') {
    return targetChannel === 'web' || targetChannel === 'rss';
  }
  return targetChannel === 'email' || targetChannel === 'text';
}

function tierAllowed(
  viewerTier: string,
  tierOrder: readonly string[],
  minTier: string | undefined,
  allowedTiers: readonly string[] | undefined
): boolean {
  const viewerRank = tierOrder.indexOf(viewerTier);
  if (minTier !== undefined) {
    const reqRank = tierOrder.indexOf(minTier);
    if (reqRank === -1 || viewerRank === -1 || viewerRank < reqRank) {
      return false;
    }
  }
  if (allowedTiers !== undefined) {
    if (allowedTiers.length === 0) return false;
    // Fail closed if any listed tier is unrecognized or viewer tier is absent
    let viewerMatched = false;
    for (const candidate of allowedTiers) {
      if (!tierOrder.includes(candidate)) return false;
      if (candidate === viewerTier) viewerMatched = true;
    }
    if (!viewerMatched) return false;
  }
  return true;
}

function evaluateNodeAudience(
  node: EmailPressJsonNode,
  channel: EmailPressChannel,
  tier: string,
  tierOrder: readonly string[]
): 'allow' | 'deny-channel' | 'deny-malformed' | 'deny-tier' {
  if (!('audience' in node) || node.audience === undefined) {
    return 'allow';
  }
  if (!isEmailPressAudience(node.audience)) {
    return 'deny-malformed';
  }
  if (!channelMatches(node.audience.channels, channel)) {
    return 'deny-channel';
  }
  if (
    !tierAllowed(tier, tierOrder, node.audience.minTier, node.audience.tiers)
  ) {
    return 'deny-tier';
  }
  return 'allow';
}

function isFootnoteDefinitionNode(node: EmailPressJsonNode): boolean {
  return node.type === 'footnoteDefinition';
}

function collectFootnoteRefs(
  nodes: readonly EmailPressJsonNode[],
  out: Set<string>
): void {
  const stack: EmailPressJsonNode[] = [...nodes];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !isPlainRecord(current)) continue;
    if (
      (current.type === 'footnote' || current.type === 'footnoteReference') &&
      typeof current.ref === 'string' &&
      current.ref.length > 0
    ) {
      out.add(current.ref);
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isPlainRecord(child)) stack.push(child);
      }
    }
  }
}

function stripAudienceProp(
  node: EmailPressJsonNode,
  strip: boolean
): EmailPressJsonNode {
  if (!strip || !('audience' in node)) return node;
  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'audience') continue;
    clone[key] = value;
  }
  return clone;
}

function isTextLeaf(node: unknown): node is Readonly<{ text: string }> {
  return isPlainRecord(node) && typeof node.text === 'string';
}

function hasAnyBlockChild(children: readonly unknown[]): boolean {
  return children.some(
    (child) => isPlainRecord(child) && typeof child.type === 'string'
  );
}

/**
 * Pure AST audience & paywall pruner. Always runs BEFORE any rendering.
 *
 * - Rejects unprojected `authored` marks fail-closed.
 * - Partitions end-matter `footnoteDefinition` blocks before paywall truncation
 *   so public footnote definitions survive while paid/unreferenced ones drop.
 * - Propagates `paywallTruncated` upward across nested containers so an
 *   unauthorized `paywall` at any depth truncates all following content.
 * - Repairs emptied containers (`columnGroup` min:2, `column` min:1,
 *   `tableCell`, empty root) so pruned output remains schema-valid Plate JSON.
 */
export function pruneForAudience(
  document: EmailPressDocument,
  options: PruneForAudienceOptions
): PruneForAudienceResult {
  if (hasUnprojectedAuthoredMarks(document)) {
    throw new EmailPressUnprojectedAuthoredError();
  }

  const tierOrder =
    options.tierOrder && options.tierOrder.length > 0
      ? options.tierOrder
      : DEFAULT_TIER_ORDER;
  const maxDepth = options.maxDepth ?? MAX_DEFAULT_DEPTH;
  const maxNodes = options.maxNodes ?? MAX_DEFAULT_NODES;
  const stripMeta = options.stripAudienceMetadata ?? true;
  const preserveSingleColumnCard = options.preserveSingleColumnCard ?? true;

  const rawTop =
    options.stripLegacyReviewMarks === false
      ? document.children
      : stripLegacyReviewMarksFromNodes(document.children);

  // Partition end-matter footnoteDefinition blocks before paywall truncation.
  const bodyBlocks: EmailPressJsonNode[] = [];
  const footnoteDefs: EmailPressJsonNode[] = [];
  for (const block of rawTop) {
    if (!isPlainRecord(block)) continue;
    if (isFootnoteDefinitionNode(block)) {
      footnoteDefs.push(block);
    } else {
      bodyBlocks.push(block);
    }
  }

  const state = {
    paywallNode: null as EmailPressJsonNode | null,
    paywallTruncated: false,
    strippedBlockCount: 0,
    strippedChannelBlockCount: 0,
    strippedFootnoteCount: 0,
    strippedMalformedAudienceCount: 0,
    strippedTierBlockCount: 0,
    visitedNodes: 0,
  };

  const pruneList = (
    nodes: readonly EmailPressJsonNode[],
    depth: number
  ): EmailPressJsonNode[] => {
    if (depth > maxDepth) return [];
    const out: EmailPressJsonNode[] = [];

    for (const node of nodes) {
      if (!isPlainRecord(node)) continue;
      state.visitedNodes += 1;
      if (state.visitedNodes > maxNodes) break;

      if (state.paywallTruncated) {
        state.strippedBlockCount += 1;
        state.strippedTierBlockCount += 1;
        continue;
      }

      if (isTextLeaf(node)) {
        out.push(node);
        continue;
      }

      // Evaluate paywall dividers before any `audience` metadata so attaching
      // an audience attribute to a paywall can never disable truncation.
      if (node.type === 'paywall') {
        const minTier =
          typeof node.minTier === 'string' && node.minTier.length > 0
            ? node.minTier
            : 'paid';
        const allowed = tierAllowed(
          options.tier,
          tierOrder,
          minTier,
          undefined
        );
        if (!allowed) {
          state.paywallTruncated = true;
          state.paywallNode = node;
        }
        // Authorized viewers don't render the paywall divider itself.
        continue;
      }

      const verdict = evaluateNodeAudience(
        node,
        options.channel,
        options.tier,
        tierOrder
      );
      if (verdict !== 'allow') {
        state.strippedBlockCount += 1;
        if (verdict === 'deny-channel') state.strippedChannelBlockCount += 1;
        else if (verdict === 'deny-tier') state.strippedTierBlockCount += 1;
        else state.strippedMalformedAudienceCount += 1;
        continue;
      }

      const rawChildren = Array.isArray(node.children)
        ? (node.children as readonly EmailPressJsonNode[])
        : null;

      if (!rawChildren) {
        out.push(stripAudienceProp(node, stripMeta));
        continue;
      }

      const prunedChildren = pruneList(rawChildren, depth + 1);
      const nodeType = typeof node.type === 'string' ? node.type : '';

      if (nodeType === 'column') {
        if (prunedChildren.length === 0 || !hasAnyBlockChild(prunedChildren)) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'columnGroup') {
        const survivingColumns = prunedChildren.filter(
          (child) => isPlainRecord(child) && child.type === 'column'
        );
        if (survivingColumns.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        if (survivingColumns.length === 1) {
          // BaseColumnGroupPlugin requires min: 2 columns. Promote single
          // surviving Bento card to a schema-valid callout, or unwrap plain blocks.
          const solo = survivingColumns[0];
          const soloChildren = Array.isArray(solo.children)
            ? (solo.children as readonly EmailPressJsonNode[])
            : [];
          if (
            preserveSingleColumnCard &&
            solo.bentoCard !== undefined &&
            isBentoCardStyle(solo.bentoCard) &&
            soloChildren.length > 0
          ) {
            out.push({
              bentoCard: solo.bentoCard,
              children: soloChildren,
              type: 'callout',
              variant: 'default',
            });
          } else {
            for (const child of soloChildren) {
              out.push(child);
            }
          }
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: survivingColumns }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'tableRow' || nodeType === 'tr') {
        if (prunedChildren.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'table') {
        if (prunedChildren.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (
        nodeType === 'tableCell' ||
        nodeType === 'tableHeaderCell' ||
        nodeType === 'td' ||
        nodeType === 'th'
      ) {
        const nextCells =
          prunedChildren.length === 0
            ? [{ children: [{ text: '' }], type: 'paragraph' }]
            : prunedChildren;
        out.push(
          stripAudienceProp({ ...node, children: nextCells }, stripMeta)
        );
        continue;
      }

      if (
        (nodeType === 'blockquote' ||
          nodeType === 'callout' ||
          nodeType === 'details') &&
        prunedChildren.length === 0
      ) {
        state.strippedBlockCount += 1;
        continue;
      }

      const nextChildren =
        prunedChildren.length === 0 && rawChildren.length > 0
          ? [{ text: '' }]
          : prunedChildren;
      out.push(
        stripAudienceProp({ ...node, children: nextChildren }, stripMeta)
      );
    }

    return out;
  };

  const survivingBody = pruneList(bodyBlocks, 0);

  // Append safe synthetic paywall CTA block at top level when truncated.
  if (
    state.paywallTruncated &&
    state.paywallNode &&
    options.paywallBehavior !== 'omit'
  ) {
    const pw = state.paywallNode;
    const minTier =
      typeof pw.minTier === 'string' && TIER_NAME_RE.test(pw.minTier)
        ? pw.minTier
        : 'paid';
    survivingBody.push({
      ...(typeof pw.body === 'string' ? { body: pw.body } : {}),
      children: [{ text: '' }],
      ...(typeof pw.ctaLabel === 'string' ? { ctaLabel: pw.ctaLabel } : {}),
      ...(typeof pw.ctaUrl === 'string' ? { ctaUrl: pw.ctaUrl } : {}),
      ...(typeof pw.heading === 'string' ? { heading: pw.heading } : {}),
      locked: true,
      minTier,
      type: 'paywall',
    });
  }

  // Retain only footnoteDefinition end-matter blocks that are BOTH transitively
  // referenced by surviving body/footnotes AND authorized by their own audience rule.
  const referencedRefs = new Set<string>();
  collectFootnoteRefs(survivingBody, referencedRefs);

  const keptFootnoteIndices = new Set<number>();
  const prunedFootnotesByIndex = new Map<number, EmailPressJsonNode>();
  let addedNewRef = true;
  while (addedNewRef) {
    addedNewRef = false;
    for (let i = 0; i < footnoteDefs.length; i += 1) {
      if (keptFootnoteIndices.has(i)) continue;
      const def = footnoteDefs[i];
      const ref = typeof def.ref === 'string' ? def.ref : '';
      if (!ref || !referencedRefs.has(ref)) continue;

      const verdict = evaluateNodeAudience(
        def,
        options.channel,
        options.tier,
        tierOrder
      );
      if (verdict !== 'allow') continue;

      // Prune definition children in isolated non-paywall-inherited state
      const prevTruncated = state.paywallTruncated;
      state.paywallTruncated = false;
      const rawDefChildren = Array.isArray(def.children)
        ? (def.children as readonly EmailPressJsonNode[])
        : [];
      const prunedDefChildren = pruneList(rawDefChildren, 1);
      state.paywallTruncated = prevTruncated;

      if (prunedDefChildren.length === 0) continue;

      const keptDef = stripAudienceProp(
        { ...def, children: prunedDefChildren },
        stripMeta
      );
      keptFootnoteIndices.add(i);
      prunedFootnotesByIndex.set(i, keptDef);

      const beforeSize = referencedRefs.size;
      collectFootnoteRefs([keptDef], referencedRefs);
      if (referencedRefs.size > beforeSize) {
        addedNewRef = true;
      }
    }
  }

  const survivingFootnotes: EmailPressJsonNode[] = [];
  for (let i = 0; i < footnoteDefs.length; i += 1) {
    const kept = prunedFootnotesByIndex.get(i);
    if (kept) {
      survivingFootnotes.push(kept);
    } else {
      state.strippedFootnoteCount += 1;
      state.strippedBlockCount += 1;
    }
  }

  const finalChildren = [...survivingBody, ...survivingFootnotes];
  if (finalChildren.length === 0) {
    finalChildren.push({ children: [{ text: '' }], type: 'paragraph' });
  }

  return {
    document: { children: finalChildren },
    ...(state.paywallNode ? { paywallNode: state.paywallNode } : {}),
    stats: {
      paywallTruncated: state.paywallTruncated,
      strippedBlockCount: state.strippedBlockCount,
      strippedChannelBlockCount: state.strippedChannelBlockCount,
      strippedFootnoteCount: state.strippedFootnoteCount,
      strippedMalformedAudienceCount: state.strippedMalformedAudienceCount,
      strippedTierBlockCount: state.strippedTierBlockCount,
    },
  };
}
