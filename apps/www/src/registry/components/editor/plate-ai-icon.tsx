'use no memo';

import * as React from 'react';

import { cn } from '@/lib/utils';

export type PlateAiIconState =
  | 'blocked'
  | 'confirm'
  | 'done'
  | 'idle'
  | 'listening'
  | 'serious'
  | 'thinking'
  | 'writing';

export interface PlateAiIconProps extends React.SVGProps<SVGSVGElement> {
  /** Blink while `idle` or `listening`, and ping the raised eye in `confirm`. */
  blink?: boolean;
  state?: PlateAiIconState;
  /** Hold the pose without the `thinking` or `writing` loop, for menu rows. */
  still?: boolean;
}

/*
 * Each eye is an 8x8 rect clipped to a 44-point polygon, and the mouth is a
 * rect clipped to an 18-point capsule. Every polygon of a part lists its points
 * in the same order, so `clip-path` morphs between poses instead of swapping.
 *
 * The loops rotate, offset, then counter-rotate, which moves the eyes by the
 * offset along the rotating angle. Leaving a loop pauses the angle and eases
 * the offset back to 0, so the eyes glide home from any phase.
 *
 * The shake and the hop are transitions to a near-zero offset. Their `linear()`
 * curves stay positive, so an interrupted gesture retargets from where it is.
 */
