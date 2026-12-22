import {
  type CapabilitySlot,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
} from '../../core';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import { StandardSurfacesPlugin } from '../../core/standard-surfaces';
import {
  AUTHORED_CAPABILITY_ID,
  type AuthoredApi,
  type AuthoredOptions,
  type AuthoredState,
} from '../contracts';
import { AuthoredTx } from '../tx';
import { createAuthoredApi } from './api';
import { handleBeforeCommit } from './before-commit';
import { handleOnAbort, handleOnCommit, handleProjectRead } from './hooks';
import { handleInterceptTx } from './intercept-tx';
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
        interceptTx: (rawTx, run) => handleInterceptTx(session, rawTx, run),
        onAbort: () => handleOnAbort(session),
        onCommit: (commit) => handleOnCommit(session, commit),
        projectRead: (view) => handleProjectRead(session, view),
        state: session.state,
      };
    },
    hookMask:
      HOOK_BEFORE_COMMIT |
      HOOK_INTERCEPT_TX |
      HOOK_ON_COMMIT |
      HOOK_PROJECT_READ,
    id: AUTHORED_CAPABILITY_ID,
    priority: 20,
    projectTransaction: wrapProjectedTransaction,
    surfaces: [...(StandardSurfacesPlugin.spec.surfaces ?? []), AuthoredTx],
  };
}
