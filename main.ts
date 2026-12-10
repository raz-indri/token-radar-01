// Token Radar v2 entrypoint.
//
// Reads the sealed snapshot, fits the value + odds models in lib/radar.ts,
// writes the ranked board (all 758 protocols, lanes separated), the
// dashboard data script, copies dashboard/ and screenshots/, and seals the
// dossier with the kit's own buildDossier. Deterministic: same snapshot in,
// same bytes out. No network, Node standard library only.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardRows, buildRadar, dataScript, parseSnapshot } from './lib/radar.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = dirname(fileURLToPath(import.meta.url));

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const inputPath = arg('input', '/input/snapshot.json');
const outDir = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
const radar = buildRadar(snapshot);

// The output directory is mounted by the grader: create it if absent, never
// remove or chmod the directory itself, and make every file world-readable.
mkdirSync(outDir, { recursive: true });

function writeOut(name: string, data: string | Uint8Array): void {
  const path = join(outDir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  chmodSync(path, 0o644);
}

function copyTree(from: string, to: string): string[] {
  const copied: string[] = [];
  if (!existsSync(from)) return copied;
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from).sort()) {
    const src = join(from, name);
    const dst = join(to, name);
    if (statSync(src).isDirectory()) {
      copied.push(...copyTree(src, dst));
    } else {
      copyFileSync(src, dst);
      chmodSync(dst, 0o644);
      copied.push(dst);
    }
  }
  return copied;
}

writeOut('board.json', `${JSON.stringify({ rows: boardRows(radar) })}\n`);
writeOut('data.js', dataScript(radar));
const dashFiles = copyTree(join(here, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyTree(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3 || shots.length > 4) {
  process.stderr.write(`token radar v2: screenshots/ holds ${shots.length} images; the gate wants 3-4\n`);
}

// Dossier last: the scorer rebuilds it from this output and compares bytes.
writeOut('dossier.json', buildDossier(outDir, {
  text_max_bytes: 65536,
  screenshots: { max: 8, max_bytes: 512 * 1024 },
  dashboard: { max_files: 400, max_bytes: 4 * 1024 * 1024 },
}));

const v = radar.validation;
process.stdout.write(
  `token radar v2: ${radar.total} protocols accounted for ` +
  `(${radar.laneCounts.watchlist} watchlist, ${radar.laneCounts.pretoken} pre-token, ` +
  `${radar.laneCounts.excluded} excluded-type, ${radar.laneCounts.traded} traded)\n` +
  `token radar v2: fitted on ${v.comps} comps, LOO median error x${v.loo.medianFactor.toFixed(2)} ` +
  `(hand multiple x${v.baselineHandMultiple.medianFactor.toFixed(2)}, placebo x${v.placebo.medianFactor.toFixed(2)})\n` +
  `token radar v2: wrote board.json (${radar.rows.length} rows), data.js, dashboard (${dashFiles.length} files), ` +
  `screenshots (${shots.length}), dossier.json\n`,
);
