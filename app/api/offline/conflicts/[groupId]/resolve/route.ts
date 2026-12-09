import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import { getServerSession, type Session } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import connectToDatabase from '@/lib/mongoose';
import ColdInward from '@/lib/models/ColdInward';
import ColdInwardDraftConflict from '@/lib/models/ColdInwardDraftConflict';
import ColdStorageOfflineDraft, {
  type IColdStorageOfflineDraft,
} from '@/lib/models/ColdStorageOfflineDraft';
import { buildInwardLotEntries, refreshUserLotConflicts } from '@/lib/cold-inward-draft-service';
import {
  getConflictScopeKey,
  getConflictScopeMode,
  normalizeLotNo,
  sumClientLine,
} from '@/lib/cold-inward-draft-domain';
import { isTrustedRequestOrigin } from '@/lib/offline-origin';
import { getTenantFilter } from '@/lib/ownership';

export const dynamic = 'force-dynamic';

type JsonRecord = Record<string, unknown>;

interface ResolveRequest {
  requestId?: string;
  action?: 'merge' | 'separate' | 'change_lot';
  expectedVersion?: number;
  newLotNo?: string;
  targetDraftId?: string;
  targetLineIndex?: number;
  deviceId?: string;
  confirmDifferences?: boolean;
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getClientLine(draft: { payload: JsonRecord }, lineIndex: number): JsonRecord | undefined {
  const clients = Array.isArray(draft.payload.clients) ? draft.payload.clients : [];
  const client = clients[lineIndex];
  return isRecord(client) ? client : undefined;
}

function payloadWithClients(draft: { payload: JsonRecord }, clients: JsonRecord[]): JsonRecord {
  return { ...draft.payload, clients };
}

async function lotIsTaken(input: {
  lotNo: string;
  warehouseId: string;
  clientId: string;
  seasonKey: string;
  userId: string;
  authSession: Session;
  excluded: Set<string>;
  session: mongoose.ClientSession;
}): Promise<boolean> {
  const lotNoKey = normalizeLotNo(input.lotNo);
  if (!lotNoKey) return true;
  const scopeMode = getConflictScopeMode();
  const targetScopeKey = getConflictScopeKey({
    userId: input.userId,
    warehouseId: input.warehouseId,
    clientId: input.clientId,
    seasonKey: input.seasonKey,
  });

  const posted = await ColdInward.findOne({
    ...(scopeMode === 'user'
      ? {}
      : {
        warehouseId: input.warehouseId,
        ...(scopeMode !== 'warehouse' ? { seasonKey: input.seasonKey } : {}),
        ...(scopeMode === 'warehouse-season-client' ? { clientId: input.clientId } : {}),
      }),
    $or: [
      { lotNoNormalized: lotNoKey },
      { lotNo: new RegExp(`^${input.lotNo.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
    ],
    ...getTenantFilter(input.authSession),
  }).session(input.session).lean();
  if (posted) return true;

  const drafts = await ColdStorageOfflineDraft.find({
    userId: input.userId,
    type: 'COLD_INWARD',
    isDeleted: { $ne: true },
    status: { $in: ['DRAFT', 'CONFLICT'] },
    'lotEntries.lotNoKey': lotNoKey,
  }).session(input.session).lean();

  return drafts.some((draft) =>
    draft.lotEntries.some((entry) =>
      getConflictScopeKey({
        userId: input.userId,
        warehouseId: entry.warehouseId,
        clientId: entry.clientId,
        seasonKey: entry.seasonKey,
      }) === targetScopeKey &&
      entry.lotNoKey === lotNoKey &&
      !input.excluded.has(`${String(draft._id)}:${entry.lineIndex}`),
    ),
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const { groupId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(groupId)) {
    return NextResponse.json({ error: 'Invalid conflict group.' }, { status: 400 });
  }

  try {
    const session = await getServerSession(authOptions) as Session | null;
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!hasPermission(session, 'inward', 'resolve')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json() as ResolveRequest;
    if (
      !['merge', 'separate', 'change_lot'].includes(String(body.action)) ||
      !Number.isInteger(body.expectedVersion) ||
      Number(body.expectedVersion) < 1 ||
      typeof body.requestId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)
    ) {
      return NextResponse.json({ error: 'Invalid conflict resolution request.' }, { status: 400 });
    }

    await connectToDatabase();
    const alreadyResolved = await ColdInwardDraftConflict.findOne({
      _id: groupId,
      userId: session.user.id,
      status: 'RESOLVED',
      resolutionRequestId: body.requestId,
    }).lean();
    if (alreadyResolved) {
      return NextResponse.json(
        {
          success: true,
          result: {
            resolvedBy: alreadyResolved.resolvedByName,
            resolvedByDevice: alreadyResolved.resolvedByDevice,
            resolvedAt: alreadyResolved.resolvedAt,
            action: alreadyResolved.resolutionAction,
          },
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const dbSession = await mongoose.startSession();
    let response: JsonRecord | undefined;
    try {
      await dbSession.withTransaction(async () => {
        const group = await ColdInwardDraftConflict.findOne({
          _id: groupId,
          userId: session.user.id,
          status: 'OPEN',
        }).session(dbSession).lean();
        if (!group || group.version !== body.expectedVersion) {
          throw new Error('CONFLICT_VERSION');
        }

        const transactionIds = [...new Set(group.members.map((member) => member.transactionId))];
        const drafts = await ColdStorageOfflineDraft.find({
          _id: { $in: transactionIds },
          userId: session.user.id,
          type: 'COLD_INWARD',
          isDeleted: { $ne: true },
          status: { $in: ['DRAFT', 'CONFLICT'] },
        }).session(dbSession).lean();
        const draftsById = new Map<string, IColdStorageOfflineDraft>(
          drafts.map((draft) => [String(draft._id), draft]),
        );
        if (group.members.some((member) => {
          const draft = draftsById.get(member.transactionId);
          return !draft || draft.revision !== member.version || !getClientLine(draft, member.lineIndex);
        })) {
          throw new Error('CONFLICT_VERSION');
        }

        const excluded = new Set(
          group.members.map((member) => `${member.transactionId}:${member.lineIndex}`),
        );
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId.slice(0, 100) : 'unknown';
        const userId = session.user.id;

        if (body.action === 'separate') {
          const suffix = (index: number) => String.fromCharCode(65 + (index % 26));
          for (const [memberIndex, member] of group.members.entries()) {
            const draft = draftsById.get(member.transactionId)!;
            const lotEntry = draft.lotEntries.find((entry) => entry.lineIndex === member.lineIndex);
            const client = getClientLine(draft, member.lineIndex)!;
            if (!lotEntry) throw new Error('The conflict member is no longer available.');
            let candidate = '';
            let suffixIndex = memberIndex;
            do {
              candidate = `${group.lotNo}-${suffix(suffixIndex++)}`;
              if (suffixIndex > memberIndex + 26) {
                candidate = `${group.lotNo}-${suffix(memberIndex)}-${suffixIndex}`;
              }
            } while (await lotIsTaken({
              lotNo: candidate,
              warehouseId: lotEntry.warehouseId,
              clientId: lotEntry.clientId,
              seasonKey: lotEntry.seasonKey,
              userId,
              authSession: session,
              excluded,
              session: dbSession,
            }));
            client.lotNo = candidate;
          }
          await updateMemberDrafts(group.members, draftsById, session, deviceId, dbSession);
        }

        if (body.action === 'change_lot') {
          const targetId = body.targetDraftId;
          const targetLineIndex = body.targetLineIndex;
          const targetMember = group.members.find((member) =>
            member.transactionId === targetId && member.lineIndex === targetLineIndex,
          );
          const newLotNo = typeof body.newLotNo === 'string' ? body.newLotNo.trim() : '';
          const targetDraft = targetMember ? draftsById.get(targetMember.transactionId) : undefined;
          const targetEntry = targetDraft?.lotEntries.find((entry) => entry.lineIndex === targetMember?.lineIndex);
          const targetClient = targetMember && targetDraft
            ? getClientLine(targetDraft, targetMember.lineIndex)
            : undefined;
          if (!targetMember || !targetEntry || !targetClient || !normalizeLotNo(newLotNo)) {
            throw new Error('INVALID_NEW_LOT');
          }
          if (await lotIsTaken({
            lotNo: newLotNo,
            warehouseId: targetEntry.warehouseId,
            clientId: targetEntry.clientId,
            seasonKey: targetEntry.seasonKey,
            userId,
            authSession: session,
            excluded,
            session: dbSession,
          })) {
            throw new Error('LOT_TAKEN');
          }
          targetClient.lotNo = newLotNo;
          await updateMemberDrafts(group.members, draftsById, session, deviceId, dbSession);
        }

        if (body.action === 'merge') {
          const membersWithLines = group.members.map((member) => {
            const draft = draftsById.get(member.transactionId)!;
            const client = getClientLine(draft, member.lineIndex)!;
            const common = isRecord(draft.payload.common) ? draft.payload.common : {};
            const commodityId = common.sameCommodity === true ? common.commodityId : client.commodityId;
            return { member, draft, client, common, commodityId: String(commodityId || '') };
          });
          const first = membersWithLines[0];
          if (membersWithLines.some((entry) =>
            String(entry.client.clientId) !== String(first.client.clientId) ||
            entry.commodityId !== first.commodityId
          )) {
            throw new Error('MERGE_NOT_ALLOWED');
          }

          let mergedClient = first.client;
          let differingFields: string[] = [];
          for (const entry of membersWithLines.slice(1)) {
            const result = sumClientLine(mergedClient, entry.client);
            mergedClient = result.merged;
            differingFields = [...new Set([...differingFields, ...result.differingFields])];
          }
          if (differingFields.length > 0 && body.confirmDifferences !== true) {
            throw new Error('MERGE_CONFIRM_REQUIRED');
          }
          mergedClient.lotNo = group.lotNo;

          const mergedTransactionId = crypto.randomUUID();
          const mergedPayload: JsonRecord = {
            ...first.draft.payload,
            warehouseId: first.draft.payload.warehouseId || first.common.warehouseId,
            clients: [mergedClient],
          };
          const lotEntries = await buildInwardLotEntries(mergedPayload, session, dbSession);

          for (const [transactionId, draft] of draftsById) {
            const removedIndexes = new Set(
              group.members
                .filter((member) => member.transactionId === transactionId)
                .map((member) => member.lineIndex),
            );
            const originalClients = Array.isArray(draft.payload.clients)
              ? draft.payload.clients.filter(isRecord)
              : [];
            const remainingClients = originalClients.filter((_client, index) => !removedIndexes.has(index));
            const newPayload = payloadWithClients(draft, remainingClients);
            const isEmpty = remainingClients.length === 0;
            const retainedLotEntries = isEmpty
              ? []
              : await buildInwardLotEntries(newPayload, session, dbSession);
            await ColdStorageOfflineDraft.updateOne(
              { _id: transactionId, userId, revision: draft.revision, isDeleted: { $ne: true } },
              {
                $set: {
                  payload: newPayload,
                  lotEntries: retainedLotEntries,
                  conflictGroupIds: [],
                  status: 'DRAFT',
                  isDeleted: isEmpty,
                  mergedInto: isEmpty ? mergedTransactionId : undefined,
                  updatedBy: userId,
                  updatedByDevice: deviceId,
                },
                $inc: { revision: 1, version: 1 },
              },
              { session: dbSession },
            );
          }

          await ColdStorageOfflineDraft.create([{
            _id: mergedTransactionId,
            userId,
            type: 'COLD_INWARD',
            payload: mergedPayload,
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
          response = { mergedTransactionId };
        }

        const updatedGroup = await ColdInwardDraftConflict.findOneAndUpdate(
          { _id: groupId, userId, status: 'OPEN', version: body.expectedVersion },
          {
            $set: {
              status: 'RESOLVED',
              resolvedBy: userId,
              resolvedByName: session.user.fullName || session.user.name || session.user.email || 'User',
              resolvedByDevice: deviceId,
              resolvedAt: new Date(),
              resolutionAction: body.action,
              resolutionRequestId: body.requestId,
            },
            $inc: { version: 1 },
          },
          { new: true, session: dbSession },
        ).lean();
        if (!updatedGroup) throw new Error('CONFLICT_VERSION');

        await refreshUserLotConflicts(userId, dbSession);
        response = {
          ...(response || {}),
          resolvedBy: updatedGroup.resolvedByName,
          resolvedByDevice: updatedGroup.resolvedByDevice,
          resolvedAt: updatedGroup.resolvedAt,
          action: body.action,
        };
      });
    } finally {
      await dbSession.endSession();
    }

    return NextResponse.json(
      { success: true, result: response },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'CONFLICT_VERSION') {
        return NextResponse.json(
          { error: 'This conflict changed on another device. Reload the latest drafts.' },
          { status: 409, headers: { 'Cache-Control': 'no-store' } },
        );
      }
      if (error.message === 'MERGE_NOT_ALLOWED') {
        return NextResponse.json(
          { error: 'Merge is only available when every draft has the same client and commodity.' },
          { status: 400 },
        );
      }
      if (error.message === 'MERGE_CONFIRM_REQUIRED') {
        return NextResponse.json(
          { error: 'Confirm the differing fields before merging these drafts.' },
          { status: 409 },
        );
      }
      if (error.message === 'LOT_TAKEN') {
        return NextResponse.json(
          { error: 'That Lot No. is already in use for this client, warehouse, and season.' },
          { status: 409 },
        );
      }
      if (error.message === 'INVALID_NEW_LOT') {
        return NextResponse.json({ error: 'Enter a non-empty Lot No. other than "-".' }, { status: 400 });
      }
    }
    console.error('Unable to resolve cold inward Lot No. conflict:', error);
    return NextResponse.json(
      { error: 'Unable to resolve the Lot No. conflict.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

async function updateMemberDrafts(
  members: Array<{ transactionId: string; lineIndex: number }>,
  draftsById: Map<string, IColdStorageOfflineDraft>,
  session: Session,
  deviceId: string,
  dbSession: mongoose.ClientSession,
): Promise<void> {
  for (const transactionId of new Set(members.map((member) => member.transactionId))) {
    const draft = draftsById.get(transactionId);
    if (!draft) throw new Error('CONFLICT_VERSION');
    const payload = { ...draft.payload };
    const lotEntries = await buildInwardLotEntries(payload, session, dbSession);
    const result = await ColdStorageOfflineDraft.updateOne(
      { _id: transactionId, userId: session.user.id, revision: draft.revision, isDeleted: { $ne: true } },
      {
        $set: {
          payload,
          lotEntries,
          conflictGroupIds: [],
          status: 'DRAFT',
          updatedBy: session.user.id,
          updatedByDevice: deviceId,
        },
        $inc: { revision: 1, version: 1 },
      },
      { session: dbSession },
    );
    if (result.matchedCount !== 1) throw new Error('CONFLICT_VERSION');
  }
}
