// Token Launch Radar — entrypoint.
//
// Reads the sealed snapshot, ranks the pre-token protocols by the model in
// lib/model.ts, and writes the board, the dashboard data, the dashboard and
// screenshots, and the dossier to the output directory. Deterministic: the
// same snapshot always produces the same bytes.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";
import { buildBoard } from "./lib/model.ts";
import type { Snapshot } from "./lib/model.ts";

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]): { input: string; output: string | null } {
  let input = "/input/snapshot.json";
  let output: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && argv[i + 1]) input = argv[++i];
    else if (argv[i] === "--output" && argv[i + 1]) output = argv[++i];
  }
  return { input, output };
}

function copyTree(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
}

function main(): void {
  const { input, output } = parseArgs(process.argv.slice(2));
  const outDir = output || process.env.MAKEFUN_OUTPUT_DIR || "/output";
  const snapshot = JSON.parse(readFileSync(input, "utf8")) as Snapshot;
  const { rows, live } = buildBoard(snapshot);

  const board = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    rows,
  };

  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, "dashboard"), { recursive: true });
  mkdirSync(join(outDir, "screenshots"), { recursive: true });

  // Board.
  writeFileSync(join(outDir, "board.json"), JSON.stringify(board, null, 2) + "\n", "utf8");

  // Dashboard data: the board plus the live-token comparison set, as one
  // deterministic JS file the page reads from window.TOKEN_RADAR_DATA.
  const data = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    count: rows.length,
    watchlist_count: snapshot.watchlist.length,
    rows,
    live,
  };
  writeFileSync(
    join(outDir, "data.js"),
    "window.TOKEN_RADAR_DATA = " + JSON.stringify(data) + ";\n",
    "utf8",
  );

  // Dashboard + screenshots, copied verbatim from the repository.
  copyTree(join(here, "dashboard"), join(outDir, "dashboard"));
  if (existsSync(join(here, "screenshots"))) {
    copyTree(join(here, "screenshots"), join(outDir, "screenshots"));
  }

  // Dossier: byte-for-byte what the vendor library writes.
  const dossier = buildDossier(resolve(outDir), {
    text_max_bytes: 65536,
    screenshots: { max: 4, max_bytes: 524288 },
    dashboard: { max_files: 400, max_bytes: 4194304 },
  });
  writeFileSync(join(outDir, "dossier.json"), dossier);

  console.log(`token-radar: ${rows.length} rows, ${live.length} live comparisons -> ${outDir}`);
}

main();
