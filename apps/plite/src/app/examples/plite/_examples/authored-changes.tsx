'use client';

import { HtmlPlugin } from 'platejs';
import { authored } from 'platejs/authored';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';
import { useState } from 'react';

import { ReviewCards, ReviewSurface } from './authored-changes/review-controls';
import { ReviewEditable } from './authored-changes/review-editable';
import {
  type SampleKey,
  acceptedPreview,
  codeLines,
  historyPlugin,
  inlineSchema,
  isSampleKey,
  paragraph,
  proposal,
  readInitialSample,
  samples,
} from './authored-changes/samples';

const IndependentDocument = ({
  authoring,
}: {
  authoring: ReturnType<typeof authored>;
}) => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, historyPlugin, authoring],
    initialValue: [paragraph('A separate document.')],
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent
        aria-label="Independent document"
        className="min-h-20 rounded-lg border p-4"
      />
    </EditorRoot>
  );
};

const AuthoredChangesDocument = ({ sample }: { sample: SampleKey }) => {
  const [readOnly, setReadOnly] = useState(false);
  const [sharedViewCount, setSharedViewCount] = useState<1 | 2 | 8>(2);
  const [{ authoring, setAuthorId }] = useState(() => {
    let authorId = 'alice';
    return {
      authoring: authored({ authorId: () => authorId }),
      setAuthorId: (value: string) => {
        authorId = value;
      },
    };
  });
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, inlineSchema, codeLines, historyPlugin, authoring],
    initialValue: samples[sample].value,
  });

  return (
    <div className="grid gap-6">
      <p>
        Every mounted view shares one document while keeping its own view:
        editing, suggesting or a preview of the accepted or proposed document.
        Suggested edits remain pending until reviewed.
      </p>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-3">
          Editing as
          <select
            aria-label="Author"
            className="rounded border p-2"
            defaultValue="alice"
            onChange={(event) => setAuthorId(event.target.value)}
          >
            <option value="alice">Alice</option>
            <option value="bob">Bob</option>
          </select>
        </label>
        <label className="flex items-center gap-3">
          Shared document views
          <select
            aria-label="Shared document views"
            className="rounded border p-2"
            onChange={(event) => {
              const value = Number(event.target.value);
              if (value === 1 || value === 2 || value === 8) {
                setSharedViewCount(value);
              }
            }}
            value={sharedViewCount}
          >
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="8">8</option>
          </select>
        </label>
      </div>
      <EditorRoot
        authored={proposal}
        editor={editor}
        readOnly={readOnly}
        root={sample === 'named-root' ? 'notes' : undefined}
      >
        <div className="grid gap-6 lg:grid-cols-2">
          {sharedViewCount >= 2 ? (
            <section
              className="grid content-start gap-3"
              data-authored-projection="accepted"
              data-authored-shared-view=""
              id="authored-accepted-surface"
            >
              <h2 className="font-semibold">Accepted content</h2>
              <EditorRoot
                authored={acceptedPreview}
                editor={editor}
                root={sample === 'named-root' ? 'notes' : undefined}
              >
                <ReviewSurface label="Accepted document" />
              </EditorRoot>
            </section>
          ) : null}
          <section
            className="grid content-start gap-3"
            data-authored-projection="proposed"
            data-authored-shared-view=""
            id="authored-proposed-surface"
          >
            <h2 className="font-semibold">Proposed content</h2>
            <label className="flex items-center gap-2">
              <input
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
                type="checkbox"
              />
              Read-only proposed view
            </label>
            <ReviewSurface
              external={
                sample === 'external-text'
                  ? 'textarea'
                  : sample === 'codemirror' ||
                      sample === 'codemirror-boundaries'
                    ? 'codemirror'
                    : undefined
              }
              label="Proposed document"
            />
            <ReviewCards authoring={authoring} />
          </section>
          {sharedViewCount === 8
            ? Array.from({ length: 6 }, (_, index) => {
                const label = `Markup observer ${index + 1}`;

                return (
                  <section
                    className="grid content-start gap-3"
                    data-authored-projection="markup"
                    data-authored-shared-view=""
                    key={label}
                  >
                    <h2 className="font-semibold">{label}</h2>
                    <EditorRoot
                      authored={{ intent: 'propose' }}
                      editor={editor}
                      readOnly
                      root={sample === 'named-root' ? 'notes' : undefined}
                    >
                      <ReviewEditable label={label} />
                    </EditorRoot>
                  </section>
                );
              })
            : null}
        </div>
      </EditorRoot>
      <section className="grid gap-3">
        <h2 className="font-semibold">Independent document</h2>
        <IndependentDocument authoring={authoring} />
      </section>
    </div>
  );
};

const AuthoredChangesExample = () => {
  const [sample, setSample] = useState<SampleKey>(readInitialSample);
  return (
    <div className="grid gap-6">
      <label className="flex flex-wrap items-center gap-3">
        Sample document
        <select
          aria-label="Sample document"
          className="rounded border p-2"
          onChange={(event) => {
            const selected = event.target.value;
            if (isSampleKey(selected)) {
              setSample(selected);
            }
          }}
          value={sample}
        >
          {Object.entries(samples).map(([value, document]) => (
            <option key={value} value={value}>
              {document.label}
            </option>
          ))}
        </select>
      </label>
      <AuthoredChangesDocument key={sample} sample={sample} />
    </div>
  );
};

export default AuthoredChangesExample;
