/**
 * The optional daily-target ring (spec §5: only when `daily_target_kcal` is set).
 *
 * It fills and it stops. There is no state change at 100% — no colour flip, no
 * celebration, nothing red past the target. Eating more than a number is not a
 * failure and the UI does not get to have an opinion about it (design principle
 * 4, and plan Stage 9 spells it out). The arc is clamped so "past full" simply
 * looks like full.
 */

import type { JSX } from 'react';

import { formatKcal } from '../format.ts';
import { stringsFor } from '../strings.ts';
import type { Locale } from '../api/types.ts';

const SIZE = 64;
const STROKE = 6;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The share of the target that has been logged, clamped to [0, 1]. */
export function ringFraction(total: number, target: number): number {
  if (!(target > 0)) return 0;
  return Math.min(1, Math.max(0, total / target));
}

export interface TargetRingProps {
  total: number;
  target: number;
  locale: Locale;
}

export function TargetRing({ total, target, locale }: TargetRingProps): JSX.Element {
  const strings = stringsFor(locale);
  const offset = CIRCUMFERENCE * (1 - ringFraction(total, target));

  return (
    <div className="target-ring">
      <svg
        role="img"
        aria-label={`${strings.target}: ${formatKcal(total, locale)} / ${formatKcal(target, locale)} kcal`}
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
      >
        <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
          <circle
            className="target-ring__track"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
          />
          <circle
            data-testid="target-ring-arc"
            className="target-ring__arc"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={offset}
          />
        </g>
      </svg>
      <span className="target-ring__label">
        {strings.target} {formatKcal(target, locale)}
      </span>
    </div>
  );
}
