// Print the roster grid's and the shift detail's PostgREST select strings, read
// from the app source so the bench's read load always matches what ships.
//   node scripts/bench/extract-selects.mjs  ->  {"list": "...", "detail": "..."}
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../src/modules/rosters/api/shifts.queries.ts', import.meta.url), 'utf8');

function constString(name) {
  const m = src.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``));
  if (!m) throw new Error(`${name} not found in shifts.queries.ts`);
  return m[1].replace(/\s+/g, '');
}

process.stdout.write(JSON.stringify({ list: constString('SHIFT_SELECT'), detail: constString('SHIFT_DETAIL_SELECT') }));
