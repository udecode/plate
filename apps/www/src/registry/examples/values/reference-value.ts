import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from 'platejs';
import {
  evaluateReferenceDrift,
  extractDocumentReferences,
} from 'platejs/labs/reference';

import type {
  ReferenceWorkspaceDocument,
  UnlinkedMention,
} from '@/registry/components/editor/reference';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const CLAUSE_FOUR_TEXT = {
  v1: 'Customer data must remain within customer-owned infrastructure.',
  v2: 'Customer data must remain within customer-owned EU infrastructure.',
};

const inline = (parts: ReadonlyArray<NodeJSON | string>) =>
  parts.map((part) => (typeof part === 'string' ? { text: part } : part));

const p = (id: string, ...parts: Array<NodeJSON | string>) => ({
  children: inline(parts),
  id,
  type: 'paragraph',
});

const h2 = (id: string, text: string) => ({
  children: [{ text }],
  id,
  level: 2,
  type: 'heading',
});

const li = (id: string, ...parts: Array<NodeJSON | string>) => ({
  ...p(id, ...parts),
  indent: 1,
  listType: 'bulleted',
});

const b = (text: string) => ({ bold: true, text });

const ref = (target: string, label: string) => ({
  children: [{ text: '' }],
  label,
  ref: target,
  type: 'reference',
});

const readableBlockText = (node: NodeJSON): string => {
  if (isTextNode(node)) return node.text;
  if (!isElementNode(node)) return '';
  if (node.type === 'reference') {
    const candidate = node as { alias?: string; label?: string; ref?: string };
    return candidate.alias ?? candidate.label ?? candidate.ref ?? '';
  }
  return node.children.map(readableBlockText).join('');
};

// Each citable block takes the heading right above it as its label, so
// `[[Security Policy#` lists "Clause 4 — Data Residency".
export const extractDemoBlocks = (document: DocumentJSON) =>
  document.children.flatMap((node, index) => {
    if (!isElementNode(node) || node.type === 'heading') return [];
    if (!('id' in node) || typeof node.id !== 'string') return [];
    const text = readableBlockText(node).replace(/\s+/g, ' ').trim();
    if (!text) return [];
    const previous = document.children[index - 1];
    const label =
      isElementNode(previous) && previous.type === 'heading'
        ? nodeText(previous)
        : text.slice(0, 48);
    return [{ id: node.id, label, text }];
  });

const workspaceDoc = (
  id: string,
  title: string,
  children: readonly NodeJSON[]
): ReferenceWorkspaceDocument => {
  const document = { children };
  return {
    blocks: extractDemoBlocks(document),
    document,
    id,
    revision: 'v1',
    title,
  };
};

export const INITIAL_WORKSPACE_DOCS = [
  workspaceDoc('doc-arch-spec', 'Architecture Spec', [
    p(
      'arch-overview',
      'Every customer sync room follows ',
      ref('doc-security-policy', 'Security Policy'),
      ' and enforces the ',
      {
        alias: 'Residency Clause',
        blockId: 'clause-4',
        children: [{ text: '' }],
        label: 'Security Policy # Clause 4',
        quote: CLAUSE_FOUR_TEXT.v1,
        ref: 'doc-security-policy',
        revision: 'v1',
        type: 'reference',
      },
      ' in every region we deploy to.'
    ),
    h2('arch-guarantees', 'Regional sync guarantees'),
    li(
      'arch-redaction',
      b('Worker redaction'),
      ' — the sync worker strips restricted fields before bytes leave the region.'
    ),
    li(
      'arch-audit',
      b('Audit trail'),
      ' — every cross-region read is logged with its ',
      { code: true, text: 'tenant_id' },
      ' and request origin.'
    ),
    p(
      'arch-rollout',
      'New regions go live only after the Release Runbook pre-flight checks pass.'
    ),
  ]),
  workspaceDoc('doc-security-policy', 'Security Policy', [
    p(
      'policy-scope',
      'Applies to every service that stores, caches, or relays customer content.'
    ),
    h2('clause-4-heading', 'Clause 4 — Data Residency'),
    p('clause-4', CLAUSE_FOUR_TEXT.v1),
    h2('clause-5-heading', 'Clause 5 — Key Custody'),
    p(
      'clause-5',
      'Encryption keys live in the customer’s KMS and rotate every 90 days.'
    ),
    p(
      'policy-impl',
      'Implemented by ',
      ref('doc-arch-spec', 'Architecture Spec'),
      '.'
    ),
  ]),
  workspaceDoc('doc-release-runbook', 'Release Runbook', [
    p('runbook-intro', 'Run these checks before tagging any regional release.'),
    h2('runbook-step-1-heading', 'Step 1 — Verify Policy'),
    p(
      'runbook-step-1',
      'Confirm the residency and key custody clauses in ',
      ref('doc-security-policy', 'Security Policy'),
      ' still match ',
      ref('doc-arch-spec', 'Architecture Spec'),
      '.'
    ),
    h2('runbook-step-2-heading', 'Step 2 — Check Failover'),
    p('runbook-failover', 'Check Architecture Spec failover.'),
  ]),
];

export const toggleClauseFourRevision = (
  policy: ReferenceWorkspaceDocument
): ReferenceWorkspaceDocument => {
  const revision = policy.revision === 'v2' ? 'v1' : 'v2';
  const document = {
    ...policy.document,
    children: policy.document.children.map((node) =>
      isElementNode(node) && 'id' in node && node.id === 'clause-4'
        ? { ...node, children: [{ text: CLAUSE_FOUR_TEXT[revision] }] }
        : node
    ),
  };
  return { ...policy, blocks: extractDemoBlocks(document), document, revision };
};

export const linkUnlinkedMention = (
  source: ReferenceWorkspaceDocument,
  mention: UnlinkedMention,
  target: ReferenceWorkspaceDocument
): ReferenceWorkspaceDocument | undefined => {
  const title = target.title.trim();
  if (!title) return undefined;
  const pattern = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  let linked = false;

  const linkChildren = (children: readonly NodeJSON[]) =>
    children.flatMap((child) => {
      const match =
        !linked && isTextNode(child) ? pattern.exec(child.text) : null;
      if (!match || !isTextNode(child)) return [child];
      linked = true;
      const before = child.text.slice(0, match.index);
      const after = child.text.slice(match.index + match[0].length);
      return [
        ...(before ? [{ ...child, text: before }] : []),
        ref(target.id, target.title),
        ...(after ? [{ ...child, text: after }] : []),
      ];
    });

  const document = {
    ...source.document,
    children: source.document.children.map((node) =>
      !linked &&
      isElementNode(node) &&
      (!mention.sourceBlockId ||
        ('id' in node && node.id === mention.sourceBlockId))
        ? { ...node, children: linkChildren(node.children) }
        : node
    ),
  };
  if (!linked) return undefined;
  return { ...source, blocks: extractDemoBlocks(document), document };
};

export const countDriftedCitations = (
  docs: readonly ReferenceWorkspaceDocument[]
) => {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  return docs
    .flatMap((doc) => extractDocumentReferences(doc.document))
    .filter((reference) => {
      const target = byId.get(reference.ref);
      return (
        target !== undefined &&
        evaluateReferenceDrift(reference, {
          document: target.document,
          revision: target.revision,
        }).status === 'drifted'
      );
    }).length;
};
