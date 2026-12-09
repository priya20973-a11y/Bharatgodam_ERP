import { isDeepStrictEqual } from 'node:util';
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import type { Session } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import connectToDatabase from '@/lib/mongoose';
import mongoose from 'mongoose';
import ColdInwardDraftConflict from '@/lib/models/ColdInwardDraftConflict';
import ColdStorageOfflineDraft, {
  type ColdStorageOfflineDraftType,
  type IColdStorageOfflineDraft,
} from '@/lib/models/ColdStorageOfflineDraft';
import ColdStorageOfflineDraftSyncState, {
  ensureOfflineDraftSyncUniqueIndex,
  type ColdStorageOfflineDraftSyncStatus,
} from '@/lib/models/ColdStorageOfflineDraftSyncState';
import { isTrustedRequestOrigin } from '@/lib/offline-origin';
import {
  buildInwardLotEntries,
  refreshUserLotConflicts,
  refreshUserLotConflictsAfterCommit,
} from '@/lib/cold-inward-draft-service';

export const dynamic = 'force-dynamic';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedTypes: ColdStorageOfflineDraftType[] = ['COLD_INWARD', 'COLD_OUTWARD'];
const maximumRequestBytes = 5 * 1024 * 1024;
const allowedMetadataStatuses: ColdStorageOfflineDraftSyncStatus[] = [
  'PENDING',
  'SYNCING',
  'FAILED',
  'DELETED',
];

function moduleForType(type: ColdStorageOfflineDraftType) {
  return type === 'COLD_INWARD' ? 'inward' : 'outward';
}

function canViewDraftType(session: Session, type: ColdStorageOfflineDraftType) {
  const mod = moduleForType(type);
  return (
    hasPermission(session, mod, 'view') ||
    hasPermission(session, mod, 'create') ||
    hasPermission(session, mod, 'edit') ||
    hasPermission(session, mod, 'delete') ||
    hasPermission(session, mod, 'post')
  );
}

function serializeDraft(draft: IColdStorageOfflineDraft | Record<string, unknown>) {
  const value = draft as IColdStorageOfflineDraft;
  return {
    transactionId: String(value._id),
    type: value.type,
    payload: value.payload,
    status: value.status,
    revision: value.revision,
    version: value.version ?? value.revision,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    createdByDevice: value.createdByDevice || 'unknown',
    updatedByDevice: value.updatedByDevice || value.createdByDevice || 'unknown',
    lotEntries: value.lotEntries || [],
    conflictGroupIds: value.conflictGroupIds || [],
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | NextResponse> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maximumRequestBytes) {
    return NextResponse.json({ error: 'Offline draft is too large.' }, { status: 413 });
  }

  try {
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid offline draft request.' }, { status: 400 });
    }
    return body as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid offline draft request.' }, { status: 400 });
  }
}

function isResponse(value: Record<string, unknown> | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}

function isDuplicateKeyError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 11000;
}

function serializeForUser(draft: IColdStorageOfflineDraft) {
  return serializeDraft(draft);
}

