/**
 * Daily Average Inventory Ledger Calculation Engine
 * Implements the "Bucket" algorithm for warehouse storage rent calculation
 * Rent formula: ₹10 per day per MT
 */

import { calculateStorageDays } from './storage-engine';

export interface Transaction {
  _id: string;
  transactionId?: string;
  receiptNumber?: string;
  date: string; // ISO date string
  direction: 'INWARD' | 'OUTWARD';
  mt: number;
  clientName: string;
  commodityName: string;
  gatePass: string;
  actualWeight?: number;
  netWeightLoss?: number;
  warehouseId?: string;
  warehouseName?: string;
  partyName?: string;
  bagsCount?: number;
  bags?: number | string;
}

export interface Payment {
  _id: string;
  transactionId?: string;
  receiptNumber?: string;
  date: string; // ISO date string
  amount: number;
  clientName: string;
}

export interface LedgerStep {
  stepNo: number;
  startDate: string;
  endDate: string;
  daysDifference: number;
  quantityMT: number;
  commodity: string;
  warehouseId?: string;
  inventoryBalances: { [commodity: string]: number };
  ratePerDayPerMT: number;
  rentAmount: number;
  transaction?: {
    id: string;
    transactionId?: string;
    receiptNumber?: string;
    direction: 'INWARD' | 'OUTWARD';
    gatePass: string;
    actualWeight?: number;
    netWeightLoss?: number;
    partyName?: string;
    bagsCount?: number;
    bags?: number | string;
  };
}

export interface MatchedRecord {
  _id: string;
  clientName: string;
  date: string;
  location?: string;
  commodity?: string;
  totalMT?: number;
}

export interface InvoiceAdjustmentItem {
  id?: string;
  name: string;
  amount: number;
  note?: string;
}

export interface InvoiceAdjustmentSummary {
  invoiceId: string;
  invoiceMonth?: string;
  invoiceDate?: string;
  dueDate?: string;
  status?: string;
  totalAmount: number;
  additionalCharges: number;
  totalInvoiceAmount: number;
  additionalChargeItems: InvoiceAdjustmentItem[];
}

export interface LedgerEntry {
  _id: string;
  clientId: string;
  clientName: string;
  type: 'invoice_generated' | 'invoice_payment' | 'manual_entry';
  referenceId: string;
  referenceType: 'invoice' | 'payment' | 'manual';
  description: string;
  amount: number;
  debit: number;
  credit: number;
  balance: number;
  date: string;
  createdAt: Date;
}

export interface WarehouseBreakdown {
  warehouseId: string;
  warehouseName: string;
  ledgerSummary: LedgerSummary;
}

export interface StockMetric {
  bags: number;
  weightMT: number;
  weightKG?: number;
}

export interface StockSummaryBreakdownItem {
  warehouseId: string;
  warehouseName: string;
  commodityName: string;
  clientId?: string;
  clientName?: string;
  inward: StockMetric;
  outward: StockMetric;
  remaining: StockMetric;
  receiptCount: number;
  outwardCount: number;
  transactionCount: number;
  lastTransactionDate?: string;
  receiptNumbers: string[];
}

export interface WarehouseStockSummary {
  warehouseId: string;
  warehouseName: string;
  inward: StockMetric;
  outward: StockMetric;
  remaining: StockMetric;
  commodityBreakdown: StockSummaryBreakdownItem[];
}

export interface TotalRemainingStockSummary {
  inward: StockMetric;
  outward: StockMetric;
  remaining: StockMetric;
  warehouseSummaries: WarehouseStockSummary[];
  breakdown: StockSummaryBreakdownItem[];
}

export interface LedgerSummary {
  clientName: string;
  ledgerSteps: LedgerStep[];
  totalRent: number;
  totalPaid: number;
  rentPaid?: number;
  balance: number;
  paymentHistory: Payment[];
  calculationDate: string; // Today's date when calculation was run
  invoiceSummaries?: InvoiceAdjustmentSummary[];
  invoiceOutstandingTotal?: number;
  warehouseBreakdowns?: WarehouseBreakdown[];
  stockSummary?: TotalRemainingStockSummary;
}

export interface AggregatedLedgerSummary extends LedgerSummary {
  matchedRecords: MatchedRecord[];
  recordCount: number;
  isAggregated: boolean;
}

