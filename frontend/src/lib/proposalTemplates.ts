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

function alignExactDecimals(
  a: ExactDecimalInput,
  b: ExactDecimalInput,
): { aVal: bigint; bVal: bigint; scale: number } {
  const parsedA = parseExactDecimal(a);
  const parsedB = parseExactDecimal(b);
  const scale = Math.max(parsedA.scale, parsedB.scale);

  const aFactor = 10n ** BigInt(scale - parsedA.scale);
  const bFactor = 10n ** BigInt(scale - parsedB.scale);

  const aAbs = parsedA.scaled * aFactor;
  const bAbs = parsedB.scaled * bFactor;

  return {
    aVal: parsedA.negative ? -aAbs : aAbs,
    bVal: parsedB.negative ? -bAbs : bAbs,
/**
 * Field values a template can carry. Shared across the proposal and
 * recurring-payment creation modals so a template saved in one is loadable
 * in the other — each modal just reads the fields it understands.
 */
export type ProposalTemplateFields = {
  recipient?: string;
  amount?: string;
  token?: string;
  description?: string;
  category?: string;
  kind?: string;
  interval?: string;
  cliff?: string;
  endDate?: string;
  cap?: string;
};

export type ProposalTemplate = {
  id: string;
  name: string;
  fields: ProposalTemplateFields;
  createdAt: string;
  updatedAt: string;
};

const TEMPLATES_KEY = "accord_proposal_templates";

export function getProposalTemplates(): ProposalTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function persist(templates: ProposalTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    // localStorage might be unavailable or throw in restricted environments
  }
}

export function saveProposalTemplate(name: string, fields: ProposalTemplateFields): ProposalTemplate {
  const now = new Date().toISOString();
  const template: ProposalTemplate = {
    id: `template-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    fields,
    createdAt: now,
    updatedAt: now,
  };
  persist([...getProposalTemplates(), template]);
  return template;
}

export function renameProposalTemplate(id: string, name: string): void {
  persist(
    getProposalTemplates().map((t) =>
      t.id === id ? { ...t, name, updatedAt: new Date().toISOString() } : t
    )
  );
}

export function deleteProposalTemplate(id: string): void {
  persist(getProposalTemplates().filter((t) => t.id !== id));
}

export type PurchaseOrderLine = {
  id: string;
  description: string;
  quantity: string;
  unitPrice: string;
};

export type PurchaseOrderDraftInput = {
  supplier: string;
  reference: string;
  token: string;
  lines: PurchaseOrderLine[];
};

export type PurchaseOrderCorrection = {
  lineId: string;
  fromQuantity: string;
  toQuantity: string;
  reason: string;
  changedAt: string;
};

export type PurchaseOrderDraft = PurchaseOrderDraftInput & {
  id: string;
  treasuryId: string;
  total: string;
  receivedQuantities: Record<string, string>;
  corrections: PurchaseOrderCorrection[];
  createdAt: string;
  updatedAt: string;
};

export type SupplierQuote = {
  id: string;
  treasuryId: string;
  supplier: string;
  reference: string;
  token: string;
  validThrough: string;
  lines: PurchaseOrderLine[];
};

export type QuoteComparison = {
  quote: SupplierQuote;
  comparable: boolean;
  total: string | null;
  missingLineIds: string[];
  extraLineIds: string[];
  quantityMismatchLineIds: string[];
  rank: number | null;
};

type ExactDecimal = { units: bigint; scale: number };

const PURCHASE_ORDERS_KEY = "accord_purchase_orders";

function parseExactDecimal(value: string): ExactDecimal {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error("Enter a nonnegative decimal amount without separators.");
  }
  const [whole, fraction = ""] = value.split(".");
  const normalizedFraction = fraction.replace(/0+$/, "");
  return {
    units: BigInt(whole + normalizedFraction),
    scale: normalizedFraction.length,
  };
}

function formatExactDecimal(value: ExactDecimal): string {
  const sign = value.units < 0n ? "-" : "";
  const absUnits = value.units < 0n ? -value.units : value.units;
  const digits = absUnits.toString().padStart(value.scale + 1, "0");
  if (value.scale === 0) return `${sign}${digits}`;
  const whole = digits.slice(0, -value.scale);
  const fraction = digits.slice(-value.scale).replace(/0+$/, "");
  return `${sign}${fraction ? `${whole}.${fraction}` : whole}`;
}

function addExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const scale = Math.max(a.scale, b.scale);
  return {
    units:
      a.units * 10n ** BigInt(scale - a.scale) +
      b.units * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

/**
 * Compares two exact decimal values without floating-point conversion.
 * Returns -1 if a < b, 0 if a == b, and 1 if a > b.
 */
export function compareExactDecimals(
  a: ExactDecimalInput,
  b: ExactDecimalInput,
): -1 | 0 | 1 {
  const { aVal, bVal } = alignExactDecimals(a, b);
  if (aVal < bVal) return -1;
  if (aVal > bVal) return 1;
  return 0;
}

/**
 * Subtracts b from a using exact bigint arithmetic, preserving maximum decimal scale.
 */
export function subtractExactDecimals(
  a: ExactDecimalInput,
  b: ExactDecimalInput,
): string {
  const { aVal, bVal, scale } = alignExactDecimals(a, b);
  const diff = aVal - bVal;
  const negative = diff < 0n;
  return formatExactDecimal(negative ? -diff : diff, scale, negative);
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

export type SupplierCredit = {
  id: string;
  /** Treasury identifier — kept strictly separate per treasury. */
  treasury: string;
  supplierId: string;
  supplierName: string;
  /** Token symbol (normalized uppercase, e.g. USDC, XLM). */
  token: string;
  /** Exact positive credit token amount. */
  amount: ExactDecimalInput;
  createdAt: string;
  reference: string;
  /** Order ID this credit was applied to, once consumed. */
  appliedOrderId?: string;
  /** Exact token amount consumed when applied. */
  appliedAmount?: string;
};

export type CreditApplicationRequest = {
  creditId: string;
  orderId: string;
};

export type OrderPayableSummary = {
  orderId: string;
  treasury: string;
  supplierId: string;
  supplierName: string;
  token: string;
  quantity: string;
  grossTokenAmount: string;
  appliedCreditAmount: string;
  netPayableAmount: string;
  appliedCreditIds: string[];
};

export type AppliedCreditRecord = {
  creditId: string;
  orderId: string;
  treasury: string;
  supplierId: string;
  token: string;
  appliedAmount: string;
  remainingOrderPayable: string;
};

export type SupplierCreditApplicationResult =
  | {
      ok: true;
      credits: SupplierCredit[];
      orderPayables: OrderPayableSummary[];
      appliedRecords: AppliedCreditRecord[];
    }
  | { ok: false; error: string };

/**
 * Lists unconsumed supplier credits, optionally filtered by treasury, supplier, and token.
 */
export function getAvailableSupplierCredits(
  credits: readonly SupplierCredit[],
  filters: { treasury?: string; supplierId?: string; token?: string } = {},
): SupplierCredit[] {
  const treasuryNorm = filters.treasury?.trim().toLowerCase();
  const supplierNorm = filters.supplierId?.trim().toLowerCase();
  const tokenNorm = filters.token?.trim().toUpperCase();

  return credits.filter((credit) => {
    if (credit.appliedOrderId) return false;
    if (treasuryNorm && credit.treasury.trim().toLowerCase() !== treasuryNorm) {
      return false;
    }
    if (supplierNorm && credit.supplierId.trim().toLowerCase() !== supplierNorm) {
      return false;
    }
    if (tokenNorm && credit.token.trim().toUpperCase() !== tokenNorm) {
      return false;
    }
    return true;
  });
}

/**
 * Applies supplier credit references to open purchase orders in the same
 * treasury, supplier, and token. Prevents reusing an already-consumed credit
 * or reducing an order's payable amount below zero, while preserving exact
 * quantities and token amounts throughout calculations.
 */
export function applySupplierCredits(
  orders: readonly PurchaseOrder[],
  credits: readonly SupplierCredit[],
  applications: readonly CreditApplicationRequest[],
): SupplierCreditApplicationResult {
  const orderById = new Map<string, PurchaseOrder>();
  const payableState = new Map<
    string,
    {
      order: PurchaseOrder;
      quantity: string;
      gross: string;
      applied: string;
      remaining: string;
      appliedCreditIds: string[];
    }
  >();

  for (const order of orders) {
    const id = order.id.trim();
    if (!id) {
      return { ok: false, error: "Purchase order ID cannot be empty." };
    }
    if (orderById.has(id)) {
      return { ok: false, error: `Duplicate purchase order ID "${id}".` };
    }
    if (!order.treasury.trim()) {
      return {
        ok: false,
        error: `Purchase order "${id}" is missing a treasury.`,
      };
    }

    const quantity = normalizeNonNegativeExact(
      order.quantity,
      `quantity on order ${id}`,
    );
    const gross = normalizeNonNegativeExact(
      order.tokenAmount,
      `tokenAmount on order ${id}`,
    );
    orderById.set(id, order);
    payableState.set(id, {
      order,
      quantity,
      gross,
      applied: "0",
      remaining: gross,
      appliedCreditIds: [],
    });
  }

  const creditState = new Map<string, SupplierCredit>();
  for (const credit of credits) {
    const id = credit.id.trim();
    if (!id) {
      return { ok: false, error: "Supplier credit ID cannot be empty." };
    }
    if (creditState.has(id)) {
      return { ok: false, error: `Duplicate supplier credit ID "${id}".` };
    }
    if (!credit.treasury.trim()) {
      return {
        ok: false,
        error: `Supplier credit "${id}" is missing a treasury.`,
      };
    }

    let exactAmount: string;
    try {
      exactAmount = normalizeNonNegativeExact(
        credit.amount,
        `amount on credit ${id}`,
      );
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (compareExactDecimals(exactAmount, "0") <= 0) {
      return {
        ok: false,
        error: `Supplier credit "${id}" must have a positive amount.`,
      };
    }

    creditState.set(id, {
      ...credit,
      id,
      treasury: credit.treasury.trim(),
      supplierId: credit.supplierId.trim(),
      supplierName: credit.supplierName.trim(),
      token: credit.token.trim().toUpperCase(),
      amount: exactAmount,
    });
  }

  const appliedRecords: AppliedCreditRecord[] = [];

  for (const req of applications) {
    const creditId = req.creditId.trim();
    const orderId = req.orderId.trim();

    const credit = creditState.get(creditId);
    if (!credit) {
      return {
        ok: false,
        error: `Supplier credit "${creditId}" was not found.`,
      };
    }
    if (credit.appliedOrderId) {
      return {
        ok: false,
        error: `Supplier credit "${creditId}" has already been applied to order "${credit.appliedOrderId}" and cannot be reused.`,
      };
    }

    const orderEntry = payableState.get(orderId);
    if (!orderEntry) {
      return {
        ok: false,
        error: `Purchase order "${orderId}" was not found.`,
      };
    }
    const { order } = orderEntry;

    if (!isOpenPurchaseOrder(order)) {
      return {
        ok: false,
        error: `Cannot apply credit "${creditId}" to closed order "${orderId}" (status: ${order.status}).`,
      };
    }

    if (
      order.treasury.trim().toLowerCase() !==
      credit.treasury.trim().toLowerCase()
    ) {
      return {
        ok: false,
        error: `Treasury mismatch: credit "${creditId}" belongs to "${credit.treasury}" and cannot be applied to order "${orderId}" in "${order.treasury}".`,
      };
    }

    if (
      order.supplierId.trim().toLowerCase() !==
      credit.supplierId.trim().toLowerCase()
    ) {
      return {
        ok: false,
        error: `Supplier mismatch: credit "${creditId}" (${credit.supplierId}) cannot be applied to order "${orderId}" (${order.supplierId}).`,
      };
    }

    const orderToken = order.token.trim().toUpperCase();
    if (orderToken !== credit.token) {
      return {
        ok: false,
        error: `Token mismatch: credit "${creditId}" is denominated in ${credit.token}, but order "${orderId}" is in ${orderToken}.`,
      };
    }

    const creditAmount = String(credit.amount);
    if (compareExactDecimals(creditAmount, orderEntry.remaining) > 0) {
      return {
        ok: false,
        error: `Credit "${creditId}" (${creditAmount} ${credit.token}) exceeds remaining payable balance (${orderEntry.remaining} ${orderToken}) on order "${orderId}" and cannot reduce payable below zero.`,
      };
    }

    const nextRemaining = subtractExactDecimals(
      orderEntry.remaining,
      creditAmount,
    );
    const nextApplied = addExactDecimals([orderEntry.applied, creditAmount]);

    orderEntry.remaining = nextRemaining;
    orderEntry.applied = nextApplied;
    orderEntry.appliedCreditIds.push(creditId);

    creditState.set(creditId, {
      ...credit,
      appliedOrderId: orderId,
      appliedAmount: creditAmount,
    });

    appliedRecords.push({
      creditId,
      orderId,
      treasury: credit.treasury,
      supplierId: credit.supplierId,
      token: credit.token,
      appliedAmount: creditAmount,
      remainingOrderPayable: nextRemaining,
    });
  }

  const orderPayables: OrderPayableSummary[] = Array.from(
    payableState.values(),
  ).map((entry) => ({
    orderId: entry.order.id,
    treasury: entry.order.treasury.trim(),
    supplierId: entry.order.supplierId.trim(),
    supplierName: entry.order.supplierName.trim(),
    token: entry.order.token.trim().toUpperCase(),
    quantity: entry.quantity,
    grossTokenAmount: entry.gross,
    appliedCreditAmount: entry.applied,
    netPayableAmount: entry.remaining,
    appliedCreditIds: [...entry.appliedCreditIds],
  }));

  return {
    ok: true,
    credits: Array.from(creditState.values()),
    orderPayables,
    appliedRecords,
  };
}

/**
 * Convenience wrapper to apply a single credit reference to a purchase order.
 */
export function applySingleSupplierCredit(
  orders: readonly PurchaseOrder[],
  credits: readonly SupplierCredit[],
  creditId: string,
  orderId: string,
): SupplierCreditApplicationResult {
  return applySupplierCredits(orders, credits, [{ creditId, orderId }]);
}

/**
 * Applies valid supplier credits to open orders and generates payment proposal
 * templates reflecting exact post-credit net payable amounts per (treasury, supplier, token).
 */
export function buildPostCreditPaymentTemplates(
  orders: readonly PurchaseOrder[],
  credits: readonly SupplierCredit[],
  applications: readonly CreditApplicationRequest[],
  options: AgingReportOptions = {},
):
  | { ok: true; report: OpenOrderAgingReport; templates: PaymentProposalTemplate[] }
  | { ok: false; error: string } {
  const applied = applySupplierCredits(orders, credits, applications);
  if (!applied.ok) return applied;

  const payableByOrderId = new Map<string, OrderPayableSummary>(
    applied.orderPayables.map((p) => [p.orderId, p]),
  );

  const adjustedOrders: PurchaseOrder[] = orders.map((order) => {
    const summary = payableByOrderId.get(order.id.trim());
    if (!summary) return order;
    return {
      ...order,
      tokenAmount: summary.netPayableAmount,
    };
  });

  const report = buildOpenOrderAgingReport(adjustedOrders, options);
  const templates = buildPaymentProposalTemplates(report);
  return { ok: true, report, templates };
}

/**
 * Synthetic supplier credit fixtures across multiple treasuries and tokens
 * so contributors can verify credit application and guardrails offline.
 */
export const SYNTHETIC_SUPPLIER_CREDITS: readonly SupplierCredit[] = [
  {
    id: "CRD-101",
    treasury: "Primary Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    amount: "250.5000001",
    createdAt: "2026-06-10",
    reference: "CM-ACME-SLA-JUNE",
  },
  {
    id: "CRD-102",
    treasury: "Primary Treasury",
    supplierId: "sup-ledger-audit",
    supplierName: "Ledger Audit Co",
    token: "XLM",
    amount: "1500.25",
    createdAt: "2026-05-20",
    reference: "CM-AUDIT-RETAINER-ADJ",
  },
  {
    id: "CRD-103",
    treasury: "R&D Treasury",
    supplierId: "sup-acme",
    supplierName: "Acme Cloud",
    token: "USDC",
    amount: "100.75",
    createdAt: "2026-06-05",
    reference: "CM-RD-GPU-REBATE",
  },
];

export const SYNTHETIC_CREDIT_APPLICATIONS: readonly CreditApplicationRequest[] =
  [
    { creditId: "CRD-101", orderId: "PO-1001" },
    { creditId: "CRD-102", orderId: "PO-1004" },
    { creditId: "CRD-103", orderId: "PO-2001" },
  ];
function multiplyExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

function compareExactDecimals(a: ExactDecimal, b: ExactDecimal): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.units * 10n ** BigInt(scale - a.scale);
  const right = b.units * 10n ** BigInt(scale - b.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function calculateOrderTotal(lines: PurchaseOrderLine[]): string {
  return formatExactDecimal(
    lines.reduce(
      (total, line) =>
        addExactDecimals(
          total,
          multiplyExactDecimals(
            parseExactDecimal(line.quantity),
            parseExactDecimal(line.unitPrice),
          ),
        ),
      { units: 0n, scale: 0 },
    ),
  );
}

function requiredPurchaseOrderField(value: string, field: string): void {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required.`);
  }
}

