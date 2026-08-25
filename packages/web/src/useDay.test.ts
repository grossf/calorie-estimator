// @vitest-environment jsdom

/**
 * The day controller: loading, paging, and the four mutations — with the
 * optimistic preview and the rollback that plan Stage 10 asks for.
 *
 * The tests that matter are the ones that hold a request open. A mutation that
 * is only ever checked after it settles cannot tell an optimistic update apart
 * from a plain refetch, which is the whole thing being built here.
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDay } from './useDay.ts';
import { makeStubClient, offline, unauthorized } from './testing/client.ts';
import { makeDay, makeEntry } from './testing/fixtures.ts';
import type { ApiDay, LogDate, ResolvedDayEntry } from './api/types.ts';

const TODAY: LogDate = '2026-08-20';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A day of two entries whose totals are the ones the server would send. */
function twoEntryDay(): ApiDay {
  return makeDay({
    date: TODAY,
    entries: [
      makeEntry({ slot: 'lunch', position: 0, label: 'Semmel', kcal_min: 400, kcal_likely: 550, kcal_max: 700 }),
      makeEntry({ slot: 'lunch', position: 1, label: 'Kaffee', kcal_min: 400, kcal_likely: 550, kcal_max: 700 }),
    ],
    totals: { total: 1100, min: 885, max: 1315 },
    macros: { protein_g: 0, carbs_g: 0, fat_g: 0, covered_kcal: 0, total_kcal: 1100 },
  });
}

