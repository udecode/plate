import * as React from 'react';

export type SourceFile = {
  content: string;
  highlightedContent: string;
  path: string;
  target?: string;
};

type SourceState =
  | { files: SourceFile[]; status: 'ready' }
  | { reason: 'empty' | 'network' | 'timeout' | number; status: 'error' }
  | { status: 'loading' };

const SOURCE_TIMEOUT_MS = 15_000;

/** Loads a block's files, then highlights only the file being read. */
export function useBlockSource(slug: string) {
  const [source, setSource] = React.useState<SourceState>({
    status: 'loading',
  });
  const [attempt, setAttempt] = React.useState(0);
  const [activePath, setActivePath] = React.useState<string | null>(null);
  const [failedHighlightPaths, setFailedHighlightPaths] = React.useState<
    ReadonlySet<string>
  >(() => new Set());

  React.useEffect(() => {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SOURCE_TIMEOUT_MS);

    const load = async () => {
      try {
        const response = await fetch(
          `/api/registry-source/${encodeURIComponent(slug)}?lazy=1`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          setSource({ reason: response.status, status: 'error' });

          return;
        }

        const data: { files?: SourceFile[] | null } = await response.json();

        setFailedHighlightPaths(new Set());
        setSource(
          data.files?.length
            ? { files: data.files, status: 'ready' }
            : { reason: 'empty', status: 'error' }
        );
      } catch {
        if (timedOut) setSource({ reason: 'timeout', status: 'error' });
        else if (!controller.signal.aborted) {
          setSource({ reason: 'network', status: 'error' });
        }
      } finally {
        window.clearTimeout(timeout);
      }
    };

    void load();

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt, slug]);

  const activeFile =
    source.status === 'ready'
      ? (source.files.find((item) => item.path === activePath) ??
        source.files[0])
      : null;
  const pendingHighlightPath =
    activeFile &&
    !activeFile.highlightedContent &&
    activeFile.content.length > 0 &&
    !failedHighlightPaths.has(activeFile.path)
      ? activeFile.path
      : null;

  React.useEffect(() => {
    if (!pendingHighlightPath) return undefined;

    const controller = new AbortController();
    const markFailed = () =>
      setFailedHighlightPaths((prev) =>
        new Set(prev).add(pendingHighlightPath)
      );

    const loadFileHighlight = async () => {
      try {
        const response = await fetch(
          `/api/registry-source/${encodeURIComponent(slug)}?file=${encodeURIComponent(pendingHighlightPath)}`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          markFailed();

          return;
        }

        const data: { file?: SourceFile | null } = await response.json();
        const highlightedContent = data.file?.highlightedContent;

        if (!highlightedContent) {
          markFailed();

          return;
        }

        setSource((prev) => {
          if (prev.status !== 'ready') return prev;

          return {
            files: prev.files.map((item) =>
              item.path === pendingHighlightPath
                ? { ...item, highlightedContent }
                : item
            ),
            status: 'ready',
          };
        });
      } catch {
        if (!controller.signal.aborted) markFailed();
      }
    };

    void loadFileHighlight();

    return () => controller.abort();
  }, [pendingHighlightPath, slug]);

  const retry = () => {
    setSource({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  return { activeFile, retry, selectFile: setActivePath, source };
}
