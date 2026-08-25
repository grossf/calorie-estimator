// @vitest-environment jsdom

/**
 * Today, editing (plan Stage 10). `Today.test.tsx` covers the read-only screen.
 *
 * These tests mostly assert what the screen *sends*, not what it says, because
 * that is where the damage would be. A PATCH carrying a `kcal_likely` nobody
 * typed drops a zero-delta row into the corrections table — the calibration
 * data the whole `corrections` design exists to keep clean — and a PATCH
 * carrying both `pinned` and a kcal is a 400.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Today } from './Today.tsx';
import { makeStubClient, offline, type StubClientOptions } from '../testing/client.ts';
import { makeDay, makeEntry, makeUser } from '../testing/fixtures.ts';
import type { LogDate, PublicUser } from '../api/types.ts';

afterEach(cleanup);

const TODAY: LogDate = '2026-08-20';

function emptyDay(date: LogDate) {
  return makeDay({ date, entries: [], totals: { total: 0, min: 0, max: 0 } });
}

function renderToday(options: StubClientOptions = {}, user: PublicUser = makeUser()) {
  const client = makeStubClient({ day: (date) => Promise.resolve(emptyDay(date)), ...options });

  const result = render(
    <Today
      user={user}
      client={client}
      today={TODAY}
      onUnauthenticated={vi.fn()}
      onLogout={vi.fn()}
    />,
  );

  return { ...result, client };
}

/**
 * Open an entry's editor by clicking its row.
 *
 * Anchored at the start because the row's accessible name is the entry's name
 * followed by its kcal, while the two reorder arrows beside it read
 * "Nach oben: <name>" — an unanchored match would find all three.
 */
function openEditor(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
}

describe('manual entry', () => {
  it('sends a single typed number, which the server stores as a point estimate', async () => {
    const { client } = renderToday();
    await screen.findByText('Nichts geloggt.');

    fireEvent.click(screen.getByRole('button', { name: 'kcal eintragen' }));
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '350' } });
    fireEvent.change(screen.getByLabelText('Notiz'), { target: { value: 'Riegel' } });
    fireEvent.change(screen.getByLabelText('Mahlzeit'), { target: { value: 'snack' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hinzufügen' }));

    await waitFor(() => expect(client.createdEntries).toHaveLength(1));
    expect(client.createdEntries[0]).toEqual({
      log_date: TODAY,
      source_type: 'manual',
      kcal_likely: 350,
      slot: 'snack',
      note: 'Riegel',
    });
  });

  it('shows it on the day before the server has answered', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = renderToday({
      createEntry: async (input) => {
        await held;
        return { entry: makeEntry({ log_date: input.log_date }) };
      },
    });
    await screen.findByText('Nichts geloggt.');

    fireEvent.click(screen.getByRole('button', { name: 'kcal eintragen' }));
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '350' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hinzufügen' }));

    // A typed number carries no uncertainty, so there is no band beside it.
    expect(await screen.findByText('≈350 kcal')).toBeDefined();

    release();
    await waitFor(() => expect(client.requestedDates.length).toBeGreaterThan(1));
  });

  it('logs to the day being shown, not to the day it is', async () => {
    const { client } = renderToday();
    await screen.findByText('Nichts geloggt.');

    fireEvent.click(screen.getByRole('button', { name: 'Vorheriger Tag' }));
    await waitFor(() => expect(client.requestedDates).toContain('2026-08-19'));

    fireEvent.click(screen.getByRole('button', { name: 'kcal eintragen' }));
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hinzufügen' }));

    await waitFor(() => expect(client.createdEntries).toHaveLength(1));
    expect(client.createdEntries[0]).toMatchObject({ log_date: '2026-08-19' });
  });
});

