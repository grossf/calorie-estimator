/**
 * The Today screen: read it, and since Stage 10, change it.
 *
 * The state and every mutation live in `useDay`; this file is layout, the two
 * panels, and the editor sheet. What it keeps is the rule that the date is
 * always explicit — `today` is computed once by the auth gate and handed down,
 * the arrows do calendar arithmetic on it, and every request names the date it
 * wants, because the server has no clock to fall back on (spec §3).
 *
 * Only one of the two panels can be open at a time, and opening either closes
 * the entry editor. A phone screen has room for one thing.
 */

import { useCallback, useState, type JSX } from 'react';

import { DayHeader } from '../components/DayHeader.tsx';
import { EntryEditor } from '../components/EntryEditor.tsx';
import { EntryList } from '../components/EntryList.tsx';
import { ManualEntryForm } from '../components/ManualEntryForm.tsx';
import { RepeatDayPicker } from '../components/RepeatDayPicker.tsx';
import { TargetRing } from '../components/TargetRing.tsx';
import { formatDayTotal, formatMacroLine, shouldShowMacros } from '../format.ts';
import { stringsFor } from '../strings.ts';
import { useDay, type ManualEntryDraft } from '../useDay.ts';
import type { ApiClient } from '../api/client.ts';
import type { EntryUpdate, LogDate, PublicUser, ResolvedDayEntry } from '../api/types.ts';

export interface TodayProps {
  user: PublicUser;
  client: ApiClient;
  /** The date the client decided is today. Never derived below this point. */
  today: LogDate;
  /** The session went away mid-use; the gate takes over. */
  onUnauthenticated: () => void;
  onLogout: () => void;
}

type Panel = 'manual' | 'repeat' | null;

export function Today({
  user,
  client,
  today,
  onUnauthenticated,
  onLogout,
}: TodayProps): JSX.Element {
  const { locale } = user;
  const strings = stringsFor(locale);

  const day = useDay({ client, today, locale, onUnauthenticated });
  const [panel, setPanel] = useState<Panel>(null);
  const [editing, setEditing] = useState<ResolvedDayEntry | null>(null);

  const openPanel = useCallback((next: Panel) => {
    setEditing(null);
    setPanel((current) => (current === next ? null : next));
  }, []);

  const openEditor = useCallback((entry: ResolvedDayEntry) => {
    setPanel(null);
    setEditing(entry);
  }, []);

  const logout = useCallback(() => {
    void client.logout().finally(onLogout);
  }, [client, onLogout]);

  async function addManual(draft: ManualEntryDraft): Promise<void> {
    setPanel(null);
    await day.addManual(draft);
  }

  async function repeat(source: LogDate): Promise<void> {
    setPanel(null);
    await day.repeatDay(source);
  }

  async function save(update: EntryUpdate | null): Promise<void> {
    const entry = editing;
    setEditing(null);
    // Nothing changed: closing the form is the whole action. Sending an empty
    // patch would be a 400, and sending an echo would be worse — see
    // `buildUpdate`.
    if (entry === null || update === null) return;
    await day.patch(entry.id, update);
  }

  async function remove(): Promise<void> {
    const entry = editing;
    setEditing(null);
    if (entry !== null) await day.remove(entry.id);
  }

  const target = day.day?.daily_target_kcal ?? null;

  return (
    <main className="today">
      <DayHeader
        date={day.date}
        today={today}
        locale={locale}
        onNavigate={day.goTo}
        onStep={day.step}
      />

      {day.status === 'error' ? (
        <div className="day-error">
          <p className="notice notice--error" role="alert">
            {day.error}
          </p>
          <button type="button" className="button" onClick={day.reload}>
            {strings.retry}
          </button>
        </div>
      ) : null}

      {/* A failed write, already rolled back. The day below it is still the
          day, so this is a dismissible line rather than a screen state. */}
      {day.actionError === null ? null : (
        <div className="day-action-error">
          <p className="notice notice--error" role="alert">
            {day.actionError}
          </p>
          <button
            type="button"
            className="button button--quiet"
            onClick={day.dismissActionError}
          >
            {strings.dismiss}
          </button>
        </div>
      )}

      {day.status === 'loading' && day.day === null ? (
        <p className="day-loading">{strings.loading}</p>
      ) : null}

      {day.day === null ? null : (
        <>
          <section className="day-summary">
            <div className="day-summary__numbers">
              <p className="day-summary__total">{formatDayTotal(day.day.totals, locale)}</p>
              {shouldShowMacros(day.day.macros) ? (
                <p className="day-summary__macros">{formatMacroLine(day.day.macros, locale)}</p>
              ) : null}
            </div>
            {target === null ? null : (
              <TargetRing total={day.day.totals.total} target={target} locale={locale} />
            )}
          </section>

          {day.day.entries.length === 0 ? (
            <p className="day-empty">{strings.emptyDay}</p>
          ) : (
            <EntryList
              entries={day.day.entries}
              locale={locale}
              pendingIds={day.pendingIds}
              busy={day.busy}
              onEdit={openEditor}
              onMove={(id, delta) => void day.move(id, delta)}
            />
          )}

          <div className="day-actions">
            <button
              type="button"
              className="button"
              onClick={() => openPanel('manual')}
              disabled={day.busy}
            >
              {strings.addManual}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => openPanel('repeat')}
              disabled={day.busy}
            >
              {strings.repeatDay}
            </button>
          </div>

          {panel === 'manual' ? (
            <ManualEntryForm
              locale={locale}
              busy={day.busy}
              onAdd={(draft) => void addManual(draft)}
              onCancel={() => setPanel(null)}
            />
          ) : null}

          {panel === 'repeat' ? (
            <RepeatDayPicker
              date={day.date}
              locale={locale}
              busy={day.busy}
              onRepeat={(source) => void repeat(source)}
              onCancel={() => setPanel(null)}
            />
          ) : null}
        </>
      )}

      {editing === null ? null : (
        <EntryEditor
          // Keyed on the entry so reopening a different row starts from that
          // row's values rather than from the last one's.
          key={editing.id}
          entry={editing}
          locale={locale}
          busy={day.busy}
          onSave={(update) => void save(update)}
          onDelete={() => void remove()}
          onCancel={() => setEditing(null)}
        />
      )}

      <footer className="today__footer">
        <button type="button" className="button button--quiet" onClick={logout}>
          {strings.signOut}
        </button>
      </footer>
    </main>
  );
}