// Default rate: ₹10 per day per MT (fallback if commodity rate not found)
const DEFAULT_RATE_PER_DAY_PER_MT = 10;

/**
 * Check if a value is a 24-character hexadecimal MongoDB ObjectId string
 */
export function isMongoObjectId(val: any): boolean {
  if (!val) return false;
  const str = typeof val === 'string' ? val.trim() : String(val || '').trim();
  return /^[0-9a-fA-F]{24}$/.test(str);
}

/**
 * Sanitize client name so that MongoDB ObjectIds, null, undefined, or empty strings
 * are never displayed as client names.
 */
export function sanitizeClientName(name: any, fallback = 'Unknown Client'): string {
  if (!name || typeof name !== 'string') return fallback;
  const trimmed = name.trim();
  if (!trimmed || isMongoObjectId(trimmed) || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
    return fallback;
  }
  return trimmed;
}

/**
 * Sanitize transaction ID / reference so that MongoDB ObjectIds, null, undefined,
 * or empty strings are never displayed as business transaction identifiers.
 * Returns fallback (default '-') if invalid, empty, or a 24-hex MongoDB ObjectId.
 */
export function sanitizeTransactionId(txId: any, fallback = '-'): string {
  if (!txId) return fallback;
  const str = typeof txId === 'string' ? txId.trim() : String(txId || '').trim();
  if (!str || isMongoObjectId(str) || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') {
    return fallback;
  }
  return str;
}

/**
 * Resolve the best business transaction reference from available fields on a record.
 * Checks business reference fields in priority order, rejecting any raw MongoDB ObjectIds.
 */
export function resolveTransactionReference(record: any, fallback = '-'): string {
  if (!record) return fallback;
  const candidates = [
    record.transactionId,
    record.transactionNumber,
    record.transactionNo,
    record.receiptNumber,
    record.receiptNo,
    record.referenceNumber,
    record.referenceNo,
    record.inwardReceiptNumber,
    record.outwardReceiptNumber,
    record.gatePass,
    record.gatePassNo,
    record.doNumber,
    record.cadNo,
    record.cdfNo,
    record.weighbridgeSlipNo,
    record.slipNo,
    record.batchId,
    record.lotNo,
  ];

  for (const candidate of candidates) {
    if (candidate) {
      const sanitized = sanitizeTransactionId(candidate, '');
      if (sanitized) return sanitized;
    }
  }
  return fallback;
}

/**
 * Parse ISO date string or Date object to Date object, handling timezone correctly
 */
export function parseDate(dateStr: string | Date): Date {
  if (dateStr instanceof Date) {
    return new Date(Date.UTC(dateStr.getUTCFullYear(), dateStr.getUTCMonth(), dateStr.getUTCDate()));
  }
  if (typeof dateStr !== 'string') {
    return new Date();
  }
  const str = dateStr.trim();
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(str.split('T')[0]);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    return new Date(Date.UTC(year, month, day));
  }
  // Try standard parsing directly (avoid splitting by 'T' if it might contain timezone info like GMT)
  const date = new Date(str);
  if (!Number.isNaN(date.getTime())) {
    return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  }
  // Fallback split
  const normalized = str.split('T')[0];
  const secondDate = new Date(normalized);
  if (!Number.isNaN(secondDate.getTime())) {
    return new Date(Date.UTC(secondDate.getUTCFullYear(), secondDate.getUTCMonth(), secondDate.getUTCDate()));
  }
  return new Date();
}

/**
 * Format a date to YYYY-MM-DD string, handling both Date objects and strings
 */
