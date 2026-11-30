import type { DiagramRenderer } from '@/registry/components/editor/code-block-diagram';

let vizPromise: Promise<
  Awaited<ReturnType<(typeof import('@viz-js/viz'))['instance']>>
> | null = null;

const getViz = () => {
  vizPromise ??= import('@viz-js/viz')
    .then(({ instance }) => instance())
    .catch((error: unknown) => {
      vizPromise = null;

      throw error;
    });

  return vizPromise;
};

export const graphvizRenderer: DiagramRenderer = {
  label: 'Graphviz',
  languages: ['graphviz', 'dot'],
  render: async (source, { signal }) => {
    const viz = await getViz();

    signal.throwIfAborted();

    try {
      return viz.renderString(source, { engine: 'dot', format: 'svg' });
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) {
        vizPromise = null;
      }

      throw error;
    }
  },
};
