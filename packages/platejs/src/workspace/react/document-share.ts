import { useEffect, useRef, useState } from 'react';

import type {
  DocMemberRecord,
  DocShareLinkRecord,
  DocSharePolicy,
} from '../../doc-share';
import {
  consumeWorkspaceShareTokenFromHash,
  type CreateWorkspaceDocShareDialogHandlersOptions,
  createDefaultWorkspaceSharePolicy,
  createWorkspaceDocShareDialogHandlers,
  deriveWorkspaceShareState,
  type WorkspaceDocShareBundle,
  type WorkspaceDocShareDialogHandlers,
  type WorkspaceShareGeneralAccess,
  type WorkspaceShareHashWindowLike,
  type WorkspaceShareState,
  type WorkspaceShareTab,
} from '../document-share';

/** Options configuring `useWorkspaceShareTokenRedemption`. */
export type UseWorkspaceShareTokenRedemptionOptions = Readonly<{
  documentId?: string;
  onError?: () => void;
  onRedeemed?: () => Promise<void> | void;
  redeem: (
    documentId: string,
    token: string
  ) => Promise<Readonly<{ ok?: unknown }>>;
  win?: WorkspaceShareHashWindowLike | null;
}>;

/**
 * Consumes a `#token=...` guest-share hash fragment when a document mounts and
 * runs `redeem`, guarding callbacks against stale document switches or unmounts.
 */
export const useWorkspaceShareTokenRedemption = ({
  documentId,
  onError,
  onRedeemed,
  redeem,
  win,
}: UseWorkspaceShareTokenRedemptionOptions): void => {
  const callbacksRef = useRef({ onError, onRedeemed, redeem, win });

  useEffect(() => {
    callbacksRef.current = { onError, onRedeemed, redeem, win };
  }, [onError, onRedeemed, redeem, win]);

  useEffect(() => {
    if (!documentId) return undefined;

    const hashToken = consumeWorkspaceShareTokenFromHash(
      callbacksRef.current.win
    );
    if (!hashToken) return undefined;

    let active = true;

    void callbacksRef.current
      .redeem(documentId, hashToken)
      .then((res) => {
        if (!active) return;

        if (res.ok) {
          void callbacksRef.current.onRedeemed?.();
        } else {
          callbacksRef.current.onError?.();
        }
      })
      .catch(() => {
        if (active) callbacksRef.current.onError?.();
      });

    return () => {
      active = false;
    };
  }, [documentId]);
};

/** Options configuring headless `useWorkspaceDocumentShare`. */
export type UseWorkspaceDocumentShareOptions<TRole extends string = string> =
  Readonly<{
    bundle?: WorkspaceDocShareBundle | null;
    client: CreateWorkspaceDocShareDialogHandlersOptions['client'];
    describeRefusal?: (code: string) => string;
    documentId: string;
    initialInviteRole: TRole;
    isArchived?: boolean;
    isDatabase?: boolean;
    isOwner: boolean;
    isPublished: boolean;
    isUpdating?: boolean;
    onAfterDialogMutation?: CreateWorkspaceDocShareDialogHandlersOptions['onAfterMutation'];
    onDialogSuccess?: CreateWorkspaceDocShareDialogHandlersOptions['onSuccess'];
    onInviteSubmit?: (email: string, role: TRole) => Promise<void> | void;
    onOpenChange?: (open: boolean) => void;
    onPublishChange?: (nextPublished: boolean) => void;
    onShareDialogOpenChange?: (open: boolean) => void;
    open?: boolean;
    origin: string;
    ownerId: string;
    pagePathPrefix?: string;
    previewPathPrefix?: string;
    role?: string | null;
    shareDialogOpen?: boolean;
    spacePrefix?: string;
  }>;

/** Headless controller state and actions returned by `useWorkspaceDocumentShare`. */
export type WorkspaceDocumentShareController<TRole extends string = string> =
  WorkspaceShareState &
    Readonly<{
      activeLinks: readonly DocShareLinkRecord[];
      activeMembers: readonly DocMemberRecord[];
      activePolicy: DocSharePolicy;
      activeTab: WorkspaceShareTab;
      changeGeneralAccess: (next: WorkspaceShareGeneralAccess) => void;
      dialogHandlers: WorkspaceDocShareDialogHandlers;
      dialogNowMs: number;
      inviteEmail: string;
      inviteRole: TRole;
      onOpenChange: (next: boolean) => void;
      onShareDialogOpenChange: (next: boolean) => void;
      open: boolean;
      openShareDialog: () => void;
      setInviteEmail: (email: string) => void;
      setInviteRole: (role: TRole) => void;
      setTab: (tab: WorkspaceShareTab) => void;
      shareDialogOpen: boolean;
      submitInvite: () => boolean;
    }>;

