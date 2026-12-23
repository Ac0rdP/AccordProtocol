export type PurchaseOrderStatus =
  | "open"
  | "partially_fulfilled"
  | "closed"
  | "fulfilled"
  | "cancelled";

export type AgingBucket = "0-30" | "31-60" | "61-90" | "90+";

export type ExactDecimalInput = string | number | bigint;

export type PurchaseOrder = {
  id: string;
  /** Treasury identifier — supplier obligations are kept strictly separate per treasury. */
  treasury: string;
  supplierId: string;
  supplierName: string;
  token: string;
  /** Exact outstanding unit quantity. */
  quantity: ExactDecimalInput;
  /** Exact outstanding token obligation. */
  tokenAmount: ExactDecimalInput;
  /** Creation date or ISO-8601 UTC timestamp. */
  createdAt: string;
  status: PurchaseOrderStatus;
  description?: string;
};

export type AgedPurchaseOrder = PurchaseOrder & {
  ageDays: number;
  bucket: AgingBucket;
  exactQuantity: string;
  exactTokenAmount: string;
};

export type AgingBucketSummary = {
  bucket: AgingBucket;
  orderCount: number;
  /** Exact decimal sum of quantities across orders in this bucket. */
  totalQuantity: string;
  /** Exact decimal sum of token amounts across orders in this bucket. */
  totalTokenAmount: string;
  orders: AgedPurchaseOrder[];
};

export type SupplierAgingRecord = {
  treasury: string;
  supplierId: string;
  supplierName: string;
  token: string;
  orderCount: number;
  totalQuantity: string;
  totalTokenAmount: string;
  buckets: Record<AgingBucket, AgingBucketSummary>;
};

export type TokenAgingTotal = {
  orderCount: number;
  totalQuantity: string;
  totalTokenAmount: string;
};

export type TreasuryAgingSection = {
  treasury: string;
  openOrderCount: number;
  suppliers: SupplierAgingRecord[];
  totalsByToken: Record<string, TokenAgingTotal>;
};

export type OpenOrderAgingReport = {
  asOf: string;
  totalOpenOrders: number;
  excludedClosedOrders: number;
  excludedFutureOrders: number;
  treasuries: TreasuryAgingSection[];
  buckets: Record<AgingBucket, { orderCount: number }>;
};

export type AgingReportOptions = {
  /** Reference cutoff date/timestamp (defaults to DEFAULT_AGING_AS_OF_DATE for reproducible fixtures). */
  asOf?: string;
  /** Optional treasury filter (exact match, case-insensitive). */
  treasury?: string;
};

export type PaymentProposalTemplate = {
  treasury: string;
  supplierId: string;
  supplierName: string;
  token: string;
  amount: string;
  quantity: string;
  description: string;
  orderIds: string[];
  source: "off-chain-template";
};

export const AGING_BUCKETS: readonly AgingBucket[] = [
  "0-30",
  "31-60",
  "61-90",
  "90+",
];

export const DEFAULT_AGING_AS_OF_DATE = "2026-06-30";

const MS_PER_DAY = 86_400_000;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d+))?$/;

const OPEN_ORDER_STATUSES = new Set<PurchaseOrderStatus>([
  "open",
  "partially_fulfilled",
]);

type ParsedDecimal = {
  negative: boolean;
  scaled: bigint;
  scale: number;
};

/**
 * Parses an integer, bigint, or decimal string into exact scaled bigint units
 * without passing through IEEE-754 floating-point arithmetic.
 */
