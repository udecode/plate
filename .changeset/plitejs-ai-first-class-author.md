---
'plitejs': patch
---

Add non-socket versioned server presence leases (`server.setPresence`), per-actor `SyncGrant.delegatedActors` access policies (`SyncDelegatedActor`), Cloudflare Durable Object `sync_presence_leases` persistence, non-`AuthoredPlugin` delegated plain-edit routing, and exact `epoch` / `version` metadata on read-only `server.run` results.
