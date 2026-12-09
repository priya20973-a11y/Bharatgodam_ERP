import mongoose, { Document, Model, Schema } from 'mongoose';
import type { ColdStorageOfflineDraftType } from './ColdStorageOfflineDraft';

export type ColdStorageOfflineDraftSyncStatus =
  | 'PENDING'
  | 'SYNCING'
  | 'FAILED'
  | 'SYNCED'
  | 'SUBMITTED'
  | 'DELETED';

export interface IColdStorageOfflineDraftSyncState extends Document {
  userId: mongoose.Types.ObjectId;
  transactionId: string;
  type: ColdStorageOfflineDraftType;
  status: ColdStorageOfflineDraftSyncStatus;
  deviceId: string;
  warehouseId?: string;
  createdBy: mongoose.Types.ObjectId;
  updatedBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ColdStorageOfflineDraftSyncStateSchema =
  new Schema<IColdStorageOfflineDraftSyncState>(
    {
      userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      transactionId: { type: String, required: true },
      type: { type: String, enum: ['COLD_INWARD', 'COLD_OUTWARD'], required: true },
      status: {
        type: String,
        enum: ['PENDING', 'SYNCING', 'FAILED', 'SYNCED', 'SUBMITTED', 'DELETED'],
        required: true,
      },
      deviceId: { type: String, default: 'unknown', maxlength: 100 },
      warehouseId: { type: String, default: '' },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    },
    { timestamps: true, versionKey: false, collection: 'coldStorageOfflineDraftSyncStates' },
  );

ColdStorageOfflineDraftSyncStateSchema.index(
  { userId: 1, transactionId: 1 },
  { unique: true, name: 'uniq_offline_draft_sync_owner_transaction' },
);
ColdStorageOfflineDraftSyncStateSchema.index({ userId: 1, type: 1, status: 1 });

const ColdStorageOfflineDraftSyncState: Model<IColdStorageOfflineDraftSyncState> =
  mongoose.models.ColdStorageOfflineDraftSyncState ||
  mongoose.model<IColdStorageOfflineDraftSyncState>(
    'ColdStorageOfflineDraftSyncState',
    ColdStorageOfflineDraftSyncStateSchema,
  );

let uniqueIndexPromise: Promise<string> | undefined;

export async function ensureOfflineDraftSyncUniqueIndex(): Promise<void> {
  if (!uniqueIndexPromise) {
    uniqueIndexPromise = ColdStorageOfflineDraftSyncState.collection
      .createIndex(
        { userId: 1, transactionId: 1 },
        { unique: true, name: 'uniq_offline_draft_sync_owner_transaction' },
      )
      .catch((error: unknown) => {
        uniqueIndexPromise = undefined;
        throw error;
      });
  }
  await uniqueIndexPromise;
}

export default ColdStorageOfflineDraftSyncState;
