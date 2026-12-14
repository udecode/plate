'use client';

import * as React from 'react';

export type DownloadableAttachment = Readonly<{
  name: string;
  size: string;
  url?: string;
}>;

export function formatAttachmentSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Manages draft file attachments (picker, drag-and-drop, paste) and tracks
 * `URL.createObjectURL` handles so every created URL is revoked on unmount.
 */
export function useFileAttachments({
  initialFiles = [],
}: {
  initialFiles?: readonly File[];
} = {}) {
  const [files, setFiles] = React.useState<File[]>(() => [...initialFiles]);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const objectUrlsRef = React.useRef<Set<string> | null>(null);

  React.useEffect(
    () => () => {
      const objectUrls = objectUrlsRef.current;

      if (!objectUrls) return;
      if (typeof URL.revokeObjectURL === 'function') {
        for (const url of objectUrls) {
          URL.revokeObjectURL(url);
        }
      }
      objectUrls.clear();
    },
    []
  );

  const addFiles = React.useCallback(
    (added: Iterable<File> | FileList | null | undefined) => {
      if (!added) return;

      const list = Array.from(added);

      if (list.length === 0) return;
      setFiles((current) => [...current, ...list]);
    },
    []
  );

  const removeFile = React.useCallback((file: File) => {
    setFiles((current) => current.filter((candidate) => candidate !== file));
  }, []);

  const clearFiles = React.useCallback(() => {
    setFiles([]);
  }, []);

  const openFilePicker = React.useCallback(() => {
    inputRef.current?.click();
  }, []);

  const createObjectUrl = React.useCallback((source: Blob) => {
    if (typeof URL.createObjectURL !== 'function') return undefined;

    const url = URL.createObjectURL(source);
    let objectUrls = objectUrlsRef.current;

    if (!objectUrls) {
      objectUrls = new Set();
      objectUrlsRef.current = objectUrls;
    }
    objectUrls.add(url);

    return url;
  }, []);

  const revokeObjectUrl = React.useCallback((url: string) => {
    if (!objectUrlsRef.current?.delete(url)) return;
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  const toDownloadableAttachments = React.useCallback(
    (attachments: readonly File[]): DownloadableAttachment[] =>
      attachments.map((file) => ({
        name: file.name,
        size: formatAttachmentSize(file.size),
        url: createObjectUrl(file),
      })),
    [createObjectUrl]
  );

  const inputProps: React.ComponentProps<'input'> = {
    className: 'sr-only',
    multiple: true,
    ref: inputRef,
    tabIndex: -1,
    type: 'file',
    onChange: (event) => {
      addFiles(event.target.files);
      event.target.value = '';
    },
  };

  const dropProps = {
    onDragOver: (event: React.DragEvent) => {
      if (event.dataTransfer.types.includes('Files')) {
        event.preventDefault();
      }
    },
    onDrop: (event: React.DragEvent) => {
      const dropped = Array.from(event.dataTransfer.files);

      if (dropped.length === 0) return;
      event.preventDefault();
      addFiles(dropped);
    },
  };

  return {
    addFiles,
    clearFiles,
    createObjectUrl,
    dropProps,
    files,
    inputProps,
    inputRef,
    openFilePicker,
    removeFile,
    revokeObjectUrl,
    setFiles,
    toDownloadableAttachments,
  };
}
