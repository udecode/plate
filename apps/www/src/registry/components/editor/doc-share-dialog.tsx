'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  CornerDownRightIcon,
  DownloadIcon,
  FlagIcon,
  LinkIcon,
  LockIcon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react';
import {
  type Editor,
  type PluginReference,
  type Value,
  childrenGet,
  decorationFacet,
  getPluginStore,
  hasPlugin,
  isTextNode,
  nodeText,
  pluginStoreFacet,
  provide,
  valueGet,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredDecide,
  authoredProposeComparison,
} from 'platejs/authored';
import { useActiveAuthored, useAuthoredGroups } from 'platejs/authored/react';
import { compare } from 'platejs/diff';
import {
  type DocCommentTaskRecord,
  type DocMemberRecord,
  type DocShareGrantRole,
  type DocShareLinkRecord,
  type DocSharePolicy,
  type DocShareOrgCeiling,
  type DocShareRole,
  type DocShareStoredRole,
  type DocVersionRecord,
  type EffectiveDocAccessResult,
  type EvaluateCommentTaskMutationInput,
  type EvaluateDocSharePolicyUpdateInput,
  evaluateCommentTaskMutation,
  evaluateDocExport,
  evaluateDocMemberMutation,
  evaluateDocSharePolicyUpdate,
  evaluateShareLinkCreate,
  evaluateTwoDocCompare,
  evaluateVersionRestore,
  generateShareLinkToken,
  groupDocVersions,
  hashShareLinkTokenSha256,
  minDocShareRole,
} from 'platejs/labs/doc-share';
import { definePlugin, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { DocumentDiff } from '@/registry/components/editor/diff';
import {
  DOC_SHARE_ROLE_LABELS,
  formatDocShareRelative,
} from '@/registry/components/editor/doc-share-shell';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { getUserInitials } from '@/registry/components/editor/user-directory';

const PRESENCE_TONES = [
  'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-100',
  'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100',
  'bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-100',
  'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
] as const;

export interface DocShareActor {
  actorId: string;
  email?: string;
  name?: string;
  role: DocShareRole;
}

const REFUSALS: Readonly<Record<string, string>> = {
  'assignee-not-allowed':
    'Assign tasks to someone who can comment on this document.',
  'cannot-remove-last-owner': 'A document needs at least one owner.',
  'compare-disabled': 'Comparing is turned off for one of these documents.',
  'compare-same-document': 'Pick a different document to compare against.',
  'cross-tenant-compare-denied':
    'Documents from different organizations cannot be compared.',
  'doc-unavailable': 'One of these documents is not available to you.',
  'export-disabled': 'Download, copy, and print are turned off for your role.',
  'guest-links-disabled': 'Guest links are turned off for this document.',
  'invalid-expiry':
    "Pick an expiry within this document's maximum link lifetime.",
  'invalid-max-uses': 'Max uses must be a whole number of at least 1.',
  'link-create-denied': 'Only owners and editors can create guest links.',
  'link-limit-reached':
    'This document already has the most guest links allowed.',
  'member-mutation-denied':
    'Only owners and editors can change who has access.',
  'org-ceiling-violation': 'Your organization does not allow this setting.',
  'owner-role-restricted': 'Only owners can grant or change the Owner role.',
  'policy-revision-conflict':
    'Someone else changed these settings. Reopen sharing to see the latest.',
  'policy-update-denied': 'Only owners can change sharing settings.',
  'role-exceeds-ceiling':
    'That role is above the guest-link limit for this document.',
  'source-export-disabled':
    'Copying out of the source document is blocked for your role, so it cannot be compared into this one.',
  'target-write-denied': 'Viewers cannot add suggestions to this document.',
  'task-mutation-denied':
    'Only the assignee, the person who assigned it, editors, and owners can change this task.',
  'task-revision-conflict': 'Someone else changed this task. Try again.',
  'version-restore-denied': 'Only owners and editors can restore versions.',
};

/** Human copy for a doc-share engine refusal code, with the code kept visible. */
export function describeDocShareRefusal(code: string) {
  return REFUSALS[code] ?? `Refused (${code}).`;
}

const GRANT_ROLES: readonly DocShareGrantRole[] = [
  'viewer',
  'commenter',
  'editor',
];
const MEMBER_ROLES: readonly DocShareStoredRole[] = ['owner', ...GRANT_ROLES];
const HOUR = 3_600_000;
const TTL_PRESETS = [
  { label: '1 hour', ms: HOUR },
  { label: '24 hours', ms: 24 * HOUR },
  { label: '7 days', ms: 7 * 24 * HOUR },
  { label: '30 days', ms: 30 * 24 * HOUR },
] as const;

const isManager = (role: DocShareRole) => role === 'owner' || role === 'editor';

const isStoredRole = (role: DocShareRole): role is DocShareStoredRole =>
  role === 'owner' ||
  role === 'editor' ||
  role === 'commenter' ||
  role === 'viewer';

const describeShareAccess = (role: DocShareRole) => {
  if (isManager(role)) {
    return 'Invite people, create guest links, and manage sharing settings.';
  }
  if (role === 'commenter') {
    return 'You can view and comment on this document.';
  }
  if (role === 'viewer') {
    return 'You can view this document.';
  }

  return 'Manage access and sharing settings for this document.';
};

function RefusalText({ children }: { children: React.ReactNode }) {
  if (!children) return null;

  return (
    <p
      className="text-xs text-destructive"
      data-slot="doc-share-refusal"
      role="alert"
    >
      {children}
    </p>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="text-sm font-medium">{children}</h3>;
}

// Share dialog

export function DocumentShareDialog({
  actor,
  children,
  docTitle,
  hideMembers = false,
  links,
  loadingMembers = false,
  members,
  nowMs,
  onCreateLink,
  onLinksChange,
  onMembersChange,
  onMutateMember,
  onOpenChange,
  onPolicyChange,
  onRevokeLink,
  onUpdatePolicy,
  open,
  policy,
  shareUrl,
}: {
  actor: DocShareActor;
  /** Optional trigger element. */
  children?: React.ReactElement;
  docTitle: string;
  /** Hides the People with access / Invite section when the parent popover already manages collaborators. */
  hideMembers?: boolean;
  links: readonly DocShareLinkRecord[];
  loadingMembers?: boolean;
  members: readonly DocMemberRecord[];
  nowMs: number;
  onCreateLink?: (input: {
    disableExport: boolean;
    expiresAtMs: number;
    label?: string;
    maxUses?: number;
    role: DocShareGrantRole;
  }) => Promise<
    { error: string } | { link: DocShareLinkRecord; rawToken: string }
  >;
  onLinksChange?: (links: DocShareLinkRecord[]) => void;
  onMembersChange?: (members: DocMemberRecord[]) => void;
  onMutateMember?: (input: {
    action: 'invite' | 'remove' | 'update';
    targetActorId: string;
    targetEmail?: string;
    targetRole?: DocShareStoredRole;
  }) => Promise<{
    error?: string;
    members?: readonly DocMemberRecord[];
  } | void>;
  onOpenChange: (open: boolean) => void;
  onPolicyChange?: (policy: DocSharePolicy) => void;
  onRevokeLink?: (linkId: string) => Promise<{
    error?: string;
    links?: readonly DocShareLinkRecord[];
  } | void>;
  onUpdatePolicy?: (input: {
    expectedRevision: number;
    patch: EvaluateDocSharePolicyUpdateInput['patch'];
  }) => Promise<{ error?: string; policy?: DocSharePolicy } | void>;
  open: boolean;
  policy: DocSharePolicy;
  shareUrl: string;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent
        className="max-h-[85vh] gap-5 overflow-y-auto sm:max-w-lg"
        data-slot="document-share-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {hideMembers ? 'Guest links & settings' : `Share “${docTitle}”`}
          </DialogTitle>
          <DialogDescription>
            {hideMembers
              ? `Manage guest link policy and create temporary links for “${docTitle}”.`
              : describeShareAccess(actor.role)}
          </DialogDescription>
        </DialogHeader>
        {!hideMembers && (
          <ShareMembersSection
            actor={actor}
            loadingMembers={loadingMembers}
            members={members}
            onMembersChange={onMembersChange}
            onMutateMember={onMutateMember}
            policy={policy}
          />
        )}
        <SharePolicySection
          actor={actor}
          bordered={!hideMembers}
          nowMs={nowMs}
          onPolicyChange={onPolicyChange}
          onUpdatePolicy={onUpdatePolicy}
          policy={policy}
        />
        {/* Unmounts on close, which drops any one-time link from memory. */}
        <ShareLinksSection
          actor={actor}
          links={links}
          nowMs={nowMs}
          onCreateLink={onCreateLink}
          onLinksChange={onLinksChange}
          onRevokeLink={onRevokeLink}
          policy={policy}
          shareUrl={shareUrl}
        />
      </DialogContent>
    </Dialog>
  );
}

function ShareMembersSection({
  actor,
  loadingMembers = false,
  members,
  onMembersChange,
  onMutateMember,
  policy,
}: {
  actor: DocShareActor;
  loadingMembers?: boolean;
  members: readonly DocMemberRecord[];
  onMembersChange?: (members: DocMemberRecord[]) => void;
  onMutateMember?: (input: {
    action: 'invite' | 'remove' | 'update';
    targetActorId: string;
    targetEmail?: string;
    targetRole?: DocShareStoredRole;
  }) => Promise<{
    error?: string;
    members?: readonly DocMemberRecord[];
  } | void>;
  policy: DocSharePolicy;
}) {
  const [email, setEmail] = React.useState('');
  const [role, setRole] = React.useState<DocShareStoredRole>('commenter');
  const [pending, setPending] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<{
    actorId: string;
    message: string;
  } | null>(null);
  const active = members.filter((m) => m.revokedAtMs === undefined);
  const seededActorMember: DocMemberRecord | null =
    active.length === 0 &&
    isStoredRole(actor.role) &&
    Boolean(actor.actorId) &&
    actor.actorId !== 'guest' &&
    (actor.role === 'owner' || Boolean(actor.name || actor.email))
      ? {
          actorId: actor.actorId,
          docId: policy.docId,
          ...(actor.email ? { email: actor.email } : {}),
          grantedAtMs: policy.updatedAtMs,
          grantedBy: actor.actorId,
          ...(actor.name ? { name: actor.name } : {}),
          role: actor.role,
          spaceId: policy.spaceId,
          ...(policy.tenantId ? { tenantId: policy.tenantId } : {}),
        }
      : null;
  const visibleMembers = seededActorMember ? [seededActorMember] : active;
  const ownerCount = visibleMembers.filter((m) => m.role === 'owner').length;
  const canManage = isManager(actor.role);
  const hasRemovableMembers =
    canManage &&
    visibleMembers.some((m) => !(m.role === 'owner' && ownerCount <= 1));

  const mutate = async (
    input: {
      action: 'invite' | 'remove' | 'update';
      targetActorId: string;
      targetEmail?: string;
      targetRole?: DocShareStoredRole;
    },
    errorKey = input.targetActorId
  ) => {
    const decision = evaluateDocMemberMutation({
      ...input,
      actorId: actor.actorId,
      actorRole: actor.role,
      docId: policy.docId,
      existingMember:
        visibleMembers.find((m) => m.actorId === input.targetActorId) ?? null,
      existingOwnerCount: ownerCount,
      nowMs: Date.now(),
      spaceId: policy.spaceId,
      ...(policy.tenantId ? { tenantId: policy.tenantId } : {}),
    });

    if (!decision.allowed) {
      setSubmitError({
        actorId: errorKey,
        message: describeDocShareRefusal(decision.code),
      });
      return false;
    }

    if (onMutateMember) {
      setPending(true);
      setSubmitError(null);
      try {
        const result = await onMutateMember(input);
        if (result?.error) {
          setSubmitError({ actorId: errorKey, message: result.error });
          return false;
        }
        if (result?.members) {
          onMembersChange?.([...result.members]);
        }
        return true;
      } catch (error) {
        setSubmitError({
          actorId: errorKey,
          message:
            error instanceof Error ? error.message : 'Member update failed.',
        });
        return false;
      } finally {
        setPending(false);
      }
    }

    const { record } = decision;
    const exists = members.some((m) => m.actorId === record.actorId);
    setSubmitError(null);
    onMembersChange?.(
      exists
        ? members.map((m) => (m.actorId === record.actorId ? record : m))
        : [...members, record]
    );
    return true;
  };

  const invite = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setSubmitError({ actorId: '', message: 'Enter an email address.' });
      return;
    }
    const existing = visibleMembers.find((m) => m.email === address);
    const ok = await mutate(
      {
        action: existing ? 'update' : 'invite',
        targetActorId: existing?.actorId ?? address,
        targetEmail: address,
        targetRole: role,
      },
      ''
    );
    if (ok) setEmail('');
  };

  return (
    <section className="flex flex-col gap-3" data-slot="document-share-members">
      <SectionTitle>People with access</SectionTitle>
      {canManage ? (
        <form
          className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
          onSubmit={(event) => void invite(event)}
        >
          <Input
            aria-label="Email address"
            className="h-8 min-w-0 flex-1 basis-full sm:basis-0"
            disabled={pending}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@company.com"
            type="email"
            value={email}
          />
          <Select
            disabled={pending}
            onValueChange={(next) => {
              if (next) setRole(next as DocShareStoredRole);
            }}
            value={role}
          >
            <SelectTrigger
              aria-label="Role for new person"
              className="w-32 shrink-0"
            >
              <SelectValue>{DOC_SHARE_ROLE_LABELS[role]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {GRANT_ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {DOC_SHARE_ROLE_LABELS[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button className="bg-clip-border" disabled={pending} type="submit">
            Invite
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">
          {describeDocShareRefusal('member-mutation-denied')}
        </p>
      )}
      {submitError?.actorId === '' && (
        <RefusalText>{submitError.message}</RefusalText>
      )}
      {visibleMembers.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {visibleMembers.map((member, index) => {
            const isSoleOwner = member.role === 'owner' && ownerCount <= 1;

            return (
              <li className="flex flex-col gap-1" key={member.actorId}>
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                      PRESENCE_TONES[index % PRESENCE_TONES.length]
                    )}
                  >
                    {getUserInitials(
                      member.name ?? member.email ?? member.actorId
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">
                      {member.name ?? member.email ?? member.actorId}
                      {member.actorId === actor.actorId && (
                        <span className="text-muted-foreground"> (you)</span>
                      )}
                    </div>
                    {member.name && member.email && (
                      <div className="truncate text-xs text-muted-foreground">
                        {member.email}
                      </div>
                    )}
                  </div>
                  {isSoleOwner ? (
                    <>
                      <span className="shrink-0 pl-2 text-xs font-medium text-muted-foreground">
                        {DOC_SHARE_ROLE_LABELS[member.role]}
                      </span>
                      {hasRemovableMembers && (
                        <span aria-hidden className="size-8 shrink-0" />
                      )}
                    </>
                  ) : (
                    <Select
                      disabled={!canManage || pending || loadingMembers}
                      onValueChange={(next) => {
                        if (!next) return;
                        void mutate({
                          action: 'update',
                          targetActorId: member.actorId,
                          targetRole: next as DocShareStoredRole,
                        });
                      }}
                      value={member.role}
                    >
                      <SelectTrigger
                        aria-label={`Role for ${member.name ?? member.actorId}`}
                        size="sm"
                      >
                        <SelectValue>
                          {DOC_SHARE_ROLE_LABELS[member.role]}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {MEMBER_ROLES.map((r) => (
                          <SelectItem key={r} value={r}>
                            {DOC_SHARE_ROLE_LABELS[r]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {canManage && !isSoleOwner && (
                    <Button
                      aria-label={`Remove ${member.name ?? member.actorId}`}
                      className="size-8"
                      disabled={pending || loadingMembers}
                      onClick={() => {
                        void mutate({
                          action: 'remove',
                          targetActorId: member.actorId,
                        });
                      }}
                      size="icon"
                      variant="ghost"
                    >
                      <XIcon />
                    </Button>
                  )}
                </div>
                {submitError?.actorId === member.actorId && (
                  <RefusalText>{submitError.message}</RefusalText>
                )}
              </li>
            );
          })}
        </ul>
      ) : loadingMembers ? (
        <ul
          aria-busy="true"
          className="flex flex-col gap-1"
          data-slot="document-share-members-loading"
        >
          <li className="flex items-center gap-2 py-0.5">
            <span
              aria-hidden
              className="size-7 shrink-0 animate-pulse rounded-full border border-border bg-muted"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="h-3.5 w-32 animate-pulse rounded bg-muted" />
              <span className="h-3 w-44 animate-pulse rounded bg-muted/70" />
            </div>
            <span className="h-3.5 w-12 shrink-0 animate-pulse rounded bg-muted" />
            <span className="sr-only">Loading people with access...</span>
          </li>
        </ul>
      ) : null}
    </section>
  );
}

function ShareLinksSection({
  actor,
  links,
  nowMs,
  onCreateLink,
  onLinksChange,
  onRevokeLink,
  policy,
  shareUrl,
}: {
  actor: DocShareActor;
  links: readonly DocShareLinkRecord[];
  nowMs: number;
  onCreateLink?: (input: {
    disableExport: boolean;
    expiresAtMs: number;
    label?: string;
    maxUses?: number;
    role: DocShareGrantRole;
  }) => Promise<
    { error: string } | { link: DocShareLinkRecord; rawToken: string }
  >;
  onLinksChange?: (links: DocShareLinkRecord[]) => void;
  onRevokeLink?: (linkId: string) => Promise<{
    error?: string;
    links?: readonly DocShareLinkRecord[];
  } | void>;
  policy: DocSharePolicy;
  shareUrl: string;
}) {
  const [role, setRole] = React.useState<DocShareGrantRole>('viewer');
  const [ttlMs, setTtlMs] = React.useState<number>(TTL_PRESETS[2].ms);
  const [maxUses, setMaxUses] = React.useState('');
  const [blockExport, setBlockExport] = React.useState(
    () => policy.lockDisableExport || policy.disableExportForViewerCommenter
  );
  const [pending, setPending] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [reveal, setReveal] = React.useState<{
    linkId: string;
    url: string;
  } | null>(null);
  const [copy, setCopy] = React.useState<'copied' | 'failed' | null>(null);
  const activeLinks = links.filter(
    (l) => l.revokedAtMs === undefined && l.expiresAtMs > nowMs
  );
  const canManage = isManager(actor.role);
  const exportLocked =
    policy.lockDisableExport ||
    (policy.disableExportForViewerCommenter && role !== 'editor');

  const create = async () => {
    const uses = maxUses.trim() === '' ? undefined : Number(maxUses);
    setPending(true);
    setFailure(null);
    try {
      const now = Date.now();
      if (onCreateLink) {
        const probe = evaluateShareLinkCreate({
          activeLinkCount: activeLinks.length,
          actorId: actor.actorId,
          actorRole: actor.role,
          disableExport: exportLocked || blockExport,
          expiresAtMs: now + ttlMs,
          linkId: 'lnk-preflight',
          maxUses: uses,
          nowMs: now,
          policy,
          role,
          ...(policy.tenantId ? { tenantId: policy.tenantId } : {}),
          tokenHashSha256: '0'.repeat(64),
        });
        if (!probe.allowed) {
          setFailure(describeDocShareRefusal(probe.code));
          return;
        }
        const created = await onCreateLink({
          disableExport: exportLocked || blockExport,
          expiresAtMs: now + ttlMs,
          ...(uses !== undefined ? { maxUses: uses } : {}),
          role,
        });
        if ('error' in created) {
          setFailure(created.error);
          return;
        }
        onLinksChange?.([...links, created.link]);
        setCopy(null);
        setReveal({
          linkId: created.link.linkId,
          url: `${shareUrl}#token=${created.rawToken}`,
        });
        return;
      }

      const token = generateShareLinkToken();
      const tokenHashSha256 = await hashShareLinkTokenSha256(token);
      const decision = evaluateShareLinkCreate({
        activeLinkCount: activeLinks.length,
        actorId: actor.actorId,
        actorRole: actor.role,
        disableExport: blockExport,
        expiresAtMs: now + ttlMs,
        linkId: `lnk-${tokenHashSha256.slice(0, 12)}`,
        maxUses: uses,
        nowMs: now,
        policy,
        role,
        ...(policy.tenantId ? { tenantId: policy.tenantId } : {}),
        tokenHashSha256,
      });
      if (!decision.allowed) {
        setFailure(describeDocShareRefusal(decision.code));
        return;
      }
      onLinksChange?.([...links, decision.record]);
      setCopy(null);
      setReveal({
        linkId: decision.record.linkId,
        url: `${shareUrl}#token=${token}`,
      });
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : 'The link could not be created.'
      );
    } finally {
      setPending(false);
    }
  };

  const copyReveal = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  const revoke = async (linkId: string) => {
    if (onRevokeLink) {
      setPending(true);
      setFailure(null);
      try {
        const res = await onRevokeLink(linkId);
        if (res?.error) {
          setFailure(res.error);
          return;
        }
        if (reveal?.linkId === linkId) setReveal(null);
        if (res?.links) {
          onLinksChange?.([...res.links]);
        }
      } catch (error) {
        setFailure(
          error instanceof Error
            ? error.message
            : 'The link could not be revoked.'
        );
      } finally {
        setPending(false);
      }
      return;
    }

    if (reveal?.linkId === linkId) setReveal(null);
    onLinksChange?.(
      links.map((l) =>
        l.linkId === linkId
          ? { ...l, revokedAtMs: Date.now(), revokedBy: actor.actorId }
          : l
      )
    );
  };

  return (
    <section
      className="flex flex-col gap-3 border-t pt-4"
      data-slot="document-share-links"
    >
      <SectionTitle>Guest links</SectionTitle>
      {!policy.allowGuestLinks ? (
        <p className="text-xs text-muted-foreground">
          {describeDocShareRefusal('guest-links-disabled')}
        </p>
      ) : canManage ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              onValueChange={(next) => {
                if (next) setRole(next as DocShareGrantRole);
              }}
              value={role}
            >
              <SelectTrigger aria-label="Guest role">
                <SelectValue>{DOC_SHARE_ROLE_LABELS[role]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {GRANT_ROLES.map((r) => (
                  <SelectItem
                    disabled={minDocShareRole(r, policy.maxGuestRole) !== r}
                    key={r}
                    value={r}
                  >
                    {DOC_SHARE_ROLE_LABELS[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              onValueChange={(next) => {
                if (next) setTtlMs(Number(next));
              }}
              value={String(ttlMs)}
            >
              <SelectTrigger aria-label="Link expires after">
                <SelectValue>
                  Expires in{' '}
                  {TTL_PRESETS.find((preset) => preset.ms === ttlMs)?.label ??
                    TTL_PRESETS[0].label}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {TTL_PRESETS.map((preset) => (
                  <SelectItem key={preset.ms} value={String(preset.ms)}>
                    Expires in {preset.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              aria-label="Max uses"
              className="w-28"
              inputMode="numeric"
              onChange={(event) => setMaxUses(event.target.value)}
              placeholder="Max uses"
              value={maxUses}
            />
          </div>
          <Label className="items-center justify-between gap-3 text-sm font-normal">
            <span className="flex flex-col gap-0.5">
              <span>Block download, copy, and print</span>
              <span className="text-xs text-muted-foreground">
                {exportLocked
                  ? 'Inherited from page settings'
                  : 'This link only'}
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
              {exportLocked && (
                <LockIcon
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
              )}
              <Switch
                checked={exportLocked || blockExport}
                className={exportLocked ? 'disabled:opacity-100' : undefined}
                disabled={exportLocked}
                onCheckedChange={setBlockExport}
              />
            </span>
          </Label>
          <Button
            className="self-start"
            disabled={pending}
            onClick={() => void create()}
            size="sm"
            variant="outline"
          >
            <LinkIcon />
            Create link
          </Button>
          <RefusalText>{failure}</RefusalText>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {describeDocShareRefusal('link-create-denied')}
        </p>
      )}

      {reveal && (
        <div
          className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3"
          data-slot="document-share-link-reveal"
        >
          <p className="text-xs">
            Copy this link now. It is shown once and is not stored.
          </p>
          <div className="flex gap-2">
            <Input
              aria-label="New guest link"
              className="h-8 font-mono text-xs"
              onFocus={(event) => event.currentTarget.select()}
              readOnly
              value={reveal.url}
            />
            <Button
              onClick={() => void copyReveal(reveal.url)}
              size="sm"
              variant="outline"
            >
              <CopyIcon />
              {copy === 'copied' ? 'Copied' : 'Copy'}
            </Button>
            <Button onClick={() => setReveal(null)} size="sm" variant="ghost">
              Done
            </Button>
          </div>
          {copy === 'failed' && (
            <RefusalText>
              Clipboard access was blocked. Select the link and copy it.
            </RefusalText>
          )}
        </div>
      )}

      {activeLinks.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {activeLinks.map((link) => (
            <li
              className="flex items-center gap-2 text-sm"
              data-slot="document-share-link"
              key={link.linkId}
            >
              <LinkIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {link.label ?? 'Guest link'} ·{' '}
                  {DOC_SHARE_ROLE_LABELS[link.role]}
                </div>
                <div className="text-xs text-muted-foreground">
                  Expires {formatDocShareRelative(link.expiresAtMs, nowMs)} ·{' '}
                  {link.maxUses === undefined
                    ? `${link.useCount} uses`
                    : `${link.useCount}/${link.maxUses} uses`}
                  {link.disableExport && ' · No\u00A0download'}
                </div>
              </div>
              {canManage && (
                <Button
                  disabled={pending}
                  onClick={() => void revoke(link.linkId)}
                  size="sm"
                  variant="ghost"
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SharePolicySection({
  actor,
  bordered = true,
  nowMs,
  onPolicyChange,
  onUpdatePolicy,
  policy,
}: {
  actor: DocShareActor;
  bordered?: boolean;
  nowMs: number;
  onPolicyChange?: (policy: DocSharePolicy) => void;
  onUpdatePolicy?: (input: {
    expectedRevision: number;
    patch: EvaluateDocSharePolicyUpdateInput['patch'];
  }) => Promise<{ error?: string; policy?: DocSharePolicy } | void>;
  policy: DocSharePolicy;
}) {
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const request = (
    patch: EvaluateDocSharePolicyUpdateInput['patch'],
    at: number
  ) =>
    evaluateDocSharePolicyUpdate({
      actorId: actor.actorId,
      actorRole: actor.role,
      current: policy,
      expectedRevision: policy.revision,
      nowMs: at,
      patch,
      ...(policy.tenantId ? { tenantId: policy.tenantId } : {}),
    });
  const access = request({}, nowMs);

  const update = async (patch: EvaluateDocSharePolicyUpdateInput['patch']) => {
    const decision = request(patch, Date.now());
    if (!decision.allowed) {
      setSubmitError(describeDocShareRefusal(decision.code));
      return;
    }
    if (onUpdatePolicy) {
      setPending(true);
      setSubmitError(null);
      try {
        const res = await onUpdatePolicy({
          expectedRevision: policy.revision,
          patch,
        });
        if (res?.error) {
          setSubmitError(res.error);
          return;
        }
        if (res?.policy) {
          onPolicyChange?.(res.policy);
        }
      } catch (error) {
        setSubmitError(
          error instanceof Error
            ? error.message
            : 'Sharing settings could not be saved.'
        );
      } finally {
        setPending(false);
      }
      return;
    }
    setSubmitError(null);
    onPolicyChange?.(decision.next);
  };

  return (
    <section
      className={cn('flex flex-col gap-2', bordered && 'border-t pt-4')}
      data-slot="document-share-policy"
    >
      <SectionTitle>Settings</SectionTitle>
      <Label className="justify-between text-sm font-normal">
        Allow guest links
        <Switch
          checked={policy.allowGuestLinks}
          disabled={!access.allowed || pending}
          onCheckedChange={(checked) =>
            void update({ allowGuestLinks: checked })
          }
        />
      </Label>
      <Label className="justify-between text-sm font-normal">
        Block download, copy, and print for Viewer & Commenter
        <Switch
          checked={
            policy.lockDisableExport || policy.disableExportForViewerCommenter
          }
          disabled={!access.allowed || policy.lockDisableExport || pending}
          onCheckedChange={(checked) =>
            void update({ disableExportForViewerCommenter: checked })
          }
        />
      </Label>
      {!access.allowed && (
        <p className="text-xs text-muted-foreground">
          {describeDocShareRefusal(access.code)}
        </p>
      )}
      <RefusalText>{submitError}</RefusalText>
    </section>
  );
}

// Comment tasks

type TaskFilter = 'all' | 'done' | 'open';

type TaskInput = Pick<
  EvaluateCommentTaskMutationInput,
  'action' | 'assigneeId' | 'summary'
> & { existing?: DocCommentTaskRecord };

function decideTask(
  scope: {
    actor: DocShareActor;
    docId: string;
    eligible: readonly DocMemberRecord[];
    spaceId: string;
    tenantId?: string;
  },
  input: TaskInput,
  at: number
) {
  const assignee = scope.eligible.find((m) => m.actorId === input.assigneeId);
  const tenantId = input.existing?.tenantId ?? scope.tenantId;

  return evaluateCommentTaskMutation({
    action: input.action,
    actorId: scope.actor.actorId,
    actorRole: scope.actor.role,
    assigneeId: input.assigneeId,
    assigneeName: assignee?.name,
    docId: scope.docId,
    existingTask: input.existing ?? null,
    expectedRevision: input.existing?.revision,
    isEligibleAssignee: assignee !== undefined,
    nowMs: at,
    spaceId: scope.spaceId,
    summary: input.summary,
    taskId: input.existing?.taskId ?? `task-${at.toString(36)}`,
    ...(tenantId ? { tenantId } : {}),
    threadId: input.existing?.threadId ?? `thread-${at.toString(36)}`,
  });
}

export function CommentTasksPanel({
  activeThreadId,
  actor,
  anchorQuotes,
  className,
  docId,
  linkedThreadIds,
  members,
  nowMs,
  onTaskHover,
  onTaskSelect,
  onTasksChange,
  spaceId,
  tasks,
  tenantId,
  threadNotes,
}: {
  /** Highlights the task whose comment thread is active in the document. */
  activeThreadId?: string | null;
  actor: DocShareActor;
  /** Quoted spec passage shown on each linked task card, keyed by `threadId`. */
  anchorQuotes?: Readonly<Record<string, string>>;
  className?: string;
  docId: string;
  /** Threads anchored in the document; their summaries call `onTaskSelect`. */
  linkedThreadIds?: readonly string[];
  members: readonly DocMemberRecord[];
  nowMs: number;
  onTaskHover?: (threadId: string | null) => void;
  /** Reveal a linked task's anchored passage in the document. */
  onTaskSelect?: (threadId: string) => void;
  onTasksChange: (tasks: DocCommentTaskRecord[]) => void;
  spaceId: string;
  tasks: readonly DocCommentTaskRecord[];
  tenantId?: string;
  /** Optional teammate comment note shown on a linked task card, keyed by `threadId`. */
  threadNotes?: Readonly<Record<string, { author: string; text: string }>>;
}) {
  const [filter, setFilter] = React.useState<TaskFilter>('all');
  const [composerOpen, setComposerOpen] = React.useState(false);
  const [assigneeId, setAssigneeId] = React.useState('');
  const [summary, setSummary] = React.useState('');
  const [error, setError] = React.useState<{
    message: string;
    taskId: string;
  } | null>(null);
  const eligible = members.filter(
    (m) => m.revokedAtMs === undefined && m.role !== 'viewer'
  );
  const canWrite =
    actor.role === 'commenter' ||
    actor.role === 'editor' ||
    actor.role === 'owner';
  const visible = tasks.filter((t) => filter === 'all' || t.status === filter);

  const scope = { actor, docId, eligible, spaceId, tenantId };

  const commit = (input: TaskInput, at: number) => {
    const decision = decideTask(scope, input, at);
    if (!decision.allowed) {
      setError({
        message: describeDocShareRefusal(decision.code),
        taskId: input.existing?.taskId ?? '',
      });
      return false;
    }
    const { task } = decision;
    const id = input.existing?.taskId;
    setError(null);
    onTasksChange(
      task === null
        ? tasks.filter((t) => t.taskId !== id)
        : id
          ? tasks.map((t) => (t.taskId === id ? task : t))
          : [task, ...tasks]
    );
    return true;
  };

  const create = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Epoch ms of the submit event.
    const at = Math.round(performance.timeOrigin + event.timeStamp);
    if (!summary.trim()) {
      setError({ message: 'Describe the task.', taskId: '' });
      return;
    }
    if (commit({ action: 'assign', assigneeId, summary }, at)) {
      setSummary('');
      setComposerOpen(false);
    }
  };

  return (
    <section
      aria-label="Comment tasks"
      className={cn('flex flex-col gap-2.5', className)}
      data-slot="comment-tasks-panel"
    >
      <div className="flex items-center justify-between gap-1">
        <div className="flex gap-1" role="group" aria-label="Filter tasks">
          {(['all', 'open', 'done'] as const).map((value) => (
            <Button
              aria-pressed={filter === value}
              className="h-7 px-2 text-xs aria-pressed:bg-muted"
              key={value}
              onClick={() => setFilter(value)}
              size="sm"
              variant="ghost"
            >
              {value === 'all' ? 'All' : value === 'open' ? 'Open' : 'Done'}{' '}
              <span className="text-muted-foreground">
                {value === 'all'
                  ? tasks.length
                  : tasks.filter((t) => t.status === value).length}
              </span>
            </Button>
          ))}
        </div>
        {canWrite && (
          <Button
            aria-expanded={composerOpen}
            className="h-7 px-2 text-xs"
            onClick={() => setComposerOpen((open) => !open)}
            size="sm"
            type="button"
            variant={composerOpen ? 'secondary' : 'outline'}
          >
            <PlusIcon className="size-3.5" />
            Task
          </Button>
        )}
      </div>

      {canWrite ? (
        composerOpen && (
          <form
            className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-2.5"
            onSubmit={create}
          >
            <Input
              aria-label="Task"
              className="h-8 bg-background"
              onChange={(event) => setSummary(event.target.value)}
              placeholder="Add a task…"
              value={summary}
            />
            <div className="flex gap-2">
              <Select
                onValueChange={(next) =>
                  setAssigneeId(next && next !== '__unassigned__' ? next : '')
                }
                value={assigneeId || '__unassigned__'}
              >
                <SelectTrigger
                  aria-label="Assignee"
                  className="w-full bg-background"
                  size="sm"
                >
                  <SelectValue>
                    {assigneeId
                      ? `@${eligible.find((m) => m.actorId === assigneeId)?.name ?? assigneeId}`
                      : 'Assign to…'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unassigned__">Assign to…</SelectItem>
                  {eligible.map((m) => (
                    <SelectItem key={m.actorId} value={m.actorId}>
                      @{m.name ?? m.actorId}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" type="submit">
                Add
              </Button>
            </div>
            {error?.taskId === '' && <RefusalText>{error.message}</RefusalText>}
          </form>
        )
      ) : (
        <p className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
          Viewers can read tasks but cannot add, complete, or reassign them.
        </p>
      )}

      <ul className="flex flex-col gap-2">
        {visible.map((task) => {
          const done = task.status === 'done';
          const quote = anchorQuotes?.[task.threadId];
          const note = threadNotes?.[task.threadId];
          const isLinked = Boolean(
            onTaskSelect && (quote || linkedThreadIds?.includes(task.threadId))
          );
          const toggle = decideTask(
            scope,
            { action: done ? 'reopen' : 'complete', existing: task },
            nowMs
          );

          return (
            <li
              className="flex flex-col gap-1.5 rounded-lg border p-2.5 transition-colors data-active:border-highlight data-active:bg-highlight/10"
              data-active={activeThreadId === task.threadId ? '' : undefined}
              data-slot="comment-task"
              data-state={task.status}
              key={task.taskId}
              onPointerEnter={() => onTaskHover?.(task.threadId)}
              onPointerLeave={() => onTaskHover?.(null)}
            >
              {quote && (
                <button
                  className="flex items-center gap-1.5 rounded-s-none rounded-e-xs border-s-2 border-amber-500/75 bg-amber-500/8 px-2 py-0.5 text-start text-[11px] text-muted-foreground transition-colors hover:bg-amber-500/15 hover:text-foreground"
                  onClick={() => onTaskSelect?.(task.threadId)}
                  type="button"
                >
                  <CornerDownRightIcon className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="truncate">“{quote}”</span>
                </button>
              )}
              <div className="flex items-start gap-2">
                <Checkbox
                  aria-label={
                    done
                      ? `Reopen: ${task.summary}`
                      : `Complete: ${task.summary}`
                  }
                  checked={done}
                  className="mt-0.5"
                  disabled={!toggle.allowed}
                  onCheckedChange={() =>
                    commit(
                      { action: done ? 'reopen' : 'complete', existing: task },
                      Date.now()
                    )
                  }
                />
                {isLinked ? (
                  <button
                    className={cn(
                      'cursor-pointer rounded-xs text-start text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                      done && 'font-normal text-muted-foreground line-through'
                    )}
                    onClick={() => onTaskSelect?.(task.threadId)}
                    type="button"
                  >
                    {task.summary}
                  </button>
                ) : (
                  <p
                    className={cn(
                      'text-sm',
                      done && 'text-muted-foreground line-through'
                    )}
                  >
                    {task.summary}
                  </p>
                )}
              </div>
              {note && (
                <p className="ps-6 text-xs leading-snug text-muted-foreground">
                  <span className="font-medium text-foreground/80">
                    {note.author}:
                  </span>{' '}
                  {note.text}
                </p>
              )}
              <div className="flex items-center gap-2 ps-6">
                <Select
                  disabled={!canWrite}
                  onValueChange={(next) =>
                    commit(
                      !next || next === '__unassigned__'
                        ? { action: 'unassign', existing: task }
                        : {
                            action: 'reassign',
                            assigneeId: next,
                            existing: task,
                          },
                      Date.now()
                    )
                  }
                  value={task.assigneeId || '__unassigned__'}
                >
                  <SelectTrigger
                    aria-label={`Assignee for ${task.summary}`}
                    size="sm"
                  >
                    <SelectValue>
                      {task.assigneeId
                        ? `@${eligible.find((m) => m.actorId === task.assigneeId)?.name ?? task.assigneeId}`
                        : 'Unassign'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {eligible.map((m) => (
                      <SelectItem key={m.actorId} value={m.actorId}>
                        @{m.name ?? m.actorId}
                      </SelectItem>
                    ))}
                    <SelectItem value="__unassigned__">Unassign</SelectItem>
                  </SelectContent>
                </Select>
                <span className="text-xs text-muted-foreground">
                  {formatDocShareRelative(
                    task.completedAtMs ?? task.assignedAtMs,
                    nowMs
                  )}
                </span>
              </div>
              {error?.taskId === task.taskId && (
                <RefusalText>{error.message}</RefusalText>
              )}
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="text-xs text-muted-foreground">No tasks here.</li>
        )}
      </ul>
    </section>
  );
}

const EMPTY_ANCHORS: Readonly<Record<string, string>> = {};

/** Sets the active comment task anchor thread ID for `editor`. */
export function setActiveCommentTaskAnchor(
  editor: Editor,
  activeId: string | null
): void {
  if (hasPlugin(editor, CommentTaskAnchorsPlugin)) {
    getPluginStore(editor, CommentTaskAnchorsPlugin)?.set({ activeId });
  }
}

/**
 * Highlights the passage each comment task's thread is anchored to: set
 * `anchors` (quote by `threadId`) in `initialState`, and the linked thread
 * with `setActiveCommentTaskAnchor`.
 */
export const CommentTaskAnchorsPlugin = definePlugin({
  key: 'commentTaskAnchors',
  build: () => [
    provide(pluginStoreFacet, {
      initialState: {
        activeId: null as string | null,
        anchors: EMPTY_ANCHORS,
      },
      key: 'commentTaskAnchors',
    }),
    provide(decorationFacet, {
      decorate: {
        observe: ({ refresh, store }: any) =>
          store.subscribe(() => refresh({ nodeKeys: 'all' })),
        read: ({ entry: [node, path], store }: any) =>
          isTextNode(node)
            ? Object.entries(
                store.get('anchors') as Record<string, string>
              ).flatMap(([threadId, quote]) => {
                const start = node.text.indexOf(quote);
                if (start === -1) return [];
                return [
                  {
                    attributes: {
                      className:
                        'cursor-pointer rounded-t-xs rounded-b-none border-b-2 border-highlight/60 bg-highlight/20 transition-colors data-thread-active:border-highlight data-thread-active:bg-highlight/45',
                      'data-thread-active':
                        store.get('activeId') === threadId ? '' : undefined,
                      'data-thread-id': threadId,
                    },
                    key: `${threadId}:${path.join('.')}`,
                    range: {
                      anchor: { offset: start, path },
                      focus: { offset: start + quote.length, path },
                    },
                  },
                ];
              })
            : [],
        static: false,
      },
      pluginKey: 'commentTaskAnchors',
    }),
  ],
});

/** Overlapping initials for the people on a document; click one to view as them. */
export function DocPresenceStack({
  activeActorId,
  className,
  members,
  onSelect,
}: {
  activeActorId: string;
  className?: string;
  members: readonly DocMemberRecord[];
  onSelect?: (member: DocMemberRecord) => void;
}) {
  return (
    <TooltipProvider>
      <div
        aria-label="People in this document"
        className={cn('flex -space-x-1.5', className)}
        data-slot="doc-presence-stack"
        role="group"
      >
        {members.map((member, index) => {
          const name = member.name ?? member.email ?? member.actorId;
          const isActive = member.actorId === activeActorId;

          return (
            <Tooltip key={member.actorId}>
              <TooltipTrigger asChild>
                <button
                  aria-label={`View as ${name}`}
                  aria-pressed={isActive}
                  className={cn(
                    'relative flex size-7 items-center justify-center rounded-full text-[11px] font-semibold ring-2 ring-background transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:z-20 hover:-translate-y-0.5 aria-pressed:z-10 aria-pressed:outline-1 aria-pressed:outline-foreground/25',
                    PRESENCE_TONES[index % PRESENCE_TONES.length]
                  )}
                  onClick={() => onSelect?.(member)}
                  type="button"
                >
                  {getUserInitials(name)}
                  {isActive && (
                    <span
                      aria-hidden
                      className="absolute -end-0.5 -bottom-0.5 size-2 rounded-full bg-emerald-500 ring-2 ring-background"
                    />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>
                {name} · {DOC_SHARE_ROLE_LABELS[member.role]}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}

/** Keeps the active pending suggestion synced and highlighted on the canvas. */
export function DocActiveSuggestionSync() {
  const groups = useAuthoredGroups();
  const { activeId, setActiveId } = useActiveAuthored();

  React.useEffect(() => {
    if (
      groups.length > 0 &&
      (!activeId || !groups.some((g) => g.id === activeId))
    ) {
      setActiveId(groups[0].id);
    }
  }, [activeId, groups, setActiveId]);

  const activeGroup =
    groups.find((g) => g.id === activeId) ?? groups[0] ?? null;
  const safeGroupId = activeGroup?.id.replaceAll(/[^a-zA-Z0-9_-]/gu, '') ?? '';

  if (!safeGroupId) return null;

  return (
    <style>{`[data-doc-share-canvas] [data-editor-authored-change][data-editor-authored-kind~=delete]{background:transparent!important;box-shadow:none!important;color:var(--muted-foreground)!important;text-decoration:line-through!important;text-decoration-thickness:1.5px;border-bottom:none!important;}[data-doc-share-canvas] [data-editor-authored-change][data-editor-authored-kind~=insert]{background:transparent!important;color:var(--suggestion-fg);text-decoration:underline;text-decoration-color:var(--suggestion-fg);text-decoration-thickness:2px;text-underline-offset:3px;}[data-doc-share-canvas] [data-editor-authored-change][data-editor-authored-kind~=insert][data-editor-authored-groups~="${safeGroupId}"]{background:color-mix(in oklab,var(--suggestion-fg) 12%,transparent)!important;border-radius:2px;padding-inline:2px;}[data-doc-share-canvas] [data-editor-authored-change][data-editor-authored-kind~=delete]+[data-editor-authored-change][data-editor-authored-kind~=insert]{margin-inline-start:0.25em;}`}</style>
  );
}

/**
 * Renders a compact Accept/Reject review card in the rail for the active
 * pending suggestion.
 */
export function DocReviewSuggestionCard({
  members,
  readOnly = false,
}: {
  members: readonly DocMemberRecord[];
  readOnly?: boolean;
}) {
  const editor = useEditor();
  const groups = useAuthoredGroups();
  const { activeId } = useActiveAuthored();

  const activeIndex = activeId
    ? groups.findIndex((group) => group.id === activeId)
    : -1;
  const activeGroup = groups[Math.max(activeIndex, 0)] ?? null;

  const reason = useEditorSelector(
    (current) => {
      if (!activeGroup) return null;
      const item = authoredChanges(current, {
        group: activeGroup.id,
        limit: 8,
      }).items.find((c) => typeof c.data?.reason === 'string');

      return typeof item?.data?.reason === 'string' ? item.data.reason : null;
    },
    { dependsOn: 'document' }
  );

  if (!activeGroup) return null;

  const authorName =
    members.find((m) => m.actorId === activeGroup.authorId)?.name ??
    activeGroup.authorId;
  const decide = (action: 'accept' | 'reject') => {
    authoredDecide(editor, {
      action,
      groups: [activeGroup],
    });
  };

  return (
    <div
      className="mb-3 flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50/70 p-2.5 dark:border-violet-800 dark:bg-violet-950/30"
      data-slot="doc-review-suggestion-card"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full bg-violet-500"
          />
          <span className="truncate">{authorName}</span>
          <span className="font-normal text-muted-foreground">
            · Suggestion
          </span>
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {Math.max(activeIndex, 0) + 1} / {groups.length}
        </span>
      </div>
      {reason && (
        <p className="text-xs leading-snug text-foreground/85">{reason}</p>
      )}
      <div className="flex items-center gap-1.5">
        <Button
          className="h-7 flex-1 bg-background px-2 text-xs"
          disabled={readOnly}
          onClick={() => decide('accept')}
          size="sm"
          type="button"
          variant="outline"
        >
          <CheckIcon className="size-3.5" />
          Accept
        </Button>
        <Button
          className="h-7 flex-1 px-2 text-xs"
          disabled={readOnly}
          onClick={() => decide('reject')}
          size="sm"
          type="button"
          variant="ghost"
        >
          <XIcon className="size-3.5" />
          Reject
        </Button>
      </div>
    </div>
  );
}

// Version history

export function NamedVersionHistoryPanel({
  access,
  className,
  docId,
  nowMs,
  onRestore,
  onVersionsChange,
  spaceId,
  versions,
}: {
  access: EffectiveDocAccessResult;
  className?: string;
  docId: string;
  nowMs: number;
  /** Replace the live document with this version. */
  onRestore: (version: DocVersionRecord) => void;
  onVersionsChange: (versions: DocVersionRecord[]) => void;
  spaceId: string;
  versions: readonly DocVersionRecord[];
}) {
  const [namedOnly, setNamedOnly] = React.useState(false);
  const [naming, setNaming] = React.useState<{
    name: string;
    versionId: string;
  } | null>(null);
  const [restoredId, setRestoredId] = React.useState<string | null>(null);
  const groups = groupDocVersions(versions, {
    filter: namedOnly ? 'named' : 'all',
  });
  const canName = access.allowed && access.syncAccess === 'edit';
  const decide = (version: DocVersionRecord | null) =>
    evaluateVersionRestore({
      access,
      docExists: true,
      docId,
      spaceId,
      ...(version?.tenantId ? { tenantId: version.tenantId } : {}),
      version,
    });
  const probe = decide(versions[0] ?? null);

  const saveName = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = naming?.name.trim();
    if (!naming || !name) return;
    onVersionsChange(
      versions.map((v) =>
        v.versionId === naming.versionId ? { ...v, isNamed: true, name } : v
      )
    );
    setNaming(null);
  };

  const renderVersion = (version: DocVersionRecord, nested = false) => {
    const restore = decide(version);

    return (
      <li
        className={cn(
          'flex flex-col gap-1',
          nested
            ? 'rounded-md px-2 py-1.5 hover:bg-muted/50'
            : 'rounded-lg border p-2.5'
        )}
        data-slot="version-history-item"
        data-state={version.isNamed ? 'named' : 'auto'}
        key={version.versionId}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className={cn('text-sm', version.isNamed && 'font-medium')}>
            {version.name ?? `Revision ${version.revision}`}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {formatDocShareRelative(version.createdAtMs, nowMs)}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {version.authorName ?? version.authorId}
          {version.summary && ` · ${version.summary}`}
        </p>
        <p className="text-xs text-muted-foreground">
          {version.blockCount} blocks · {version.charCount.toLocaleString('en')}{' '}
          characters
        </p>
        {naming?.versionId === version.versionId ? (
          <form className="flex gap-1.5" onSubmit={saveName}>
            <Input
              aria-label="Version name"
              autoFocus
              className="h-7 text-xs"
              onChange={(event) =>
                setNaming({
                  name: event.target.value,
                  versionId: version.versionId,
                })
              }
              placeholder="e.g. Legal approved"
              value={naming.name}
            />
            <Button className="h-7" size="sm" type="submit">
              Save
            </Button>
          </form>
        ) : (
          <div className="flex gap-1">
            {canName && !version.isNamed && (
              <Button
                className="h-7 px-2 text-xs"
                onClick={() =>
                  setNaming({ name: '', versionId: version.versionId })
                }
                size="sm"
                variant="ghost"
              >
                <FlagIcon />
                Name version
              </Button>
            )}
            <Button
              className="h-7 px-2 text-xs"
              disabled={!restore.allowed}
              onClick={() => {
                if (!restore.allowed) return;
                onRestore(restore.version);
                setRestoredId(version.versionId);
              }}
              size="sm"
              title={
                restore.allowed
                  ? undefined
                  : describeDocShareRefusal(restore.code)
              }
              variant="ghost"
            >
              <RotateCcwIcon />
              {restoredId === version.versionId ? 'Restored' : 'Restore'}
            </Button>
          </div>
        )}
      </li>
    );
  };

  return (
    <section
      aria-label="Version history"
      className={cn('flex flex-col gap-3', className)}
      data-slot="named-version-history-panel"
    >
      <Label className="justify-between text-sm font-normal">
        Named versions only
        <Switch checked={namedOnly} onCheckedChange={setNamedOnly} />
      </Label>
      {!probe.allowed && (
        <p className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
          {describeDocShareRefusal(probe.code)} You can still browse history.
        </p>
      )}
      <ol className="flex flex-col gap-2">
        {groups.map((group) =>
          group.versions.length === 1 ? (
            renderVersion(group.versions[0])
          ) : (
            <li className="rounded-lg border" key={group.groupId}>
              <Collapsible>
                <CollapsibleTrigger
                  className="group flex w-full items-start gap-1.5 rounded-lg p-2.5 text-start hover:bg-muted/50"
                  data-slot="version-history-cluster"
                >
                  <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="text-sm">{group.label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {formatDocShareRelative(group.endAtMs, nowMs)}
                      </span>
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {group.authors.join(', ')}
                    </span>
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ol className="ms-5 me-2.5 mb-2.5 flex flex-col gap-1 border-s ps-1">
                    {group.versions.map((version) =>
                      renderVersion(version, true)
                    )}
                  </ol>
                </CollapsibleContent>
              </Collapsible>
            </li>
          )
        )}
      </ol>
    </section>
  );
}

// Export

/**
 * Downloads the document as plain text, or explains why the share policy
 * blocks export for this reader. Render it inside the `EditorRoot`.
 */
export function DocumentExportButton({
  access,
  fileName,
  policy,
}: {
  access: EffectiveDocAccessResult;
  fileName: string;
  policy: DocSharePolicy;
}) {
  const editor = useEditor();
  const decision = evaluateDocExport({ access, format: 'plain-text', policy });

  const download = () => {
    const text = childrenGet(editor)
      .map((node) => nodeText(node))
      .join('\n\n');
    const href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), {
      download: fileName,
      href,
    }).click();
    URL.revokeObjectURL(href);
  };

  return (
    // A disabled button gets no pointer events, so the wrapper carries the reason.
    <span
      data-slot="document-export"
      title={
        decision.allowed
          ? 'Download as plain text'
          : describeDocShareRefusal(decision.code)
      }
    >
      <Button
        aria-label="Export"
        className="extend-touch-target"
        disabled={!decision.allowed}
        onClick={download}
        size="sm"
        variant="ghost"
      >
        <DownloadIcon />
        <span className="hidden lg:inline">Export</span>
      </Button>
    </span>
  );
}

// Two-document compare

export interface CompareDocument {
  access: EffectiveDocAccessResult;
  docId: string;
  policy: DocSharePolicy;
  spaceId: string;
  title: string;
}

const IMPORT_FAILURES: Readonly<Record<string, string>> = {
  blocked:
    'Decide the pending suggestions in this document first, then try again.',
  invalid: 'This comparison cannot be applied to the current document.',
  stale: 'The document changed while comparing. Try again.',
  unavailable: 'Suggestions need a signed-in author.',
};

/**
 * Previews a workspace document against the active document and inserts the
 * difference as tracked suggestions. Render it inside the target `EditorRoot`.
 */
export function TwoDocCompareDialog({
  onOpenChange,
  open,
  orgCeiling,
  plugins,
  sources,
  target,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  orgCeiling?: DocShareOrgCeiling;
  /** Render plugins for the preview; omit live sync kits. */
  plugins?: readonly PluginReference[];
  sources: ReadonlyArray<CompareDocument & { value: Value }>;
  target: CompareDocument;
}) {
  const editor = useEditor();
  const targetValue = useEditorSelector((current) => valueGet(current), {
    dependsOn: 'document',
  });
  const [sourceId, setSourceId] = React.useState(sources[0]?.docId ?? '');
  const [pending, setPending] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const source = sources.find((s) => s.docId === sourceId) ?? sources[0];

  if (!source) return null;

  const decide = (requestedMode: 'preview' | 'propose-suggestions') =>
    evaluateTwoDocCompare({
      orgCeiling,
      requestedMode,
      sourceAccess: source.access,
      sourceDocExists: true,
      sourceDocId: source.docId,
      sourcePolicy: source.policy,
      sourceSpaceId: source.spaceId,
      ...(source.policy.tenantId
        ? { sourceTenantId: source.policy.tenantId }
        : {}),
      targetAccess: target.access,
      targetDocExists: true,
      targetDocId: target.docId,
      targetPolicy: target.policy,
      targetSpaceId: target.spaceId,
      ...(target.policy.tenantId
        ? { targetTenantId: target.policy.tenantId }
        : {}),
    });
  const preview = decide('preview');
  const propose = decide('propose-suggestions');
  const refusal = preview.allowed
    ? propose.allowed
      ? null
      : propose
    : preview;

  const insert = async () => {
    setPending(true);
    setFailure(null);
    try {
      if (!hasPlugin(editor, AuthoredPlugin)) {
        throw new Error('This editor does not have suggestions enabled.');
      }
      const comparison = await compare({
        after: source.value,
        before: valueGet(editor),
        schema: editor.state.schema,
      });
      const result = authoredProposeComparison(editor, { comparison });
      if (result.status === 'applied') {
        onOpenChange(false);
      } else if ('reason' in result) {
        setFailure(
          `${IMPORT_FAILURES[result.status]} (${result.status}: ${result.reason})`
        );
      } else {
        setFailure('This document already matches the source.');
      }
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : 'The comparison failed.'
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) setFailure(null);
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        className="flex max-h-[90vh] flex-col sm:max-w-3xl"
        data-slot="two-doc-compare-dialog"
      >
        <DialogHeader>
          <DialogTitle>Compare documents</DialogTitle>
          <DialogDescription>
            Changes from the source are shown against “{target.title}”.
          </DialogDescription>
        </DialogHeader>
        <Label className="text-sm font-normal">
          Source
          <Select
            onValueChange={(next) => {
              if (!next) return;
              setSourceId(next);
              setFailure(null);
            }}
            value={source.docId}
          >
            <SelectTrigger aria-label="Source document" size="sm">
              <SelectValue>{source.title}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {sources.map((s) => (
                <SelectItem key={s.docId} value={s.docId}>
                  {s.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Label>
        {refusal && !refusal.allowed && (
          <Alert data-slot="two-doc-compare-refusal" variant="destructive">
            <AlertTitle>
              {preview.allowed ? 'Preview only' : 'Comparison blocked'}
            </AlertTitle>
            <AlertDescription>
              {describeDocShareRefusal(refusal.code)}{' '}
              <code>{refusal.code}</code>
            </AlertDescription>
          </Alert>
        )}
        {preview.allowed && (
          <DocumentDiff
            after={source.value}
            afterLabel={source.title}
            before={targetValue}
            beforeLabel={target.title}
            className="min-h-0 flex-1 overflow-hidden rounded-lg border"
            contentClassName="text-[15px] leading-[1.7] [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-5 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_p]:mb-2.5"
            defaultCollapseUnchanged
            plugins={plugins}
            unifiedContentClassName="px-5 py-4"
            variant="frameless"
          />
        )}
        <RefusalText>{failure}</RefusalText>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={!propose.allowed || pending}
            onClick={() => void insert()}
          >
            Insert as suggestions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