export function parseExactDecimal(value: ExactDecimalInput): ParsedDecimal {
  if (typeof value === "bigint") {
    return {
      negative: value < 0n,
      scaled: value < 0n ? -value : value,
      scale: 0,
    };
  }

  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid numeric decimal value: ${String(value)}`);
    }
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value.trim();
  } else {
    throw new Error("Unsupported decimal input type.");
  }

  const match = DECIMAL_RE.exec(raw);
  if (!match) {
    throw new Error(`Invalid exact decimal format: "${raw}"`);
  }

  const negative = Boolean(match[1]);
  const intPart = match[2];
  const fracPart = match[3] ?? "";
  const digits = BigInt(`${intPart}${fracPart}`);

  return {
    negative: negative && digits !== 0n,
    scaled: digits,
    scale: fracPart.length,
  };
}

/**
 * Formats an exact scaled bigint value back to a decimal string, preserving scale.
 */
export function formatExactDecimal(
  scaled: bigint,
  scale: number,
  negative = false,
): string {
  if (scaled === 0n) {
    return scale > 0 ? `0.${"0".repeat(scale)}` : "0";
  }

  const absStr = scaled.toString();
  const sign = negative ? "-" : "";
  if (scale === 0) {
    return `${sign}${absStr}`;
  }

  if (absStr.length <= scale) {
    const padded = absStr.padStart(scale, "0");
    return `${sign}0.${padded}`;
  }

  const splitAt = absStr.length - scale;
  return `${sign}${absStr.slice(0, splitAt)}.${absStr.slice(splitAt)}`;
}

/**
 * Sums exact quantities or token amounts using bigint arithmetic so precision is
 * preserved across arbitrary decimal scales.
 */
export function addExactDecimals(values: readonly ExactDecimalInput[]): string {
  if (values.length === 0) return "0";

  const parsed = values.map((v) => parseExactDecimal(v));
  let maxScale = 0;
  for (const item of parsed) {
    if (item.scale > maxScale) maxScale = item.scale;
  }

  let sum = 0n;
  for (const item of parsed) {
    const factor = 10n ** BigInt(maxScale - item.scale);
    const aligned = item.scaled * factor;
    sum += item.negative ? -aligned : aligned;
  }

  const negative = sum < 0n;
  return formatExactDecimal(negative ? -sum : sum, maxScale, negative);
}

/**
 * Validates and formats a single non-negative exact decimal value.
 */
function normalizeNonNegativeExact(
  value: ExactDecimalInput,
  fieldName: string,
): string {
  const parsed = parseExactDecimal(value);
  if (parsed.negative) {
    throw new Error(`${fieldName} cannot be negative.`);
  }
  return formatExactDecimal(parsed.scaled, parsed.scale, false);
}

/**
 * Parses either a strict YYYY-MM-DD calendar date (UTC midnight) or an ISO-8601
 * timestamp into epoch milliseconds.
 */
export function parseOrderTimestampMs(dateStr: string): number {
  const trimmed = dateStr.trim();
  if (ISO_DATE_ONLY_RE.test(trimmed)) {
    const [yearStr, monthStr, dayStr] = trimmed.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);

    const ms = Date.UTC(year, month - 1, day);
    const check = new Date(ms);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new Error(`Invalid calendar date: "${dateStr}"`);
    }
    return ms;
  }

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid timestamp: "${dateStr}"`);
  }
  return ms;
}

/**
 * Returns whole days elapsed between createdAt and asOf.
 */
export function calculateAgeDays(createdAt: string, asOf: string): number {
  const createdMs = parseOrderTimestampMs(createdAt);
  const asOfMs = parseOrderTimestampMs(asOf);
  return Math.floor((asOfMs - createdMs) / MS_PER_DAY);
}

/**
 * Maps elapsed days since creation onto aging buckets:
 * 0-30, 31-60, 61-90, and 90+ days.
 */
export function getAgingBucket(ageDays: number): AgingBucket {
  if (!Number.isFinite(ageDays) || ageDays < 0) {
    throw new Error(
      `Order age in days must be a non-negative number (received ${String(ageDays)}).`,
    );
  }
  if (ageDays <= 30) return "0-30";
  if (ageDays <= 60) return "31-60";
  if (ageDays <= 90) return "61-90";
  return "90+";
}

/**
 * Returns true only for open/outstanding purchase orders (excludes closed,
 * fulfilled, and cancelled orders).
 */
export function isOpenPurchaseOrder(order: PurchaseOrder): boolean {
  return OPEN_ORDER_STATUSES.has(order.status);
}

