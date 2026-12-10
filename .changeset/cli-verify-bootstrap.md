---
'@platejs/cli': patch
---

Bootstrap, Ed25519-verify, and cache the signed `plate-verify` release bundle in `plate verify` when `PLATE_VERIFY_KEY` is set, and expose `@platejs/cli`'s bundled `esbuild` via `NODE_PATH` for TypeScript entrypoints.
