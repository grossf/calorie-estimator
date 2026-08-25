/**
 * The day's entries, grouped by slot.
 *
 * Each row is a name, an optional portion, and the entry's own numbers — the
 * likely value with its band beside it, quieter, because the band is the honest
 * part but the centre is what you read (spec §5).
 *
 * Since Stage 10 the row is also a button that opens the editor, and carries
 * two arrows that move it within its slot. Arrows rather than drag: they work
 * with one thumb on a phone, they need no pointer-event choreography, and they
 * send an *index* — the server renumbers a group densely and hands the same
 * index back (Stage 4's log), so neither side does gap arithmetic.
 */

import type { JSX } from 'react';

import { entryTitle, groupBySlot } from '../entries.ts';
import { formatKcalRange, formatPortion } from '../format.ts';
import { slotLabel, stringsFor } from '../strings.ts';
import type { Locale, ResolvedDayEntry } from '../api/types.ts';

export interface EntryListProps {
  entries: readonly ResolvedDayEntry[];
  locale: Locale;
  /** Entries with a write in flight whose outcome had no preview to show. */
  pendingIds?: readonly number[];
  /** Nothing may be moved or edited while another write is settling. */
  busy?: boolean;
  onEdit: (entry: ResolvedDayEntry) => void;
  onMove: (id: number, delta: number) => void;
}

interface EntryRowProps {
  entry: ResolvedDayEntry;
  locale: Locale;
  pending: boolean;
  busy: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onEdit: (entry: ResolvedDayEntry) => void;
  onMove: (id: number, delta: number) => void;
}

function EntryRow({
  entry,
  locale,
  pending,
  busy,
  canMoveUp,
  canMoveDown,
  onEdit,
  onMove,
}: EntryRowProps): JSX.Element {
  const strings = stringsFor(locale);
  const kcal = formatKcalRange(
    { min: entry.kcal_min, likely: entry.kcal_likely, max: entry.kcal_max },
    locale,
  );
  const portion = formatPortion(entry.portion, locale);
  const title = entryTitle(entry);
  const name = title ?? strings.untitled;

  return (
    <li className={pending ? 'entry entry--pending' : 'entry'}>
      <button type="button" className="entry__open" onClick={() => onEdit(entry)} disabled={busy}>
        <span className="entry__name">
          <span className={title === null ? 'entry__title entry__title--empty' : 'entry__title'}>
            {name}
          </span>
          {portion === null ? null : <span className="entry__portion">{portion}</span>}
          {/* A pinned entry no longer tracks its meal, which is invisible until
              the meal is edited and this row does not move. Say so up front. */}
          {entry.pinned ? (
            <span className="entry__pin" title={`${strings.pinField} — ${strings.pinHint}`}>
              {strings.pinBadge}
            </span>
          ) : null}
        </span>
        <span className="entry__kcal">
          <span className="entry__likely">{kcal.likely}</span>
          {kcal.spread === null ? null : <span className="entry__spread">{kcal.spread}</span>}
        </span>
      </button>

      <span className="entry__controls">
        <button
          type="button"
          className="entry__move"
          aria-label={`${strings.moveUp}: ${name}`}
          disabled={busy || !canMoveUp}
          onClick={() => onMove(entry.id, -1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="entry__move"
          aria-label={`${strings.moveDown}: ${name}`}
          disabled={busy || !canMoveDown}
          onClick={() => onMove(entry.id, 1)}
        >
          ↓
        </button>
      </span>
    </li>
  );
}

export function EntryList({
  entries,
  locale,
  pendingIds = [],
  busy = false,
  onEdit,
  onMove,
}: EntryListProps): JSX.Element {
  const groups = groupBySlot(entries);

  return (
    <div className="entry-list">
      {groups.map((group) => (
        <section className="entry-group" key={group.slot ?? '__none__'}>
          <h2 className="entry-group__slot">{slotLabel(group.slot, locale)}</h2>
          <ul className="entry-group__items">
            {group.entries.map((entry, index) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                locale={locale}
                pending={pendingIds.includes(entry.id)}
                busy={busy}
                canMoveUp={index > 0}
                canMoveDown={index < group.entries.length - 1}
                onEdit={onEdit}
                onMove={onMove}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
