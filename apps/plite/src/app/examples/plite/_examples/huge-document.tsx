'use client';

import { useQueryStates } from 'nuqs';
import type { Value } from 'platejs';
import { history } from 'platejs/history';
import {
  createEditor as createReactEditor,
  PlateView,
  EditorRoot,
  nodeViews,
  type EditorElementProps,
  type ViewFeature,
  useElementSelected,
} from 'platejs/react';
import { virtualized } from 'platejs/virtualized';
import {
  type CSSProperties,
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type Config,
  fallbackInitialValue,
  getInitialValue,
  hugeDocumentQueryParsers,
  hugeDocumentUrlKeys,
} from './huge-document/document-config';
import { PerformanceControls } from './huge-document/performance-controls';
import { replaceQueryOptions } from './query-controls';

const createEditor = (_config: Config, initialValue: Value) =>
  createReactEditor({ plugins: [history()], initialValue });

const SelectedHeading = ({ attributes, children }: EditorElementProps) => {
  const selected = useElementSelected();
  return (
    <h1 {...attributes} style={{ color: selected ? 'green' : undefined }}>
      {children}
    </h1>
  );
};

const HugeDocumentExample = () => {
  const [queryConfig, setQueryConfig] = useQueryStates(
    hugeDocumentQueryParsers,
    {
      ...replaceQueryOptions,
      urlKeys: hugeDocumentUrlKeys,
    }
  );
  const [config, setLocalConfig] = useState(queryConfig);
  const configRef = useRef(config);
  const [isRendering, setIsRendering] = useState(false);
  const [editor, setEditor] = useState(() =>
    createEditor(
      config,
      typeof window === 'undefined'
        ? fallbackInitialValue
        : getInitialValue(config.blocks, config.documentSeed)
    )
  );
  const editorInitialValueKeyRef = useRef(
    `${config.documentSeed}:${config.blocks}`
  );
  const [editorVersion, setEditorVersion] = useState(0);
  const editableRef = useRef<HTMLDivElement>(null);

  const setConfig = useCallback(
    (partialConfig: Partial<Config>) => {
      const newConfig = { ...configRef.current, ...partialConfig };

      configRef.current = newConfig;
      setLocalConfig(newConfig);
      setIsRendering(true);
      editorInitialValueKeyRef.current = `${newConfig.documentSeed}:${newConfig.blocks}`;
      void setQueryConfig(newConfig);

      setTimeout(() => {
        const nextInitialValue = getInitialValue(
          newConfig.blocks,
          newConfig.documentSeed
        );

        setIsRendering(false);
        setEditor(createEditor(newConfig, nextInitialValue));
        setEditorVersion((n) => n + 1);
      }, 0);
    },
    [setQueryConfig]
  );

  useEffect(() => {
    const initialValueKey = `${config.documentSeed}:${config.blocks}`;

    if (editorInitialValueKeyRef.current === initialValueKey) {
      return undefined;
    }

    let replaceTimeout: ReturnType<typeof setTimeout> | undefined;

    const renderTimeout = setTimeout(() => {
      setIsRendering(true);

      replaceTimeout = setTimeout(() => {
        const nextInitialValue = getInitialValue(
          config.blocks,
          config.documentSeed
        );

        editorInitialValueKeyRef.current = initialValueKey;
        setIsRendering(false);
        setEditor(createEditor(config, nextInitialValue));
        setEditorVersion((n) => n + 1);
      }, 0);
    }, 0);

    return () => {
      clearTimeout(renderTimeout);

      if (replaceTimeout) {
        clearTimeout(replaceTimeout);
      }
    };
  }, [config]);

  const editableStyle = useMemo<CSSProperties>(
    () => ({
      height: config.editorHeight,
      outline: '1px solid #ddd',
      overflowY: 'auto',
      scrollbarGutter: 'stable',
    }),
    [config.editorHeight]
  );

  const domSpec = useMemo(
    () => ({
      element: ({ type }: { type: string }) =>
        type === 'heading-one'
          ? config.showSelectedHeadings
            ? null
            : { tag: 'h1' }
          : { tag: 'p' },
    }),
    [config.showSelectedHeadings]
  );

  const stages = useMemo(() => {
    const list: ViewFeature[] = [];
    if (config.showSelectedHeadings) {
      list.push(
        nodeViews({
          components: { 'heading-one': SelectedHeading },
        })
      );
    }
    if (config.renderingMode === 'virtualized') {
      list.push(
        virtualized({
          estimatedBlockSize: config.virtualizedEstimatedBlockSize,
          overscan: config.virtualizedOverscan,
        })
      );
    }
    return list.length ? list : undefined;
  }, [
    config.renderingMode,
    config.showSelectedHeadings,
    config.virtualizedEstimatedBlockSize,
    config.virtualizedOverscan,
  ]);

  const editable = isRendering ? (
    <div>Rendering&hellip;</div>
  ) : (
    <EditorRoot editor={editor} key={editorVersion}>
      <PlateView
        autoFocus
        className={
          config.contentVisibilityMode === 'element'
            ? 'editor-huge-document-visibility'
            : undefined
        }
        domSpec={domSpec}
        id="huge-document-editor"
        placeholder="Enter some text…"
        ref={editableRef}
        spellCheck
        features={stages}
        style={editableStyle}
      />
    </EditorRoot>
  );

  const editableWithStrictMode = config.strictMode ? (
    <StrictMode>{editable}</StrictMode>
  ) : (
    editable
  );

  return (
    <>
      <PerformanceControls
        config={config}
        editableRef={editableRef}
        editor={editor}
        editorVersion={editorVersion}
        isRendering={isRendering}
        setConfig={setConfig}
      />

      {editableWithStrictMode}
    </>
  );
};

export default HugeDocumentExample;
