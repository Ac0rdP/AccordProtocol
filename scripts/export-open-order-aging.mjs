#!/usr/bin/env node
/**
 * Export an open purchase order aging report using synthetic fixtures or a JSON
 * input file, keeping supplier records isolated by treasury and preserving
 * exact quantities and token amounts.
 *
 * Usage:
 *   node scripts/export-open-order-aging.mjs
 *   node scripts/export-open-order-aging.mjs --format=json --as-of=2026-06-30
 *   node scripts/export-open-order-aging.mjs --treasury="Primary Treasury" --format=csv
 *   node scripts/export-open-order-aging.mjs --input=orders.json --out=aging.csv
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildOpenOrderAgingReport,
  DEFAULT_AGING_AS_OF_DATE,
  exportAgingReportCsv,
  SYNTHETIC_PURCHASE_ORDERS,
} from "../frontend/src/lib/proposalTemplates.ts";

function parseArgs(argv) {
  const opts = {
    format: "csv",
    asOf: DEFAULT_AGING_AS_OF_DATE,
    treasury: undefined,
    input: undefined,
    out: undefined,
    help: false,
  };

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg.startsWith("--format=")) {
      opts.format = arg.slice("--format=".length).toLowerCase();
    } else if (arg.startsWith("--as-of=")) {
      opts.asOf = arg.slice("--as-of=".length);
    } else if (arg.startsWith("--treasury=")) {
      opts.treasury = arg.slice("--treasury=".length);
    } else if (arg.startsWith("--input=")) {
      opts.input = arg.slice("--input=".length);
    } else if (arg.startsWith("--out=")) {
      opts.out = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

export function runAgingExport(argv = []) {
  const opts = parseArgs(argv);

  if (opts.help) {
    return {
      help: true,
      output: [
        "Export open purchase order aging report",
        "",
        "Usage:",
        "  node scripts/export-open-order-aging.mjs [options]",
        "",
        "Options:",
        "  --format=csv|json     Output format (default: csv)",
        `  --as-of=YYYY-MM-DD    Reference date (default: ${DEFAULT_AGING_AS_OF_DATE})`,
        "  --treasury=NAME       Filter to a single treasury",
        "  --input=FILE          Optional JSON array of PurchaseOrder objects",
        "  --out=FILE            Write output to FILE instead of stdout",
        "  --help, -h            Show this help",
      ].join("\n"),
    };
  }

  if (opts.format !== "csv" && opts.format !== "json") {
    throw new Error(`Unsupported format "${opts.format}". Use csv or json.`);
  }

  const orders = opts.input
    ? JSON.parse(fs.readFileSync(path.resolve(opts.input), "utf8"))
    : SYNTHETIC_PURCHASE_ORDERS;

  const report = buildOpenOrderAgingReport(orders, {
    asOf: opts.asOf,
    treasury: opts.treasury,
  });

  const output =
    opts.format === "json"
      ? JSON.stringify(report, null, 2)
      : exportAgingReportCsv(report);

  if (opts.out) {
    fs.writeFileSync(path.resolve(opts.out), `${output}\n`, "utf8");
  }

  return { help: false, report, output };
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    const result = runAgingExport(process.argv.slice(2));
    if (result.help || !process.argv.some((a) => a.startsWith("--out="))) {
      console.log(result.output);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
