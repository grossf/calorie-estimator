/**
 * UI copy, in the two locales `users.locale` allows.
 *
 * Nothing here comments on what was eaten, and there is no word for "over",
 * "budget", "streak" or "goal met" anywhere in it — spec §5 and design
 * principle 4. The most a screen says about an empty day is that it is empty.
 */

import type { Locale, Slot } from './api/types.ts';

export const DEFAULT_LOCALE: Locale = 'de';

/** BCP 47 tags for `Intl`. `en-GB` because the users are in Europe. */
export const LOCALE_TAGS: Record<Locale, string> = {
  de: 'de-DE',
  en: 'en-GB',
};

export interface Strings {
  appName: string;
  username: string;
  password: string;
  signIn: string;
  signingIn: string;
  signOut: string;
  invalidCredentials: string;
  offline: string;
  somethingWrong: string;
  retry: string;
  loading: string;
  today: string;
  previousDay: string;
  nextDay: string;
  emptyDay: string;
  target: string;
  untitled: string;
  slots: Record<Slot, string>;
  /** Entries with no slot. Rendered last, as an unsorted group. */
  noSlot: string;

  // --- Stage 10: editing ---------------------------------------------------
  addManual: string;
  repeatDay: string;
  repeatFrom: string;
  repeat: string;
  editEntry: string;
  newEntry: string;
  slotField: string;
  portionField: string;
  kcalField: string;
  noteField: string;
  dateField: string;
  pinField: string;
  /** What the pin means, said once, next to the checkbox. */
  pinHint: string;
  /** The badge on a pinned row in the list. Short, because it sits inline. */
  pinBadge: string;
  save: string;
  cancel: string;
  add: string;
  remove: string;
  moveUp: string;
  moveDown: string;
  dismiss: string;
  working: string;
}

export const STRINGS: Record<Locale, Strings> = {
  de: {
    appName: 'Kcal',
    username: 'Benutzername',
    password: 'Passwort',
    signIn: 'Anmelden',
    signingIn: 'Wird angemeldet …',
    signOut: 'Abmelden',
    invalidCredentials: 'Benutzername oder Passwort stimmt nicht.',
    offline: 'Keine Verbindung zum Server.',
    somethingWrong: 'Etwas ist schiefgelaufen.',
    retry: 'Erneut versuchen',
    loading: 'Lädt …',
    today: 'Heute',
    previousDay: 'Vorheriger Tag',
    nextDay: 'Nächster Tag',
    emptyDay: 'Nichts geloggt.',
    target: 'Ziel',
    untitled: 'Ohne Namen',
    slots: {
      breakfast: 'Frühstück',
      lunch: 'Mittag',
      dinner: 'Abend',
      snack: 'Snack',
    },
    noSlot: 'Sonstiges',

    addManual: 'kcal eintragen',
    repeatDay: 'Tag wiederholen',
    repeatFrom: 'Tag übernehmen von',
    repeat: 'Übernehmen',
    editEntry: 'Eintrag bearbeiten',
    newEntry: 'Neuer Eintrag',
    slotField: 'Mahlzeit',
    portionField: 'Portion',
    kcalField: 'kcal',
    noteField: 'Notiz',
    dateField: 'Datum',
    pinField: 'Festhalten',
    pinHint: 'Änderungen an der Mahlzeit wirken hier nicht mehr.',
    pinBadge: 'fix',
    save: 'Speichern',
    cancel: 'Abbrechen',
    add: 'Hinzufügen',
    remove: 'Löschen',
    moveUp: 'Nach oben',
    moveDown: 'Nach unten',
    dismiss: 'Schließen',
    working: 'Wird gespeichert …',
  },
  en: {
    appName: 'Kcal',
    username: 'Username',
    password: 'Password',
    signIn: 'Sign in',
    signingIn: 'Signing in …',
    signOut: 'Sign out',
    invalidCredentials: 'Username or password is wrong.',
    offline: 'Cannot reach the server.',
    somethingWrong: 'Something went wrong.',
    retry: 'Try again',
    loading: 'Loading …',
    today: 'Today',
    previousDay: 'Previous day',
    nextDay: 'Next day',
    emptyDay: 'Nothing logged.',
    target: 'Target',
    untitled: 'Untitled',
    slots: {
      breakfast: 'Breakfast',
      lunch: 'Lunch',
      dinner: 'Dinner',
      snack: 'Snack',
    },
    noSlot: 'Other',

    addManual: 'Add kcal',
    repeatDay: 'Repeat a day',
    repeatFrom: 'Copy from',
    repeat: 'Copy',
    editEntry: 'Edit entry',
    newEntry: 'New entry',
    slotField: 'Meal',
    portionField: 'Portion',
    kcalField: 'kcal',
    noteField: 'Note',
    dateField: 'Date',
    pinField: 'Pin',
    pinHint: 'Edits to the meal will no longer reach this entry.',
    pinBadge: 'pinned',
    save: 'Save',
    cancel: 'Cancel',
    add: 'Add',
    remove: 'Delete',
    moveUp: 'Move up',
    moveDown: 'Move down',
    dismiss: 'Dismiss',
    working: 'Saving …',
  },
};

export function stringsFor(locale: Locale): Strings {
  return STRINGS[locale];
}

/**
 * The order a day runs in, derived from the label record so a new slot cannot
 * be added to the type without landing here too.
 */
export const SLOT_ORDER = Object.keys(STRINGS.de.slots) as readonly Slot[];

export function slotLabel(slot: Slot | null, locale: Locale): string {
  const strings = stringsFor(locale);
  return slot === null ? strings.noSlot : strings.slots[slot];
}
