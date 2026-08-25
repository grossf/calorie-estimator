/**
 * "Repeat a day" — `POST /api/days/:date/copy-from`.
 *
 * It **appends**, never replaces (plan → Decisions), so this says "copy from",
 * not "replace with". Copying the same day twice doubles it; the server allows
 * that deliberately and there is nothing here to stop it.
 *
 * The default is the day before the one being shown, which is what "repeat
 * yesterday" means when you are looking at Tuesday.
 */

import { useState, type FormEvent, type JSX } from 'react';

import { addLogDays } from '../dates.ts';
import { stringsFor } from '../strings.ts';
import type { Locale, LogDate } from '../api/types.ts';

export interface RepeatDayPickerProps {
  /** The day being copied *onto*. */
  date: LogDate;
  locale: Locale;
  busy: boolean;
  onRepeat: (source: LogDate) => void;
  onCancel: () => void;
}

export function RepeatDayPicker({
  date,
  locale,
  busy,
  onRepeat,
  onCancel,
}: RepeatDayPickerProps): JSX.Element {
  const strings = stringsFor(locale);
  const [source, setSource] = useState<string>(() => addLogDays(date, -1));

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (busy || source === '') return;
    onRepeat(source as LogDate);
  }

  return (
    <form className="panel" onSubmit={submit} aria-label={strings.repeatDay}>
      <label className="field">
        <span className="field__label">{strings.repeatFrom}</span>
        <input
          className="field__input"
          type="date"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        />
      </label>

      <div className="panel__actions">
        <button type="submit" className="button button--primary" disabled={busy || source === ''}>
          {strings.repeat}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          {strings.cancel}
        </button>
      </div>
    </form>
  );
}
