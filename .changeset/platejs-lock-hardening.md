---
'platejs': patch
---

- Maintain locked content-root lookups incrementally across property, structural, and board reshaping commits
- Read active transaction drafts in `BaseLockPlugin.read`, veto locked ancestors and `childRoots` during structural writes, and insert schema default blocks with structured refusal errors on `insertBreak`
- Update `useIsLocked` and `useIsOwnLocked` on document replacement and return `false` safely when `LockPlugin` is not installed
