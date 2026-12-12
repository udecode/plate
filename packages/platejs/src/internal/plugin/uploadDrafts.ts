import { definePluginPoint, type Element, type NodeKey } from '../../facade';
import type { PluginTransaction } from '../../lib/editor/pluginRuntimeTypes';
import { PLUGINS } from '../../utils/plate-keys';

export const localImageUploadAvailablePoint = definePluginPoint<() => boolean>(
  'upload.localImageAvailable'
);

export type UploadDrafts = Readonly<{
  admit: (
    files: readonly File[],
    options?: Readonly<{ kind?: 'audio' | 'file' | 'image' | 'video' }>
  ) =>
    | Readonly<{
        drafts: readonly Element[];
        fill: (keys: readonly NodeKey[]) => void;
      }>
    | Readonly<{
        failure: Readonly<{ code: string; files: readonly File[] }>;
      }>
    | undefined;
}>;

export const UPLOAD_COMMIT_TAG = 'upload';

const isUploadDrafts = (value: unknown): value is UploadDrafts =>
  typeof value === 'object' &&
  value !== null &&
  'admit' in value &&
  typeof value.admit === 'function';

export const uploadDraftsOf = (
  tx: PluginTransaction
): UploadDrafts | undefined => {
  if (!tx.plugins.has(PLUGINS.upload)) return undefined;

  const group = tx.plugin(PLUGINS.upload);

  return isUploadDrafts(group) ? { admit: group.admit } : undefined;
};