function validatePurchaseOrderLines(lines: PurchaseOrderLine[]): void {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error("A purchase order must include at least one line.");
  }
  const ids = new Set<string>();
  for (const line of lines) {
    requiredPurchaseOrderField(line.id, "Line ID");
    requiredPurchaseOrderField(line.description, "Line description");
    if (ids.has(line.id)) throw new Error("Purchase order line IDs must be unique.");
    ids.add(line.id);
    if (parseExactDecimal(line.quantity).units <= 0n) {
      throw new Error("Line quantities must be positive.");
    }
    parseExactDecimal(line.unitPrice);
  }
}

function purchaseOrdersStorageKey(treasuryId: string): string {
  requiredPurchaseOrderField(treasuryId, "Treasury");
  return `${PURCHASE_ORDERS_KEY}:${encodeURIComponent(treasuryId)}`;
}

function isStoredPurchaseOrder(
  value: unknown,
  treasuryId: string,
): value is PurchaseOrderDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (
    "id" in value &&
    typeof value.id === "string" &&
    "treasuryId" in value &&
    value.treasuryId === treasuryId &&
    "supplier" in value &&
    typeof value.supplier === "string" &&
    "reference" in value &&
    typeof value.reference === "string" &&
    "token" in value &&
    typeof value.token === "string" &&
    "lines" in value &&
    Array.isArray(value.lines) &&
    value.lines.every(
      (line) =>
        typeof line === "object" &&
        line !== null &&
        "id" in line &&
        typeof line.id === "string" &&
        "description" in line &&
        typeof line.description === "string" &&
        "quantity" in line &&
        typeof line.quantity === "string" &&
        "unitPrice" in line &&
        typeof line.unitPrice === "string",
    ) &&
    "total" in value &&
    typeof value.total === "string" &&
    "receivedQuantities" in value &&
    typeof value.receivedQuantities === "object" &&
    value.receivedQuantities !== null &&
    !Array.isArray(value.receivedQuantities) &&
    "corrections" in value &&
    Array.isArray(value.corrections) &&
    "createdAt" in value &&
    typeof value.createdAt === "string" &&
    "updatedAt" in value &&
    typeof value.updatedAt === "string"
  );
}

