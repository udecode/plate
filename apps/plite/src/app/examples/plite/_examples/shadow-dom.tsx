import { history } from 'platejs/history';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';
import { browserHandle } from 'platejs/testing';
import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';

import { failInvariant } from '@/lib/failInvariant';

const ShadowDOM = () => {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (
      (container.current ?? failInvariant('Expected value to be defined'))
        .shadowRoot
    ) {
      return undefined;
    }

    // Create a shadow DOM
    const outerShadowRoot = (
      container.current ?? failInvariant('Expected value to be defined')
    ).attachShadow({
      mode: 'open',
    });
    const host = document.createElement('div');
    outerShadowRoot.appendChild(host);

    // Create a nested shadow DOM
    const innerShadowRoot = host.attachShadow({ mode: 'open' });
    const reactRoot = document.createElement('div');
    innerShadowRoot.appendChild(reactRoot);

    // Render the editor within the nested shadow DOM
    const root = createRoot(reactRoot);
    root.render(<ShadowEditor />);

    return () => {
      queueMicrotask(() => root.unmount());
    };
  }, []);

  return <div data-cy="outer-shadow-root" ref={container} />;
};

const ShadowEditor = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          { text: 'This Editor is rendered within a nested Shadow DOM.' },
        ],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorContent
        inspect={browserHandle}
        placeholder="Enter some plain text..."
      />
    </EditorRoot>
  );
};

export default ShadowDOM;
