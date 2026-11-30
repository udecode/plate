'use client';

import type { DocxComment } from 'platejs/docx/export';
import type { DocxSource } from 'platejs/docx/import';
import * as React from 'react';

type DocxSourceContextValue = Readonly<{
  importedComments: ReadonlyMap<string, DocxComment> | null;
  replaceSource: (
    source: DocxSource | null,
    importedComments?: ReadonlyMap<string, DocxComment> | null
  ) => void;
  source: DocxSource | null;
}>;

const DocxSourceContext = React.createContext<DocxSourceContextValue | null>(
  null
);

export function DocxSourceProvider({ children }: React.PropsWithChildren) {
  const [source, setSource] = React.useState<DocxSource | null>(null);
  const [importedComments, setImportedComments] = React.useState<ReadonlyMap<
    string,
    DocxComment
  > | null>(null);
  const sourceRef = React.useRef<DocxSource | null>(null);

  const replaceSource = React.useCallback(
    (
      next: DocxSource | null,
      nextComments: ReadonlyMap<string, DocxComment> | null = null
    ) => {
      if (sourceRef.current !== next) {
        sourceRef.current?.dispose();
        sourceRef.current = next;
        setSource(next);
      }
      setImportedComments(next ? nextComments : null);
    },
    []
  );

  React.useEffect(
    () => () => {
      sourceRef.current?.dispose();
      sourceRef.current = null;
    },
    []
  );
  const value = React.useMemo(
    () => ({ importedComments, replaceSource, source }),
    [importedComments, replaceSource, source]
  );

  return (
    <DocxSourceContext.Provider value={value}>
      {children}
    </DocxSourceContext.Provider>
  );
}

export const useDocxSource = () => React.useContext(DocxSourceContext);
