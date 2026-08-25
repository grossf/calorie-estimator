/**
 * The date header: back, the day, forward — plus a way home when you have
 * paged away from it.
 *
 * Forward is not capped at today. Logging tomorrow's breakfast tonight is a
 * thing people do, `log_date` is explicit (spec §1), and the server would take
 * it happily; disabling the arrow would be a rule nobody asked for.
 */

import type { JSX } from 'react';

import { formatDateHeading } from '../format.ts';
import { stringsFor } from '../strings.ts';
import type { Locale, LogDate } from '../api/types.ts';

export interface DayHeaderProps {
  date: LogDate;
  /** What the client decided today is. Only used to label and offer the jump. */
  today: LogDate;
  locale: Locale;
  onNavigate: (date: LogDate) => void;
  onStep: (delta: number) => void;
}

export function DayHeader({
  date,
  today,
  locale,
  onNavigate,
  onStep,
}: DayHeaderProps): JSX.Element {
  const strings = stringsFor(locale);
  const isToday = date === today;

  return (
    <header className="day-header">
      <button
        type="button"
        className="day-header__step"
        aria-label={strings.previousDay}
        onClick={() => onStep(-1)}
      >
        ‹
      </button>

      <div className="day-header__title">
        <h1>
          {isToday ? <span className="day-header__today">{strings.today}</span> : null}
          {formatDateHeading(date, locale)}
        </h1>
      </div>

      <button
        type="button"
        className="day-header__step"
        aria-label={strings.nextDay}
        onClick={() => onStep(1)}
      >
        ›
      </button>

      {isToday ? null : (
        <button type="button" className="day-header__home" onClick={() => onNavigate(today)}>
          {strings.today}
        </button>
      )}
    </header>
  );
}
