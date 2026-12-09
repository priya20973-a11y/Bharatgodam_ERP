import mongoose, { Document, Model, Schema } from 'mongoose';

export interface IColdInwardDraftConflictMember {
  transactionId: string;
  lineIndex: number;
  version: number;
  clientId: string;
  clientName: string;
  commodityId: string;
  lotNo: string;
  commodity: string;
  variety: string;
  warehouse: string;
  deviceId: string;
  createdAt: Date;
  quantityKg: number;
  bags: number;
  grade: string;
  mergeFields: Record<string, unknown>;
  stacks: Array<{
    chamber: string;
    floor: string;
    stack: string;
    quantityKg: number;
    bags: number;
  }>;
}

export interface IColdInwardDraftConflict extends Document<string> {
  _id: string;
  userId: mongoose.Types.ObjectId;
  warehouseId: string;
  clientId: string;
  seasonKey: string;
  scopeKey: string;
  lotNo: string;
  lotNoKey: string;
  members: IColdInwardDraftConflictMember[];
  status: 'OPEN' | 'RESOLVED';
  version: number;
  resolvedBy?: string;
  resolvedByName?: string;
  resolvedByDevice?: string;
  resolvedAt?: Date;
  resolutionAction?: 'merge' | 'separate' | 'change_lot';
  resolutionRequestId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ConflictMemberSchema = new Schema<IColdInwardDraftConflictMember>(
  {
    transactionId: { type: String, required: true },
    lineIndex: { type: Number, required: true },
    version: { type: Number, required: true },
    clientId: { type: String, default: '' },
    clientName: { type: String, default: '' },
    commodityId: { type: String, default: '' },
    lotNo: { type: String, default: '' },
    commodity: { type: String, default: '' },
    variety: { type: String, default: '' },
    warehouse: { type: String, default: '' },
    deviceId: { type: String, default: 'unknown' },
    createdAt: { type: Date, required: true },
    quantityKg: { type: Number, default: 0 },
    bags: { type: Number, default: 0 },
    grade: { type: String, default: '' },
    mergeFields: { type: Schema.Types.Mixed, default: {} },
    stacks: {
      type: [{
        chamber: { type: String, default: '' },
        floor: { type: String, default: '' },
        stack: { type: String, default: '' },
        quantityKg: { type: Number, default: 0 },
        bags: { type: Number, default: 0 },
      }],
      default: [],
    },
  },
  { _id: false },
);

const ColdInwardDraftConflictSchema = new Schema<IColdInwardDraftConflict>(
  {
    _id: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    warehouseId: { type: String, required: true },
    clientId: { type: String, required: true },
    seasonKey: { type: String, required: true },
    scopeKey: { type: String, required: true },
    lotNo: { type: String, required: true },
    lotNoKey: { type: String, required: true },
    members: { type: [ConflictMemberSchema], default: [] },
    status: { type: String, enum: ['OPEN', 'RESOLVED'], default: 'OPEN', required: true },
    version: { type: Number, default: 1, min: 1, required: true },
    resolvedBy: { type: String },
    resolvedByName: { type: String },
    resolvedByDevice: { type: String },
    resolvedAt: { type: Date },
    resolutionAction: { type: String, enum: ['merge', 'separate', 'change_lot'] },
    resolutionRequestId: { type: String },
  },
  { timestamps: true, versionKey: false, collection: 'coldInwardDraftConflicts' },
);

ColdInwardDraftConflictSchema.index(
  { userId: 1, scopeKey: 1, lotNoKey: 1 },
  { unique: true, partialFilterExpression: { status: 'OPEN' } },
);
ColdInwardDraftConflictSchema.index({ userId: 1, status: 1, updatedAt: -1 });

const ColdInwardDraftConflict: Model<IColdInwardDraftConflict> =
  mongoose.models.ColdInwardDraftConflict ||
  mongoose.model<IColdInwardDraftConflict>(
    'ColdInwardDraftConflict',
    ColdInwardDraftConflictSchema,
  );

export default ColdInwardDraftConflict;