const PLATE_AI_ICON_CSS = `
[data-slot="ai-icon"] {
  --pai-ease: cubic-bezier(0.23, 1, 0.32, 1);
  --pai-back: cubic-bezier(0.34, 1.56, 0.64, 1);
  --pai-d: 260ms;
  --pai-d-back: 300ms;
  --pai-dot: polygon(50% 73.13%,44.01% 72.34%,38.44% 70.03%,33.65% 66.35%,29.97% 61.56%,27.66% 55.99%,26.88% 50%,27.66% 44.01%,29.97% 38.44%,33.65% 33.65%,38.44% 29.97%,44.01% 27.66%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,50% 26.88%,55.99% 27.66%,61.56% 29.97%,66.35% 33.65%,70.03% 38.44%,72.34% 44.01%,73.13% 50%,72.34% 55.99%,70.03% 61.56%,66.35% 66.35%,61.56% 70.03%,55.99% 72.34%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%,50% 73.13%);
  --pai-dash: polygon(26.25% 63.44%,22.77% 62.98%,19.53% 61.64%,16.75% 59.5%,14.61% 56.72%,13.27% 53.48%,12.81% 50%,13.27% 46.52%,14.61% 43.28%,16.75% 40.5%,19.53% 38.36%,22.77% 37.02%,26.25% 36.56%,31% 36.56%,35.75% 36.56%,40.5% 36.56%,45.25% 36.56%,50% 36.56%,54.75% 36.56%,59.5% 36.56%,64.25% 36.56%,69% 36.56%,73.75% 36.56%,77.23% 37.02%,80.47% 38.36%,83.25% 40.5%,85.39% 43.28%,86.73% 46.52%,87.19% 50%,86.73% 53.48%,85.39% 56.72%,83.25% 59.5%,80.47% 61.64%,77.23% 62.98%,73.75% 63.44%,69% 63.44%,64.25% 63.44%,59.5% 63.44%,54.75% 63.44%,50% 63.44%,45.25% 63.44%,40.5% 63.44%,35.75% 63.44%,31% 63.44%);
  --pai-arc: polygon(39.46% 62.9%,37.66% 65.81%,35.16% 68.16%,32.14% 69.78%,28.81% 70.56%,25.38% 70.45%,22.1% 69.46%,19.19% 67.66%,16.84% 65.16%,15.22% 62.14%,14.44% 58.81%,14.55% 55.38%,15.54% 52.1%,19.98% 44.67%,25.99% 38.45%,33.26% 33.75%,41.4% 30.83%,50% 29.84%,58.6% 30.83%,66.74% 33.75%,74.01% 38.45%,80.02% 44.67%,84.46% 52.1%,85.45% 55.38%,85.56% 58.81%,84.78% 62.14%,83.16% 65.16%,80.81% 67.66%,77.9% 69.46%,74.62% 70.45%,71.19% 70.56%,67.86% 69.78%,64.84% 68.16%,62.34% 65.81%,60.54% 62.9%,59.18% 60.63%,57.34% 58.72%,55.12% 57.29%,52.63% 56.4%,50% 56.09%,47.37% 56.4%,44.88% 57.29%,42.66% 58.72%,40.82% 60.63%);
  --pai-bar: polygon(6.34% 100%,3.91% 96.19%,1.86% 85.36%,0.48% 69.13%,0% 50%,0.48% 30.87%,1.86% 14.64%,3.91% 3.81%,6.34% 0%,93.66% 0%,96.09% 3.81%,98.14% 14.64%,99.52% 30.87%,100% 50%,99.52% 69.13%,98.14% 85.36%,96.09% 96.19%,93.66% 100%);
  --pai-bar-15: polygon(7.75% 100%,5.32% 96.19%,3.27% 85.36%,1.89% 69.13%,1.41% 50%,1.89% 30.87%,3.27% 14.64%,5.32% 3.81%,7.75% 0%,92.25% 0%,94.68% 3.81%,96.73% 14.64%,98.11% 30.87%,98.59% 50%,98.11% 69.13%,96.73% 85.36%,94.68% 96.19%,92.25% 100%);
  --pai-bar-14: polygon(10.56% 100%,8.13% 96.19%,6.08% 85.36%,4.7% 69.13%,4.23% 50%,4.7% 30.87%,6.08% 14.64%,8.13% 3.81%,10.56% 0%,89.44% 0%,91.87% 3.81%,93.92% 14.64%,95.3% 30.87%,95.77% 50%,95.3% 69.13%,93.92% 85.36%,91.87% 96.19%,89.44% 100%);
  --pai-bar-13: polygon(11.97% 100%,9.54% 96.19%,7.49% 85.36%,6.11% 69.13%,5.63% 50%,6.11% 30.87%,7.49% 14.64%,9.54% 3.81%,11.97% 0%,88.03% 0%,90.46% 3.81%,92.51% 14.64%,93.89% 30.87%,94.37% 50%,93.89% 69.13%,92.51% 85.36%,90.46% 96.19%,88.03% 100%);
  --pai-ink-0: polygon(6.34% 100%,3.91% 96.19%,1.86% 85.36%,0.48% 69.13%,0% 50%,0.48% 30.87%,1.86% 14.64%,3.91% 3.81%,6.34% 0%,6.34% 0%,8.77% 3.81%,10.82% 14.64%,12.2% 30.87%,12.68% 50%,12.2% 69.13%,10.82% 85.36%,8.77% 96.19%,6.34% 100%);
}

.pai-eye { transition: transform var(--pai-d) var(--pai-ease); }
.pai-eye-l { transform: translate(8.2px, 9.3px); }
.pai-eye-r { transform: translate(15.8px, 9.3px); }
.pai-ball {
  clip-path: var(--pai-dot);
  transform: scale(1);
  transition: transform var(--pai-d) var(--pai-ease), clip-path var(--pai-d) var(--pai-ease);
}
.pai-mouth { transform: translateY(16.25px); transition: transform var(--pai-d) var(--pai-ease); }
.pai-bar {
  clip-path: var(--pai-bar);
  transition: clip-path var(--pai-d) var(--pai-ease), opacity 200ms linear;
}
.pai-brow { opacity: 0; transition: transform var(--pai-d) var(--pai-ease), opacity 160ms linear; }
.pai-brow-l { transform: translate(8.1px, 6.5px) rotate(0deg); }
.pai-brow-r { transform: translate(15.9px, 6.5px) rotate(0deg); }
.pai-ink { opacity: 0; transition: opacity 180ms var(--pai-ease); }
.pai-ink-line { clip-path: var(--pai-ink-0); opacity: 0; }

[data-slot="ai-icon"]:is([data-state="listening"], [data-state="confirm"], [data-state="done"]) :is(.pai-eye, .pai-ball) {
  transition-duration: var(--pai-d-back);
  transition-timing-function: var(--pai-back);
}

[data-slot="ai-icon"][data-state="listening"] .pai-eye-l { transform: translate(8.2px, 8.05px); }
[data-slot="ai-icon"][data-state="listening"] .pai-eye-r { transform: translate(15.8px, 8.05px); }
[data-slot="ai-icon"][data-state="listening"] .pai-ball { transform: scale(1.1); }
[data-slot="ai-icon"][data-state="listening"] .pai-mouth { transform: translateY(16.5px); }

[data-slot="ai-icon"][data-state="thinking"] .pai-eye-l { transform: translate(9.4px, 9.1px); }
[data-slot="ai-icon"][data-state="thinking"] .pai-eye-r { transform: translate(17px, 9.1px); }
[data-slot="ai-icon"][data-state="thinking"] .pai-ball { transform: scale(0.973); }
[data-slot="ai-icon"][data-state="thinking"] .pai-bar { clip-path: var(--pai-bar-13); }

[data-slot="ai-icon"][data-state="writing"] .pai-eye-l { transform: translate(8.3px, 10.6px); }
[data-slot="ai-icon"][data-state="writing"] .pai-eye-r { transform: translate(15.7px, 10.6px); }
[data-slot="ai-icon"][data-state="writing"] .pai-ball { transform: scale(0.946); }
[data-slot="ai-icon"][data-state="writing"] .pai-mouth { transform: translateY(16.5px); }
[data-slot="ai-icon"][data-state="writing"] .pai-bar { opacity: 0.28; }
[data-slot="ai-icon"][data-state="writing"] .pai-ink { opacity: 1; transition: opacity 160ms linear; }

[data-slot="ai-icon"][data-state="confirm"] .pai-eye-l { transform: translate(8.1px, 9.6px); }
[data-slot="ai-icon"][data-state="confirm"] .pai-eye-r { transform: translate(15.8px, 8.9px); }
[data-slot="ai-icon"][data-state="confirm"] .pai-eye-l .pai-ball { transform: scale(0.73); }
[data-slot="ai-icon"][data-state="confirm"] .pai-eye-r .pai-ball { transform: scale(1.27); }
[data-slot="ai-icon"][data-state="confirm"] .pai-mouth { transform: translateY(16.35px); }
[data-slot="ai-icon"][data-state="confirm"] .pai-bar { clip-path: var(--pai-bar-15); }

[data-slot="ai-icon"][data-state="done"] .pai-eye-l { transform: translate(8.2px, 10px); }
[data-slot="ai-icon"][data-state="done"] .pai-eye-r { transform: translate(15.8px, 10px); }
[data-slot="ai-icon"][data-state="done"] .pai-ball { clip-path: var(--pai-arc); }
[data-slot="ai-icon"][data-state="done"] .pai-bar { clip-path: var(--pai-bar-15); }

[data-slot="ai-icon"][data-state="blocked"] .pai-eye-l { transform: translate(8.2px, 9.75px); }
[data-slot="ai-icon"][data-state="blocked"] .pai-eye-r { transform: translate(15.8px, 9.75px); }
[data-slot="ai-icon"][data-state="blocked"] .pai-ball { clip-path: var(--pai-dash); }

[data-slot="ai-icon"][data-state="serious"] .pai-eye-l { transform: translate(8.3px, 10.5px); }
[data-slot="ai-icon"][data-state="serious"] .pai-eye-r { transform: translate(15.7px, 10.5px); }
[data-slot="ai-icon"][data-state="serious"] .pai-ball { transform: scale(0.865); }
[data-slot="ai-icon"][data-state="serious"] .pai-mouth { transform: translateY(16.5px); }
[data-slot="ai-icon"][data-state="serious"] .pai-bar { clip-path: var(--pai-bar-14); }
[data-slot="ai-icon"][data-state="serious"] .pai-brow { opacity: 1; }
[data-slot="ai-icon"][data-state="serious"] .pai-brow-l { transform: translate(8.1px, 7.95px) rotate(21.5deg); }
[data-slot="ai-icon"][data-state="serious"] .pai-brow-r { transform: translate(15.9px, 7.95px) rotate(-21.5deg); }

[data-slot="ai-icon"][data-still] .pai-bar { opacity: 1; }
[data-slot="ai-icon"][data-still] .pai-ink { opacity: 0; }

@keyframes pai-think {
  0%, 20% { transform: rotate(-30deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  34%, 52% { transform: rotate(-150deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  62%, 72% { transform: rotate(-95deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  82%, 100% { transform: rotate(-30deg); }
}
@keyframes pai-think-inv {
  0%, 20% { transform: rotate(30deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  34%, 52% { transform: rotate(150deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  62%, 72% { transform: rotate(95deg); animation-timing-function: cubic-bezier(0.77, 0, 0.175, 1); }
  82%, 100% { transform: rotate(30deg); }
}
@keyframes pai-write {
  0% { transform: rotate(180deg); }
  72% { transform: rotate(0deg); }
  100% { transform: rotate(-180deg); }
}
@keyframes pai-write-inv {
  0% { transform: rotate(-180deg); }
  72% { transform: rotate(0deg); }
  100% { transform: rotate(180deg); }
}
@keyframes pai-ink {
  0% { clip-path: var(--pai-ink-0); animation-timing-function: cubic-bezier(0.37, 0, 0.63, 1); }
  72%, 96% { clip-path: var(--pai-bar); }
  100% { clip-path: var(--pai-ink-0); }
}
@keyframes pai-ink-fade {
  0%, 96%, 100% { opacity: 0; }
  5%, 84% { opacity: 1; }
}
@keyframes pai-blink {
  0%, 1.5%, 46%, 47.5%, 48.6%, 50.1%, 100% { transform: scaleY(1); }
  0.5%, 46.5%, 49.1% { transform: scaleY(0.1); }
}
@keyframes pai-blink-alert {
  0%, 2.6%, 5%, 7.6%, 55%, 57.6%, 100% { transform: scaleY(1); }
  0.9%, 5.9%, 55.9% { transform: scaleY(0.1); }
}
@keyframes pai-ping {
  0%, 7%, 100% { transform: scale(1); }
  2% { transform: scale(1.16); }
  4.5% { transform: scale(0.97); }
}
@keyframes pai-breathe { from { opacity: 1; } to { opacity: 0.38; } }
@keyframes pai-in-idle { from { opacity: 0.3; } }
@keyframes pai-in-listening { from { opacity: 0.3; } }
@keyframes pai-in-thinking { from { opacity: 0.3; } }
@keyframes pai-in-writing { from { opacity: 0.3; } }
@keyframes pai-in-confirm { from { opacity: 0.3; } }
@keyframes pai-in-done { from { opacity: 0.3; } }
@keyframes pai-in-blocked { from { opacity: 0.3; } }
@keyframes pai-in-serious { from { opacity: 0.3; } }

@media (prefers-reduced-motion: no-preference) {
  .pai-shake { transform: translateX(0); transition: transform 220ms var(--pai-ease); }
  .pai-hop { transform: translateY(0); transition: transform 220ms var(--pai-ease); }
  [data-slot="ai-icon"][data-state="blocked"] .pai-shake {
    transform: translateX(0.03px);
    transition: transform 460ms linear(0,23,38.6,45.9,45.2,38,26.5,13,0,0,0,0,0,0,0,0,0,5.1,8.5,10.1,10,8.4,5.8,2.9,0,0,0,0,0,0,0,0,0,1.1,1.9,2.2,1);
  }
  [data-slot="ai-icon"][data-state="blocked"] .pai-shake-l {
    transform: translateX(-0.03px);
    transition-timing-function: linear(0,0,0,0,0,0,0,0,0,10.8,18.1,21.6,21.2,17.9,12.4,6.1,0,0,0,0,0,0,0,0,0,2.4,4,4.8,4.7,3.9,2.7,1.4,0,0,0,0,1);
  }
  [data-slot="ai-icon"][data-state="done"] .pai-hop {
    transform: translateY(-0.02px);
    transition: transform 560ms linear(0,15.4,28.7,39.7,48.5,55.1,59.5,61.7,61.7,59.5,55.1,48.5,39.7,28.7,15.4,0,4.4,7.3,8.8,8.8,7.3,4.4,0,0,0,1);
  }
  [data-slot="ai-icon"][data-state="done"] .pai-hop-late { transform: translateY(-0.014px); transition-delay: 45ms; }

  .pai-think-a { animation: pai-think 4.2s linear infinite paused; }
  .pai-think-b { animation: pai-think-inv 4.2s linear infinite paused; }
  .pai-write-a { animation: pai-write 1.8s linear infinite paused; }
  .pai-write-b { animation: pai-write-inv 1.8s linear infinite paused; }
  .pai-ink-line { animation: pai-ink 1.8s linear infinite paused, pai-ink-fade 1.8s linear infinite paused; }
  .pai-think-r, .pai-write-r { transform: translateX(0); transition: transform 300ms var(--pai-ease); }
  [data-slot="ai-icon"][data-state="thinking"] :is(.pai-think-a, .pai-think-b),
  [data-slot="ai-icon"][data-state="writing"] :is(.pai-write-a, .pai-write-b, .pai-ink-line) { animation-play-state: running; }
  [data-slot="ai-icon"][data-state="thinking"] .pai-think-r { transform: translateX(0.76px); }
  [data-slot="ai-icon"][data-state="writing"] .pai-write-r { transform: translateX(0.62px); }

  .pai-lid { transition: transform 180ms var(--pai-ease); }
  .pai-look { transition: transform 240ms var(--pai-ease); }
  [data-slot="ai-icon"][data-blink][data-state="idle"] .pai-lid { animation: pai-blink 11.6s linear var(--pai-blink-delay, 2.4s) infinite; }
  [data-slot="ai-icon"][data-blink][data-state="listening"] .pai-lid { animation: pai-blink-alert 6.8s linear 0.7s infinite; }
  [data-slot="ai-icon"][data-blink][data-state="confirm"] .pai-eye-r .pai-lid { animation: pai-ping 5.6s linear 2.4s infinite; }

  [data-slot="ai-icon"][data-still] :is(.pai-think-r, .pai-write-r) { transform: none; }
  [data-slot="ai-icon"][data-still] :is(.pai-think-a, .pai-think-b, .pai-write-a, .pai-write-b, .pai-ink-line) { animation: none; }

  :is(button, a, [role="button"]):active [data-slot="ai-icon"][data-state] .pai-lid {
    animation: none;
    transform: scale(1.06, 0.48);
    transition-duration: 100ms;
  }
}

@media (prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine) {
  :is(button, a, [role="button"]):hover:not(:active) [data-slot="ai-icon"][data-state] .pai-lid { animation: none; transform: scale(1.1); }
  :is(button, a, [role="button"]):hover [data-slot="ai-icon"][data-state] .pai-look { transform: translate(0.5px, -0.25px); }
}

@media (prefers-reduced-motion: reduce) {
  [data-slot="ai-icon"] { --pai-d: 0ms; --pai-d-back: 0ms; }
  [data-slot="ai-icon"][data-state="thinking"]:not([data-still]) .pai-look { animation: pai-breathe 1.4s ease-in-out infinite alternate; }
  [data-slot="ai-icon"][data-state="writing"]:not([data-still]) .pai-ink-line {
    clip-path: var(--pai-bar);
    animation: pai-breathe 1.4s ease-in-out infinite alternate;
  }
  [data-slot="ai-icon"][data-state="idle"]:not([data-still]) > .pai-shake { animation: pai-in-idle 240ms ease; }
  [data-slot="ai-icon"][data-state="listening"]:not([data-still]) > .pai-shake { animation: pai-in-listening 240ms ease; }
  [data-slot="ai-icon"][data-state="thinking"]:not([data-still]) > .pai-shake { animation: pai-in-thinking 240ms ease; }
  [data-slot="ai-icon"][data-state="writing"]:not([data-still]) > .pai-shake { animation: pai-in-writing 240ms ease; }
  [data-slot="ai-icon"][data-state="confirm"]:not([data-still]) > .pai-shake { animation: pai-in-confirm 240ms ease; }
  [data-slot="ai-icon"][data-state="done"]:not([data-still]) > .pai-shake { animation: pai-in-done 240ms ease; }
  [data-slot="ai-icon"][data-state="blocked"]:not([data-still]) > .pai-shake { animation: pai-in-blocked 240ms ease; }
  [data-slot="ai-icon"][data-state="serious"]:not([data-still]) > .pai-shake { animation: pai-in-serious 240ms ease; }
}
`;

