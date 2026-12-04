import { cn } from 'cn';
import {
  FileCodeIcon,
  FileTextIcon,
  ListTodoIcon,
  LockIcon,
  MessageSquareTextIcon,
} from 'lucide-react';
import { type EditorDocumentValue, ElementApi, NodeApi } from 'platejs';
import { projectAuthoredDocument } from 'platejs/authored';

import type {
  AgentArtifactDescriptor,
  AgentArtifactKind,
  AgentPermissionTier,
  ArtifactReviewComment,
} from '@/registry/components/editor/agent-workspace-engine';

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

/**
 * Server-safe snapshot of one workspace artifact: title, kind, permission
 * tier, its blocks as plain HTML, and the open review comment count. Pending
 * tracked suggestions render as their accepted state unless `projection` is
 * `'proposed'`.
 */
export function AgentArtifactWorkspaceStatic({
  artifact,
  className,
  permissionTier = 'propose-only',
  projection = 'accepted',
  reviewComments = NO_COMMENTS,
}: {
  artifact: AgentArtifactDescriptor &
    Readonly<{ document: EditorDocumentValue }>;
  className?: string;
  permissionTier?: AgentPermissionTier;
  projection?: 'accepted' | 'proposed';
  reviewComments?: readonly ArtifactReviewComment[];
}) {
  const { document } = projectAuthoredDocument(artifact.document, {
    projection,
  });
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
        {document.children.map((node) => {
          if (!ElementApi.isElement(node)) return null;

          const key =
            typeof node.id === 'string'
              ? node.id
              : `${node.type}:${NodeApi.string(node).slice(0, 48)}`;

          if (node.type === 'codeBlock') {
            return (
              <pre
                key={key}
                className="overflow-x-auto rounded-lg bg-muted/50 p-3 font-mono text-xs leading-5"
              >
                <code>{NodeApi.string(node)}</code>
              </pre>
            );
          }

          if (node.type === 'liveBlock') {
            const spec =
              node.spec && typeof node.spec === 'object' ? node.spec : {};
            const specTitle =
              'title' in spec && typeof spec.title === 'string'
                ? spec.title
                : '';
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
                key={key}
                className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2.5"
                data-slot="agent-artifact-live-block"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{title}</p>
                  {subtitle ? (
                    <p className="truncate text-xs text-muted-foreground">
                      {subtitle}
                    </p>
                  ) : null}
                </div>
                <span className="shrink-0 rounded-full border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  Live block
                </span>
              </div>
            );
          }

          const text = NodeApi.string(node);

          if (node.type === 'heading') {
            return (
              <p
                key={key}
                className={cn(
                  'font-semibold tracking-tight',
                  node.level === 2 ? 'text-lg' : 'mt-1 text-sm'
                )}
              >
                {text}
              </p>
            );
          }

          return text ? <p key={key}>{text}</p> : null;
        })}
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
