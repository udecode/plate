---
'plitejs': patch
---

Share one `LocalSyncApi` instance per editor owner across views in `localSync()` so mounting `<EditorRoot>` does not spawn duplicate oplogs or relay subscriptions.
