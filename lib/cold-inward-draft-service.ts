import crypto from 'node:crypto';
import mongoose, { type ClientSession } from 'mongoose';
import type { Session } from 'next-auth';
import Client from '@/lib/models/Client';
import ColdCommodity from '@/lib/models/ColdCommodity';
import ColdInwardDraftConflict, {
  type IColdInwardDraftConflictMember,
} from '@/lib/models/ColdInwardDraftConflict';
import ColdStorageOfflineDraft, {
  type IColdInwardDraftLotEntry,
} from '@/lib/models/ColdStorageOfflineDraft';
import ColdWarehouse from '@/lib/models/ColdWarehouse';
import { getSeasonKey, getConflictScopeKey, groupDraftConflictCandidates, normalizeLotNo } from '@/lib/cold-inward-draft-domain';
import { getTenantFilter, getWarehouseFilter } from '@/lib/ownership';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function objectId(value: unknown, fieldName: string): mongoose.Types.ObjectId {
  if (typeof value !== 'string' || !mongoose.Types.ObjectId.isValid(value)) {
    throw new Error(`A valid ${fieldName} is required for an Inward Draft.`);
  }
  return new mongoose.Types.ObjectId(value);
}

function getClientLineCommodityId(client: JsonRecord, common: JsonRecord): string {
  const commodityId = common.sameCommodity === true ? common.commodityId : client.commodityId;
  return typeof commodityId === 'string' ? commodityId : '';
}

export async function buildInwardLotEntries(
  payload: JsonRecord,
  session: Session,
  dbSession?: ClientSession,
): Promise<IColdInwardDraftLotEntry[]> {
  const common = isRecord(payload.common) ? payload.common : {};
  const clients = Array.isArray(payload.clients) ? payload.clients.filter(isRecord) : [];
  if (clients.length === 0) {
    throw new Error('An Inward Draft must include at least one client line.');
  }

  const warehouseId = typeof payload.warehouseId === 'string'
    ? payload.warehouseId
    : typeof common.warehouseId === 'string' ? common.warehouseId : '';
  const warehouseObjectId = objectId(warehouseId, 'warehouse');
  const tenantFilter = getTenantFilter(session);
  const warehouseFilter = getWarehouseFilter(session, '_id');
  const warehouse = await ColdWarehouse.findOne({
    $and: [
      { _id: warehouseObjectId },
      tenantFilter,
      warehouseFilter,
    ],
  }).session(dbSession || null).lean();
  if (!warehouse) throw new Error('The selected warehouse is not available to this account.');

  const clientIds = clients.map((client) => objectId(client.clientId, 'client'));
  const clientDocuments = await Client.find({
    _id: { $in: clientIds },
    ...tenantFilter,
  }).session(dbSession || null).lean();
  const clientsById = new Map(clientDocuments.map((client) => [String(client._id), client]));
  if (clientsById.size !== new Set(clientIds.map(String)).size) {
    throw new Error('One or more selected clients are not available to this account.');
  }

  const commodityIds = clients.map((client) =>
    objectId(getClientLineCommodityId(client, common), 'commodity'),
  );
  const commodityDocuments = await ColdCommodity.find({
    _id: { $in: commodityIds },
    ...tenantFilter,
  }).session(dbSession || null).lean();
  const commoditiesById = new Map(commodityDocuments.map((commodity) => [String(commodity._id), commodity]));
  if (commoditiesById.size !== new Set(commodityIds.map(String)).size) {
    throw new Error('One or more selected commodities are not available to this account.');
  }

  const seasonKey = getSeasonKey(common.date);
  return clients.map((client, lineIndex) => {
    const clientId = String(client.clientId);
    const commodityId = getClientLineCommodityId(client, common);
    const clientDocument = clientsById.get(clientId);
    const commodityDocument = commoditiesById.get(commodityId);
    const rawLotNo = typeof client.lotNo === 'string' ? client.lotNo.trim() : '';
    const lotNoKey = normalizeLotNo(rawLotNo) || (rawLotNo === '-' ? '-' : '');

    return {
      lineIndex,
      lotNo: rawLotNo,
      lotNoKey,
      clientId,
      clientName: clientDocument?.name || 'Unknown client',
      commodityId,
      commodity: commodityDocument?.name || 'Unknown commodity',
      variety: commodityDocument?.type || '',
      warehouseId,
      warehouse: warehouse.name || 'Unknown warehouse',
      seasonKey,
    };
  });
}

