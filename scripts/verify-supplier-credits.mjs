#!/usr/bin/env node
/**
 * Reproducible CLI verification script for supplier credit tracking using
 * synthetic purchase order and credit fixtures (no live treasury required).
 *
 * Usage:
 *   node scripts/verify-supplier-credits.mjs
 *   node scripts/verify-supplier-credits.mjs --format=json
 *   node scripts/verify-supplier-credits.mjs --treasury="Primary Treasury"
 */

import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  applySingleSupplierCredit,
  applySupplierCredits,
  buildPostCreditPaymentTemplates,
  DEFAULT_AGING_AS_OF_DATE,
  SYNTHETIC_CREDIT_APPLICATIONS,
  SYNTHETIC_PURCHASE_ORDERS,
  SYNTHETIC_SUPPLIER_CREDITS,
} from "../frontend/src/lib/proposalTemplates.ts";

function parseArgs(argv) {
  const opts = {
    format: "text",
    treasury: undefined,
    help: false,
  };

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg.startsWith("--format=")) {
      opts.format = arg.slice("--format=".length).toLowerCase();
    } else if (arg.startsWith("--treasury=")) {
      opts.treasury = arg.slice("--treasury=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function runSupplierCreditCheck(argv = []) {
  const opts = parseArgs(argv);

  if (opts.help) {
    return {
      help: true,
      output: [
        "Verify supplier credits and post-credit payment obligations",
        "",
        "Usage:",
        "  node scripts/verify-supplier-credits.mjs [options]",
        "",
        "Options:",
        "  --format=text|json    Output format (default: text)",
        "  --treasury=NAME       Filter displayed obligations to a treasury",
        "  --help, -h            Show this help",
      ].join("\n"),
    };
  }

  if (opts.format !== "text" && opts.format !== "json") {
    throw new Error(`Unsupported format "${opts.format}". Use text or json.`);
  }

  const applied = applySupplierCredits(
    SYNTHETIC_PURCHASE_ORDERS,
    SYNTHETIC_SUPPLIER_CREDITS,
    SYNTHETIC_CREDIT_APPLICATIONS,
  );
  if (!applied.ok) {
    throw new Error(`Unexpected fixture failure: ${applied.error}`);
  }

  const templatesResult = buildPostCreditPaymentTemplates(
    SYNTHETIC_PURCHASE_ORDERS,
    SYNTHETIC_SUPPLIER_CREDITS,
    SYNTHETIC_CREDIT_APPLICATIONS,
    { asOf: DEFAULT_AGING_AS_OF_DATE, treasury: opts.treasury },
  );
  if (!templatesResult.ok) {
    throw new Error(`Unexpected template failure: ${templatesResult.error}`);
  }

  // Edge case verification: credit reuse & below-zero protection
  const reuseCheck = applySingleSupplierCredit(
    SYNTHETIC_PURCHASE_ORDERS,
    applied.credits,
    "CRD-101",
    "PO-1003",
  );
  const crossTreasuryCheck = applySingleSupplierCredit(
    SYNTHETIC_PURCHASE_ORDERS,
    SYNTHETIC_SUPPLIER_CREDITS,
    "CRD-103",
    "PO-1001",
  );
  const belowZeroCheck = applySingleSupplierCredit(
    SYNTHETIC_PURCHASE_ORDERS,
    [
      {
        id: "CRD-EDGE-OVER",
        treasury: "Primary Treasury",
        supplierId: "sup-acme",
        supplierName: "Acme Cloud",
        token: "USDC",
        amount: "249.5000000",
        createdAt: "2026-06-15",
        reference: "CM-EDGE-OVER",
      },
    ],
    "CRD-EDGE-OVER",
    "PO-1002",
  );

  const payload = {
    appliedRecords: applied.appliedRecords.filter(
      (r) =>
        !opts.treasury ||
        r.treasury.toLowerCase() === opts.treasury.trim().toLowerCase(),
    ),
    postCreditTemplates: templatesResult.templates,
    guardrails: {
      creditReuseRejected: !reuseCheck.ok,
      crossTreasuryRejected: !crossTreasuryCheck.ok,
      belowZeroRejected: !belowZeroCheck.ok,
    },
  };

  if (opts.format === "json") {
    return { help: false, output: JSON.stringify(payload, null, 2), payload };
  }

  const lines = [
    "Applied Supplier Credits:",
    ...payload.appliedRecords.map(
      (r) =>
        `  - ${r.creditId} -> ${r.orderId} [${r.treasury}]: -${r.appliedAmount} ${r.token} (net payable: ${r.remainingOrderPayable} ${r.token})`,
    ),
    "",
    "Post-Credit Supplier Payment Templates:",
    ...payload.postCreditTemplates.map(
      (t) =>
        `  - ${t.treasury} | ${t.supplierName}: ${t.amount} ${t.token} (qty: ${t.quantity}; orders: ${t.orderIds.join(", ")})`,
    ),
    "",
    "Guardrails Verified:",
    `  - Reuse rejected: ${String(payload.guardrails.creditReuseRejected)}`,
    `  - Cross-treasury rejected: ${String(payload.guardrails.crossTreasuryRejected)}`,
    `  - Below-zero payable rejected: ${String(payload.guardrails.belowZeroRejected)}`,
  ];

  return { help: false, output: lines.join("\n"), payload };
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    const res = runSupplierCreditCheck(process.argv.slice(2));
    console.log(res.output);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
