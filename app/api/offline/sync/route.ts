import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import connectToDatabase from '@/lib/mongoose';
import mongoose from 'mongoose';
import { createColdInwardBulk } from '@/app/actions/cold-inward-actions';
import { createBatchColdOutwards } from '@/app/actions/cold-outward-actions';
import ColdStorageOfflineDraft from '@/lib/models/ColdStorageOfflineDraft';
import ColdStorageOfflineDraftSyncState, {
  ensureOfflineDraftSyncUniqueIndex,
} from '@/lib/models/ColdStorageOfflineDraftSyncState';
import { refreshUserLotConflicts } from '@/lib/cold-inward-draft-service';
import { isTrustedRequestOrigin } from '@/lib/offline-origin';

export const dynamic = 'force-dynamic';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  try {
    if (!isTrustedRequestOrigin(request)) {
      return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
    }

    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    if (
      typeof body.transactionId !== 'string' ||
      !uuidPattern.test(body.transactionId) ||
      !body.payload ||
      typeof body.payload !== 'object'
    ) {
      return NextResponse.json({ error: 'Invalid offline transaction.' }, { status: 400 });
    }

    if (body.type !== 'COLD_INWARD' && body.type !== 'COLD_OUTWARD') {
      return NextResponse.json({ error: 'Unsupported offline transaction type.' }, { status: 400 });
    }
    if (
      body.expectedRevision !== undefined &&
      (!Number.isInteger(body.expectedRevision) || Number(body.expectedRevision) < 1)
    ) {
      return NextResponse.json({ error: 'Invalid offline draft revision.' }, { status: 400 });
    }
    const type = body.type as 'COLD_INWARD' | 'COLD_OUTWARD';
    const permission = type === 'COLD_INWARD' ? 'inward' : 'outward';
    if (!hasPermission(session, permission, 'post')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    await connectToDatabase();
    await ensureOfflineDraftSyncUniqueIndex();
    if (type === 'COLD_INWARD') {
      const conflictSession = await mongoose.startSession();
      try {
        await conflictSession.withTransaction(async () => {
          await refreshUserLotConflicts(session.user.id, conflictSession);
        });
      } finally {
        await conflictSession.endSession();
      }
    }

    const sharedDraft = await ColdStorageOfflineDraft.findOne({
      _id: body.transactionId,
      userId: session.user.id,
      type,
      isDeleted: { $ne: true },
    }).lean();
    if (type === 'COLD_INWARD' && sharedDraft?.status === 'CONFLICT') {
      return NextResponse.json(
        {
          error: 'Resolve the Lot No. conflict before posting this draft.',
          code: 'LOT_CONFLICT',
          conflictGroupIds: sharedDraft.conflictGroupIds || [],
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (body.expectedRevision !== undefined && (
      !sharedDraft ||
      !['DRAFT', 'CONFLICT'].includes(sharedDraft.status) ||
      sharedDraft.revision !== body.expectedRevision
    )) {
      return NextResponse.json(
        {
          error: 'This draft was updated on another device. Reload latest?',
          code: 'REVISION_CONFLICT',
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    let result;
    const postingPayload = body.expectedRevision !== undefined && sharedDraft
      ? sharedDraft.payload
      : body.payload;
    if (type === 'COLD_INWARD') {
      result = await createColdInwardBulk({
        ...postingPayload,
        offlineTransactionId: body.transactionId,
      });
    } else {
      result = await createBatchColdOutwards({
        ...postingPayload,
        offlineTransactionId: body.transactionId,
        batchId: body.transactionId,
      });
    }

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Server rejected the offline transaction.' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    await ColdStorageOfflineDraft.findOneAndUpdate(
      {
        _id: body.transactionId,
        userId: session.user.id,
        status: 'DRAFT',
        isDeleted: { $ne: true },
      },
      {
        $set: { status: 'SUBMITTED', updatedBy: session.user.id },
        $inc: { revision: 1, version: 1 },
      },
    );
    const payload = postingPayload as Record<string, unknown>;
    const common = payload.common && typeof payload.common === 'object'
      ? payload.common as Record<string, unknown>
      : {};
    const items = Array.isArray(payload.items) ? payload.items : [];
    const firstItem = items[0] && typeof items[0] === 'object'
      ? items[0] as Record<string, unknown>
      : {};
    const warehouseId = String(
      type === 'COLD_INWARD'
        ? common.warehouseId || ''
        : payload.warehouseId || firstItem.warehouseId || '',
    );
    await ColdStorageOfflineDraftSyncState.findOneAndUpdate(
      { userId: session.user.id, transactionId: body.transactionId },
      {
        $set: {
          type,
          status: 'SUBMITTED',
          deviceId: typeof body.deviceId === 'string' ? body.deviceId.slice(0, 100) : 'unknown',
          warehouseId,
          updatedBy: session.user.id,
        },
        $setOnInsert: { createdBy: session.user.id },
      },
      { upsert: true, new: true, runValidators: true },
    );

    return NextResponse.json(
      { success: true, data: result.data },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('Offline transaction synchronization failed:', error);
    return NextResponse.json(
      { error: 'Offline transaction synchronization failed.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