function getMemberMetrics(
  draft: {
    _id: string;
    revision: number;
    createdAt: Date;
    createdByDevice?: string;
    payload: JsonRecord;
  },
  entry: IColdInwardDraftLotEntry,
): IColdInwardDraftConflictMember {
  const clients: unknown[] = Array.isArray(draft.payload.clients) ? draft.payload.clients : [];
  const rawClient = clients[entry.lineIndex];
  const client = isRecord(rawClient) ? rawClient : {};
  const stackValues: unknown[] = Array.isArray(client.stacks) ? client.stacks : [];
  const stacks = stackValues.filter(isRecord);
  const rawDeviceId = draft.createdByDevice || 'unknown';
  return {
    transactionId: draft._id,
    lineIndex: entry.lineIndex,
    version: draft.revision,
    clientId: entry.clientId,
    clientName: entry.clientName,
    commodityId: entry.commodityId,
    lotNo: entry.lotNo,
    commodity: entry.commodity,
    variety: entry.variety,
    warehouse: entry.warehouse,
    deviceId: rawDeviceId,
    createdAt: draft.createdAt,
    quantityKg: stacks.reduce((sum, stack) => sum + Number(stack.allocatedWeight || 0), 0),
    bags: stacks.reduce((sum, stack) => sum + Number(stack.allocatedBags || 0), 0),
    grade: typeof client.grade === 'string' ? client.grade : '',
    mergeFields: {
      farmerName: typeof client.farmerName === 'string' ? client.farmerName : '',
      villageName: typeof client.villageName === 'string' ? client.villageName : '',
      stockType: typeof client.stockType === 'string' ? client.stockType : '',
      gradingApplied: Boolean(client.gradingApplied),
      gradingChargeType: typeof client.gradingChargeType === 'string' ? client.gradingChargeType : '',
      gradingRate: Number(client.gradingRate || 0),
    },
    stacks: stacks.map((stack) => ({
      chamber: String(stack.chamberName ?? stack.chamberNo ?? ''),
      floor: String(stack.floorNo ?? stack.floorName ?? ''),
      stack: String(stack.stackNo ?? stack.stackName ?? ''),
      quantityKg: Number(stack.allocatedWeight || 0),
      bags: Number(stack.allocatedBags || 0),
    })),
  };
}

