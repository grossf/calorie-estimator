/**
 * The day's entries, grouped by slot.
 *
 * Read-only in this stage: nothing here is clickable, and editing arrives in
 * Stage 10. Each row is a name, an optional portion, and the entry's own
 * numbers — the likely value with its band beside it, quieter, because the band
 * is the honest part but the centre is what you read (spec §5).
 */

import type { JSX } from 'react';

import { entryTitle, groupBySlot } from '../entries.ts';
import { formatKcalRange, formatPortion } from '../format.ts';
import { slotLabel, stringsFor } from '../strings.ts';
import type { Locale, ResolvedDayEntry } from '../api/types.ts';

export interface EntryListProps {
  entries: readonly ResolvedDayEntry[];
  locale: Locale;
}

function EntryRow({
  entry,
  locale,
}: {
  entry: ResolvedDayEntry;
  locale: Locale;
}): JSX.Element {
  const strings = stringsFor(locale);
  const kcal = formatKcalRange(
    { min: entry.kcal_min, likely: entry.kcal_likely, max: entry.kcal_max },
    locale,
  );
  const portion = formatPortion(entry.portion, locale);
  const title = entryTitle(entry);

  return (
    <li className="entry">
      <div className="entry__name">
        <span className={title === null ? 'entry__title entry__title--empty' : 'entry__title'}>
          {title ?? strings.untitled}
        </span>
        {portion === null ? null : <span className="entry__portion">{portion}</span>}
      </div>
      <div className="entry__kcal">
        <span className="entry__likely">{kcal.likely}</span>
        {kcal.spread === null ? null : <span className="entry__spread">{kcal.spread}</span>}
      </div>
    </li>
  );
}

export function EntryList({ entries, locale }: EntryListProps): JSX.Element {
  const groups = groupBySlot(entries);

  return (
    <div className="entry-list">
      {groups.map((group) => (
        <section className="entry-group" key={group.slot ?? '__none__'}>
          <h2 className="entry-group__slot">{slotLabel(group.slot, locale)}</h2>
          <ul className="entry-group__items">
            {group.entries.map((entry) => (
              <EntryRow key={entry.id} entry={entry} locale={locale} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
