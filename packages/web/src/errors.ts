/**
 * Turning a failed request into something to read.
 *
 * The server's `message` is written for a log, in English, and is never
 * load-bearing (`errors.ts` on the server side says so). The frontend branches
 * on `code` and shows its own localised sentence.
 */

import { ApiClientError } from './api/client.ts';
import { stringsFor } from './strings.ts';
import type { Locale } from './api/types.ts';

export function errorMessage(error: unknown, locale: Locale): string {
  const strings = stringsFor(locale);

  if (error instanceof ApiClientError) {
    if (error.isOffline) return strings.offline;
    if (error.code === 'invalid_credentials') return strings.invalidCredentials;
  }

  return strings.somethingWrong;
}
