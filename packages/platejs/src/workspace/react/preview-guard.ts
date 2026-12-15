import { type SyntheticEvent, useEffect, useMemo, useRef } from 'react';

import {
  attachWorkspacePreviewExportGuard,
  type WorkspacePreviewBlockedKind,
} from '../preview-guard';

/** Options configuring `useWorkspacePreviewGuard`. */
export type UseWorkspacePreviewGuardOptions = {
  blockCopy: boolean;
  blockPrint: boolean;
  onBlocked?: (kind: WorkspacePreviewBlockedKind) => void;
};

/** Synthetic React event and attribute props returned by `useWorkspacePreviewGuard`. */
export type WorkspacePreviewGuardProps = {
  'data-export-disabled'?: 'true';
  onCopy?: (
    event: SyntheticEvent & { clipboardData?: DataTransfer | null }
  ) => void;
  onCut?: (
    event: SyntheticEvent & { clipboardData?: DataTransfer | null }
  ) => void;
  onDragStart?: (event: SyntheticEvent) => void;
};

/** Options configuring `useWorkspaceShareTokenRedemption`. */
export type UseWorkspaceShareTokenRedemptionOptions = {
  consumeToken: () => string | null;
  documentId: string;
  onError?: (error: unknown) => void;
  onInvalid?: () => void;
  onRedeemed: () => Promise<void> | void;
  redeem: (documentId: string, token: string) => Promise<{ ok?: unknown }>;
};

/**
 * Attaches capture-phase copy/cut/drag/shortcut export guards for a read-only
 * preview surface and returns matching React synthetic guard props.
 */
export const useWorkspacePreviewGuard = ({
  blockCopy,
  blockPrint,
  onBlocked,
}: UseWorkspacePreviewGuardOptions): {
  guardProps: WorkspacePreviewGuardProps;
} => {
  const onBlockedRef = useRef(onBlocked);

  useEffect(() => {
    onBlockedRef.current = onBlocked;
  }, [onBlocked]);

  useEffect(
    () =>
      attachWorkspacePreviewExportGuard({
        blockCopy,
        blockPrint,
        onBlocked: (kind) => onBlockedRef.current?.(kind),
      }),
    [blockCopy, blockPrint]
  );

  const guardProps = useMemo<WorkspacePreviewGuardProps>(() => {
    if (!blockCopy && !blockPrint) return {};

    const blockSyntheticClipboard = (
      event: SyntheticEvent & { clipboardData?: DataTransfer | null }
    ) => {
      // native-override: enforce read-only preview export restriction on React clipboard events
      event.preventDefault();
      event.clipboardData?.clearData();
      onBlockedRef.current?.('copy');
    };
    const blockSyntheticDrag = (event: SyntheticEvent) => {
      // native-override: enforce read-only preview export restriction on React drag events
      event.preventDefault();
    };

    return {
      'data-export-disabled': 'true',
      ...(blockCopy
        ? {
            onCopy: blockSyntheticClipboard,
            onCut: blockSyntheticClipboard,
            onDragStart: blockSyntheticDrag,
          }
        : {}),
    };
  }, [blockCopy, blockPrint]);

  return { guardProps };
};

/**
 * Redeems a URL-hash share token for `documentId` once on mount/change with
 * cancellation safety, invoking `onRedeemed`, `onInvalid`, or `onError`.
 */
export const useWorkspaceShareTokenRedemption = ({
  consumeToken,
  documentId,
  onError,
  onInvalid,
  onRedeemed,
  redeem,
}: UseWorkspaceShareTokenRedemptionOptions): void => {
  const callbacksRef = useRef({
    consumeToken,
    onError,
    onInvalid,
    onRedeemed,
    redeem,
  });

  useEffect(() => {
    callbacksRef.current = {
      consumeToken,
      onError,
      onInvalid,
      onRedeemed,
      redeem,
    };
  }, [consumeToken, onError, onInvalid, onRedeemed, redeem]);

  useEffect(() => {
    const token = callbacksRef.current.consumeToken();

    if (!token) return undefined;

    let cancelled = false;

    void callbacksRef.current
      .redeem(documentId, token)
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          void callbacksRef.current.onRedeemed();
        } else {
          callbacksRef.current.onInvalid?.();
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          callbacksRef.current.onError?.(error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [documentId]);
};
