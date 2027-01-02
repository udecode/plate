import { blockOf, type Editor, type NodeKey } from '../../core';
import type { MountedHost as Mounted } from '../../core/mounted';

export type FileDropSubmit = (
  files: FileList | readonly File[],
  options?: Readonly<{
    after?: NodeKey;
    before?: NodeKey;
    replaceEmpty?: boolean;
  }>
) => boolean | undefined;

const carriesFiles = (dataTransfer: DataTransfer | null | undefined): boolean =>
  Boolean(dataTransfer && Array.from(dataTransfer.types).includes('Files'));

/** Handles a native HTML5 file drop onto a mounted editor view. */
export function handleDroppedFilesUpload(
  editor: Editor,
  mounted: Mounted,
  event: DragEvent,
  submit: FileDropSubmit
): boolean {
  if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
    return false;
  }
  const files = event.dataTransfer?.files;
  if (!files || files.length === 0) return false;
  // native-override: consume dropped files instead of navigating the tab.
  event.preventDefault();
  event.stopPropagation();

  const hit = mounted.view.hit(event.clientX, event.clientY);
  const block = hit ? blockOf(editor, hit) : null;
  if (block) {
    const isAfter = hit ? hit.pos >= (block.start + block.end) / 2 : true;
    submit(
      files,
      isAfter ? { after: block.key, replaceEmpty: true } : { before: block.key }
    );
  } else {
    submit(files, {});
  }
  return true;
}

/** Handles dragover for external files over a mounted editor view. */
export function handleFileDragOver(event: DragEvent): boolean {
  if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
    return false;
  }
  // native-override: allow drop and set copy cursor for files.
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy';
  }
  return true;
}
