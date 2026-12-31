const IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
const TEXT_NAME_RE =
  /\.(?:csv|css|html?|jsx?|json|log|markdown|md|py|sql|tsv|tsx?|txt|xml|ya?ml)$/i;
const TEXT_TYPE_RE =
  /^(?:text\/|application\/(?:json|xml|javascript|typescript|x-yaml|yaml))/i;
const KB = 1024;
const MB = 1024 * KB;

/** A file that a person added to a message. */
export type WorkspaceAiAttachmentFile = Readonly<{
  file: Pick<File, 'arrayBuffer' | 'name' | 'size' | 'text' | 'type'>;
  name?: string;
  type?: string;
}>;

type NamedPayload<T> = Readonly<T & { name: string; size: number }>;

/** A file as one request carries it. */
export type WorkspaceAiAttachmentPayload =
  | NamedPayload<{
      data: string;
      kind: 'file';
      mediaType: 'application/pdf';
    }>
  | NamedPayload<{
      data: string;
      kind: 'image';
      mediaType: (typeof IMAGE_TYPES)[number];
    }>
  | NamedPayload<{ kind: 'text'; mediaType: string; text: string }>;

type AttachmentLimits = Readonly<{
  maxAttachments: number;
  maxBinaryBytes: number;
  maxPdfs: number;
  maxTextChars: number;
  maxTotalBytes: number;
  maxTotalTextBytes?: number;
}>;

const DEFAULT_LIMITS: AttachmentLimits = {
  maxAttachments: 5,
  maxBinaryBytes: 4 * MB,
  maxPdfs: 5,
  maxTextChars: 64_000,
  maxTotalBytes: 8 * MB,
};

/** Smaller limits, for people who do not pay. */
export const FREE_WORKSPACE_AI_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxAttachments: 2,
  maxBinaryBytes: 512 * KB,
  maxPdfs: 1,
  maxTextChars: 64_000,
  maxTotalBytes: MB,
  maxTotalTextBytes: 8 * MB,
};

const toBase64 = (bytes: Uint8Array): string => {
  // One call with every byte would pass the argument limit of the engine.
  const step = 0x80_00;
  let binary = '';
  for (let at = 0; at < bytes.length; at += step) {
    binary += String.fromCharCode(...bytes.subarray(at, at + step));
  }

  return btoa(binary);
};

const formatBytes = (bytes: number): string => {
  if (bytes >= MB && bytes % MB === 0) return `${bytes / MB} MB`;
  if (bytes >= KB && bytes % KB === 0) return `${bytes / KB} KB`;

  return `${bytes} bytes`;
};

/** Turns files into the parts of a request. A file over a limit is left out, with a warning for the person. */
export async function serializeWorkspaceAiAttachments(
  attachments: readonly WorkspaceAiAttachmentFile[] = [],
  options: Readonly<{ limits?: Partial<AttachmentLimits> }> = {}
): Promise<
  Readonly<{
    payloads: WorkspaceAiAttachmentPayload[];
    warnings: string[];
  }>
> {
  const limits: AttachmentLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const payloads: WorkspaceAiAttachmentPayload[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;
  let pdfCount = 0;

  if (attachments.length > limits.maxAttachments) {
    warnings.push(
      `Only the first ${limits.maxAttachments} attachments are included on your plan.`
    );
  }

  const readBinary = async (
    file: WorkspaceAiAttachmentFile['file'],
    kind: string
  ): Promise<Uint8Array | string> => {
    const faultOf = (size: number) => {
      if (size > limits.maxBinaryBytes) {
        return `exceeds the ${formatBytes(limits.maxBinaryBytes)} ${kind} limit.`;
      }

      return totalBytes + size > limits.maxTotalBytes
        ? 'exceeds the total attachment size limit.'
        : null;
    };
    const fault = faultOf(file.size);
    if (fault) return fault;
    const bytes = new Uint8Array(await file.arrayBuffer());

    return faultOf(bytes.byteLength) ?? bytes;
  };

  for (const attachment of attachments.slice(0, limits.maxAttachments)) {
    const { file } = attachment;
    const type = (file.type || attachment.type || '').toLowerCase().trim();
    const name = (attachment.name || file.name || 'attachment').slice(0, 200);
    const imageType = IMAGE_TYPES.find((each) => each === type);

    if (imageType || type === 'application/pdf' || /\.pdf$/i.test(name)) {
      if (!imageType && pdfCount >= limits.maxPdfs) {
        warnings.push(
          `${name} skipped: maximum ${limits.maxPdfs} PDF per message on your plan.`
        );
        continue;
      }
      const bytes = await readBinary(file, imageType ? 'image' : 'PDF');
      if (typeof bytes === 'string') {
        warnings.push(`${name} ${bytes}`);
        continue;
      }
      const size = bytes.byteLength;
      const data = toBase64(bytes);
      totalBytes += size;
      if (imageType) {
        payloads.push({
          data,
          kind: 'image',
          mediaType: imageType,
          name,
          size,
        });
      } else {
        pdfCount += 1;
        payloads.push({
          data,
          kind: 'file',
          mediaType: 'application/pdf',
          name,
          size,
        });
      }
    } else if (TEXT_TYPE_RE.test(type) || TEXT_NAME_RE.test(name)) {
      const content = await file.text();
      const text = content.slice(0, limits.maxTextChars);
      const size = new TextEncoder().encode(text).byteLength;
      if (
        totalBytes + size >
        (limits.maxTotalTextBytes ?? limits.maxTotalBytes)
      ) {
        warnings.push(`${name} exceeds the total attachment size limit.`);
        continue;
      }
      totalBytes += size;
      payloads.push({
        kind: 'text',
        mediaType: type || 'text/plain',
        name,
        size,
        text,
      });
    } else {
      warnings.push(`Unsupported attachment type for ${name}.`);
    }
  }

  return { payloads, warnings };
}