export function formatDateToString(date: string | Date): string {
  if (date instanceof Date) {
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  if (typeof date === 'string') {
    return date.split('T')[0];
  }
  return new Date().toISOString().split('T')[0];
}

/**
 * Add days to a UTC Date object
 */
function addDaysUTC(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

/**
 * Get the last day of the month in UTC for a given Date
 */
function getMonthEndUTC(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

/**
 * Calculate days between two dates using the exact same logic as the Invoice module
 * (inclusive of both start and end dates via calculateStorageDays).
 */
export function calculateDaysDifference(startDate: Date, endDate: Date): number {
  const startUTC = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  const endUTC = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  if (endUTC.getTime() < startUTC.getTime()) {
    return 0;
  }
  return calculateStorageDays(startUTC, endUTC, 'COMPLETED');
}

/**
 * Round to 2 decimal places for currency
 */
export function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function normalizeCommodityName(value: string | undefined | null): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/**
 * Consolidates consecutive ledger entries for the same commodity and inward/stock reference
 * when quantity, rate, and pricing conditions remain unchanged.
 * - Shows one row with earliest Start Date and latest End Date.
 * - Recalculates total Days and Rent Amount.
 * - Keeps separate rows whenever quantity, rate, stock reference, or pricing conditions change.
 */
export function consolidateLedgerSteps(rawSteps: LedgerStep[]): LedgerStep[] {
  if (rawSteps.length === 0) return [];

  // Group steps by warehouse + commodity
  const commodityGroups = new Map<string, LedgerStep[]>();
  for (const step of rawSteps) {
    const key = `${step.warehouseId || ''}||${normalizeCommodityName(step.commodity)}`;
    if (!commodityGroups.has(key)) {
      commodityGroups.set(key, []);
    }
    commodityGroups.get(key)!.push(step);
  }

  const consolidatedList: LedgerStep[] = [];

  for (const steps of commodityGroups.values()) {
    // Sort steps chronologically
    steps.sort((a, b) => {
      const sa = parseDate(a.startDate).getTime();
      const sb = parseDate(b.startDate).getTime();
      return sa - sb;
    });

    const mergedForCommodity: LedgerStep[] = [];

    for (const current of steps) {
      if (mergedForCommodity.length === 0) {
        mergedForCommodity.push({ ...current });
        continue;
      }

      const prev = mergedForCommodity[mergedForCommodity.length - 1];

      // Check consolidation criteria:
      // 1. Same commodity & warehouse
      const sameCommodity = normalizeCommodityName(prev.commodity) === normalizeCommodityName(current.commodity);
      const sameWarehouse = (prev.warehouseId || '') === (current.warehouseId || '');
      // 2. Consecutive dates: day after prev.endDate === current.startDate (or prev.endDate === current.startDate)
      const prevEndNextDay = formatDateToString(addDaysUTC(parseDate(prev.endDate), 1));
      const consecutive = prevEndNextDay === current.startDate || prev.endDate === current.startDate;
      // 3. Same quantity (within floating point precision)
      const sameQuantity = Math.abs(Number(prev.quantityMT || 0) - Number(current.quantityMT || 0)) < 0.0001;
      // 4. Same rent rate
      const sameRate = Math.abs(Number(prev.ratePerDayPerMT || 0) - Number(current.ratePerDayPerMT || 0)) < 0.0001;

      // 5. Inward / Stock Reference check:
      // If current introduces a new distinct stock reference, keep separate rows.
      const prevRef = prev.transaction ? sanitizeTransactionId(prev.transaction.transactionId || prev.transaction.receiptNumber || prev.transaction.gatePass, '') : '';
      const currRef = current.transaction ? sanitizeTransactionId(current.transaction.transactionId || current.transaction.receiptNumber || current.transaction.gatePass, '') : '';
      const sameStockRef = !currRef || currRef === prevRef;

      if (sameCommodity && sameWarehouse && consecutive && sameQuantity && sameRate && sameStockRef) {
        // Consolidate current into prev:
        // - Earliest start date is prev.startDate (already set)
        // - Latest end date is current.endDate
        prev.endDate = current.endDate;
        // Recalculate total Days and Rent Amount using Invoice module's calculateStorageDays
        prev.daysDifference = calculateStorageDays(prev.startDate, current.endDate, 'ACTIVE');
        prev.rentAmount = roundCurrency(prev.quantityMT * prev.ratePerDayPerMT * prev.daysDifference);
        // Preserve inventory balances from the latest step
        if (current.inventoryBalances) {
          prev.inventoryBalances = { ...current.inventoryBalances };
        }
        // If prev had no transaction and current has one, inherit
        if (!prev.transaction && current.transaction) {
          prev.transaction = current.transaction;
        }
      } else {
        mergedForCommodity.push({ ...current });
      }
    }

    consolidatedList.push(...mergedForCommodity);
  }

  // Sort consolidated steps chronologically by startDate
  consolidatedList.sort((a, b) => {
    const startA = parseDate(a.startDate).getTime();
    const startB = parseDate(b.startDate).getTime();
    if (startA !== startB) return startA - startB;

    const endA = parseDate(a.endDate).getTime();
    const endB = parseDate(b.endDate).getTime();
    if (endA !== endB) return endA - endB;

    return (a.commodity || '').localeCompare(b.commodity || '');
  });

  // Re-number stepNo sequentially
  consolidatedList.forEach((step, idx) => {
    step.stepNo = idx + 1;
  });

  return consolidatedList;
}

/**
 * Calculates unique calendar days stored across multiple commodities,
 * taking the union of overlapping intervals so days are not duplicated.
 */
export function calculateTotalDaysStored(steps: LedgerStep[]): number {
  if (steps.length === 0) return 0;

  const intervals: { start: Date; end: Date }[] = steps
    .map((s) => ({
      start: parseDate(s.startDate),
      end: parseDate(s.endDate),
    }))
    .filter((inv) => inv.end.getTime() >= inv.start.getTime());

  if (intervals.length === 0) return 0;

  intervals.sort((a, b) => a.start.getTime() - b.start.getTime());

  const merged: { start: Date; end: Date }[] = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const current = intervals[i];
    const prev = merged[merged.length - 1];

    if (current.start.getTime() <= addDaysUTC(prev.end, 1).getTime()) {
      if (current.end.getTime() > prev.end.getTime()) {
        prev.end = current.end;
      }
    } else {
      merged.push({ ...current });
    }
  }

  return merged.reduce((total, inv) => total + calculateStorageDays(inv.start, inv.end, 'COMPLETED'), 0);
}

/**
 * Main Ledger Calculation Engine
 * Implements the bucket algorithm: process all transactions chronologically,
 * calculate rent for each interval based on current stock, and include outstanding invoices
 */
export function calculateLedger(
  transactions: Transaction[],
  payments: Payment[],
  clientName: string,
  _outstandingInvoices: number = 0,
  commodityRates: Map<string, number> = new Map()
): LedgerSummary {
  const safeClientName = sanitizeClientName(clientName);
  // Sort transactions by date — guard against missing/invalid date fields.
  const sortedTransactions = [...transactions].sort((a, b) => {
    const ta = a.date ? new Date(a.date).getTime() : 0;
    const tb = b.date ? new Date(b.date).getTime() : 0;
    return ta - tb;
  });

  void _outstandingInvoices;

  // Helper function to get rate for a commodity
  const getRate = (commodityName: string): number => {
    const normalized = normalizeCommodityName(commodityName || '');
    const rate = commodityRates.get(normalized) ?? DEFAULT_RATE_PER_DAY_PER_MT;
    console.log(`[LEDGER] Rate lookup for '${commodityName}' -> normalized: '${normalized}' -> rate: ₹${rate}/MT/day`);
    return rate;
  };

  const commodityDisplayNames = new Map<string, string>();
  sortedTransactions.forEach((t) => {
    const norm = normalizeCommodityName(t.commodityName);
    if (norm && !commodityDisplayNames.has(norm)) {
      commodityDisplayNames.set(norm, t.commodityName || norm);
    }
  });

  // Map transactions by start date and commodity to attach to ledger steps accurately
  const transactionsByDateAndCommodity = new Map<string, Transaction[]>();
  for (const txn of sortedTransactions) {
    const dStr = formatDateToString(txn.date);
    const cNorm = normalizeCommodityName(txn.commodityName);
    const key = `${dStr}|${cNorm}`;
    if (!transactionsByDateAndCommodity.has(key)) {
      transactionsByDateAndCommodity.set(key, []);
    }
    transactionsByDateAndCommodity.get(key)!.push(txn);
  }

  const getTransactionPayload = (startDateStr: string, commodityNorm: string) => {
    const key = `${startDateStr}|${commodityNorm}`;
    const txns = transactionsByDateAndCommodity.get(key);
    if (!txns || txns.length === 0) return undefined;
    const latestTxn = txns[txns.length - 1];
    const resolvedTxId = sanitizeTransactionId(
      latestTxn.transactionId || latestTxn.receiptNumber || latestTxn.gatePass,
      '-'
    );
    return {
      id: latestTxn._id,
      transactionId: resolvedTxId,
      receiptNumber: latestTxn.receiptNumber,
      direction: latestTxn.direction,
      gatePass: latestTxn.gatePass || '',
      actualWeight: latestTxn.actualWeight,
      netWeightLoss: latestTxn.netWeightLoss,
      partyName: latestTxn.partyName,
      bagsCount: latestTxn.bagsCount,
      bags: latestTxn.bags,
    };
  };

  const rawSteps: LedgerStep[] = [];
  // Track inventory separately by warehouseId + commodityName
  const inventory = new Map<string, number>();

  const getCommodityBalancesSnapshot = (): { [commodity: string]: number } => {
    const balances: { [commodity: string]: number } = {};
    for (const [invKey, qty] of inventory.entries()) {
      const sepIdx = invKey.indexOf('||');
      const commodityKey = sepIdx >= 0 ? invKey.slice(sepIdx + 2) : invKey;
      balances[commodityKey] = (balances[commodityKey] || 0) + qty;
    }
    return balances;
  };

  const pushBucketSteps = (
    cursorStart: Date,
    intervalEnd: Date,
    status: 'ACTIVE' | 'COMPLETED'
  ) => {
    let cursor = new Date(Date.UTC(cursorStart.getUTCFullYear(), cursorStart.getUTCMonth(), cursorStart.getUTCDate()));
    const normalizedEnd = new Date(Date.UTC(intervalEnd.getUTCFullYear(), intervalEnd.getUTCMonth(), intervalEnd.getUTCDate()));

    while (cursor <= normalizedEnd) {
      const monthEnd = getMonthEndUTC(cursor);
      const bucketEnd = monthEnd < normalizedEnd ? monthEnd : normalizedEnd;
      const bucketDays = calculateStorageDays(cursor, bucketEnd, status);

      const activeEntries = Array.from(inventory.entries()).filter(([_, qty]) => qty >= 1e-9);
      const balancesSnapshot = getCommodityBalancesSnapshot();

      for (const [invKey, qty] of activeEntries) {
        const sepIdx = invKey.indexOf('||');
        const warehouseId = sepIdx >= 0 ? invKey.slice(0, sepIdx) : '';
        const commodityKey = sepIdx >= 0 ? invKey.slice(sepIdx + 2) : invKey;
        const commodityRate = getRate(commodityKey);
        const itemRent = roundCurrency(qty * commodityRate * bucketDays);
        const displayName = commodityDisplayNames.get(commodityKey) || commodityKey;
        const startStr = formatDateToString(cursor);
        const txnPayload = getTransactionPayload(startStr, commodityKey);

        rawSteps.push({
          stepNo: 0,
          startDate: startStr,
          endDate: formatDateToString(bucketEnd),
          daysDifference: bucketDays,
          quantityMT: qty,
          commodity: displayName,
          warehouseId: warehouseId || undefined,
          inventoryBalances: balancesSnapshot,
          ratePerDayPerMT: commodityRate,
          rentAmount: itemRent,
          transaction: txnPayload,
        });
      }

      cursor = addDaysUTC(bucketEnd, 1);
    }
  };

  // If no transactions, return empty ledger
  if (sortedTransactions.length === 0) {
    return {
      clientName: safeClientName,
      ledgerSteps: [],
      totalRent: 0,
      totalPaid: payments.reduce((sum, p) => sum + p.amount, 0),
      balance: 0,
      paymentHistory: payments.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()),
      calculationDate: new Date().toISOString().split('T')[0],
    };
  }

  // Process each transaction interval
  for (let i = 0; i < sortedTransactions.length; i++) {
    const currentTxn = sortedTransactions[i];
    const currentDate = parseDate(currentTxn.date);
    
    // Get the previous date (or today if first transaction)
    let previousDate: Date;
    if (i === 0) {
      previousDate = currentDate;
    } else {
      previousDate = parseDate(sortedTransactions[i - 1].date);
    }

    // Calculate rent from previousDate up to the day before currentDate (inclusive)
    if (i > 0 && currentDate.getTime() > previousDate.getTime()) {
      const intervalEnd = addDaysUTC(currentDate, -1);
      pushBucketSteps(previousDate, intervalEnd, 'COMPLETED');
    }

    // Update inventory after transaction (grouped by warehouseId + commodity)
    const warehouseKey = currentTxn.warehouseId ? String(currentTxn.warehouseId).trim() : '';
    const commodity = normalizeCommodityName(currentTxn.commodityName);
    const invKey = `${warehouseKey}||${commodity}`;
    const currentQty = inventory.get(invKey) || 0;
    if (currentTxn.direction === 'INWARD') {
      inventory.set(invKey, currentQty + currentTxn.mt);
    } else {
      const nextQty = currentQty - currentTxn.mt;
      inventory.set(invKey, nextQty < 1e-9 ? 0 : nextQty); // Prevent negative & floating point remnants
    }
  }

  // Final period: from last transaction to today's as-of date (inclusive, matching Invoice module)
  if (sortedTransactions.length > 0) {
    const lastTxnDate = parseDate(sortedTransactions[sortedTransactions.length - 1].date);
    const now = new Date();
    const asOfDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    const totalQuantity = Array.from(inventory.values()).reduce((sum, qty) => sum + qty, 0);
    if (lastTxnDate <= asOfDate && totalQuantity >= 1e-9) {
      pushBucketSteps(lastTxnDate, asOfDate, 'ACTIVE');
    }
  }

  // Consolidate consecutive entries for the same commodity and inward/stock reference
  // when quantity, rent rate, and pricing conditions remain unchanged.
  const ledgerSteps = consolidateLedgerSteps(rawSteps);

  // Calculate totals
  const totalRent = roundCurrency(ledgerSteps.reduce((sum, step) => sum + step.rentAmount, 0));
  // Guard against undefined date on payments to prevent NaN sort.
  const sortedPayments = [...payments].sort((a, b) => {
    const pa = a.date ? new Date(a.date).getTime() : 0;
    const pb = b.date ? new Date(b.date).getTime() : 0;
    return pa - pb;
  });
  const totalPaid = roundCurrency(sortedPayments.reduce((sum, p) => sum + p.amount, 0));
  const rentPaid = roundCurrency(Math.min(totalPaid, totalRent));

  // Balance = Total Rent - Total Paid
  const balance = roundCurrency(totalRent - totalPaid);

  const calculationDate = new Date();
  calculationDate.setHours(0, 0, 0, 0);

  return {
    clientName: safeClientName,
    ledgerSteps,
    totalRent,
    totalPaid,
    rentPaid,
    balance,
    paymentHistory: sortedPayments,
    calculationDate: formatDateToString(calculationDate),
  };
}

/**
 * Export ledger as CSV (for audit trails)
 */
export function exportLedgerAsCSV(summary: LedgerSummary): string {
  const lines: string[] = [];
  const formatCSVCell = (val: any) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const safeClient = sanitizeClientName(summary.clientName);

  lines.push(`Client Name,${formatCSVCell(safeClient)}`);
  lines.push(`Calculation Date,${formatCSVCell(summary.calculationDate)}`);
  lines.push('');
  lines.push('LEDGER STEPS');
  lines.push('Step No,Commodity,Start Date,End Date,Days,Quantity (MT),Rate (₹/day/MT),Rent Amount (₹),Transaction Id,Gate Pass');
  
  summary.ledgerSteps.forEach(step => {
    lines.push([
      step.stepNo,
      step.commodity || '-',
      step.startDate,
      step.endDate,
      step.daysDifference,
      step.quantityMT,
      step.ratePerDayPerMT,
      step.rentAmount,
      sanitizeTransactionId(step.transaction?.transactionId, '-'),
      step.transaction?.gatePass || '-'
    ].map(formatCSVCell).join(','));
  });
  
  lines.push('');
  lines.push('SUMMARY');
  lines.push(`Total Rent,${formatCSVCell(summary.totalRent)}`);
  lines.push(`Total Paid,${formatCSVCell(summary.totalPaid)}`);
  lines.push(`Outstanding Balance,${formatCSVCell(summary.balance)}`);
  
  return lines.join('\n');
}

/**
 * Calculates remaining stock automatically from actual inward and outward transaction records:
 * Remaining Stock = Total Inward Stock − Total Outward Stock
 * Grouped by warehouse + commodity + client, with top-level totals derived directly from the breakdown.
 */
export function calculateRemainingStock(transactions: Transaction[]): TotalRemainingStockSummary {
  const breakdownMap = new Map<string, {
    warehouseId: string;
    warehouseName: string;
    commodityName: string;
    clientId?: string;
    clientName: string;
    inwardBags: number;
    outwardBags: number;
    inwardMT: number;
    outwardMT: number;
    receiptCount: number;
    outwardCount: number;
    transactionCount: number;
    lastTransactionDate?: string;
    receiptNumbers: Set<string>;
  }>();

  (transactions || []).forEach((txn) => {
    const direction = (txn.direction || '').toUpperCase();
    if (direction !== 'INWARD' && direction !== 'OUTWARD') return;

    const mt = Math.abs(Number(txn.mt || 0));
    const rawBags = txn.bagsCount != null
      ? Number(txn.bagsCount)
      : (txn.bags !== undefined && txn.bags !== null && txn.bags !== '' ? Number(txn.bags) : 0);
    const bags = Number.isFinite(rawBags) ? Math.max(0, rawBags) : 0;

    const warehouseId = txn.warehouseId ? String(txn.warehouseId).trim() : 'general';
    const warehouseName = txn.warehouseName || (warehouseId === 'general' ? 'General Warehouse' : 'Warehouse');
    const commodityName = (txn.commodityName || 'General Commodity').trim();
    const commodityKey = normalizeCommodityName(commodityName) || 'GENERAL COMMODITY';
    const clientId = (txn as any).clientId ? String((txn as any).clientId).trim() : '';
    const clientName = sanitizeClientName(txn.clientName, 'Unknown Client');
    const clientKey = (clientId || clientName).toUpperCase();

    const groupKey = `${warehouseId}|${commodityKey}|${clientKey}`;

    if (!breakdownMap.has(groupKey)) {
      breakdownMap.set(groupKey, {
        warehouseId,
        warehouseName,
        commodityName,
        clientId: clientId || undefined,
        clientName,
        inwardBags: 0,
        outwardBags: 0,
        inwardMT: 0,
        outwardMT: 0,
        receiptCount: 0,
        outwardCount: 0,
        transactionCount: 0,
        lastTransactionDate: undefined,
        receiptNumbers: new Set<string>(),
      });
    }

    const item = breakdownMap.get(groupKey)!;

    item.transactionCount += 1;
    if (txn.date) {
      const dStr = formatDateToString(txn.date);
      if (!item.lastTransactionDate || dStr > item.lastTransactionDate) {
        item.lastTransactionDate = dStr;
      }
    }

    const ref = txn.receiptNumber || txn.transactionId || txn.gatePass;
    if (ref && ref !== '-' && !isMongoObjectId(ref)) {
      item.receiptNumbers.add(ref);
    }

    if (direction === 'INWARD') {
      item.inwardBags += bags;
      item.inwardMT += mt;
      item.receiptCount += 1;
    } else {
      item.outwardBags += bags;
      item.outwardMT += mt;
      item.outwardCount += 1;
    }
  });

  const breakdown: StockSummaryBreakdownItem[] = Array.from(breakdownMap.values()).map((item) => {
    const remBags = item.inwardBags - item.outwardBags;
    const rawRemMT = item.inwardMT - item.outwardMT;
    const remMT = Math.abs(rawRemMT) < 1e-9 ? 0 : Number(rawRemMT.toFixed(4));
    const remKG = Number((remMT * 1000).toFixed(2));
    const inMT = Number(item.inwardMT.toFixed(4));
    const outMT = Number(item.outwardMT.toFixed(4));

    return {
      warehouseId: item.warehouseId,
      warehouseName: item.warehouseName,
      commodityName: item.commodityName,
      clientId: item.clientId,
      clientName: item.clientName,
      inward: {
        bags: item.inwardBags,
        weightMT: inMT,
        weightKG: Number((inMT * 1000).toFixed(2)),
      },
      outward: {
        bags: item.outwardBags,
        weightMT: outMT,
        weightKG: Number((outMT * 1000).toFixed(2)),
      },
      remaining: {
        bags: remBags,
        weightMT: remMT,
        weightKG: remKG,
      },
      receiptCount: item.receiptCount,
      outwardCount: item.outwardCount,
      transactionCount: item.transactionCount,
      lastTransactionDate: item.lastTransactionDate,
      receiptNumbers: Array.from(item.receiptNumbers),
    };
  }).sort((a, b) => a.warehouseName.localeCompare(b.warehouseName) || a.commodityName.localeCompare(b.commodityName));

  // Derive warehouse summaries directly from breakdown items
  const warehouseMap = new Map<string, {
    warehouseId: string;
    warehouseName: string;
    inwardBags: number;
    outwardBags: number;
    inwardMT: number;
    outwardMT: number;
    commodityBreakdown: StockSummaryBreakdownItem[];
  }>();

  breakdown.forEach((item) => {
    if (!warehouseMap.has(item.warehouseId)) {
      warehouseMap.set(item.warehouseId, {
        warehouseId: item.warehouseId,
        warehouseName: item.warehouseName,
        inwardBags: 0,
        outwardBags: 0,
        inwardMT: 0,
        outwardMT: 0,
        commodityBreakdown: [],
      });
    }
    const wh = warehouseMap.get(item.warehouseId)!;
    wh.inwardBags += item.inward.bags;
    wh.outwardBags += item.outward.bags;
    wh.inwardMT += item.inward.weightMT;
    wh.outwardMT += item.outward.weightMT;
    wh.commodityBreakdown.push(item);
  });

  const warehouseSummaries: WarehouseStockSummary[] = Array.from(warehouseMap.values()).map((wh) => {
    const remBags = wh.inwardBags - wh.outwardBags;
    const rawWhRemMT = wh.inwardMT - wh.outwardMT;
    const remMT = Math.abs(rawWhRemMT) < 1e-9 ? 0 : Number(rawWhRemMT.toFixed(4));
    const remKG = Number((remMT * 1000).toFixed(2));
    const inMT = Number(wh.inwardMT.toFixed(4));
    const outMT = Number(wh.outwardMT.toFixed(4));

    return {
      warehouseId: wh.warehouseId,
      warehouseName: wh.warehouseName,
      inward: {
        bags: wh.inwardBags,
        weightMT: inMT,
        weightKG: Number((inMT * 1000).toFixed(2)),
      },
      outward: {
        bags: wh.outwardBags,
        weightMT: outMT,
        weightKG: Number((outMT * 1000).toFixed(2)),
      },
      remaining: {
        bags: remBags,
        weightMT: remMT,
        weightKG: remKG,
      },
      commodityBreakdown: wh.commodityBreakdown,
    };
  }).sort((a, b) => a.warehouseName.localeCompare(b.warehouseName));

  // Derive top-level totals directly from breakdown items so totals always match breakdown
  const totalInwardBags = breakdown.reduce((sum, item) => sum + item.inward.bags, 0);
  const totalOutwardBags = breakdown.reduce((sum, item) => sum + item.outward.bags, 0);
  const totalInwardMT = breakdown.reduce((sum, item) => sum + item.inward.weightMT, 0);
  const totalOutwardMT = breakdown.reduce((sum, item) => sum + item.outward.weightMT, 0);
  const remainingBags = totalInwardBags - totalOutwardBags;
  const rawRemainingMT = totalInwardMT - totalOutwardMT;
  const remainingMT = Math.abs(rawRemainingMT) < 1e-9 ? 0 : Number(rawRemainingMT.toFixed(4));
  const remainingKG = Number((remainingMT * 1000).toFixed(2));
  const inMT = Number(totalInwardMT.toFixed(4));
  const outMT = Number(totalOutwardMT.toFixed(4));

  return {
    inward: {
      bags: totalInwardBags,
      weightMT: inMT,
      weightKG: Number((inMT * 1000).toFixed(2)),
    },
    outward: {
      bags: totalOutwardBags,
      weightMT: outMT,
      weightKG: Number((outMT * 1000).toFixed(2)),
    },
    remaining: {
      bags: remainingBags,
      weightMT: remainingMT,
      weightKG: remainingKG,
    },
    warehouseSummaries,
    breakdown,
  };
}
