/**
 * Everything the Today screen knows about the day it is showing: which date,
 * what is on it, and the five ways it can change.
 *
 * The mutation shape is the same every time (plan Stage 10, "optimistic updates
 * with rollback on error"):
 *
 *   1. snapshot the day,
 *   2. show the preview `day.ts` computed, if it could compute one,
 *   3. write,
 *   4. **refetch** — the server is the truth, and it renumbers positions,
 *      rewrites macros and may have written a correction row,
 *   5. on failure, put the snapshot back and say what went wrong.
 *
 * Step 4 is what makes step 2 safe to keep simple. A preview only has to be
 * right for one round trip on a LAN, so where it cannot be right at all — an
 * unpin, a cleared override — there is simply no preview and the row shows as
 * pending instead.
 *
 * The date lives here rather than on the screen because every mutation names it
 * explicitly: the client owns "today" and the server has no clock (spec §3).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  appendEntry,
  draftManualEntry,
  optimisticPatch,
  removeEntry,
  reorderInSlot,
} from './day.ts';
import { addLogDays } from './dates.ts';
import { errorMessage } from './errors.ts';
import { isUnauthorized, type ApiClient } from './api/client.ts';
import type { ApiDay, EntryUpdate, Locale, LogDate, ManualEntryInput, Slot } from './api/types.ts';

export type DayStatus = 'loading' | 'ready' | 'error';

/** What the manual-kcal form collects. The date and `source_type` are ours. */
export interface ManualEntryDraft {
  kcal_likely: number;
  slot?: Slot | null;
  note?: string | null;
}

export interface UseDayOptions {
  client: ApiClient;
  /** The date the client decided is today. Never derived below this point. */
  today: LogDate;
  locale: Locale;
  onUnauthenticated: () => void;
}

export interface DayController {
  date: LogDate;
  today: LogDate;
  day: ApiDay | null;
  status: DayStatus;
  /** The day could not be loaded. The screen offers a retry. */
  error: string | null;
  /** A write failed and was rolled back. Dismissible; the day is still readable. */
  actionError: string | null;
  busy: boolean;
  /** Entries with a write in flight that had no preview to show. */
  pendingIds: readonly number[];

  goTo: (date: LogDate) => void;
  step: (delta: number) => void;
  reload: () => void;
  dismissActionError: () => void;

  addManual: (draft: ManualEntryDraft) => Promise<void>;
  patch: (id: number, update: EntryUpdate) => Promise<void>;
  remove: (id: number) => Promise<void>;
  /** Swap an entry with its neighbour inside its own slot. */
  move: (id: number, delta: number) => Promise<void>;
  repeatDay: (source: LogDate) => Promise<void>;
}

export function useDay({ client, today, locale, onUnauthenticated }: UseDayOptions): DayController {
  const [date, setDate] = useState<LogDate>(today);
  const [day, setDay] = useState<ApiDay | null>(null);
  const [status, setStatus] = useState<DayStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingIds, setPendingIds] = useState<readonly number[]>([]);
  const [attempt, setAttempt] = useState(0);

  // Held in a ref so a parent passing an inline arrow cannot restart the fetch
  // effect on every render.
  const onUnauthenticatedRef = useRef(onUnauthenticated);
  onUnauthenticatedRef.current = onUnauthenticated;

  // `busy` is also a ref: two taps in the same tick would both read the same
  // stale state value, and the second must not start a write whose rollback
  // would restore a snapshot taken mid-flight.
  const busyRef = useRef(false);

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

  /**
   * One write, previewed and then reconciled.
   *
   * `preview` returns the day to show while the request is in flight, or null
   * when the outcome is not knowable here — in which case `pending` names the
   * entry so the row can show as in flight instead.
   */
  const mutate = useCallback(
    async (
      run: () => Promise<ApiDay | void>,
      options: { preview?: (current: ApiDay) => ApiDay | null; pending?: number } = {},
    ): Promise<void> => {
      const snapshot = day;
      if (snapshot === null || busyRef.current) return;

      busyRef.current = true;
      setBusy(true);
      setActionError(null);

      const previewed = options.preview?.(snapshot) ?? null;
      if (previewed !== null) setDay(previewed);
      if (previewed === null && options.pending !== undefined) setPendingIds([options.pending]);

      try {
        // The response may already be a whole day (`copy-from`); otherwise ask
        // for one. Either way the screen ends on the server's numbers, not ours.
        const answered = await run();
        setDay(answered ?? (await client.getDay(date)));
      } catch (caught) {
        setDay(snapshot);
        if (isUnauthorized(caught)) {
          onUnauthenticatedRef.current();
        } else {
          setActionError(errorMessage(caught, locale));
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
        setPendingIds([]);
      }
    },
    [client, date, day, locale],
  );

  const addManual = useCallback(
    async (draft: ManualEntryDraft): Promise<void> => {
      const input: ManualEntryInput = {
        log_date: date,
        source_type: 'manual',
        kcal_likely: draft.kcal_likely,
        ...(draft.slot === undefined ? {} : { slot: draft.slot }),
        ...(draft.note === undefined ? {} : { note: draft.note }),
      };

      await mutate(
        async () => {
          await client.createEntry(input);
        },
        { preview: (current) => appendEntry(current, draftManualEntry(current, input)) },
      );
    },
    [client, date, mutate],
  );

  const patch = useCallback(
    async (id: number, update: EntryUpdate): Promise<void> => {
      await mutate(
        async () => {
          await client.patchEntry(id, update);
        },
        { preview: (current) => optimisticPatch(current, id, update), pending: id },
      );
    },
    [client, mutate],
  );

  const remove = useCallback(
    async (id: number): Promise<void> => {
      await mutate(
        async () => {
          await client.deleteEntry(id);
        },
        { preview: (current) => removeEntry(current, id) },
      );
    },
    [client, mutate],
  );

  const move = useCallback(
    async (id: number, delta: number): Promise<void> => {
      // Worked out before anything is sent: at the end of a group there is no
      // move to make, and asking the server to confirm that would be noise.
      const moved = day === null ? null : reorderInSlot(day, id, delta);
      if (moved === null) return;

      await mutate(
        async () => {
          await client.patchEntry(id, { position: moved.position });
        },
        { preview: () => moved.day },
      );
    },
    [client, day, mutate],
  );

  const repeatDay = useCallback(
    async (source: LogDate): Promise<void> => {
      // `copy-from` answers with the whole day, so there is nothing to refetch.
      await mutate(() => client.copyDay(date, source));
    },
    [client, date, mutate],
  );

  const step = useCallback((delta: number) => {
    setDate((current) => addLogDays(current, delta));
    setActionError(null);
  }, []);

  const goTo = useCallback((next: LogDate) => {
    setDate(next);
    setActionError(null);
  }, []);

  const reload = useCallback(() => {
    setAttempt((count) => count + 1);
  }, []);

  const dismissActionError = useCallback(() => {
    setActionError(null);
  }, []);

  return {
    date,
    today,
    day,
    status,
    error,
    actionError,
    busy,
    pendingIds,
    goTo,
    step,
    reload,
    dismissActionError,
    addManual,
    patch,
    remove,
    move,
    repeatDay,
  };
}
