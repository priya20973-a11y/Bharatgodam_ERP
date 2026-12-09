import mongoose, { Document, Model, Schema } from 'mongoose';

export type ColdStorageOfflineDraftType = 'COLD_INWARD' | 'COLD_OUTWARD';
export type ColdStorageOfflineDraftStatus = 'DRAFT' | 'CONFLICT' | 'SUBMITTED';

export interface IColdInwardDraftLotEntry {
  lineIndex: number;
  lotNo: string;
  lotNoKey: string;
  clientId: string;
  clientName: string;
  commodityId: string;
  commodity: string;
  variety: string;
  warehouseId: string;
  warehouse: string;
  seasonKey: string;
  conflictGroupId?: string;
}

export interface IColdStorageOfflineDraft extends Document<string> {
  _id: string;
  userId: mongoose.Types.ObjectId;
  type: ColdStorageOfflineDraftType;
  payload: Record<string, unknown>;
  status: ColdStorageOfflineDraftStatus;
  revision: number;
  version: number;
  createdBy: mongoose.Types.ObjectId;
  createdByDevice: string;
  updatedBy: mongoose.Types.ObjectId;
  updatedByDevice: string;
  lotEntries: IColdInwardDraftLotEntry[];
  conflictGroupIds: string[];
  isDeleted: boolean;
  mergedInto?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ColdStorageOfflineDraftSchema = new Schema<IColdStorageOfflineDraft>(
  {
    _id: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: ['COLD_INWARD', 'COLD_OUTWARD'], required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['DRAFT', 'CONFLICT', 'SUBMITTED'], default: 'DRAFT', required: true },
    revision: { type: Number, default: 1, min: 1, required: true },
    version: { type: Number, default: 1, min: 1, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    createdByDevice: { type: String, default: 'unknown' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    updatedByDevice: { type: String, default: 'unknown' },
    lotEntries: {
      type: [{
        lineIndex: { type: Number, required: true },
        lotNo: { type: String, required: true },
        lotNoKey: { type: String, required: true },
        clientId: { type: String, required: true },
        clientName: { type: String, required: true },
        commodityId: { type: String, required: true },
        commodity: { type: String, required: true },
        variety: { type: String, default: '' },
        warehouseId: { type: String, required: true },
        warehouse: { type: String, required: true },
        seasonKey: { type: String, required: true },
        conflictGroupId: { type: String, required: false },
      }],
      default: [],
    },
    conflictGroupIds: { type: [String], default: [] },
    isDeleted: { type: Boolean, default: false },
    mergedInto: { type: String, default: undefined },
  },
  { timestamps: true, versionKey: false, collection: 'coldStorageOfflineDrafts' },
);

ColdStorageOfflineDraftSchema.index({ userId: 1, status: 1, updatedAt: -1 });
ColdStorageOfflineDraftSchema.index({ userId: 1, type: 1, isDeleted: 1, status: 1 });

const ColdStorageOfflineDraft: Model<IColdStorageOfflineDraft> =
  mongoose.models.ColdStorageOfflineDraft ||
  mongoose.model<IColdStorageOfflineDraft>('ColdStorageOfflineDraft', ColdStorageOfflineDraftSchema);

export default ColdStorageOfflineDraft;
