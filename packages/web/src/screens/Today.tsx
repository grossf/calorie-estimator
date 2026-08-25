/**
 * The Today screen, read-only (plan Stage 9). Adding and editing arrive in
 * Stage 10; everything here reads `GET /api/days/:date` and renders it.
 *
 * The date is always explicit. `today` is computed once by the auth gate and
 * handed down, the arrows do calendar arithmetic on it, and every request names
 * the date it wants — the server has no clock to fall back on (spec §3).
 */

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';

import { DayHeader } from '../components/DayHeader.tsx';
import { EntryList } from '../components/EntryList.tsx';
import { TargetRing } from '../components/TargetRing.tsx';
import { addLogDays } from '../dates.ts';
import { errorMessage } from '../errors.ts';
import { formatDayTotal, formatMacroLine, shouldShowMacros } from '../format.ts';
import { stringsFor } from '../strings.ts';
import { isUnauthorized, type ApiClient } from '../api/client.ts';
import type { ApiDay, LogDate, PublicUser } from '../api/types.ts';

export interface TodayProps {
  user: PublicUser;
  client: ApiClient;
  /** The date the client decided is today. Never derived below this point. */
  today: LogDate;
  /** The session went away mid-use; the gate takes over. */
  onUnauthenticated: () => void;
  onLogout: () => void;
}

type Status = 'loading' | 'ready' | 'error';

export function Today({
  user,
  client,
  today,
  onUnauthenticated,
  onLogout,
}: TodayProps): JSX.Element {
  const { locale } = user;
  const strings = stringsFor(locale);

  const [date, setDate] = useState<LogDate>(today);
  const [day, setDay] = useState<ApiDay | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Held in a ref so a parent passing an inline arrow cannot restart the fetch
  // effect on every render.
  const onUnauthenticatedRef = useRef(onUnauthenticated);
  onUnauthenticatedRef.current = onUnauthenticated;

  useEffect(() => {
    let active = true;
    setStatus('loading');
    setError(null);

    client.getDay(date).then(
      (loaded) => {
        if (!active) return;
        setDay(loaded);
        setStatus('ready');
      },
      (caught: unknown) => {
        if (!active) return;
        if (isUnauthorized(caught)) {
          onUnauthenticatedRef.current();
          return;
        }
        setError(errorMessage(caught, locale));
        setStatus('error');
      },
    );

    return () => {
      active = false;
    };
  }, [client, date, attempt, locale]);

  const step = useCallback((delta: number) => {
    setDate((current) => addLogDays(current, delta));
  }, []);

  const logout = useCallback(() => {
    void client.logout().finally(onLogout);
  }, [client, onLogout]);

  const target = day?.daily_target_kcal ?? null;

  return (
    <main className="today">
      <DayHeader
        date={date}
        today={today}
        locale={locale}
        onNavigate={setDate}
        onStep={step}
      />

      {status === 'error' ? (
        <div className="day-error">
          <p className="notice notice--error" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="button"
            onClick={() => setAttempt((count) => count + 1)}
          >
            {strings.retry}
          </button>
        </div>
      ) : null}

      {status === 'loading' && day === null ? (
        <p className="day-loading">{strings.loading}</p>
      ) : null}

      {day === null ? null : (
        <>
          <section className="day-summary">
            <div className="day-summary__numbers">
              <p className="day-summary__total">{formatDayTotal(day.totals, locale)}</p>
              {shouldShowMacros(day.macros) ? (
                <p className="day-summary__macros">{formatMacroLine(day.macros, locale)}</p>
              ) : null}
            </div>
            {target === null ? null : (
              <TargetRing total={day.totals.total} target={target} locale={locale} />
            )}
          </section>

          {day.entries.length === 0 ? (
            <p className="day-empty">{strings.emptyDay}</p>
          ) : (
            <EntryList entries={day.entries} locale={locale} />
          )}
        </>
      )}

      <footer className="today__footer">
        <button type="button" className="button button--quiet" onClick={logout}>
          {strings.signOut}
        </button>
      </footer>
    </main>
  );
}
