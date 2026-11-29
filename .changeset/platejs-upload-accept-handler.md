---
'platejs': patch
---

Key `UploadRules` by `UploadKind` with standard HTML `accept` patterns, replace `client` + `getUrl` with a single SDK-neutral `upload` handler, add key-local `update.retry(key)` and `api.accept(kind)`, and fix post-completion caption undo and secondary-root pasted picture uploads.

**Migration:**

- Key `rules` by `'audio' | 'file' | 'image' | 'video'` with optional `accept?: readonly string[]`, `maxBytes`, and `maxFiles` (removing `UPLOAD_FILE_TYPES`, `UploadFileType`, `UploadRule.kind`, `UploadRule.minFiles`, `too-few-files`, and `allowedTypes`).
- Replace `client` and `getUrl` with `upload: (file, { onProgress, signal }) => Promise<string>` (removing `UploadClient`, `missing-client`, `missing-url-resolver`, `resolver-error`, `UploadFailure.result`, and `files-sdk` from `platejs` optional peer dependencies). `invalid-url` and `completion-error` now carry `url`, and `missing-upload` replaces `missing-client`.
