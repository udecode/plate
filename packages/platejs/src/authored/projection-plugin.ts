import { definePlugin } from '../core';

/** Opt-in plugin marking authored projection and suggestion-reading support. */
export const AuthoredProjectionPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [],
    key: 'authoredProjection',
  });
