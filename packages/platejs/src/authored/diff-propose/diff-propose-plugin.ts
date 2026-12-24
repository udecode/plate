import { definePlugin } from '../../core';
import { AuthoredPlugin } from '../plugin';

/** Opt-in plugin marking authored comparison diff-propose support. */
export const AuthoredDiffProposePlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [],
    key: 'authoredDiffPropose',
    requires: [AuthoredPlugin],
  });
