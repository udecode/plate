import type { DiagramRenderer } from '@/registry/components/editor/code-block-diagram';

/**
 * Draws PlantUML through the server your app runs. The source text goes to
 * that server and nowhere else. A render that takes longer than `timeout`
 * milliseconds (default 10 seconds) fails with a timeout error.
 */
export const createPlantUmlRenderer = ({
  server,
  timeout = 10_000,
}: {
  server: string;
  timeout?: number;
}): DiagramRenderer => {
  const base = new URL(server).href.replace(/\/$/, '');

  if (!(timeout > 0)) {
    throw new RangeError('PlantUML timeout must be a positive number.');
  }

  return {
    label: 'PlantUML',
    languages: ['plantuml', 'puml'],
    render: async (source, { signal }) => {
      const { default: plantumlEncoder } = await import('plantuml-encoder');
      const controller = new AbortController();
      const cancel = () => controller.abort(signal.reason);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeout);

      if (signal.aborted) cancel();
      signal.addEventListener('abort', cancel, { once: true });

      try {
        const response = await fetch(
          `${base}/svg/${plantumlEncoder.encode(source)}`,
          { redirect: 'error', signal: controller.signal }
        );

        if (!response.ok) {
          throw new Error(`PlantUML server answered ${response.status}.`);
        }

        return await response.text();
      } catch (error) {
        if (timedOut) {
          throw new Error('PlantUML render timed out.', { cause: error });
        }

        throw error;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    },
  };
};
