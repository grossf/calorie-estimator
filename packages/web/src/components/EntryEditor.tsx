/**
 * The editor for one entry: slot, portion, kcal, note, the day it belongs to,
 * whether it is pinned — and delete.
 *
 * The whole design of this component is **send only what changed**, and the
 * reasons are all downstream:
 *
 * - A `kcal_likely` the user did not touch writes a `corrections` row with a
 *   delta of zero. That table exists to tell you whether Claude runs high or
 *   low on *your* descriptions (spec §1), and a stream of zeroes from people
 *   opening a form and closing it is exactly the noise that would ruin it.
 * - A `portion` echoed back unchanged is harmless but pointless; a `pinned`
 *   sent beside a kcal is a 400 (`applyPinPatch`), because a kcal override
 *   already pins the entry.
 *
 * So `buildUpdate` is the load-bearing part and it is exported for its own
 * sake. Everything else here is a form around it.
 */

import { useState, type FormEvent, type JSX } from 'react';

import { SLOT_ORDER, slotLabel, stringsFor } from '../strings.ts';
import type { EntryUpdate, Locale, LogDate, ResolvedDayEntry, Slot } from '../api/types.ts';

/** The form's fields, all as strings — this is what an `<input>` gives you. */
export interface EntryDraft {
  slot: string;
  portion: string;
  kcal: string;
  note: string;
  date: string;
  pinned: boolean;
}

export function draftFrom(entry: ResolvedDayEntry): EntryDraft {
  return {
    slot: entry.slot ?? '',
    portion: String(entry.portion),
    kcal: String(entry.kcal_likely),
    note: entry.note ?? '',
    date: entry.log_date,
    pinned: entry.pinned,
  };
}

/** A manual entry has no source to track, so neither field means anything. */
export function supportsPortion(entry: ResolvedDayEntry): boolean {
  return entry.source_type !== 'manual';
}

/**
 * The patch to send, or null when nothing changed.
 *
 * Note the order of the last two branches: when the kcal was edited *and* the
 * pin toggled in the same visit, only the kcal goes. Sending both is a 400, and
 * of the two the kcal is the one that carries the user's intent — it pins the
 * entry on its own.
 */
export function buildUpdate(entry: ResolvedDayEntry, draft: EntryDraft): EntryUpdate | null {
  const update: EntryUpdate = {};

  const slot = draft.slot === '' ? null : (draft.slot as Slot);
  if (slot !== entry.slot) update.slot = slot;

  if (draft.date !== '' && draft.date !== entry.log_date) update.log_date = draft.date as LogDate;

  const note = draft.note.trim() === '' ? null : draft.note.trim();
  if (note !== entry.note) update.note = note;

  if (supportsPortion(entry)) {
    const portion = Number(draft.portion);
    if (Number.isFinite(portion) && portion > 0 && portion !== entry.portion) {
      update.portion = portion;
    }
  }

  const kcal = Number(draft.kcal);
  const kcalChanged = draft.kcal.trim() !== '' && Number.isFinite(kcal) && kcal !== entry.kcal_likely;
  if (kcalChanged) update.kcal_likely = kcal;

  if (!kcalChanged && supportsPortion(entry) && draft.pinned !== entry.pinned) {
    update.pinned = draft.pinned;
  }

  return Object.keys(update).length === 0 ? null : update;
}

export interface EntryEditorProps {
  entry: ResolvedDayEntry;
  locale: Locale;
  busy: boolean;
  onSave: (update: EntryUpdate | null) => void;
  onDelete: () => void;
  onCancel: () => void;
}

export function EntryEditor({
  entry,
  locale,
  busy,
  onSave,
  onDelete,
  onCancel,
}: EntryEditorProps): JSX.Element {
  const strings = stringsFor(locale);
  const [draft, setDraft] = useState<EntryDraft>(() => draftFrom(entry));

  function set<K extends keyof EntryDraft>(key: K, value: EntryDraft[K]): void {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    onSave(buildUpdate(entry, draft));
  }

  return (
    <div className="sheet" role="dialog" aria-label={strings.editEntry} aria-modal="true">
      <form className="sheet__form" onSubmit={submit}>
        <h2 className="sheet__title">{strings.editEntry}</h2>

        <label className="field">
          <span className="field__label">{strings.slotField}</span>
          <select
            className="field__input"
            value={draft.slot}
            onChange={(event) => set('slot', event.target.value)}
          >
            <option value="">{strings.noSlot}</option>
            {SLOT_ORDER.map((slot) => (
              <option key={slot} value={slot}>
                {slotLabel(slot, locale)}
              </option>
            ))}
          </select>
        </label>

        {supportsPortion(entry) ? (
          <label className="field">
            <span className="field__label">{strings.portionField}</span>
            {/* `step="any"`, not a quarter: the server takes any real portion
                above zero, and a `step` would make a perfectly good 1.5 fail
                constraint validation and block the whole form silently. */}
            <input
              className="field__input"
              type="number"
              inputMode="decimal"
              min="0.05"
              max="100"
              step="any"
              value={draft.portion}
              onChange={(event) => set('portion', event.target.value)}
            />
          </label>
        ) : null}

        <label className="field">
          <span className="field__label">{strings.kcalField}</span>
          <input
            className="field__input"
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={draft.kcal}
            onChange={(event) => set('kcal', event.target.value)}
          />
        </label>

        <label className="field">
          <span className="field__label">{strings.noteField}</span>
          <input
            className="field__input"
            type="text"
            maxLength={500}
            value={draft.note}
            onChange={(event) => set('note', event.target.value)}
          />
        </label>

        {/* `type="date"` reads and writes exactly `YYYY-MM-DD`, which is what
            `log_date` is. No Date object, no zone, nothing to get wrong. */}
        <label className="field">
          <span className="field__label">{strings.dateField}</span>
          <input
            className="field__input"
            type="date"
            value={draft.date}
            onChange={(event) => set('date', event.target.value)}
          />
        </label>

        {supportsPortion(entry) ? (
          /* The hint sits *beside* the label, not inside it: a `<label>` is
             named by everything it contains, so wrapping the explanation would
             make the checkbox's accessible name the whole sentence. */
          <div className="field field--check">
            <label className="field__check">
              <input
                type="checkbox"
                checked={draft.pinned}
                onChange={(event) => set('pinned', event.target.checked)}
              />
              <span className="field__label">{strings.pinField}</span>
            </label>
            <span className="field__hint">{strings.pinHint}</span>
          </div>
        ) : null}

        <div className="sheet__actions">
          <button type="submit" className="button button--primary" disabled={busy}>
            {busy ? strings.working : strings.save}
          </button>
          <button type="button" className="button" onClick={onCancel} disabled={busy}>
            {strings.cancel}
          </button>
          <button
            type="button"
            className="button button--quiet sheet__delete"
            onClick={onDelete}
            disabled={busy}
          >
            {strings.remove}
          </button>
        </div>
      </form>
    </div>
  );
}