export async function refreshUserLotConflicts(
  userId: string,
  dbSession: ClientSession,
): Promise<void> {
  const drafts = await ColdStorageOfflineDraft.find({
    userId,
    type: 'COLD_INWARD',
    status: { $in: ['DRAFT', 'CONFLICT'] },
    isDeleted: { $ne: true },
  }).session(dbSession).lean();
  const existingGroups = await ColdInwardDraftConflict.find({
    userId,
    status: 'OPEN',
  }).session(dbSession).lean();

  const candidates = drafts.flatMap((draft) =>
    (draft.lotEntries || [])
      .filter((entry) => entry.lotNoKey && entry.lotNoKey !== '-')
      .map((entry) => ({
        transactionId: String(draft._id),
        lineIndex: entry.lineIndex,
        scopeKey: getConflictScopeKey({
          userId,
          warehouseId: entry.warehouseId,
          clientId: entry.clientId,
          seasonKey: entry.seasonKey,
        }),
        lotNo: entry.lotNo,
        lotNoKey: entry.lotNoKey,
        version: draft.revision,
      })),
  );
  const buckets = groupDraftConflictCandidates(candidates);
  const openGroupIds = new Set<string>();
  const groupIdByBucket = new Map<string, string>();
  const conflictByLine = new Map<string, string>();

  for (const bucket of buckets) {
    const existing = existingGroups.find((group) =>
      group.scopeKey === bucket.scopeKey && group.lotNoKey === bucket.lotNoKey,
    );
    const groupId = existing?._id || crypto.randomUUID();
    groupIdByBucket.set(`${bucket.scopeKey}:${bucket.lotNoKey}`, groupId);
    openGroupIds.add(groupId);
    for (const candidate of bucket.candidates) {
      conflictByLine.set(
        `${candidate.transactionId}:${candidate.lineIndex}`,
        groupId,
      );
    }
  }

  const nextDrafts = new Map(drafts.map((draft) => {
    const lotEntries = (draft.lotEntries || []).map((entry) => {
      const conflictGroupId = conflictByLine.get(`${String(draft._id)}:${entry.lineIndex}`);
      return {
        ...entry,
        ...(conflictGroupId ? { conflictGroupId } : { conflictGroupId: undefined }),
      };
    });
    const conflictGroupIds = [...new Set(
      lotEntries.map((entry) => entry.conflictGroupId).filter((value): value is string => !!value),
    )];
    const status = conflictGroupIds.length > 0 ? 'CONFLICT' : 'DRAFT';
    const changed = status !== draft.status ||
      JSON.stringify(lotEntries) !== JSON.stringify(draft.lotEntries || []) ||
      JSON.stringify(conflictGroupIds) !== JSON.stringify(draft.conflictGroupIds || []);
    return [String(draft._id), {
      draft,
      lotEntries,
      conflictGroupIds,
      status,
      revision: draft.revision + (changed ? 1 : 0),
      changed,
    }] as const;
  }));

  for (const bucket of buckets) {
    const existing = existingGroups.find((group) =>
      group.scopeKey === bucket.scopeKey && group.lotNoKey === bucket.lotNoKey,
    );
    const groupId = groupIdByBucket.get(`${bucket.scopeKey}:${bucket.lotNoKey}`) ||
      existing?._id ||
      crypto.randomUUID();
    const members = bucket.candidates.map((candidate) => {
      const next = nextDrafts.get(candidate.transactionId);
      const lotEntry = next?.lotEntries.find((entry) => entry.lineIndex === candidate.lineIndex);
      return next && lotEntry
        ? getMemberMetrics({ ...next.draft, revision: next.revision }, lotEntry)
        : undefined;
    }).filter((member): member is IColdInwardDraftConflictMember => !!member);
    const firstCandidate = bucket.candidates[0];
    const firstDraft = firstCandidate
      ? drafts.find((draft) => String(draft._id) === firstCandidate.transactionId)
      : undefined;
    const firstEntry = firstDraft?.lotEntries?.find((entry) => entry.lineIndex === firstCandidate?.lineIndex);
    const membersChanged = !existing || JSON.stringify(existing.members) !== JSON.stringify(members);

    if (membersChanged) {
      await ColdInwardDraftConflict.updateOne(
        { _id: groupId },
        {
          $set: {
            userId,
            warehouseId: firstEntry?.warehouseId || '',
            clientId: firstEntry?.clientId || '',
            seasonKey: firstEntry?.seasonKey || '',
            scopeKey: bucket.scopeKey,
            lotNo: bucket.lotNo,
            lotNoKey: bucket.lotNoKey,
            members,
            status: 'OPEN',
            version: existing ? existing.version + 1 : 1,
            resolvedBy: undefined,
            resolvedByName: undefined,
            resolvedByDevice: undefined,
            resolvedAt: undefined,
            resolutionAction: undefined,
            resolutionRequestId: undefined,
          },
          $setOnInsert: { _id: groupId },
        },
        { upsert: true, session: dbSession },
      );
    }
  }

  for (const group of existingGroups) {
    if (!openGroupIds.has(group._id)) {
      await ColdInwardDraftConflict.updateOne(
        { _id: group._id, status: 'OPEN' },
        { $set: { status: 'RESOLVED', resolvedAt: new Date() }, $inc: { version: 1 } },
        { session: dbSession },
      );
    }
  }

  for (const next of nextDrafts.values()) {
    if (!next.changed) continue;

    await ColdStorageOfflineDraft.updateOne(
      { _id: next.draft._id, userId },
      {
        $set: {
          lotEntries: next.lotEntries,
          conflictGroupIds: next.conflictGroupIds,
          status: next.status,
        },
        $inc: { revision: 1, version: 1 },
      },
      { session: dbSession },
    );
  }
}

export async function refreshUserLotConflictsAfterCommit(userId: string): Promise<void> {
  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      await refreshUserLotConflicts(userId, dbSession);
    });
  } finally {
    await dbSession.endSession();
  }
}

export function getConflictScopeForEntry(
  userId: string,
  entry: IColdInwardDraftLotEntry,
): string {
  return getConflictScopeKey({
    userId,
    warehouseId: entry.warehouseId,
    clientId: entry.clientId,
    seasonKey: entry.seasonKey,
  });
}