describe('editing an entry', () => {
  it('corrects a kcal value and sends only that', async () => {
    const entry = makeEntry({
      label: 'Leberkässemmel',
      kcal_min: 480,
      kcal_likely: 570,
      kcal_max: 700,
    });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Leberkässemmel');

    openEditor('Leberkässemmel');
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '700' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]).toEqual({ id: entry.id, update: { kcal_likely: 700 } });
  });

  it('sends nothing at all when the editor is saved unchanged', async () => {
    const entry = makeEntry({ label: 'Leberkässemmel' });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Leberkässemmel');

    openEditor('Leberkässemmel');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBe(null));
    expect(client.patchedEntries).toEqual([]);
  });

  it('changes a slot, a portion and a note in one patch', async () => {
    const entry = makeEntry({ label: 'Semmel', slot: 'lunch', portion: 1, note: null });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Semmel');

    openEditor('Semmel');
    fireEvent.change(screen.getByLabelText('Mahlzeit'), { target: { value: 'dinner' } });
    fireEvent.change(screen.getByLabelText('Portion'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Notiz'), { target: { value: 'ohne Senf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]?.update).toEqual({
      slot: 'dinner',
      portion: 2,
      note: 'ohne Senf',
    });
  });

  it('moves an entry to another day', async () => {
    const entry = makeEntry({ label: 'Nachtsnack' });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Nachtsnack');

    openEditor('Nachtsnack');
    fireEvent.change(screen.getByLabelText('Datum'), { target: { value: '2026-08-19' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]?.update).toEqual({ log_date: '2026-08-19' });
  });

  it('pins an entry, which is not a correction and says nothing about kcal', async () => {
    const entry = makeEntry({ label: 'Bier', source_type: 'meal', meal_id: 1, analysis_id: null });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Bier');

    openEditor('Bier');
    fireEvent.click(screen.getByLabelText('Festhalten'));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]?.update).toEqual({ pinned: true });
  });

  it('never sends `pinned` beside a kcal — a kcal override already pins', async () => {
    const entry = makeEntry({
      label: 'Bier',
      source_type: 'meal',
      meal_id: 1,
      analysis_id: null,
      kcal_min: 215,
      kcal_likely: 215,
      kcal_max: 215,
    });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Bier');

    openEditor('Bier');
    fireEvent.click(screen.getByLabelText('Festhalten'));
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '260' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]?.update).toEqual({ kcal_likely: 260 });
  });

  it('releases a pinned entry back to its source', async () => {
    const entry = makeEntry({
      label: 'Bier',
      source_type: 'meal',
      meal_id: 1,
      analysis_id: null,
      overridden: true,
      pinned: true,
    });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Bier');

    openEditor('Bier');
    fireEvent.click(screen.getByLabelText('Festhalten'));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]?.update).toEqual({ pinned: false });
  });

  it('offers no portion and no pin on a manual entry, which has neither', async () => {
    const entry = makeEntry({
      source_type: 'manual',
      analysis_id: null,
      label: null,
      note: 'Riegel',
    });
    renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Riegel');

    openEditor('Riegel');
    expect(screen.queryByLabelText('Portion')).toBe(null);
    expect(screen.queryByLabelText('Festhalten')).toBe(null);
    expect(screen.getByLabelText('kcal')).toBeDefined();
  });

  it('deletes an entry and closes the editor', async () => {
    const entry = makeEntry({ label: 'Semmel' });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Semmel');

    openEditor('Semmel');
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(client.deletedEntries).toEqual([entry.id]));
    expect(screen.queryByRole('dialog')).toBe(null);
  });

  it('closes without sending anything on cancel', async () => {
    const entry = makeEntry({ label: 'Semmel' });
    const { client } = renderToday({ day: () => Promise.resolve(makeDay({ entries: [entry] })) });
    await screen.findByText('Semmel');

    openEditor('Semmel');
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBe(null));
    expect(client.patchedEntries).toEqual([]);
  });

  it('marks a pinned entry, since a meal edit will not reach it', async () => {
    renderToday({
      day: () =>
        Promise.resolve(
          makeDay({
            entries: [
              makeEntry({
                label: 'Bier',
                source_type: 'meal',
                meal_id: 1,
                overridden: true,
                pinned: true,
              }),
            ],
          }),
        ),
    });

    expect(await screen.findByText('Bier')).toBeDefined();
    expect(screen.getByText('fix')).toBeDefined();
  });
});

