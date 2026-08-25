// @vitest-environment jsdom

/**
 * Spec §5 and plan Stage 9: the ring appears only when a target is set, and
 * **nothing changes at 100%** — no colour flip, no fill celebration. That is a
 * product requirement (no gamification, principle 4), so it is a test.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TargetRing, ringFraction } from './TargetRing.tsx';

afterEach(cleanup);

function arcOf(container: HTMLElement): SVGCircleElement {
  const arc = container.querySelector('[data-testid="target-ring-arc"]');
  if (arc === null) throw new Error('no arc rendered');
  return arc as SVGCircleElement;
}

describe('ringFraction', () => {
  it('is the share of the target that has been logged', () => {
    expect(ringFraction(1100, 2200)).toBeCloseTo(0.5);
    expect(ringFraction(2200, 2200)).toBeCloseTo(1);
  });

  it('is clamped, so the ring has nowhere to go past full', () => {
    expect(ringFraction(3300, 2200)).toBe(1);
    expect(ringFraction(-50, 2200)).toBe(0);
  });

  it('is zero rather than infinite against a target of nothing', () => {
    expect(ringFraction(500, 0)).toBe(0);
  });
});

describe('TargetRing', () => {
  it('names the target for a screen reader', () => {
    render(<TargetRing total={1100} target={2200} locale="de" />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('2.200');
  });

  it('does not change state at or past 100%', () => {
    const { container: at50 } = render(<TargetRing total={1100} target={2200} locale="de" />);
    const fifty = arcOf(at50);

    const { container: at100 } = render(<TargetRing total={2200} target={2200} locale="de" />);
    const hundred = arcOf(at100);

    const { container: at150 } = render(<TargetRing total={3300} target={2200} locale="de" />);
    const fiftyOver = arcOf(at150);

    // Same colour, same class, same everything but how far round the arc goes.
    expect(hundred.getAttribute('class')).toBe(fifty.getAttribute('class'));
    expect(hundred.getAttribute('stroke')).toBe(fifty.getAttribute('stroke'));
    expect(fiftyOver.getAttribute('class')).toBe(hundred.getAttribute('class'));
    expect(fiftyOver.getAttribute('stroke')).toBe(hundred.getAttribute('stroke'));

    // And past 100% it does not keep going round.
    expect(fiftyOver.getAttribute('stroke-dashoffset')).toBe(
      hundred.getAttribute('stroke-dashoffset'),
    );
    expect(fiftyOver.getAttribute('stroke-dashoffset')).not.toBe(
      fifty.getAttribute('stroke-dashoffset'),
    );
  });
});