/**
 * The Plate AI face: two eyes over the Plate bar, with one expression per
 * `state`. Changing `state` on a mounted icon morphs between expressions.
 */
export function PlateAiIcon({
  blink,
  className,
  state = 'idle',
  still,
  ...props
}: PlateAiIconProps) {
  return (
    <>
      <style href="ai-icon" precedence="default">
        {PLATE_AI_ICON_CSS}
      </style>
      <svg
        aria-hidden="true"
        className={cn('size-4 shrink-0', className)}
        data-blink={blink ? '' : undefined}
        data-slot="ai-icon"
        data-state={state}
        data-still={still ? '' : undefined}
        fill="currentColor"
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <g className="pai-shake">
          <g className="pai-shake pai-shake-l">
            <g className="pai-hop">
              <rect
                className="pai-brow pai-brow-l"
                height={1.85}
                rx={0.925}
                width={5.94}
                x={-2.97}
                y={-0.925}
              />
              <rect
                className="pai-brow pai-brow-r"
                height={1.85}
                rx={0.925}
                width={5.94}
                x={-2.97}
                y={-0.925}
              />
              <g className="pai-look">
                <g className="pai-think-a">
                  <g className="pai-think-r">
                    <g className="pai-think-b">
                      <g className="pai-write-a">
                        <g className="pai-write-r">
                          <g className="pai-write-b">
                            <g className="pai-eye pai-eye-l">
                              <g className="pai-lid">
                                <rect
                                  className="pai-ball"
                                  height={8}
                                  width={8}
                                  x={-4}
                                  y={-4}
                                />
                              </g>
                            </g>
                            <g className="pai-eye pai-eye-r">
                              <g className="pai-lid">
                                <rect
                                  className="pai-ball"
                                  height={8}
                                  width={8}
                                  x={-4}
                                  y={-4}
                                />
                              </g>
                            </g>
                          </g>
                        </g>
                      </g>
                    </g>
                  </g>
                </g>
              </g>
            </g>
            <g className="pai-hop pai-hop-late">
              <g className="pai-mouth">
                <rect
                  className="pai-bar"
                  height={2.25}
                  width={17.75}
                  x={3.125}
                  y={-1.125}
                />
                <g className="pai-ink">
                  <rect
                    className="pai-ink-line"
                    height={2.25}
                    width={17.75}
                    x={3.125}
                    y={-1.125}
                  />
                </g>
              </g>
            </g>
          </g>
        </g>
      </svg>
    </>
  );
}
