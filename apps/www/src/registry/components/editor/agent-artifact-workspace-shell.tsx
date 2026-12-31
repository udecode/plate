import { cn } from 'cn';
import {
  FileCodeIcon,
  FileTextIcon,
  ListTodoIcon,
  LockIcon,
  MessageSquareTextIcon,
} from 'lucide-react';
import { type DocumentJSON, isElementNode, type NodeJSON } from 'platejs';
import type {
  AgentArtifactDescriptor,
  AgentArtifactKind,
  AgentPermissionTier,
  ArtifactReviewComment,
} from 'platejs/agent/artifacts';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const NO_COMMENTS: readonly ArtifactReviewComment[] = [];

function renderKindIcon(kind: AgentArtifactKind, className: string) {
  if (kind === 'code') return <FileCodeIcon className={className} />;
  if (kind === 'plan') return <ListTodoIcon className={className} />;
  return <FileTextIcon className={className} />;
}

const KIND_LABEL: Readonly<Record<AgentArtifactKind, string>> = {
  code: 'Code',
  doc: 'Doc',
  plan: 'Plan',
};

const TIER_LABEL: Readonly<Record<AgentPermissionTier, string>> = {
  auto: 'Auto',
  'propose-only': 'Propose-only',
  supervised: 'Supervised',
};