function getPayloadWarehouseId(
  type: ColdStorageOfflineDraftType,
  payload: Record<string, unknown>,
  lotEntries: IColdStorageOfflineDraft['lotEntries'] = [],
) {
  if (type === 'COLD_INWARD') {
    const common = payload.common && typeof payload.common === 'object'
      ? payload.common as Record<string, unknown>
      : {};
    return String(lotEntries[0]?.warehouseId || common.warehouseId || payload.warehouseId || '');
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  const firstItem = items[0] && typeof items[0] === 'object'
    ? items[0] as Record<string, unknown>
    : {};
  return String(payload.warehouseId || firstItem.warehouseId || '');
}

function warehouseScope(session: Session, requestedWarehouseId: string | null) {
  const user = session.user as Session['user'] & {
    isStaff?: boolean;
    assignedWarehouseIds?: string[];
  };
  const assignedIds = user.isStaff
    ? (user.assignedWarehouseIds || []).map(String)
    : undefined;

  if (requestedWarehouseId) {
    if (assignedIds && !assignedIds.includes(requestedWarehouseId)) return [];
    return [requestedWarehouseId];
  }
  return assignedIds;
}

function draftWarehouseFilter(warehouseIds: string[] | undefined) {
  if (warehouseIds === undefined) return {};
  return {
    $or: [
      { 'payload.warehouseId': { $in: warehouseIds } },
      { 'payload.common.warehouseId': { $in: warehouseIds } },
      { 'payload.items.warehouseId': { $in: warehouseIds } },
      { 'lotEntries.warehouseId': { $in: warehouseIds } },
    ],
  };
}

function countDraftsByType(
  type: ColdStorageOfflineDraftType,
  drafts: Array<ReturnType<typeof serializeDraft>>,
  pendingStates: Array<{
    transactionId: string;
    type: ColdStorageOfflineDraftType;
  }>,
) {
  const typeDrafts = drafts.filter((draft) => draft.type === type);
  const typePending = pendingStates.filter((state) => state.type === type);
  const draftIds = new Set(typeDrafts.map((draft) => draft.transactionId));
  const pendingIds = new Set(typePending.map((state) => state.transactionId));
  const ordinaryDraftIds = new Set(
    typeDrafts
      .filter((draft) => draft.status === 'DRAFT')
      .map((draft) => draft.transactionId),
  );
  const draftCount = new Set([
    ...ordinaryDraftIds,
    ...Array.from(pendingIds).filter((id) => !draftIds.has(id)),
  ]).size;

  return {
    all: new Set([...draftIds, ...pendingIds]).size,
    drafts: draftCount,
    pending: pendingIds.size,
    synced: Array.from(ordinaryDraftIds).filter((id) => !pendingIds.has(id)).length,
    conflicts: typeDrafts.filter((draft) => draft.status === 'CONFLICT').length,
  };
}

export async function GET(request?: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userAllowedTypes = allowedTypes.filter((type) => canViewDraftType(session, type));
    const requestedWarehouseId = request
      ? new URL(request.url).searchParams.get('warehouseId')
      : null;
    const warehouseIds = warehouseScope(session, requestedWarehouseId);
    const scopedWarehouseFilter = draftWarehouseFilter(warehouseIds);
    await connectToDatabase();
    await ensureOfflineDraftSyncUniqueIndex();
    if (userAllowedTypes.includes('COLD_INWARD')) {
      const conflictSession = await mongoose.startSession();
      try {
        await conflictSession.withTransaction(async () => {
          await refreshUserLotConflicts(session.user.id, conflictSession);
        });
      } finally {
        await conflictSession.endSession();
      }
    }
    const drafts = userAllowedTypes.length > 0
      ? await ColdStorageOfflineDraft.find({
        userId: session.user.id,
        status: { $in: ['DRAFT', 'CONFLICT'] },
        isDeleted: { $ne: true },
        type: { $in: userAllowedTypes },
        ...scopedWarehouseFilter,
      }).sort({ updatedAt: -1 }).lean()
      : [];
    const submittedDrafts = userAllowedTypes.length > 0
      ? await ColdStorageOfflineDraft.find({
        userId: session.user.id,
        status: 'SUBMITTED',
        type: { $in: userAllowedTypes },
        ...scopedWarehouseFilter,
      }).select({ _id: 1 }).lean()
      : [];
    const pendingSyncStates = userAllowedTypes.length > 0
      ? await ColdStorageOfflineDraftSyncState.find({
        userId: session.user.id,
        type: { $in: userAllowedTypes },
        status: { $in: ['PENDING', 'SYNCING', 'FAILED'] },
        ...(warehouseIds === undefined ? {} : { warehouseId: { $in: warehouseIds } }),
      }).sort({ updatedAt: -1 }).lean()
      : [];
    const deletedStates = userAllowedTypes.length > 0
      ? await ColdStorageOfflineDraftSyncState.find({
        userId: session.user.id,
        type: { $in: userAllowedTypes },
        status: 'DELETED',
        ...(warehouseIds === undefined ? {} : { warehouseId: { $in: warehouseIds } }),
      }).select({ transactionId: 1 }).lean()
      : [];
    const submittedStates = userAllowedTypes.length > 0
      ? await ColdStorageOfflineDraftSyncState.find({
        userId: session.user.id,
        type: { $in: userAllowedTypes },
        status: 'SUBMITTED',
        ...(warehouseIds === undefined ? {} : { warehouseId: { $in: warehouseIds } }),
      }).select({ transactionId: 1 }).lean()
      : [];
    const rawConflicts = userAllowedTypes.includes('COLD_INWARD')
      ? await ColdInwardDraftConflict.find({ userId: session.user.id, status: 'OPEN' })
        .sort({ updatedAt: -1 })
        .lean()
      : [];
    const rawResolvedConflicts = userAllowedTypes.includes('COLD_INWARD')
      ? await ColdInwardDraftConflict.find({
        userId: session.user.id,
        status: 'RESOLVED',
        resolvedAt: { $gte: new Date(Date.now() - 5 * 60 * 1000) },
      }).sort({ resolvedAt: -1 }).lean()
      : [];
    const serializedDrafts = drafts.map(serializeForUser);
    const visibleDraftIds = new Set(serializedDrafts.map((draft) => draft.transactionId));
    const conflicts = rawConflicts.filter((conflict) =>
      conflict.members.some((member) => visibleDraftIds.has(member.transactionId)),
    );
    const resolvedConflicts = rawResolvedConflicts.filter((conflict) =>
      conflict.members.some((member) => visibleDraftIds.has(member.transactionId)),
    );
    const allSubmittedIds = new Set([
      ...submittedDrafts.map((draft) => String(draft._id)),
      ...submittedStates.map((state) => state.transactionId),
    ]);
    const allDeletedIds = new Set([
      ...deletedStates.map((state) => state.transactionId),
      ...(await ColdStorageOfflineDraft.find({
        userId: session.user.id,
        isDeleted: true,
        type: { $in: userAllowedTypes },
        ...scopedWarehouseFilter,
      }).select({ _id: 1 }).lean()).map((draft) => String(draft._id)),
    ]);
    const serializedPendingStates = pendingSyncStates.map((state) => ({
      transactionId: state.transactionId,
      type: state.type,
      status: state.status,
      deviceId: state.deviceId || 'unknown',
      warehouseId: state.warehouseId || '',
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
    }));
    const visiblePendingStates = serializedPendingStates.filter(
      (state) => !allSubmittedIds.has(state.transactionId) && !allDeletedIds.has(state.transactionId),
    );
    const serializedDraftsExcludingDeleted = serializedDrafts.filter(
      (draft) => !allDeletedIds.has(draft.transactionId),
    );

    return NextResponse.json(
      {
        allowedTypes: userAllowedTypes,
        drafts: serializedDraftsExcludingDeleted,
        pendingSyncStates: visiblePendingStates,
        submittedTransactionIds: Array.from(allSubmittedIds),
        deletedTransactionIds: Array.from(allDeletedIds),
        countsByType: Object.fromEntries(
          allowedTypes.map((type) => [
            type,
            countDraftsByType(
              type,
              serializedDraftsExcludingDeleted,
              visiblePendingStates,
            ),
          ]),
        ),
        conflicts,
        resolvedConflicts,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('Unable to load shared offline drafts:', error);
    return NextResponse.json(
      { error: 'Unable to load shared offline drafts.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function POST(request: Request) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const parsedBody = await readJsonBody(request);
    if (isResponse(parsedBody)) return parsedBody;
    const states = parsedBody.states;
    if (!Array.isArray(states) || states.length > 200) {
      return NextResponse.json({ error: 'Invalid draft sync metadata.' }, { status: 400 });
    }

    const user = session.user as Session['user'] & {
      isStaff?: boolean;
      assignedWarehouseIds?: string[];
    };
    const assignedWarehouseIds = user.isStaff
      ? new Set((user.assignedWarehouseIds || []).map(String))
      : undefined;
    const validatedStates = states.map((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const state = value as Record<string, unknown>;
      if (
        typeof state.transactionId !== 'string' ||
        !uuidPattern.test(state.transactionId) ||
        typeof state.type !== 'string' ||
        !allowedTypes.includes(state.type as ColdStorageOfflineDraftType) ||
        typeof state.status !== 'string' ||
        !allowedMetadataStatuses.includes(state.status as ColdStorageOfflineDraftSyncStatus) ||
        (state.warehouseId !== undefined &&
          (typeof state.warehouseId !== 'string' || state.warehouseId.length > 100))
      ) return null;
      const type = state.type as ColdStorageOfflineDraftType;
      const mod = moduleForType(type);
      const canSyncState = state.status === 'DELETED'
        ? hasPermission(session, mod, 'delete')
        : hasPermission(session, mod, 'create') || hasPermission(session, mod, 'edit');
      if (!canSyncState) return null;
      const warehouseId = typeof state.warehouseId === 'string' ? state.warehouseId : '';
      if (assignedWarehouseIds && warehouseId && !assignedWarehouseIds.has(warehouseId)) {
        return null;
      }

      return {
        transactionId: state.transactionId,
        type,
        status: state.status as ColdStorageOfflineDraftSyncStatus,
        deviceId: typeof state.deviceId === 'string' ? state.deviceId.slice(0, 100) : 'unknown',
        warehouseId,
      };
    });
    if (validatedStates.some((state) => state === null)) {
      return NextResponse.json({ error: 'Invalid or unauthorized draft sync metadata.' }, { status: 400 });
    }

    await connectToDatabase();
    await ensureOfflineDraftSyncUniqueIndex();
    for (const state of validatedStates) {
      if (!state) continue;
      const existing = await ColdStorageOfflineDraftSyncState.findOne({
        userId: session.user.id,
        transactionId: state.transactionId,
      }).lean();
      if (existing && existing.type !== state.type) {
        return NextResponse.json({ error: 'This transaction ID is already in use.' }, { status: 409 });
      }
      if (existing?.status === 'SUBMITTED' || (
        existing?.status === 'DELETED' && state.status !== 'DELETED'
      )) continue;

      await ColdStorageOfflineDraftSyncState.findOneAndUpdate(
        { userId: session.user.id, transactionId: state.transactionId },
        {
          $set: {
            type: state.type,
            status: state.status,
            deviceId: state.deviceId,
            warehouseId: state.warehouseId,
            updatedBy: session.user.id,
          },
          $setOnInsert: { createdBy: session.user.id },
        },
        { upsert: true, new: true, runValidators: true },
      );
    }

    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return NextResponse.json({ error: 'Draft sync metadata already exists.' }, { status: 409 });
    }
    console.error('Unable to register offline draft sync metadata:', error);
    return NextResponse.json(
      { error: 'Unable to register offline draft sync metadata.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function PUT(request: Request) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  let idempotencyKey: string | undefined;
  let idempotencyUserId: string | undefined;
  let idempotencyType: ColdStorageOfflineDraftType | undefined;
  let idempotencyPayload: unknown;
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const parsedBody = await readJsonBody(request);
    if (isResponse(parsedBody)) return parsedBody;

    const { transactionId, type, payload, expectedRevision } = parsedBody;
    const deviceId = typeof parsedBody.deviceId === 'string'
      ? parsedBody.deviceId.slice(0, 100)
      : 'unknown';
    if (
      typeof transactionId !== 'string' ||
      !uuidPattern.test(transactionId) ||
      typeof type !== 'string' ||
      !allowedTypes.includes(type as ColdStorageOfflineDraftType) ||
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      return NextResponse.json({ error: 'Invalid offline draft.' }, { status: 400 });
    }
    if (
      expectedRevision !== undefined &&
      (!Number.isInteger(expectedRevision) || Number(expectedRevision) < 1)
    ) {
      return NextResponse.json({ error: 'Invalid offline draft revision.' }, { status: 400 });
    }

    const draftType = type as ColdStorageOfflineDraftType;
    const mod = moduleForType(draftType);
    idempotencyKey = transactionId;
    idempotencyUserId = session.user.id;
    idempotencyType = draftType;
    idempotencyPayload = payload;
    if (!hasPermission(session, mod, 'create') && !hasPermission(session, mod, 'edit')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    await connectToDatabase();
    await ensureOfflineDraftSyncUniqueIndex();
    const userId = session.user.id;
    const dbSession = await mongoose.startSession();
    let responseDraft: IColdStorageOfflineDraft | Record<string, unknown> | null = null;
    try {
      await dbSession.withTransaction(async () => {
        const existing = await ColdStorageOfflineDraft.findById(transactionId)
          .session(dbSession)
          .lean();

        if (existing) {
          if (
            String(existing.userId) !== userId ||
            existing.type !== draftType ||
            existing.isDeleted ||
            !['DRAFT', 'CONFLICT'].includes(existing.status)
          ) {
            throw new Error('DRAFT_UNAVAILABLE');
          }

          if (!isDeepStrictEqual(existing.payload, payload)) {
            if (!hasPermission(session, mod, 'edit')) {
              throw new Error('FORBIDDEN');
            }
            if (expectedRevision !== existing.revision) {
              throw new Error('REVISION_CONFLICT');
            }
            const lotEntries = draftType === 'COLD_INWARD'
              ? await buildInwardLotEntries(payload as Record<string, unknown>, session, dbSession)
              : [];
            const updated = await ColdStorageOfflineDraft.findOneAndUpdate(
              {
                _id: transactionId,
                userId,
                type: draftType,
                status: { $in: ['DRAFT', 'CONFLICT'] },
                revision: expectedRevision,
                isDeleted: { $ne: true },
              },
              {
                $set: {
                  payload,
                  lotEntries,
                  updatedBy: userId,
                  updatedByDevice: deviceId,
                },
                $inc: { revision: 1, version: 1 },
              },
              { new: true, runValidators: true, session: dbSession },
            ).lean();
            if (!updated) throw new Error('REVISION_CONFLICT');
          }
        } else {
          if (!hasPermission(session, mod, 'create')) {
            throw new Error('FORBIDDEN');
          }
          if (expectedRevision !== undefined) throw new Error('DRAFT_UNAVAILABLE');
          const lotEntries = draftType === 'COLD_INWARD'
            ? await buildInwardLotEntries(payload as Record<string, unknown>, session, dbSession)
            : [];
          await ColdStorageOfflineDraft.create([{
            _id: transactionId,
            userId,
            type: draftType,
            payload,
            status: 'DRAFT',
            revision: 1,
            version: 1,
            createdBy: userId,
            updatedBy: userId,
            createdByDevice: deviceId,
            updatedByDevice: deviceId,
            lotEntries,
            conflictGroupIds: [],
            isDeleted: false,
          }], { session: dbSession });
        }

        if (draftType === 'COLD_INWARD') {
          await refreshUserLotConflicts(userId, dbSession);
        }
        responseDraft = await ColdStorageOfflineDraft.findById(transactionId)
          .session(dbSession)
          .lean();
        const savedDraft = responseDraft as IColdStorageOfflineDraft | null;
        const savedWarehouseId = getPayloadWarehouseId(
          draftType,
          payload as Record<string, unknown>,
          savedDraft?.lotEntries || [],
        );
        await ColdStorageOfflineDraftSyncState.findOneAndUpdate(
          { userId, transactionId },
          {
            $set: {
              type: draftType,
              status: 'SYNCED',
              deviceId,
              warehouseId: savedWarehouseId,
              updatedBy: userId,
            },
            $setOnInsert: { createdBy: userId },
          },
          { upsert: true, new: true, runValidators: true, session: dbSession },
        );
      });
    } finally {
      await dbSession.endSession();
    }

    if (draftType === 'COLD_INWARD') {
      await refreshUserLotConflictsAfterCommit(userId);
      responseDraft = await ColdStorageOfflineDraft.findOne({
        _id: transactionId,
        userId,
      }).lean();
    }

    if (!responseDraft) {
      throw new Error('The saved Draft could not be loaded.');
    }
    return NextResponse.json(
      { success: true, draft: serializeDraft(responseDraft) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'FORBIDDEN') {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (error instanceof Error && error.message === 'REVISION_CONFLICT') {
      return NextResponse.json(
        {
          error: 'This draft was updated on another device. Reload latest?',
          code: 'REVISION_CONFLICT',
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (error instanceof Error && error.message === 'DRAFT_UNAVAILABLE') {
      return NextResponse.json(
        { error: 'This draft is no longer available.' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (isDuplicateKeyError(error)) {
      if (idempotencyKey && idempotencyUserId && idempotencyType) {
        const existing = await ColdStorageOfflineDraft.findById(idempotencyKey).lean();
        if (
          existing &&
          String(existing.userId) === idempotencyUserId &&
          existing.type === idempotencyType &&
          !existing.isDeleted &&
          ['DRAFT', 'CONFLICT'].includes(existing.status) &&
          isDeepStrictEqual(existing.payload, idempotencyPayload)
        ) {
          return NextResponse.json(
            { success: true, draft: serializeDraft(existing) },
            { headers: { 'Cache-Control': 'no-store' } },
          );
        }
      }
      return NextResponse.json({ error: 'This draft ID is already in use.' }, { status: 409 });
    }
    console.error('Unable to save shared offline draft:', error);
    return NextResponse.json(
      { error: 'Unable to save shared offline draft.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function DELETE(request: Request) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const parsedBody = await readJsonBody(request);
    if (isResponse(parsedBody)) return parsedBody;
    const transactionId = parsedBody.transactionId;
    if (typeof transactionId !== 'string' || !uuidPattern.test(transactionId)) {
      return NextResponse.json({ error: 'Invalid offline draft ID.' }, { status: 400 });
    }

    await connectToDatabase();
    await ensureOfflineDraftSyncUniqueIndex();
    const draft = await ColdStorageOfflineDraft.findById(transactionId);
    if (draft && (
      String(draft.userId) !== session.user.id ||
      !['DRAFT', 'CONFLICT'].includes(draft.status) ||
      draft.isDeleted
    )) {
      return NextResponse.json({ error: 'Draft not found.' }, { status: 404 });
    }
    const existingSyncState = await ColdStorageOfflineDraftSyncState.findOne({
      userId: session.user.id,
      transactionId,
    }).lean();
    const requestedType = typeof parsedBody.type === 'string' &&
      allowedTypes.includes(parsedBody.type as ColdStorageOfflineDraftType)
      ? parsedBody.type as ColdStorageOfflineDraftType
      : undefined;
    const draftType = draft?.type || existingSyncState?.type || requestedType;
    if (!draftType) {
      return NextResponse.json({ error: 'Draft not found.' }, { status: 404 });
    }
    if (existingSyncState?.status === 'SUBMITTED') {
      return NextResponse.json({ error: 'A submitted transaction cannot be deleted as a Draft.' }, { status: 409 });
    }
    if (!hasPermission(session, moduleForType(draftType), 'delete')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (existingSyncState && existingSyncState.type !== draftType) {
      return NextResponse.json({ error: 'This transaction ID is already in use.' }, { status: 409 });
    }

    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        if (draft) {
          const result = await ColdStorageOfflineDraft.updateOne(
            {
              _id: transactionId,
              userId: session.user.id,
              status: { $in: ['DRAFT', 'CONFLICT'] },
              revision: draft.revision,
              isDeleted: { $ne: true },
            },
            {
              $set: { isDeleted: true, status: 'DRAFT', updatedBy: session.user.id },
              $inc: { revision: 1, version: 1 },
            },
            { session: dbSession },
          );
          if (result.matchedCount !== 1) throw new Error('DRAFT_CHANGED');
        }
        await ColdStorageOfflineDraftSyncState.findOneAndUpdate(
          { userId: session.user.id, transactionId },
          {
            $set: {
              type: draftType,
              status: 'DELETED',
              deviceId: typeof parsedBody.deviceId === 'string'
                ? parsedBody.deviceId.slice(0, 100)
                : existingSyncState?.deviceId || 'unknown',
              warehouseId: existingSyncState?.warehouseId || '',
              updatedBy: session.user.id,
            },
            $setOnInsert: { createdBy: session.user.id },
          },
          { upsert: true, new: true, runValidators: true, session: dbSession },
        );
        if (draftType === 'COLD_INWARD' && draft) {
          await refreshUserLotConflicts(session.user.id, dbSession);
        }
      });
    } finally {
      await dbSession.endSession();
    }
    if (draftType === 'COLD_INWARD' && draft) {
      await refreshUserLotConflictsAfterCommit(session.user.id);
    }
    return NextResponse.json(
      { success: true },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'DRAFT_CHANGED') {
      return NextResponse.json(
        { error: 'This draft changed on another device. Reload the latest Draft.' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    console.error('Unable to delete shared offline draft:', error);
    return NextResponse.json(
      { error: 'Unable to delete shared offline draft.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
