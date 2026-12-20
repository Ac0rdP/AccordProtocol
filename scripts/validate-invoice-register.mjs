#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

function fail(message) {
  throw new Error(message);
}

function parseExactDecimal(value, label = "amount") {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    fail(`${label} must be a nonnegative decimal amount without separators.`);
  }
  const [whole, fraction = ""] = value.split(".");
  const normalizedFraction = fraction.replace(/0+$/, "");
  return { units: BigInt(whole + normalizedFraction), scale: normalizedFraction.length };
}

function formatExactDecimal(value) {
  const sign = value.units < 0n ? "-" : "";
  const abs = value.units < 0n ? -value.units : value.units;
  const digits = abs.toString().padStart(value.scale + 1, "0");
  if (value.scale === 0) return sign + digits;
  const whole = digits.slice(0, -value.scale);
  const fraction = digits.slice(-value.scale).replace(/0+$/, "");
  return sign + (fraction ? `${whole}.${fraction}` : whole);
}

function sub(a, b) {
  const scale = Math.max(a.scale, b.scale);
  return {
    units: a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

function mul(a, b) {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

// Join orders/deliveries/invoices by explicit orderId + lineId references.
// Reports price and quantity differences separately; ambiguous rows are unresolved.
export function matchInvoiceRegisterRows(treasuryId, orders, rows) {
  const scopedOrders = orders.filter((order) => order.treasuryId === treasuryId);
  const refCounts = new Map();
  for (const row of rows) {
    const key = `${row.orderId}\u0000${row.lineId}`;
    refCounts.set(key, (refCounts.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    const reasons = [];
    const base = {
      invoiceId: row.invoiceId ?? "",
      orderId: row.orderId ?? "",
      lineId: row.lineId ?? "",
      supplier: row.supplier ?? "",
      token: row.token ?? "",
    };

    for (const field of ["invoiceId", "supplier", "token", "orderId", "lineId", "quantity", "unitPrice"]) {
      if (typeof row[field] !== "string" || !row[field].trim()) reasons.push(`Missing ${field}.`);
    }

    let quantity = null;
    let unitPrice = null;
    if (row.quantity?.trim()) {
      try { quantity = parseExactDecimal(row.quantity, "quantity"); } catch { reasons.push("Invalid quantity."); }
    }
    if (row.unitPrice?.trim()) {
      try { unitPrice = parseExactDecimal(row.unitPrice, "unitPrice"); } catch { reasons.push("Invalid unit price."); }
    }

    const key = `${row.orderId}\u0000${row.lineId}`;
    if ((refCounts.get(key) ?? 0) > 1) {
      reasons.push("Ambiguous order/line reference: multiple invoice rows match the same order line.");
    }

    const matchingOrders = scopedOrders.filter((order) => order.id === row.orderId);
    if (matchingOrders.length === 0) reasons.push("Order reference not found for this treasury.");
    else if (matchingOrders.length > 1) reasons.push("Ambiguous order reference: multiple orders match.");

    const order = matchingOrders.length === 1 ? matchingOrders[0] : null;
    const line = order?.lines.find((candidate) => candidate.id === row.lineId) ?? null;
    if (order && !line) reasons.push("Line reference not found on the referenced order.");
    if (order && row.supplier !== order.supplier) reasons.push("Supplier does not match the referenced order.");
    if (order && row.token !== order.token) reasons.push("Token does not match the referenced order.");

    if (reasons.length > 0 || !order || !line || !quantity || !unitPrice) {
      return { ...base, status: "unresolved", reasons, quantityDifference: null, priceDifference: null, invoicedAmount: null };
    }

    const received = parseExactDecimal(order.receivedQuantities?.[line.id] ?? "0", "received quantity");
    return {
      ...base,
      status: "matched",
      reasons: [],
      quantityDifference: formatExactDecimal(sub(quantity, received)), // invoiced - received
      priceDifference: formatExactDecimal(sub(unitPrice, parseExactDecimal(line.unitPrice, "order unit price"))),
      invoicedAmount: formatExactDecimal(mul(quantity, unitPrice)),
    };
  });
}

function parseCsv(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.length > 0);
  if (lines.length === 0) fail("CSV is empty.");
  const parseLine = (line) => {
    const out = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else {
        if (ch === '"') quoted = true;
        else if (ch === ",") { out.push(cur); cur = ""; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const header = parseLine(lines[0]).map((h) => h.trim());
  const required = ["invoiceId", "supplier", "token", "orderId", "lineId", "quantity", "unitPrice"];
  for (const col of required) {
    if (!header.includes(col)) fail(`CSV header missing required column: ${col}`);
  }
  return lines.slice(1).map((line, idx) => {
    const values = parseLine(line);
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = values[i] ?? "";
    // basic row-shape validation
    for (const col of required) {
      if (typeof row[col] !== "string") fail(`Row ${idx + 2}: missing ${col}.`);
    }
    return row;
  });
}

export function validateInvoiceRegisterCsv(csvText) {
  // validates shape/required columns/decimal fields; returns parsed rows
  const rows = parseCsv(csvText);
  rows.forEach((row, idx) => {
    for (const field of ["invoiceId", "supplier", "token", "orderId", "lineId"]) {
      if (!row[field].trim()) fail(`Row ${idx + 2}: ${field} is required.`);
    }
    parseExactDecimal(row.quantity, `Row ${idx + 2} quantity`);
    parseExactDecimal(row.unitPrice, `Row ${idx + 2} unitPrice`);
  });
  return rows;
}

// Synthetic fixture (no live treasury access). Covers expected result + edge case.
export const SYNTHETIC_FIXTURE = {
  treasuryId: "treasury-demo",
  orders: [
    {
      id: "PO-001",
      treasuryId: "treasury-demo",
      supplier: "Example Office Supply",
      reference: "PO-DEMO-001",
      token: "USDC",
      lines: [
        { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.20" },
        { id: "pens", description: "Blue pens", quantity: "3", unitPrice: "1.10" },
      ],
      // partial delivery recorded: pens received 2 of 3
      receivedQuantities: { paper: "2.5", pens: "2" },
    },
  ],
  invoiceRows: [
    // Expected: matched, quantity diff +1 (invoiced 3, received 2), price diff +0.40
    { invoiceId: "INV-001", supplier: "Example Office Supply", token: "USDC", orderId: "PO-001", lineId: "pens", quantity: "3", unitPrice: "1.50" },
    // Edge case: ambiguous duplicate order/line reference -> unresolved, no guessing
    { invoiceId: "INV-002", supplier: "Example Office Supply", token: "USDC", orderId: "PO-001", lineId: "paper", quantity: "2.5", unitPrice: "4.20" },
    { invoiceId: "INV-003", supplier: "Example Office Supply", token: "USDC", orderId: "PO-001", lineId: "paper", quantity: "2.5", unitPrice: "4.20" },
  ],
};

function loadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function main(argv = process.argv.slice(2)) {
  const example = argv.includes("--example");
  const inputIdx = argv.indexOf("--input");
  const csvIdx = argv.indexOf("--csv");
  if (!example && inputIdx === -1 && csvIdx === -1) {
    console.error("Usage: node scripts/validate-invoice-register.mjs --example | --input <file.json> | --csv <register.csv> --orders <orders.json>");
    process.exit(2);
  }
  let input;
  if (example) {
    input = SYNTHETIC_FIXTURE;
  } else if (csvIdx !== -1) {
    const ordersIdx = argv.indexOf("--orders");
    const treasuryIdx = argv.indexOf("--treasury");
    if (ordersIdx === -1 || treasuryIdx === -1) fail("--csv requires --orders <orders.json> and --treasury <id>");
    const rows = validateInvoiceRegisterCsv(fs.readFileSync(path.resolve(argv[csvIdx + 1]), "utf8"));
    input = { treasuryId: argv[treasuryIdx + 1], orders: loadJson(path.resolve(argv[ordersIdx + 1])), invoiceRows: rows };
  } else {
    input = loadJson(path.resolve(argv[inputIdx + 1]));
  }
  const result = matchInvoiceRegisterRows(input.treasuryId, input.orders, input.invoiceRows);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
