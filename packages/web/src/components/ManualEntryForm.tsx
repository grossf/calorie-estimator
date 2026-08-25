/**
 * "Manual kcal": the number off the wrapper.
 *
 * One field carries the whole meaning — a single typed number is a **point
 * estimate** (spec §1), so this form deliberately offers no min/max. Inventing
 * a band around a number the user read off a packet would be the opposite of
 * the honesty the ranges exist for.
 *
 * The date is not a field here: a manual entry lands on the day being shown,
 * and moving it elsewhere is the editor's job.
 */

import { useState, type FormEvent, type JSX } from 'react';

import { SLOT_ORDER, slotLabel, stringsFor } from '../strings.ts';
import type { Locale, Slot } from '../api/types.ts';
import type { ManualEntryDraft } from '../useDay.ts';

export interface ManualEntryFormProps {
  locale: Locale;
  busy: boolean;
  onAdd: (draft: ManualEntryDraft) => void;
  onCancel: () => void;
}

export function ManualEntryForm({
  locale,
  busy,
  onAdd,
  onCancel,
}: ManualEntryFormProps): JSX.Element {
  const strings = stringsFor(locale);
  const [kcal, setKcal] = useState('');
  const [slot, setSlot] = useState('');
  const [note, setNote] = useState('');

  const value = Number(kcal);
  const valid = kcal.trim() !== '' && Number.isFinite(value) && value >= 0;

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!valid || busy) return;

    onAdd({
      kcal_likely: Math.round(value),
      ...(slot === '' ? {} : { slot: slot as Slot }),
      ...(note.trim() === '' ? {} : { note: note.trim() }),
    });
  }

  return (
    <form className="panel" onSubmit={submit} aria-label={strings.newEntry}>
      <label className="field">
        <span className="field__label">{strings.kcalField}</span>
        <input
          className="field__input"
          type="number"
          inputMode="numeric"
          min="0"
          step="1"
          autoFocus
          value={kcal}
          onChange={(event) => setKcal(event.target.value)}
        />
      </label>

      <label className="field">
        <span className="field__label">{strings.noteField}</span>
        <input
          className="field__input"
          type="text"
          maxLength={500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      <label className="field">
        <span className="field__label">{strings.slotField}</span>
        <select
          className="field__input"
          value={slot}
          onChange={(event) => setSlot(event.target.value)}
        >
          <option value="">{strings.noSlot}</option>
          {SLOT_ORDER.map((option) => (
            <option key={option} value={option}>
              {slotLabel(option, locale)}
            </option>
          ))}
        </select>
      </label>

      <div className="panel__actions">
        <button type="submit" className="button button--primary" disabled={busy || !valid}>
          {strings.add}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          {strings.cancel}
        </button>
      </div>
    </form>
  );
}