function readPurchaseOrders(treasuryId: string): PurchaseOrderDraft[] {
  const raw = localStorage.getItem(purchaseOrdersStorageKey(treasuryId));
  if (!raw) return [];
  const orders: unknown = JSON.parse(raw);
  if (!Array.isArray(orders) || !orders.every((order) => isStoredPurchaseOrder(order, treasuryId))) {
    throw new Error("Stored purchase orders are malformed or belong to another treasury.");
  }
  return orders;
}

function writePurchaseOrders(treasuryId: string, orders: PurchaseOrderDraft[]): void {
  localStorage.setItem(purchaseOrdersStorageKey(treasuryId), JSON.stringify(orders));
}

function makePurchaseOrderId(): string {
  return `purchase-order-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function persistUpdatedOrder(
  treasuryId: string,
  updated: PurchaseOrderDraft,
): PurchaseOrderDraft {
  const orders = readPurchaseOrders(treasuryId);
  const index = orders.findIndex((order) => order.id === updated.id);
  if (index < 0) throw new Error("Purchase order was not found for this treasury.");
  orders[index] = updated;
  writePurchaseOrders(treasuryId, orders);
  return updated;
}

export function getPurchaseOrderDrafts(treasuryId: string): PurchaseOrderDraft[] {
  return readPurchaseOrders(treasuryId);
}

export function createPurchaseOrderDraft(
  treasuryId: string,
  input: PurchaseOrderDraftInput,
): PurchaseOrderDraft {
  requiredPurchaseOrderField(input.supplier, "Supplier");
  requiredPurchaseOrderField(input.reference, "Reference");
  requiredPurchaseOrderField(input.token, "Token");
  validatePurchaseOrderLines(input.lines);

  const now = new Date().toISOString();
  const draft: PurchaseOrderDraft = {
    ...input,
    id: makePurchaseOrderId(),
    treasuryId,
    total: calculateOrderTotal(input.lines),
    receivedQuantities: Object.fromEntries(input.lines.map((line) => [line.id, "0"])),
    corrections: [],
    createdAt: now,
    updatedAt: now,
  };
  writePurchaseOrders(treasuryId, [...readPurchaseOrders(treasuryId), draft]);
  return draft;
}

export function recordPurchaseOrderDelivery(
  treasuryId: string,
  orderId: string,
  lineId: string,
  quantity: string,
): PurchaseOrderDraft {
  const order = readPurchaseOrders(treasuryId).find((candidate) => candidate.id === orderId);
  if (!order) throw new Error("Purchase order was not found for this treasury.");
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new Error("Purchase order line was not found.");
  const delivery = parseExactDecimal(quantity);
  if (delivery.units <= 0n) throw new Error("Delivery quantities must be positive.");

  const received = parseExactDecimal(order.receivedQuantities[lineId] ?? "0");
  const updatedReceived = addExactDecimals(received, delivery);
  if (compareExactDecimals(updatedReceived, parseExactDecimal(line.quantity)) > 0) {
    throw new Error("Delivery exceeds the ordered quantity.");
  }
  return persistUpdatedOrder(treasuryId, {
    ...order,
    receivedQuantities: {
      ...order.receivedQuantities,
      [lineId]: formatExactDecimal(updatedReceived),
    },
    updatedAt: new Date().toISOString(),
  });
}

export function correctPurchaseOrderDelivery(
  treasuryId: string,
  orderId: string,
  lineId: string,
  receivedQuantity: string,
  reason: string,
): PurchaseOrderDraft {
  requiredPurchaseOrderField(reason, "Correction reason");
  const order = readPurchaseOrders(treasuryId).find((candidate) => candidate.id === orderId);
  if (!order) throw new Error("Purchase order was not found for this treasury.");
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new Error("Purchase order line was not found.");
  const corrected = parseExactDecimal(receivedQuantity);
  const previous = parseExactDecimal(order.receivedQuantities[lineId] ?? "0");
  if (compareExactDecimals(corrected, parseExactDecimal(line.quantity)) > 0) {
    throw new Error("Received quantity cannot exceed the ordered quantity.");
  }
  if (compareExactDecimals(corrected, previous) === 0) {
    throw new Error("Correction must change the received quantity.");
  }

  return persistUpdatedOrder(treasuryId, {
    ...order,
    receivedQuantities: {
      ...order.receivedQuantities,
      [lineId]: formatExactDecimal(corrected),
    },
    corrections: [
      ...order.corrections,
      {
        lineId,
        fromQuantity: formatExactDecimal(previous),
        toQuantity: formatExactDecimal(corrected),
        reason: reason.trim(),
        changedAt: new Date().toISOString(),
      },
    ],
    updatedAt: new Date().toISOString(),
  });
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dateInTimeZone(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day) throw new Error("Could not determine the date in this time zone.");
  return `${year}-${month}-${day}`;
}

export function isSupplierQuoteExpired(
  quote: SupplierQuote,
  now: Date,
  timeZone: string,
): boolean {
  if (!validCalendarDate(quote.validThrough)) {
    throw new Error("Quote validity must be a valid last-valid calendar date.");
  }
  if (Number.isNaN(now.getTime())) throw new Error("Current date is invalid.");
  return dateInTimeZone(now, timeZone) > quote.validThrough;
}

export function getSelectableSupplierQuotes(
  treasuryId: string,
  quotes: SupplierQuote[],
  now: Date,
  timeZone: string,
): SupplierQuote[] {
  return quotes.filter(
    (quote) =>
      quote.treasuryId === treasuryId && !isSupplierQuoteExpired(quote, now, timeZone),
  );
}

export function compareSupplierQuotes(
  treasuryId: string,
  quotes: SupplierQuote[],
  requestedLines: Pick<PurchaseOrderLine, "id" | "quantity">[],
  token: string,
): QuoteComparison[] {
  const requested = new Map(requestedLines.map((line) => [line.id, parseExactDecimal(line.quantity)]));
  const comparisons = quotes
    .filter((quote) => quote.treasuryId === treasuryId)
    .map((quote) => {
    const quoted = new Map(quote.lines.map((line) => [line.id, line]));
    const missingLineIds = [...requested.keys()].filter((id) => !quoted.has(id));
    const extraLineIds = [...quoted.keys()].filter((id) => !requested.has(id));
    const quantityMismatchLineIds = [...requested.entries()]
      .filter(([id, quantity]) => {
        const quoteLine = quoted.get(id);
        return quoteLine && compareExactDecimals(quantity, parseExactDecimal(quoteLine.quantity)) !== 0;
      })
      .map(([id]) => id);
    const comparable =
      quote.token === token &&
      missingLineIds.length === 0 &&
      extraLineIds.length === 0 &&
      quantityMismatchLineIds.length === 0;
    return {
      quote,
      comparable,
      total: comparable ? calculateOrderTotal(quote.lines) : null,
      missingLineIds,
      extraLineIds,
      quantityMismatchLineIds,
      rank: null as number | null,
    };
    });

  comparisons
    .filter((comparison) => comparison.comparable)
    .sort((a, b) => {
      if (a.total === null || b.total === null) {
        throw new Error("Cannot rank an incomparable supplier quotation.");
      }
      const totalOrder = compareExactDecimals(
        parseExactDecimal(a.total),
        parseExactDecimal(b.total),
      );
      return totalOrder || a.quote.supplier.localeCompare(b.quote.supplier);
    })
    .forEach((comparison, index) => {
      comparison.rank = index + 1;
    });
  return comparisons;
}

export type InvoiceRegisterRow = {
  invoiceId: string;
  supplier: string;
  token: string;
  orderId: string;
  lineId: string;
  quantity: string;
  unitPrice: string;
};

export type InvoiceMatchResult = {
  status: "matched" | "unresolved";
  invoiceId: string;
  orderId: string;
  lineId: string;
  supplier: string;
  token: string;
  reasons: string[];
  quantityDifference: string | null;
  priceDifference: string | null;
  invoicedAmount: string | null;
};

function subtractExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const scale = Math.max(a.scale, b.scale);
  return {
    units:
      a.units * 10n ** BigInt(scale - a.scale) -
      b.units * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

export function matchInvoiceRegisterRows(
  treasuryId: string,
  orders: PurchaseOrderDraft[],
  rows: InvoiceRegisterRow[],
): InvoiceMatchResult[] {
  const scopedOrders = orders.filter((order) => order.treasuryId === treasuryId);
  const refCounts = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.orderId}\u0000${row.lineId}`;
    refCounts.set(key, (refCounts.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    const reasons: string[] = [];
    const base = {
      invoiceId: row.invoiceId,
      orderId: row.orderId,
      lineId: row.lineId,
      supplier: row.supplier,
      token: row.token,
    };

    const required: Array<[string, string]> = [
      [row.invoiceId, "invoiceId"],
      [row.supplier, "supplier"],
      [row.token, "token"],
      [row.orderId, "orderId"],
      [row.lineId, "lineId"],
      [row.quantity, "quantity"],
      [row.unitPrice, "unitPrice"],
    ];
    for (const [value, field] of required) {
      if (typeof value !== "string" || !value.trim()) reasons.push(`Missing ${field}.`);
    }

    let quantity: ExactDecimal | null = null;
    let unitPrice: ExactDecimal | null = null;
    if (row.quantity?.trim()) {
      try {
        quantity = parseExactDecimal(row.quantity);
      } catch {
        reasons.push("Invalid quantity.");
      }
    }
    if (row.unitPrice?.trim()) {
      try {
        unitPrice = parseExactDecimal(row.unitPrice);
      } catch {
        reasons.push("Invalid unit price.");
      }
    }

    const key = `${row.orderId}\u0000${row.lineId}`;
    if ((refCounts.get(key) ?? 0) > 1) {
      reasons.push("Ambiguous order/line reference: multiple invoice rows match the same order line.");
    }

    const matchingOrders = scopedOrders.filter((order) => order.id === row.orderId);
    if (matchingOrders.length === 0) {
      reasons.push("Order reference not found for this treasury.");
    } else if (matchingOrders.length > 1) {
      reasons.push("Ambiguous order reference: multiple orders match.");
    }

    const order = matchingOrders.length === 1 ? matchingOrders[0] : null;
    const line = order?.lines.find((candidate) => candidate.id === row.lineId) ?? null;
    if (order && !line) {
      reasons.push("Line reference not found on the referenced order.");
    }
    if (order && row.supplier !== order.supplier) {
      reasons.push("Supplier does not match the referenced order.");
    }
    if (order && row.token !== order.token) {
      reasons.push("Token does not match the referenced order.");
    }

    if (reasons.length > 0 || !order || !line || !quantity || !unitPrice) {
      return {
        ...base,
        status: "unresolved" as const,
        reasons,
        quantityDifference: null,
        priceDifference: null,
        invoicedAmount: null,
      };
    }

    const received = parseExactDecimal(order.receivedQuantities[line.id] ?? "0");
    return {
      ...base,
      status: "matched" as const,
      reasons: [],
      quantityDifference: formatExactDecimal(subtractExactDecimals(quantity, received)),
      priceDifference: formatExactDecimal(
        subtractExactDecimals(unitPrice, parseExactDecimal(line.unitPrice)),
      ),
      invoicedAmount: formatExactDecimal(multiplyExactDecimals(quantity, unitPrice)),
    };
  });
}