describe('reordering', () => {
  const twoSnacks = () =>
    makeDay({
      entries: [
        makeEntry({ slot: 'snack', position: 0, label: 'Nüsse' }),
        makeEntry({ slot: 'snack', position: 1, label: 'Bier' }),
      ],
    });

  it('moves an entry up and sends the index the server hands back', async () => {
    const day = twoSnacks();
    const { client } = renderToday({ day: () => Promise.resolve(day) });
    await screen.findByText('Nüsse');

    fireEvent.click(screen.getByRole('button', { name: 'Nach oben: Bier' }));

    await waitFor(() => expect(client.patchedEntries).toHaveLength(1));
    expect(client.patchedEntries[0]).toEqual({ id: day.entries[1]!.id, update: { position: 0 } });
  });

  it('will not offer a move that has nowhere to go', async () => {
    renderToday({ day: () => Promise.resolve(twoSnacks()) });
    await screen.findByText('Nüsse');

    expect(screen.getByRole('button', { name: 'Nach oben: Nüsse' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByRole('button', { name: 'Nach unten: Bier' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

describe('repeat a day', () => {
  it('copies a previous day onto this one', async () => {
    const { client } = renderToday({
      copyDay: (date) =>
        Promise.resolve(makeDay({ date, entries: [makeEntry({ label: 'Porridge' })] })),
    });
    await screen.findByText('Nichts geloggt.');

    fireEvent.click(screen.getByRole('button', { name: 'Tag wiederholen' }));
    fireEvent.change(screen.getByLabelText('Tag übernehmen von'), {
      target: { value: '2026-08-18' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));

    await waitFor(() => expect(client.copiedDays).toEqual([{ date: TODAY, source: '2026-08-18' }]));
    expect(await screen.findByText('Porridge')).toBeDefined();
  });

  it('defaults to the day before the one being shown', async () => {
    renderToday();
    await screen.findByText('Nichts geloggt.');

    fireEvent.click(screen.getByRole('button', { name: 'Tag wiederholen' }));

    expect(screen.getByLabelText('Tag übernehmen von')).toHaveProperty('value', '2026-08-19');
  });
});

describe('failure', () => {
  it('rolls a failed edit back and says so, without losing the day', async () => {
    const entry = makeEntry({ label: 'Semmel', kcal_min: 400, kcal_likely: 550, kcal_max: 700 });
    renderToday({
      day: () =>
        Promise.resolve(
          makeDay({ entries: [entry], totals: { total: 550, min: 398, max: 702 } }),
        ),
      patchEntry: () => Promise.reject(offline()),
    });
    await screen.findByText('Semmel');

    openEditor('Semmel');
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Keine Verbindung zum Server.');
    expect(screen.getByText('550')).toBeDefined();
    expect(screen.getByText('≈550 kcal (398–702)')).toBeDefined();
  });

  it('lets the message be dismissed', async () => {
    const entry = makeEntry({ label: 'Semmel' });
    renderToday({
      day: () => Promise.resolve(makeDay({ entries: [entry] })),
      deleteEntry: () => Promise.reject(offline()),
    });
    await screen.findByText('Semmel');

    openEditor('Semmel');
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBe(null));
  });
});

describe('locale', () => {
  it('labels the editing controls in the user’s language', async () => {
    renderToday(
      { day: () => Promise.resolve(makeDay({ entries: [makeEntry({ label: 'Semmel' })] })) },
      makeUser({ locale: 'en' }),
    );
    await screen.findByText('Semmel');

    expect(screen.getByRole('button', { name: 'Add kcal' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Repeat a day' })).toBeDefined();

    openEditor('Semmel');
    expect(screen.getByLabelText('Note')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDefined();
  });
});
