import {
  type CapabilitySlot,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
  HOOK_REWRITE_COMMIT,
} from '../../core';
import {
  AUTHORED_CAPABILITY_ID,
  type AuthoredApi,
  type AuthoredOptions,
  type AuthoredState,
} from '../contracts';
import { createAuthoredApi } from './api';
import { handleBeforeCommit } from './before-commit';
import { handleRewriteCommit } from './commit-filter';
import { handleOnAbort, handleOnCommit, handleProjectRead } from './hooks';
import { createAuthoredSession } from './session';

/** Creates the authored suggestions capability slot for an editor session. */
export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    createSessionState: (host) => {
      const session = createAuthoredSession(host, options);
      const api = createAuthoredApi(session);
      return {
        api,
        beforeCommit: (draft) => handleBeforeCommit(session, draft),
        onAbort: () => handleOnAbort(session),
        onCommit: (commit) => handleOnCommit(session, commit),
        projectRead: (view) => handleProjectRead(session, view),
        rewriteCommit: (draft) => handleRewriteCommit(session, draft),
        state: session.state,
      };
    },
    hookMask:
      HOOK_REWRITE_COMMIT |
      HOOK_BEFORE_COMMIT |
      HOOK_ON_COMMIT |
      HOOK_PROJECT_READ,
    id: AUTHORED_CAPABILITY_ID,
    priority: 20,
  };
}
