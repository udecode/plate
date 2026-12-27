import { useEffect, useRef } from 'react';

import {
  attachWorkspacePreviewExportGuard,
  type WorkspacePreviewBlockedKind,
} from '../app/preview-guard';

/** Options configuring `useWorkspacePreviewGuard`. */
export type UseWorkspacePreviewGuardOptions = {
  blockCopy: boolean;
  blockPrint: boolean;
  onBlocked?: (kind: WorkspacePreviewBlockedKind) => void;
};

/** Attaches capture-phase copy, cut, drag, and shortcut export guards for a read-only preview surface. */
export const useWorkspacePreviewGuard = ({
  blockCopy,
  blockPrint,
  onBlocked,
}: UseWorkspacePreviewGuardOptions): void => {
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
};
