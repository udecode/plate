'use client';

import * as React from 'react';

import {
  createEmoteParticles,
  type CursorChatPresence,
  type EmoteParticle,
  stepEmoteParticles,
} from './cursor-chat-engine';

/** Optional outgoing presence echoed onto the sending peer's own pane in multi-pane demos. */
export const CursorChatDemoOutboxContext =
  React.createContext<CursorChatPresence | null>(null);

export type BurstRequest = Readonly<{
  emoji: string;
  originX: number;
  originY: number;
  particles?: readonly string[];
  seed: number;
}>;

const BUBBLE_MAX_WIDTH = 248;
/** Gap kept between a bubble and its pane edge, matching the remote cursor label inset. */
export const BUBBLE_EDGE_PAD = 4;

/** Burst origin just past a bubble's trailing edge so particles fan into open canvas. */
export const trailingEdgeOrigin = (
  rect: Readonly<{ right: number; top: number }>
): Readonly<{ originX: number; originY: number }> => ({
  originX: rect.right + 4,
  originY: rect.top + 4,
});

export const clampBubbleLeft = (
  x: number,
  clipLeft: number,
  clipRight: number,
  estimatedWidth = BUBBLE_MAX_WIDTH
): number => {
  const minLeft = clipLeft + BUBBLE_EDGE_PAD;
  const maxLeft = Math.max(
    minLeft,
    clipRight -
      Math.min(estimatedWidth, clipRight - clipLeft - 16) -
      BUBBLE_EDGE_PAD
  );

  return Math.min(Math.max(x, minLeft), maxLeft);
};

const isReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useEmoteBurstEngine() {
  const [particles, setParticles] = React.useState<readonly EmoteParticle[]>(
    []
  );
  const particlesRef = React.useRef<readonly EmoteParticle[]>([]);
  const rafRef = React.useRef<number | null>(null);
  const lastFrameRef = React.useRef<number | null>(null);

  const stopLoop = React.useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
  }, []);

  const spawnBurst = React.useCallback((request: BurstRequest) => {
    const reduced = isReducedMotion();
    const spawned = createEmoteParticles({
      count: reduced ? 3 : 6,
      emoji: request.emoji,
      originX: request.originX,
      originY: request.originY,
      particles: request.particles,
      seed: request.seed,
    });
    const combined = [...particlesRef.current.slice(-48), ...spawned];

    particlesRef.current = combined;
    setParticles(combined);

    if (rafRef.current === null) {
      lastFrameRef.current = null;
      const step = (now: number) => {
        const prev = lastFrameRef.current ?? now;

        lastFrameRef.current = now;
        const dt = Math.max(1, now - prev);
        const next = stepEmoteParticles(particlesRef.current, dt);

        particlesRef.current = next;
        setParticles(next);

        if (next.length > 0) {
          rafRef.current = requestAnimationFrame(step);
        } else {
          rafRef.current = null;
          lastFrameRef.current = null;
        }
      };

      rafRef.current = requestAnimationFrame(step);
    }
  }, []);

  React.useEffect(() => stopLoop, [stopLoop]);

  return { particles, spawnBurst };
}

export function EmoteParticleLayer({
  particles,
}: {
  readonly particles: readonly EmoteParticle[];
}) {
  if (particles.length === 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-30 overflow-hidden print:hidden"
      data-slot="cursor-chat-particles"
    >
      {particles.map((particle) => (
        <span
          className="fixed top-0 left-0 text-base leading-none select-none"
          data-slot="cursor-chat-particle"
          key={particle.id}
          style={{
            opacity: particle.opacity,
            transform: `translate3d(${particle.x}px, ${particle.y}px, 0) translate(-50%, -50%) rotate(${particle.rotation}deg) scale(${particle.scale})`,
          }}
        >
          {particle.emoji}
        </span>
      ))}
    </div>
  );
}

export function TypingDots({ color }: { readonly color: string }) {
  return (
    <span
      aria-label="Typing"
      className="inline-flex items-center gap-0.5 py-0.5"
      data-slot="cursor-chat-typing-dots"
    >
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:0ms]"
        style={{ backgroundColor: color }}
      />
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:120ms]"
        style={{ backgroundColor: color }}
      />
      <span
        className="size-1 animate-bounce rounded-full opacity-80 [animation-delay:240ms]"
        style={{ backgroundColor: color }}
      />
    </span>
  );
}