/**
 * Headless React controller for workspace document Share / Publish / Guest-link
 * popovers, bottom sheets, and advanced sharing dialogs.
 */
export const useWorkspaceDocumentShare = <TRole extends string = string>({
  bundle,
  client,
  describeRefusal,
  documentId,
  initialInviteRole,
  isArchived = false,
  isDatabase = false,
  isOwner,
  isPublished,
  isUpdating = false,
  onAfterDialogMutation,
  onDialogSuccess,
  onInviteSubmit,
  onOpenChange: controlledOnOpenChange,
  onPublishChange,
  onShareDialogOpenChange: controlledOnShareDialogOpenChange,
  open: controlledOpen,
  origin,
  ownerId,
  pagePathPrefix,
  previewPathPrefix,
  role,
  shareDialogOpen: controlledShareDialogOpen,
  spacePrefix,
}: UseWorkspaceDocumentShareOptions<TRole>): WorkspaceDocumentShareController<TRole> => {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [selectedTab, setSelectedTab] = useState<WorkspaceShareTab | null>(
    null
  );
  const [uncontrolledShareDialogOpen, setUncontrolledShareDialogOpen] =
    useState(false);
  const [dialogNowMs, setDialogNowMs] = useState(() => Date.now());
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TRole>(initialInviteRole);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const shareDialogOpen =
    controlledShareDialogOpen ?? uncontrolledShareDialogOpen;
  const setShareDialogOpen =
    controlledOnShareDialogOpenChange ?? setUncontrolledShareDialogOpen;

  const derived = deriveWorkspaceShareState({
    documentId,
    isArchived,
    isDatabase,
    isOwner,
    isPublished,
    isUpdating,
    origin,
    pagePathPrefix,
    previewPathPrefix,
    role,
  });

  const activeTab: WorkspaceShareTab =
    selectedTab && (derived.showShareTab || selectedTab === 'publish')
      ? selectedTab
      : derived.defaultTab;

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setSelectedTab(null);
  };

  const onShareDialogOpenChange = (next: boolean) => {
    if (next) setDialogNowMs(Date.now());
    setShareDialogOpen(next);
  };

  const openShareDialog = () => {
    onOpenChange(false);
    setDialogNowMs(Date.now());
    setShareDialogOpen(true);
  };

  const changeGeneralAccess = (next: WorkspaceShareGeneralAccess) => {
    if (next === derived.generalAccess) return;
    onPublishChange?.(next === 'public');
  };

  const submitInvite = (): boolean => {
    const email = inviteEmail.trim();
    if (!email) return false;

    const result = onInviteSubmit?.(email, inviteRole);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void Promise.resolve(result).then(() => {
        if (mountedRef.current) setInviteEmail('');
      });
    } else {
      setInviteEmail('');
    }
    return true;
  };

  const activePolicy =
    bundle?.policy ??
    createDefaultWorkspaceSharePolicy({
      docId: documentId,
      nowMs: dialogNowMs,
      ownerId,
      spacePrefix,
    });

  const dialogHandlers = createWorkspaceDocShareDialogHandlers({
    client,
    describeRefusal,
    docId: documentId,
    onAfterMutation: onAfterDialogMutation,
    onSuccess: onDialogSuccess,
  });

  return {
    ...derived,
    activeLinks: bundle?.links ?? [],
    activeMembers: bundle?.members ?? [],
    activePolicy,
    activeTab,
    changeGeneralAccess,
    dialogHandlers,
    dialogNowMs,
    inviteEmail,
    inviteRole,
    onOpenChange,
    onShareDialogOpenChange,
    open,
    openShareDialog,
    setInviteEmail,
    setInviteRole,
    setTab: (next) => setSelectedTab(next),
    shareDialogOpen,
    submitInvite,
  };
};