function createEmptyBucketMap(): Record<AgingBucket, AgingBucketSummary> {
  return {
    "0-30": {
      bucket: "0-30",
      orderCount: 0,
      totalQuantity: "0",
      totalTokenAmount: "0",
      orders: [],
    },
    "31-60": {
      bucket: "31-60",
      orderCount: 0,
      totalQuantity: "0",
      totalTokenAmount: "0",
      orders: [],
    },
    "61-90": {
      bucket: "61-90",
      orderCount: 0,
      totalQuantity: "0",
      totalTokenAmount: "0",
      orders: [],
    },
    "90+": {
      bucket: "90+",
      orderCount: 0,
      totalQuantity: "0",
      totalTokenAmount: "0",
      orders: [],
    },
  };
}

/**
 * Builds an open order aging report grouped strictly by treasury, supplier,
 * token, and aging bucket (days since creation).
 * Closed orders are excluded and exact quantities/token amounts are preserved.
 */
export function buildOpenOrderAgingReport(
  orders: readonly PurchaseOrder[],
  options: AgingReportOptions = {},
): OpenOrderAgingReport {
  const asOf = (options.asOf ?? DEFAULT_AGING_AS_OF_DATE).trim();
  parseOrderTimestampMs(asOf);
  const treasuryFilter = options.treasury?.trim().toLowerCase();

  let totalOpenOrders = 0;
  let excludedClosedOrders = 0;
  let excludedFutureOrders = 0;

  const globalBucketCounts: Record<AgingBucket, { orderCount: number }> = {
    "0-30": { orderCount: 0 },
    "31-60": { orderCount: 0 },
    "61-90": { orderCount: 0 },
    "90+": { orderCount: 0 },
  };

  const treasuryMap = new Map<
    string,
    {
      treasury: string;
      openOrderCount: number;
      supplierTokenMap: Map<string, SupplierAgingRecord>;
    }
  >();

  for (const order of orders) {
    const treasuryName = order.treasury.trim();
    if (!treasuryName) {
      throw new Error(`Purchase order "${order.id}" is missing a treasury.`);
    }
    if (treasuryFilter && treasuryName.toLowerCase() !== treasuryFilter) {
      continue;
    }

    if (!isOpenPurchaseOrder(order)) {
      excludedClosedOrders += 1;
      continue;
    }

    const ageDays = calculateAgeDays(order.createdAt, asOf);
    if (ageDays < 0) {
      excludedFutureOrders += 1;
      continue;
    }

    const bucket = getAgingBucket(ageDays);
    const exactQuantity = normalizeNonNegativeExact(
      order.quantity,
      `quantity on order ${order.id}`,
    );
    const exactTokenAmount = normalizeNonNegativeExact(
      order.tokenAmount,
      `tokenAmount on order ${order.id}`,
    );
    const token = order.token.trim().toUpperCase();

    const agedOrder: AgedPurchaseOrder = {
      ...order,
      treasury: treasuryName,
      token,
      ageDays,
      bucket,
      exactQuantity,
      exactTokenAmount,
    };

    totalOpenOrders += 1;
    globalBucketCounts[bucket].orderCount += 1;

    const treasuryKey = treasuryName.toLowerCase();
    let treasuryEntry = treasuryMap.get(treasuryKey);
    if (!treasuryEntry) {
      treasuryEntry = {
        treasury: treasuryName,
        openOrderCount: 0,
        supplierTokenMap: new Map(),
      };
      treasuryMap.set(treasuryKey, treasuryEntry);
    }
    treasuryEntry.openOrderCount += 1;

    const supplierKey = `${order.supplierId.trim().toLowerCase()}::${token}`;
    let supplierEntry = treasuryEntry.supplierTokenMap.get(supplierKey);
    if (!supplierEntry) {
      supplierEntry = {
        treasury: treasuryName,
        supplierId: order.supplierId.trim(),
        supplierName: order.supplierName.trim(),
        token,
        orderCount: 0,
        totalQuantity: "0",
        totalTokenAmount: "0",
        buckets: createEmptyBucketMap(),
      };
      treasuryEntry.supplierTokenMap.set(supplierKey, supplierEntry);
    }

    supplierEntry.buckets[bucket].orders.push(agedOrder);
  }

  const treasuries: TreasuryAgingSection[] = Array.from(treasuryMap.values())
    .sort((a, b) => a.treasury.localeCompare(b.treasury))
    .map((tEntry) => {
      const totalsByToken: Record<string, TokenAgingTotal> = {};
      const tokenOrderCollector = new Map<
        string,
        { quantities: string[]; amounts: string[]; count: number }
      >();

      const suppliers = Array.from(tEntry.supplierTokenMap.values())
        .map((supplier) => {
          const allQuantities: string[] = [];
          const allAmounts: string[] = [];
          let totalOrders = 0;

          for (const bucketKey of AGING_BUCKETS) {
            const bucketSummary = supplier.buckets[bucketKey];
            bucketSummary.orders.sort(
              (a, b) =>
                a.createdAt.localeCompare(b.createdAt) ||
                a.id.localeCompare(b.id),
            );
            bucketSummary.orderCount = bucketSummary.orders.length;
            bucketSummary.totalQuantity = addExactDecimals(
              bucketSummary.orders.map((o) => o.exactQuantity),
            );
            bucketSummary.totalTokenAmount = addExactDecimals(
              bucketSummary.orders.map((o) => o.exactTokenAmount),
            );

            totalOrders += bucketSummary.orderCount;
            for (const o of bucketSummary.orders) {
              allQuantities.push(o.exactQuantity);
              allAmounts.push(o.exactTokenAmount);
            }
          }

          supplier.orderCount = totalOrders;
          supplier.totalQuantity = addExactDecimals(allQuantities);
          supplier.totalTokenAmount = addExactDecimals(allAmounts);

          const tokenBucket = tokenOrderCollector.get(supplier.token) ?? {
            quantities: [],
            amounts: [],
            count: 0,
          };
          tokenBucket.count += totalOrders;
          tokenBucket.quantities.push(...allQuantities);
          tokenBucket.amounts.push(...allAmounts);
          tokenOrderCollector.set(supplier.token, tokenBucket);

          return supplier;
        })
        .sort(
          (a, b) =>
            a.supplierName.localeCompare(b.supplierName) ||
            a.token.localeCompare(b.token),
        );

      for (const [token, data] of Array.from(
        tokenOrderCollector.entries(),
      ).sort(([a], [b]) => a.localeCompare(b))) {
        totalsByToken[token] = {
          orderCount: data.count,
          totalQuantity: addExactDecimals(data.quantities),
          totalTokenAmount: addExactDecimals(data.amounts),
        };
      }

      return {
        treasury: tEntry.treasury,
        openOrderCount: tEntry.openOrderCount,
        suppliers,
        totalsByToken,
      };
    });

  return {
    asOf,
    totalOpenOrders,
    excludedClosedOrders,
    excludedFutureOrders,
    treasuries,
    buckets: globalBucketCounts,
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Exports an OpenOrderAgingReport as a CSV table with exact quantities and token amounts.
 */
export function exportAgingReportCsv(report: OpenOrderAgingReport): string {
  const headers = [
    "Treasury",
    "Supplier ID",
    "Supplier Name",
    "Token",
    "Bucket",
    "Order Count",
    "Total Quantity",
    "Total Token Amount",
  ];
  const lines = [headers.join(",")];

  for (const treasurySection of report.treasuries) {
    for (const supplier of treasurySection.suppliers) {
      for (const bucketKey of AGING_BUCKETS) {
        const bucket = supplier.buckets[bucketKey];
        if (bucket.orderCount === 0) continue;

        lines.push(
          [
            escapeCsvCell(treasurySection.treasury),
            escapeCsvCell(supplier.supplierId),
            escapeCsvCell(supplier.supplierName),
            escapeCsvCell(supplier.token),
            escapeCsvCell(`${bucketKey} days`),
            String(bucket.orderCount),
            escapeCsvCell(bucket.totalQuantity),
            escapeCsvCell(bucket.totalTokenAmount),
          ].join(","),
        );
      }
    }
  }

  return lines.join("\n");
}

/**
 * Builds off-chain payment proposal templates per (treasury, supplier, token)
 * from an aging report using exact summed quantities and token obligations.
 */
export function buildPaymentProposalTemplates(
  report: OpenOrderAgingReport,
): PaymentProposalTemplate[] {
  const templates: PaymentProposalTemplate[] = [];

  for (const treasurySection of report.treasuries) {
    for (const supplier of treasurySection.suppliers) {
      const orderIds: string[] = [];
      for (const bucketKey of AGING_BUCKETS) {
        for (const order of supplier.buckets[bucketKey].orders) {
          orderIds.push(order.id);
        }
      }

      templates.push({
        treasury: treasurySection.treasury,
        supplierId: supplier.supplierId,
        supplierName: supplier.supplierName,
        token: supplier.token,
        amount: supplier.totalTokenAmount,
        quantity: supplier.totalQuantity,
        description: `Supplier settlement for ${supplier.supplierName} (${orderIds.join(", ")})`,
        orderIds,
        source: "off-chain-template",
      });
    }
  }

  return templates;
}

/**
 * Synthetic purchase order fixtures covering multiple treasuries, exact decimal
 * quantities/amounts, every aging bucket boundary, and closed orders so
 * contributors can verify behavior without live treasury access.
 */
export const SYNTHETIC_PURCHASE_ORDERS: readonly PurchaseOrder[] = [
  {
    id: "PO-1001",
    treasury: "Primary Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    quantity: "3",
    tokenAmount: "1250.5000001",
    createdAt: "2026-06-30", // 0 days as of 2026-06-30 -> 0-30
    status: "open",
    description: "Dedicated validator nodes (current cycle)",
  },
  {
    id: "PO-1002",
    treasury: "Primary Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    quantity: "2",
    tokenAmount: "249.4999999",
    createdAt: "2026-05-31", // 30 days as of 2026-06-30 -> 0-30 boundary
    status: "partially_fulfilled",
    description: "Archive RPC capacity top-up",
  },
  {
    id: "PO-1003",
    treasury: "Primary Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    quantity: "1",
    tokenAmount: "800.0000000",
    createdAt: "2026-05-30", // 31 days as of 2026-06-30 -> 31-60 boundary
    status: "open",
    description: "Staging cluster provisioning",
  },
  {
    id: "PO-1004",
    treasury: "Primary Treasury",
    supplierId: "sup-ledger-audit",
    supplierName: "Ledger Audit Co",
    token: "XLM",
    quantity: "5",
    tokenAmount: "14500.25",
    createdAt: "2026-05-01", // 60 days as of 2026-06-30 -> 31-60 boundary
    status: "open",
    description: "Contract security review retainer",
  },
  {
    id: "PO-1005",
    treasury: "Primary Treasury",
    supplierId: "sup-ledger-audit",
    supplierName: "Ledger Audit Co",
    token: "XLM",
    quantity: "4",
    tokenAmount: "5499.75",
    createdAt: "2026-04-30", // 61 days as of 2026-06-30 -> 61-90 boundary
    status: "open",
    description: "Formal verification milestone",
  },
  {
    id: "PO-1006",
    treasury: "Primary Treasury",
    supplierId: "sup-horizon-ops",
    supplierName: "Horizon Ops",
    token: "USDC",
    quantity: "10",
    tokenAmount: "4200.00",
    createdAt: "2026-04-01", // 90 days as of 2026-06-30 -> 61-90 boundary
    status: "open",
    description: "Telemetry hardware batch",
  },
  {
    id: "PO-1007",
    treasury: "Primary Treasury",
    supplierId: "sup-horizon-ops",
    supplierName: "Horizon Ops",
    token: "USDC",
    quantity: "1",
    tokenAmount: "950.125",
    createdAt: "2026-03-31", // 91 days as of 2026-06-30 -> 90+ boundary
    status: "open",
    description: "Legacy rack maintenance",
  },
  {
    id: "PO-1008",
    treasury: "Primary Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    quantity: "99",
    tokenAmount: "99999.00",
    createdAt: "2026-02-01",
    status: "closed",
    description: "Already settled Q1 invoice (must be excluded)",
  },
  {
    id: "PO-2001",
    treasury: "R&D Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    quantity: "4",
    tokenAmount: "3100.75",
    createdAt: "2026-05-15", // 46 days -> 31-60 in R&D Treasury (isolated from Primary)
    status: "open",
    description: "Prototype GPU sandbox",
  },
];
