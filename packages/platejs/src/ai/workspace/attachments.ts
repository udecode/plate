/** Supported image MIME types for Workspace AI attachment serialization. */
export const WORKSPACE_AI_IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

/** Image MIME types accepted by Workspace AI attachment serialization. */
export type WorkspaceAiImageMediaType =
  (typeof WORKSPACE_AI_IMAGE_MEDIA_TYPES)[number];

/** Structural file descriptor accepted by `serializeWorkspaceAiAttachments`. */
export type WorkspaceAiAttachmentFile = Readonly<{
  file: Pick<File, 'arrayBuffer' | 'name' | 'size' | 'text' | 'type'>;
  name?: string;
  type?: string;
}>;

/** Validated JSON-ready attachment payload emitted for Workspace AI requests. */
export type WorkspaceAiAttachmentPayload =
  | Readonly<{
      data: string;
      kind: 'file';
      mediaType: 'application/pdf';
      name: string;
      size: number;
    }>
  | Readonly<{
      data: string;
      kind: 'image';
      mediaType: WorkspaceAiImageMediaType;
      name: string;
      size: number;
    }>
  | Readonly<{
      kind: 'text';
      mediaType: string;
      name: string;
      size: number;
      text: string;
    }>;

/** Per-request attachment quotas enforced during client serialization. */
export type WorkspaceAiAttachmentLimits = Readonly<{
  binaryLimitLabel?: string;
  maxAttachments: number;
  maxBinaryBytes: number;
  maxPdfs: number;
  maxTextChars: number;
  maxTotalBytes: number;
  maxTotalTextBytes?: number;
}>;

/** Default neutral limits for Workspace AI attachment serialization. */
export const DEFAULT_WORKSPACE_AI_ATTACHMENT_LIMITS: WorkspaceAiAttachmentLimits =
  {
    maxAttachments: 5,
    maxBinaryBytes: 4 * 1024 * 1024,
    maxPdfs: 5,
    maxTextChars: 64_000,
    maxTotalBytes: 8 * 1024 * 1024,
  };

/** Tighter attachment quota preset suitable for free-tier Workspace AI plans. */
export const FREE_WORKSPACE_AI_ATTACHMENT_LIMITS: WorkspaceAiAttachmentLimits =
  {
    maxAttachments: 2,
    maxBinaryBytes: 512 * 1024,
    maxPdfs: 1,
    maxTextChars: 64_000,
    maxTotalBytes: 1024 * 1024,
    maxTotalTextBytes: 8 * 1024 * 1024,
  };

/** Options for `serializeWorkspaceAiAttachments`. */
export type SerializeWorkspaceAiAttachmentsOptions = Readonly<{
  limits?: Partial<WorkspaceAiAttachmentLimits>;
}>;

/** Result returned by `serializeWorkspaceAiAttachments`. */
export type SerializeWorkspaceAiAttachmentsResult = Readonly<{
  payloads: WorkspaceAiAttachmentPayload[];
  warnings: string[];
}>;

const TEXT_ATTACHMENT_EXT_RE =
  /\.(?:csv|css|html?|jsx?|json|log|markdown|md|py|sql|tsv|tsx?|txt|xml|ya?ml)$/i;
const TEXT_ATTACHMENT_MIME_RE =
  /^(?:text\/|application\/(?:json|xml|javascript|typescript|x-yaml|yaml))/i;

/** Returns true when `value` is a supported Workspace AI image MIME type. */
export const isWorkspaceAiImageMediaType = (
  value: string
): value is WorkspaceAiImageMediaType =>
  (WORKSPACE_AI_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);

/** Returns true when a file's MIME type or extension is treated as plain text. */
export const isWorkspaceAiTextAttachment = (
  name: string,
  mediaType: string
): boolean =>
  TEXT_ATTACHMENT_MIME_RE.test(mediaType) || TEXT_ATTACHMENT_EXT_RE.test(name);

/** Encodes raw bytes to base64 in 32 KiB chunks without overflowing the call stack. */
export const encodeWorkspaceAiBytesToBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = [];
  const step = 0x80_00;

  for (let offset = 0; offset < bytes.length; offset += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + step)));
  }

  return btoa(chunks.join(''));
};

