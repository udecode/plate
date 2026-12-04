---
'plitejs': patch
---

Add `plitejs/workspace/blobs` content-addressed chunked blob store with `blob:<sha256>` handles, 64-bit streaming SHA-256, object-owned `StorageAdapter` and `FileSystemAdapter` persistence, authorization-domain E2EE signed blob slots (`rewrap` and `reencrypt`), lazy `BlobRemote` sync, fail-closed workspace GC, ref-driven workspace sync, and sniffed-MIME `createBlobUrlCache`.