/** A promise plus the handles to settle it later. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderDay(options: Parameters<typeof makeStubClient>[0] = {}) {
  const client = makeStubClient({ day: (date) => Promise.resolve(makeDay({ date })), ...options });
  const onUnauthenticated = vi.fn();
  const view = renderHook(() =>
    useDay({ client, today: TODAY, locale: 'de', onUnauthenticated }),
  );

  return { ...view, client, onUnauthenticated };
}

describe('loading', () => {
  it('opens on the date it was told is today and asks for it explicitly', async () => {
    const { result, client } = renderDay();

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.date).toBe(TODAY);
    expect(client.requestedDates).toEqual([TODAY]);
  });

  it('pages a day at a time', async () => {
    const { result, client } = renderDay();
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => result.current.step(-1));
    await waitFor(() => expect(client.requestedDates).toEqual([TODAY, '2026-08-19']));
  });

  it('reports a dead server without claiming the session is gone', async () => {
    const { result, onUnauthenticated } = renderDay({ day: () => Promise.reject(offline()) });

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('Keine Verbindung zum Server.');
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('hands a lost session to the gate instead of showing an error', async () => {
    const { result, onUnauthenticated } = renderDay({ day: () => Promise.reject(unauthorized()) });

    await waitFor(() => expect(onUnauthenticated).toHaveBeenCalled());
    expect(result.current.error).toBe(null);
  });
});

describe('addManual', () => {
  it('shows the entry before the server answers', async () => {
    const pending = deferred<{ entry: ResolvedDayEntry }>();
    const { result } = renderDay({
      day: () => Promise.resolve(makeDay({ date: TODAY, entries: [], totals: { total: 0, min: 0, max: 0 } })),
      createEntry: () => pending.promise,
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.addManual({ kcal_likely: 350, slot: 'snack', note: 'Riegel' });
    });

    await waitFor(() => expect(result.current.day?.entries).toHaveLength(1));
    expect(result.current.day?.entries[0]).toMatchObject({ note: 'Riegel', kcal_likely: 350 });
    // A point estimate, so the day is 350 with no band around it.
    expect(result.current.day?.totals).toEqual({ total: 350, min: 350, max: 350 });
    expect(result.current.busy).toBe(true);

    await act(async () => {
      pending.resolve({ entry: makeEntry({ kcal_likely: 350 }) });
      await pending.promise;
    });
  });

  it('replaces the preview with the server’s own answer once it lands', async () => {
    const saved = makeDay({
      date: TODAY,
      entries: [makeEntry({ id: 77, note: 'Riegel', kcal_min: 350, kcal_likely: 350, kcal_max: 350 })],
      totals: { total: 350, min: 350, max: 350 },
    });
    let calls = 0;
    const { result, client } = renderDay({
      day: () => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? makeDay({ date: TODAY, entries: [], totals: { total: 0, min: 0, max: 0 } }) : saved,
        );
      },
      createEntry: () => Promise.resolve({ entry: saved.entries[0]! }),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.addManual({ kcal_likely: 350, note: 'Riegel' });
    });

    expect(result.current.day?.entries[0]?.id).toBe(77);
    expect(client.createdEntries).toEqual([
      { log_date: TODAY, source_type: 'manual', kcal_likely: 350, note: 'Riegel' },
    ]);
  });

  it('rolls the preview back when the write fails, and says so', async () => {
    const { result } = renderDay({
      day: () => Promise.resolve(makeDay({ date: TODAY, entries: [], totals: { total: 0, min: 0, max: 0 } })),
      createEntry: () => Promise.reject(offline()),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.addManual({ kcal_likely: 350 });
    });

    expect(result.current.day?.entries).toHaveLength(0);
    expect(result.current.day?.totals).toEqual({ total: 0, min: 0, max: 0 });
    expect(result.current.actionError).toBe('Keine Verbindung zum Server.');
  });

  it('sends the date being shown, not the date it is', async () => {
    const { result, client } = renderDay({
      createEntry: (input) => Promise.resolve({ entry: makeEntry({ log_date: input.log_date }) }),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => result.current.step(-1));
    await waitFor(() => expect(result.current.date).toBe('2026-08-19'));

    await act(async () => {
      await result.current.addManual({ kcal_likely: 100 });
    });

    expect(client.createdEntries[0]).toMatchObject({ log_date: '2026-08-19' });
  });
});

describe('patch', () => {
  it('re-centres an entry before the server answers, preserving the width', async () => {
    const pending = deferred<{ entry: ResolvedDayEntry }>();
    const day = twoEntryDay();
    const { result } = renderDay({
      day: () => Promise.resolve(day),
      patchEntry: () => pending.promise,
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.patch(day.entries[0]!.id, { kcal_likely: 1100 });
    });

    await waitFor(() =>
      expect(result.current.day?.entries[0]).toMatchObject({
        kcal_min: 800,
        kcal_likely: 1100,
        kcal_max: 1400,
      }),
    );

    await act(async () => {
      pending.resolve({ entry: day.entries[0]! });
      await pending.promise;
    });
  });

  it('takes an entry off the day when it is moved to another one', async () => {
    const day = twoEntryDay();
    const pending = deferred<{ entry: ResolvedDayEntry }>();
    const { result } = renderDay({ day: () => Promise.resolve(day), patchEntry: () => pending.promise });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.patch(day.entries[0]!.id, { log_date: '2026-08-19' });
    });

    await waitFor(() => expect(result.current.day?.entries).toHaveLength(1));

    await act(async () => {
      pending.resolve({ entry: day.entries[0]! });
      await pending.promise;
    });
  });

  it('runs without a preview when the outcome needs the server', async () => {
    const day = makeDay({
      date: TODAY,
      entries: [makeEntry({ source_type: 'meal', meal_id: 1, overridden: true, pinned: true })],
    });
    const pending = deferred<{ entry: ResolvedDayEntry }>();
    const { result } = renderDay({ day: () => Promise.resolve(day), patchEntry: () => pending.promise });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.patch(day.entries[0]!.id, { pinned: false });
    });

    // Unchanged, and visibly in flight rather than showing a guessed number.
    await waitFor(() => expect(result.current.pendingIds).toContain(day.entries[0]!.id));
    expect(result.current.day?.entries[0]?.kcal_likely).toBe(day.entries[0]!.kcal_likely);

    await act(async () => {
      pending.resolve({ entry: day.entries[0]! });
      await pending.promise;
    });
  });

  it('rolls back to the numbers that were there before', async () => {
    const day = twoEntryDay();
    const { result } = renderDay({
      day: () => Promise.resolve(day),
      patchEntry: () => Promise.reject(offline()),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.patch(day.entries[0]!.id, { kcal_likely: 1100 });
    });

    expect(result.current.day?.entries[0]?.kcal_likely).toBe(550);
    expect(result.current.day?.totals).toEqual({ total: 1100, min: 885, max: 1315 });
    expect(result.current.actionError).toBe('Keine Verbindung zum Server.');
  });

  it('sends only what it was given, so an untouched kcal writes no correction', async () => {
    const day = twoEntryDay();
    const { result, client } = renderDay({
      day: () => Promise.resolve(day),
      patchEntry: () => Promise.resolve({ entry: day.entries[0]! }),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.patch(day.entries[0]!.id, { slot: 'dinner' });
    });

    expect(client.patchedEntries).toEqual([{ id: day.entries[0]!.id, update: { slot: 'dinner' } }]);
  });
});

describe('remove', () => {
  it('takes the entry off the day at once and re-totals what is left', async () => {
    const day = twoEntryDay();
    const pending = deferred<{ ok: boolean }>();
    const { result } = renderDay({ day: () => Promise.resolve(day), deleteEntry: () => pending.promise });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.remove(day.entries[1]!.id);
    });

    await waitFor(() => expect(result.current.day?.entries).toHaveLength(1));
    expect(result.current.day?.totals).toEqual({ total: 550, min: 398, max: 702 });

    await act(async () => {
      pending.resolve({ ok: true });
      await pending.promise;
    });
  });

  it('puts it back when the delete fails', async () => {
    const day = twoEntryDay();
    const { result } = renderDay({
      day: () => Promise.resolve(day),
      deleteEntry: () => Promise.reject(offline()),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.remove(day.entries[1]!.id);
    });

    expect(result.current.day?.entries).toHaveLength(2);
    expect(result.current.actionError).toBe('Keine Verbindung zum Server.');
  });
});

describe('move', () => {
  it('reorders within the slot and sends the index the server will hand back', async () => {
    const day = twoEntryDay();
    const { result, client } = renderDay({
      day: () => Promise.resolve(day),
      patchEntry: () => Promise.resolve({ entry: day.entries[0]! }),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.move(day.entries[1]!.id, -1);
    });

    expect(client.patchedEntries).toEqual([{ id: day.entries[1]!.id, update: { position: 0 } }]);
  });

  it('does nothing at the ends of a group, without touching the server', async () => {
    const day = twoEntryDay();
    const { result, client } = renderDay({ day: () => Promise.resolve(day) });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.move(day.entries[0]!.id, -1);
    });

    expect(client.patchedEntries).toEqual([]);
    expect(result.current.actionError).toBe(null);
  });

  it('never changes the day total — order is not arithmetic', async () => {
    const day = twoEntryDay();
    const pending = deferred<{ entry: ResolvedDayEntry }>();
    const { result } = renderDay({ day: () => Promise.resolve(day), patchEntry: () => pending.promise });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.move(day.entries[1]!.id, -1);
    });

    await waitFor(() => expect(result.current.day?.entries[1]?.position).toBe(0));
    expect(result.current.day?.totals).toEqual({ total: 1100, min: 885, max: 1315 });

    await act(async () => {
      pending.resolve({ entry: day.entries[0]! });
      await pending.promise;
    });
  });
});

describe('repeatDay', () => {
  it('appends the source day and takes the answer as the new day', async () => {
    const copied = makeDay({
      date: TODAY,
      entries: [makeEntry({ label: 'Porridge' })],
      totals: { total: 500, min: 500, max: 500 },
    });
    const { result, client } = renderDay({ copyDay: () => Promise.resolve(copied) });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.repeatDay('2026-08-19');
    });

    expect(client.copiedDays).toEqual([{ date: TODAY, source: '2026-08-19' }]);
    expect(result.current.day?.entries).toHaveLength(1);
  });

  it('reports a failure rather than pretending the day was copied', async () => {
    const { result } = renderDay({ copyDay: () => Promise.reject(offline()) });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.repeatDay('2026-08-19');
    });

    expect(result.current.actionError).toBe('Keine Verbindung zum Server.');
  });
});

describe('failures in general', () => {
  it('hands a session lost mid-edit back to the gate', async () => {
    const day = twoEntryDay();
    const { result, onUnauthenticated } = renderDay({
      day: () => Promise.resolve(day),
      deleteEntry: () => Promise.reject(unauthorized()),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.remove(day.entries[0]!.id);
    });

    expect(onUnauthenticated).toHaveBeenCalled();
  });

  it('lets the message be dismissed', async () => {
    const day = twoEntryDay();
    const { result } = renderDay({
      day: () => Promise.resolve(day),
      deleteEntry: () => Promise.reject(offline()),
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.remove(day.entries[0]!.id);
    });
    expect(result.current.actionError).not.toBe(null);

    act(() => result.current.dismissActionError());
    expect(result.current.actionError).toBe(null);
  });

  it('runs one mutation at a time, so two rollbacks cannot fight', async () => {
    const day = twoEntryDay();
    const pending = deferred<{ ok: boolean }>();
    const { result, client } = renderDay({
      day: () => Promise.resolve(day),
      deleteEntry: () => pending.promise,
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      void result.current.remove(day.entries[0]!.id);
      void result.current.remove(day.entries[1]!.id);
    });

    await waitFor(() => expect(result.current.busy).toBe(true));
    expect(client.deletedEntries).toEqual([day.entries[0]!.id]);

    await act(async () => {
      pending.resolve({ ok: true });
      await pending.promise;
    });
  });
});