const CONTAINER_BLOCK_TYPES = new Set([
  'blockquote',
  'callout',
  'column',
  'columnGroup',
  'details',
  'li',
  'ol',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);

function renderStaticChildren(
  nodes: readonly NodeJSON[],
  pathPrefix: string
): React.ReactNode[] {
  const seen = new Map<string, number>();
  return nodes.map((node) => {
    const baseKey =
      isElementNode(node) && typeof node.id === 'string'
        ? node.id
        : isElementNode(node)
          ? `${node.type}:${nodeText(node).slice(0, 48)}`
          : `text:${node.text.slice(0, 48)}`;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    const blockKey = `${pathPrefix}/${baseKey}#${count}`;
    return renderStaticBlock(node, blockKey);
  });
}

function renderStaticBlock(node: NodeJSON, blockKey: string): React.ReactNode {
  if (!isElementNode(node)) {
    return node.text || null;
  }

  if (node.type === 'codeBlock') {
    const lines = node.children.map((child) => nodeText(child)).join('\n');
    return (
      <pre
        key={blockKey}
        className="overflow-x-auto rounded-lg bg-muted/50 p-3 font-mono text-xs leading-5"
      >
        <code>{lines || nodeText(node)}</code>
      </pre>
    );
  }

  if (node.type === 'liveBlock') {
    const spec = node.spec && typeof node.spec === 'object' ? node.spec : {};
    const specTitle =
      'title' in spec && typeof spec.title === 'string' ? spec.title : '';
    const subtitle =
      'subtitle' in spec && typeof spec.subtitle === 'string'
        ? spec.subtitle
        : '';
    const title =
      (typeof node.title === 'string' && node.title) ||
      specTitle ||
      'Live block';

    return (
      <div
        key={blockKey}
        className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2.5"
        data-slot="agent-artifact-live-block"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{title}</p>
          {subtitle ? (
            <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        <span className="shrink-0 rounded-full border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
          Live block
        </span>
      </div>
    );
  }

  const hasChildElements =
    Array.isArray(node.children) &&
    node.children.some((child) => isElementNode(child));

  if (node.type === 'blockquote') {
    return (
      <blockquote
        key={blockKey}
        className="flex flex-col gap-1.5 border-s-2 border-border ps-3 text-muted-foreground"
      >
        {hasChildElements
          ? renderStaticChildren(node.children, blockKey)
          : nodeText(node)}
      </blockquote>
    );
  }

  if (node.type === 'ul' || node.type === 'ol') {
    const Tag = node.type;
    return (
      <Tag
        key={blockKey}
        className={cn(
          'flex flex-col gap-1 ps-5',
          node.type === 'ul' ? 'list-disc' : 'list-decimal'
        )}
      >
        {renderStaticChildren(node.children, blockKey)}
      </Tag>
    );
  }

  if (node.type === 'li') {
    return (
      <li key={blockKey} className="leading-6">
        {hasChildElements
          ? renderStaticChildren(node.children, blockKey)
          : nodeText(node)}
      </li>
    );
  }

  if (node.type === 'table') {
    return (
      <div key={blockKey} className="overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-xs">
          <tbody>{renderStaticChildren(node.children, blockKey)}</tbody>
        </table>
      </div>
    );
  }

  if (node.type === 'tr') {
    return (
      <tr key={blockKey} className="border-b last:border-b-0">
        {renderStaticChildren(node.children, blockKey)}
      </tr>
    );
  }

  if (node.type === 'th' || node.type === 'td') {
    const Cell = node.type;
    return (
      <Cell
        key={blockKey}
        className={cn(
          'border-e px-2.5 py-1.5 text-start align-top last:border-e-0',
          node.type === 'th' && 'bg-muted/40 font-medium'
        )}
      >
        {hasChildElements
          ? renderStaticChildren(node.children, blockKey)
          : nodeText(node)}
      </Cell>
    );
  }

  if (hasChildElements && CONTAINER_BLOCK_TYPES.has(node.type)) {
    return (
      <div
        key={blockKey}
        className={cn(
          'flex flex-col gap-2',
          node.type === 'callout' && 'rounded-lg border bg-muted/30 px-3 py-2.5'
        )}
      >
        {renderStaticChildren(node.children, blockKey)}
      </div>
    );
  }

  const text = nodeText(node);

  if (node.type === 'heading') {
    return (
      <p
        key={blockKey}
        className={cn(
          'font-semibold tracking-tight',
          node.level === 1
            ? 'text-xl'
            : node.level === 2
              ? 'text-lg'
              : 'mt-1 text-sm'
        )}
      >
        {text}
      </p>
    );
  }

  if (node.type === 'horizontalRule') {
    return <hr key={blockKey} className="border-border" />;
  }

  return text ? (
    <p key={blockKey} className="whitespace-pre-wrap">
      {text}
    </p>
  ) : null;
}

/**
 * Server-safe snapshot of one workspace artifact: title, kind, permission
 * tier, its blocks as plain HTML, and the open review comment count. Pending
 * tracked suggestions render as their accepted state unless `projection` is
 * `'proposed'`.
 */
function projectLegacyAuthoredNodes(
  nodes: readonly NodeJSON[],
  projection: 'accepted' | 'proposed'
): NodeJSON[] {
  const dropKind = projection === 'accepted' ? 'insert' : 'delete';
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    const raw = node as Record<string, unknown>;
    const marks = Array.isArray(raw.authored)
      ? (raw.authored as ReadonlyArray<Readonly<{ kind?: string }>>)
      : null;
    if (marks?.some((entry) => entry?.kind === dropKind)) {
      continue;
    }
    const { authored: _drop, ...rest } = raw;
    if (isElementNode(node)) {
      out.push({
        ...rest,
        children: projectLegacyAuthoredNodes(node.children, projection),
      } as unknown as NodeJSON);
    } else {
      out.push(rest as unknown as NodeJSON);
    }
  }
  return out;
}

export function AgentArtifactWorkspaceStatic({
  artifact,
  className,
  permissionTier = 'propose-only',
  projection = 'accepted',
  reviewComments = NO_COMMENTS,
}: {
  artifact: AgentArtifactDescriptor & Readonly<{ document: DocumentJSON }>;
  className?: string;
  permissionTier?: AgentPermissionTier;
  projection?: 'accepted' | 'proposed';
  reviewComments?: readonly ArtifactReviewComment[];
}) {
  const { document } = artifact;
  const projectedChildren = projectLegacyAuthoredNodes(
    document.children,
    projection
  );
  const openComments = reviewComments.filter(
    (comment) => comment.artifactId === artifact.id && !comment.resolved
  ).length;

  return (
    <article
      className={cn(
        'overflow-hidden rounded-xl border bg-background text-foreground',
        className
      )}
      data-kind={artifact.kind}
      data-slot="agent-artifact-workspace-static"
      data-tier={permissionTier}
    >
      <header className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2.5">
        {renderKindIcon(artifact.kind, 'size-4 shrink-0 text-muted-foreground')}
        <h3 className="min-w-0 truncate text-sm font-semibold">
          {artifact.title}
        </h3>
        <span className="rounded-md border bg-background px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
          {KIND_LABEL[artifact.kind]}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          v{artifact.version}
        </span>
        <span
          className="ms-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium"
          data-slot="agent-permission-badge"
        >
          <LockIcon className="size-3 text-muted-foreground" />
          {TIER_LABEL[permissionTier]}
        </span>
      </header>
      <div className="flex flex-col gap-2.5 px-4 py-3.5 text-sm leading-6">
        {renderStaticChildren(projectedChildren, artifact.id)}
      </div>
      <footer className="flex items-center gap-1.5 border-t px-4 py-2 text-xs text-muted-foreground">
        <MessageSquareTextIcon className="size-3.5" />
        {openComments === 1
          ? '1 open review comment'
          : `${openComments} open review comments`}
      </footer>
    </article>
  );
}
