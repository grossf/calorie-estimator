/**
 * Print one resolved day. The CLI counterpart of `GET /api/days/:date`, and the
 * Stage 2 verify step.
 *
 * The date is an argument, never a default from the clock — the server has no
 * concept of "now", and neither does this script.
 *
 * Run: npm run show-day 2026-08-20 [--user felix]
 */

import { pathToFileURL } from 'node:url';

import { openDatabase, resolveDatabasePath } from './db/connect.ts';
import { schemaVersion } from './db/migrate.ts';
import { getUserByUsername } from './repositories/users.ts';
import { resolveDay, type ResolvedDay } from './resolve-day.ts';
import { SEED_USERNAME } from './seed.ts';

const kcal = (n: number): string => Math.round(n).toLocaleString('en-US');
const grams = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('en-US');

function formatEntry(entry: ResolvedDay['entries'][number]): string {
  const name = entry.label ?? entry.note ?? '(manual)';
  const portion = entry.portion === 1 ? '' : ` ×${entry.portion}`;
  const range =
    entry.kcal_min === entry.kcal_max
      ? `${kcal(entry.kcal_likely)} kcal`
      : `${kcal(entry.kcal_likely)} kcal (${kcal(entry.kcal_min)}–${kcal(entry.kcal_max)})`;
  const flags = [entry.pinned ? 'pinned' : null, entry.source_type].filter(Boolean).join(', ');

  return `  ${(entry.slot ?? '—').padEnd(10)} ${(name + portion).padEnd(28)} ${range.padStart(28)}   [${flags}]`;
}

export function formatDay(day: ResolvedDay, target: number | null): string {
  const lines: string[] = [`${day.date}`, ''];

  if (day.entries.length === 0) {
    lines.push('  (nothing logged)');
  } else {
    for (const entry of day.entries) lines.push(formatEntry(entry));
  }

  lines.push('');
  lines.push(`  ≈${kcal(day.totals.total)} kcal (${kcal(day.totals.min)}–${kcal(day.totals.max)})`);

  const { proteinG, carbsG, fatG, coveredKcal, totalKcal } = day.macros;
  if (coveredKcal > 0) {
    const coverage =
      coveredKcal === totalKcal
        ? ''
        : `   (covers ${kcal(coveredKcal)} of ${kcal(totalKcal)} kcal)`;
    lines.push(`  P ${grams(proteinG)} · C ${grams(carbsG)} · F ${grams(fatG)} g${coverage}`);
  }

  if (target != null) lines.push(`  target ${kcal(target)} kcal`);

  return lines.join('\n');
}

function main(argv: readonly string[]): void {
  const args = [...argv];
  const userIndex = args.indexOf('--user');
  let username = SEED_USERNAME;
  if (userIndex !== -1) {
    username = args[userIndex + 1] ?? username;
    args.splice(userIndex, 2);
  }

  const date = args[0];
  if (date == null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    console.error('usage: npm run show-day <YYYY-MM-DD> [--user <username>]');
    process.exitCode = 1;
    return;
  }

  const path = resolveDatabasePath();
  const db = openDatabase(path);
  try {
    if (schemaVersion(db) === 0) {
      console.error(`${path} has no schema yet — run 'npm run seed' first`);
      process.exitCode = 1;
      return;
    }

    const user = getUserByUsername(db, username);
    if (user == null) {
      console.error(`no user '${username}' in ${path}`);
      process.exitCode = 1;
      return;
    }

    console.log(formatDay(resolveDay(db, user.id, date), user.daily_target_kcal));
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
