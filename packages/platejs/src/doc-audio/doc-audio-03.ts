import {
  type DocAudioMetaCloudSafeResult,
  isPlainRecord,
} from './doc-audio-01';

const isFalsyCloudSafeFlag = (value: unknown): boolean =>
  value === false ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'false');

const isTruthyPrivateFlag = (value: unknown): boolean =>
  value === true ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'true');

/**
 * Pure document/tab metadata CloudSafe inspector (intersected with the
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe` checks in Business).
 * Fails closed on malformed metadata, `private: true`, `cloudSafe: false`,
 * or any configured denied metadata key.
 */
export const inspectDocAudioMetaCloudSafe = (
  meta: unknown,
  deniedKeys?: readonly string[]
): DocAudioMetaCloudSafeResult => {
  if (meta === undefined || meta === null) {
    return { allowed: true, malformed: false };
  }
  if (!isPlainRecord(meta)) {
    return {
      allowed: false,
      malformed: true,
      reason: 'cloudsafe-malformed-meta',
    };
  }

  if (isTruthyPrivateFlag(meta.private)) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-private-true',
    };
  }
  if (
    isFalsyCloudSafeFlag(meta.cloudSafe) ||
    isFalsyCloudSafeFlag(meta.cloud_safe)
  ) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-flag-false',
    };
  }

  if (deniedKeys) {
    for (const key of deniedKeys) {
      if (
        Object.hasOwn(meta, key) &&
        meta[key] !== undefined &&
        meta[key] !== false &&
        meta[key] !== null
      ) {
        return {
          allowed: false,
          malformed: false,
          reason: `cloudsafe-denied-key:${key}`,
        };
      }
    }
  }

  const mdFrontmatter = meta['markdown.frontmatter'];
  if (mdFrontmatter !== undefined && mdFrontmatter !== null) {
    if (
      !isPlainRecord(mdFrontmatter) ||
      typeof mdFrontmatter.value !== 'string'
    ) {
      return {
        allowed: false,
        malformed: true,
        reason: 'cloudsafe-malformed-frontmatter',
      };
    }
    const rawFm = mdFrontmatter.value;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
    if (deniedKeys) {
      for (const key of deniedKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`^\\s*${escaped}\\s*[:=]`, 'im').test(rawFm)) {
          return {
            allowed: false,
            malformed: false,
            reason: `cloudsafe-denied-key:${key}`,
          };
        }
      }
    }
  }

  if (typeof meta.frontmatter === 'string') {
    const rawFm = meta.frontmatter;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
  }

  return { allowed: true, malformed: false };
};