export const SYNTHETIC_PURCHASE_ORDER_EXAMPLE: {
  treasuryId: string;
  order: PurchaseOrderDraftInput;
  quotes: SupplierQuote[];
  timeZone: string;
} = {
  treasuryId: "treasury-demo",
  order: {
    supplier: "Example Office Supply",
    reference: "PO-DEMO-001",
    token: "USDC",
    lines: [
      { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.20" },
      { id: "pens", description: "Blue pens", quantity: "3", unitPrice: "1.10" },
    ],
  },
  quotes: [
    {
      id: "quote-demo-complete",
      treasuryId: "treasury-demo",
      supplier: "Example Office Supply",
      reference: "Q-DEMO-01",
      token: "USDC",
      validThrough: "2026-12-20",
      lines: [
        { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.20" },
        { id: "pens", description: "Blue pens", quantity: "3", unitPrice: "1.10" },
      ],
    },
    {
      id: "quote-demo-missing-line",
      treasuryId: "treasury-demo",
      supplier: "Incomplete Supplier",
      reference: "Q-DEMO-02",
      token: "USDC",
      validThrough: "2026-12-20",
      lines: [
        { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.00" },
      ],
    },
  ],
  timeZone: "America/New_York",
};

export type SupplierPaymentDraftLine = {
  invoiceId: string;
  orderId: string;
  lineId: string;
  quantity: string;
  unitPrice: string;
  amount: string;
};

export type SupplierPaymentDraft = {
  treasuryId: string;
  supplier: string;
  token: string;
  lines: SupplierPaymentDraftLine[];
  total: string;
  excluded: Array<{
    invoiceId: string;
    orderId: string;
    lineId: string;
    reasons: string[];
  }>;
  requiresReviewBeforeProposal: true;
};

export function buildSupplierPaymentDrafts(
  treasuryId: string,
  orders: PurchaseOrderDraft[],
  rows: InvoiceRegisterRow[],
): SupplierPaymentDraft[] {
  const matches = matchInvoiceRegisterRows(treasuryId, orders, rows);
  const grouped = new Map<string, SupplierPaymentDraft>();

  matches.forEach((match, index) => {
    const row = rows[index];
    const key = `${match.supplier}\u0000${match.token}`;
    const existing = grouped.get(key) ?? {
      treasuryId,
      supplier: match.supplier,
      token: match.token,
      lines: [] as SupplierPaymentDraftLine[],
      total: "0",
      excluded: [] as SupplierPaymentDraft["excluded"],
      requiresReviewBeforeProposal: true as const,
    };

    const isDisputed =
      match.status !== "matched" ||
      match.quantityDifference !== "0" ||
      match.priceDifference !== "0";

    if (isDisputed) {
      const reasons =
        match.reasons.length > 0
          ? match.reasons
          : [
              ...(match.quantityDifference !== "0"
                ? [`Quantity difference requires review (${match.quantityDifference}).`]
                : []),
              ...(match.priceDifference !== "0"
                ? [`Price difference requires review (${match.priceDifference}).`]
                : []),
            ];
      existing.excluded.push({
        invoiceId: match.invoiceId,
        orderId: match.orderId,
        lineId: match.lineId,
        reasons,
      });
    } else {
      const quantity = normalizeExact(row.quantity);
      const unitPrice = normalizeExact(row.unitPrice);
      const amount = formatExactDecimal(
        multiplyExactDecimals(parseExactDecimal(quantity), parseExactDecimal(unitPrice)),
      );
      existing.lines.push({
        invoiceId: match.invoiceId,
        orderId: match.orderId,
        lineId: match.lineId,
        quantity,
        unitPrice,
        amount,
      });
      existing.total = formatExactDecimal(
        addExactDecimals(parseExactDecimal(existing.total), parseExactDecimal(amount)),
      );
    }

    grouped.set(key, existing);
  });

  return [...grouped.values()].filter(
    (draft) => draft.lines.length > 0 || draft.excluded.length > 0,
  );
}

function normalizeExact(value: string): string {
  return formatExactDecimal(parseExactDecimal(value));
}

export const SYNTHETIC_SUPPLIER_PAYMENT_DRAFT_EXAMPLE = {
  treasuryId: "treasury-demo",
  order: {
    ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
  },
  deliveries: [
    { lineId: "paper", quantity: "2.5" },
    { lineId: "pens", quantity: "2" },
  ],
  invoiceRows: [
    {
      invoiceId: "INV-100",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "2.5",
      unitPrice: "4.20",
    },
    {
      invoiceId: "INV-100",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "pens",
      quantity: "3",
      unitPrice: "1.50",
    },
  ] as InvoiceRegisterRow[],
};

export const SYNTHETIC_INVOICE_RECONCILIATION_EXAMPLE = {
  treasuryId: "treasury-demo",
  order: {
    ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
  },
  deliveries: [
    { lineId: "paper", quantity: "2.5" },
    { lineId: "pens", quantity: "2" },
  ],
  invoiceRows: [
    {
      invoiceId: "INV-001",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "2.5",
      unitPrice: "4.20",
    },
    {
      invoiceId: "INV-001",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "pens",
      quantity: "3",
      unitPrice: "1.50",
    },
    {
      invoiceId: "INV-002",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "1",
      unitPrice: "4.20",
    },
  ] as InvoiceRegisterRow[],
};
