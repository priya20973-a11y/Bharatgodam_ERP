export interface DraftConflictCandidate {
  transactionId: string;
  lineIndex: number;
  scopeKey: string;
  lotNo: string;
  lotNoKey: string;
  version: number;
}

export interface DraftConflictBucket {
  scopeKey: string;
  lotNo: string;
  lotNoKey: string;
  candidates: DraftConflictCandidate[];
}

type JsonRecord = Record<string, unknown>;

const conflictScopeModes = new Set([
  'user',
  'warehouse-season-client',
  'warehouse-season',
  'warehouse',
]);

export function getConflictScopeMode(): string {
  const configuredMode = process.env.COLD_INWARD_DRAFT_CONFLICT_SCOPE || 'user';
  return conflictScopeModes.has(configuredMode) ? configuredMode : 'user';
}

export function normalizeLotNo(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const lotNo = value.trim();
  if (!lotNo || lotNo === '-') return undefined;
  return lotNo.toLocaleLowerCase('en-US');
}

export function getDuplicateLotConflictReason(lotNo: string, draftCount: number): string {
  const source = draftCount > 1 ? 'multiple drafts' : 'multiple entries in one draft';
  return `Duplicate Lot No. ${lotNo} found in ${source}.`;
}

export function getSeasonKey(value: unknown, fallbackDate = new Date()): string {
  const date = value ? new Date(String(value)) : fallbackDate;
  const validDate = Number.isNaN(date.getTime()) ? fallbackDate : date;
  return String(validDate.getUTCFullYear());
}

export function getConflictScopeKey(input: {
  userId: string;
  warehouseId: string;
  clientId: string;
  seasonKey: string;
}): string {
  const mode = getConflictScopeMode();
  if (mode === 'user') return input.userId;
  const parts = [input.userId, input.warehouseId];
  if (mode !== 'warehouse') parts.push(input.seasonKey);
  if (mode === 'warehouse-season-client') parts.push(input.clientId);
  return parts.join(':');
}

export function groupDraftConflictCandidates(
  candidates: DraftConflictCandidate[],
): DraftConflictBucket[] {
  const buckets = new Map<string, DraftConflictBucket>();
  for (const candidate of candidates) {
    const key = `${candidate.scopeKey}:${candidate.lotNoKey}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.candidates.push(candidate);
    } else {
      buckets.set(key, {
        scopeKey: candidate.scopeKey,
        lotNo: candidate.lotNo,
        lotNoKey: candidate.lotNoKey,
        candidates: [candidate],
      });
    }
  }
  return [...buckets.values()].filter((bucket) => bucket.candidates.length > 1);
}

export function sumClientLine(
  first: JsonRecord,
  second: JsonRecord,
): { merged: JsonRecord; differingFields: string[] } {
  const differingFields = [
    'grade',
    'farmerName',
    'villageName',
    'stockType',
    'gradingApplied',
    'gradingChargeType',
    'gradingRate',
  ].filter((field) => !sameValue(first[field], second[field]));
  const merged: JsonRecord = { ...first };
  const firstStacks = Array.isArray(first.stacks) ? first.stacks as JsonRecord[] : [];
  const secondStacks = Array.isArray(second.stacks) ? second.stacks as JsonRecord[] : [];
  const combinedStacks = new Map<string, JsonRecord>();

  for (const stack of [...firstStacks, ...secondStacks]) {
    const key = [
      normalizeStackPart(stack.chamberName ?? stack.chamberNo),
      normalizeStackPart(stack.floorNo ?? stack.floorName),
      normalizeStackPart(stack.stackNo ?? stack.stackName),
    ].join(':');
    const existing = combinedStacks.get(key);
    if (existing) {
      existing.allocatedWeight = numberValue(existing.allocatedWeight) + numberValue(stack.allocatedWeight);
      existing.allocatedBags = numberValue(existing.allocatedBags) + numberValue(stack.allocatedBags);
    } else {
      combinedStacks.set(key, { ...stack });
    }
  }
  merged.stacks = [...combinedStacks.values()];
  return { merged, differingFields };
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function normalizeStackPart(value: unknown): string {
  return String(value ?? '').replace(/^(chamber|floor|stack)\s*/i, '').trim().toLocaleLowerCase('en-US');
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