const formatByteLimitLabel = (bytes: number): string => {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)} MB`;
  }
  if (bytes >= 1024 && bytes % 1024 === 0) {
    return `${bytes / 1024} KB`;
  }

  return `${bytes} bytes`;
};

/**
 * Validates and serializes user-selected files into JSON payloads for
 * Workspace AI chat streams. Oversized or unsupported files are skipped and
 * reported in `warnings`.
 */
export const serializeWorkspaceAiAttachments = async (
  attachments: readonly WorkspaceAiAttachmentFile[] | undefined,
  options?: SerializeWorkspaceAiAttachmentsOptions
): Promise<SerializeWorkspaceAiAttachmentsResult> => {
  if (!attachments || attachments.length === 0) {
    return { payloads: [], warnings: [] };
  }

  const limits: WorkspaceAiAttachmentLimits = {
    ...DEFAULT_WORKSPACE_AI_ATTACHMENT_LIMITS,
    ...options?.limits,
  };
  const maxTotalTextBytes = limits.maxTotalTextBytes ?? limits.maxTotalBytes;
  const binaryLimitLabel =
    limits.binaryLimitLabel ?? formatByteLimitLabel(limits.maxBinaryBytes);

  const payloads: WorkspaceAiAttachmentPayload[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;
  let pdfCount = 0;

  if (attachments.length > limits.maxAttachments) {
    warnings.push(
      `Only the first ${limits.maxAttachments} attachments are included on your plan.`
    );
  }

  for (const attachment of attachments.slice(0, limits.maxAttachments)) {
    const { file } = attachment;
    const mediaType = (file.type || attachment.type || '').toLowerCase().trim();
    const name = (attachment.name || file.name || 'attachment').slice(0, 200);

    if (isWorkspaceAiImageMediaType(mediaType)) {
      if (file.size > limits.maxBinaryBytes) {
        warnings.push(`${name} exceeds the ${binaryLimitLabel} image limit.`);
        continue;
      }
      if (totalBytes + file.size > limits.maxTotalBytes) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }

      const bytes = new Uint8Array(await file.arrayBuffer());

      if (bytes.byteLength > limits.maxBinaryBytes) {
        warnings.push(`${name} exceeds the ${binaryLimitLabel} image limit.`);
        continue;
      }
      if (totalBytes + bytes.byteLength > limits.maxTotalBytes) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }

      totalBytes += bytes.byteLength;
      payloads.push({
        data: encodeWorkspaceAiBytesToBase64(bytes),
        kind: 'image',
        mediaType,
        name,
        size: bytes.byteLength,
      });
      continue;
    }

    if (mediaType === 'application/pdf' || /\.pdf$/i.test(name)) {
      if (pdfCount >= limits.maxPdfs) {
        warnings.push(
          `${name} skipped: maximum ${limits.maxPdfs} PDF per message on your plan.`
        );
        continue;
      }
      if (file.size > limits.maxBinaryBytes) {
        warnings.push(`${name} exceeds the ${binaryLimitLabel} PDF limit.`);
        continue;
      }
      if (totalBytes + file.size > limits.maxTotalBytes) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }

      const bytes = new Uint8Array(await file.arrayBuffer());

      if (bytes.byteLength > limits.maxBinaryBytes) {
        warnings.push(`${name} exceeds the ${binaryLimitLabel} PDF limit.`);
        continue;
      }
      if (totalBytes + bytes.byteLength > limits.maxTotalBytes) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }

      pdfCount += 1;
      totalBytes += bytes.byteLength;
      payloads.push({
        data: encodeWorkspaceAiBytesToBase64(bytes),
        kind: 'file',
        mediaType: 'application/pdf',
        name,
        size: bytes.byteLength,
      });
      continue;
    }

    if (isWorkspaceAiTextAttachment(name, mediaType)) {
      const rawText = await file.text();
      const text = rawText.slice(0, limits.maxTextChars);
      const { byteLength } = new TextEncoder().encode(text);

      if (totalBytes + byteLength > maxTotalTextBytes) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }

      totalBytes += byteLength;
      payloads.push({
        kind: 'text',
        mediaType: mediaType || 'text/plain',
        name,
        size: byteLength,
        text,
      });
      continue;
    }

    warnings.push(`Unsupported attachment type for ${name}.`);
  }

  return { payloads, warnings };
};
