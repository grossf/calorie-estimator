/**
 * Prints the worked five-item example from spec §2.
 *
 * The point of this script is the last line: the day's band must come out
 * *wider* than any single item's band. Under the old /6 divisor it came out
 * narrower, which is the bug decision 2 exists to prevent.
 *
 * Run: npm run demo -w @kcal/core
 */

import { CORRELATION_FACTOR, RANGE_TO_SD_DIVISOR, combineDay, pert } from './kcal.ts';
import type { KcalRange } from './types.ts';

const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');
const band = (r: { min: number; max: number }): number => r.max - r.min;

const items: KcalRange[] = Array.from({ length: 5 }, () => ({ min: 400, likely: 550, max: 700 }));

console.log(`RANGE_TO_SD_DIVISOR = ${RANGE_TO_SD_DIVISOR}   CORRELATION_FACTOR = ${CORRELATION_FACTOR}`);
console.log('');
console.log('Items');
for (const [i, item] of items.entries()) {
  const { mean, sd } = pert(item);
  console.log(
    `  ${i + 1}. ${fmt(item.likely)} kcal (${fmt(item.min)}-${fmt(item.max)})` +
      `   mean ${mean.toFixed(1)}  sd ${sd.toFixed(2)}  band ${fmt(band(item))}`,
  );
}

const day = combineDay(items);
const widest = Math.max(...items.map(band));

console.log('');
console.log(`Day    ~${fmt(day.total)} kcal (${fmt(day.min)}-${fmt(day.max)})`);
console.log(`       mean ${day.mean.toFixed(1)}  sd ${day.sd.toFixed(2)}  band ${fmt(band(day))}`);
console.log('');
console.log(`Widest single item band: ${fmt(widest)}`);
console.log(`Day band:                ${fmt(band(day))}`);
console.log(
  band(day) > widest
    ? '=> day band is wider than any single item. Correct.'
    : '=> DAY BAND IS NARROWER THAN AN ITEM. The /6 bug is back.',
);

// What the rejected divisor would have produced, for contrast.
const naiveSd = Math.sqrt(items.length * (300 / 6) ** 2) * CORRELATION_FACTOR;
console.log('');
console.log(
  `With the classic /6 divisor this day would read ` +
    `${fmt(day.mean - naiveSd)}-${fmt(day.mean + naiveSd)} ` +
    `(band ${fmt(2 * naiveSd)}) — narrower than one item.`,
);
