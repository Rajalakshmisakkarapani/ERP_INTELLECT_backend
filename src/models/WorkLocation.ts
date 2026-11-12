import mongoose, { Document, Schema } from 'mongoose';

export type WorkLocationType = 'office' | 'branch' | 'other';

export interface IWorkLocation extends Document {
  tenantId: string;
  name: string;
  type: WorkLocationType;
  address?: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  assignedUserIds: string[];
  active: boolean;
}

const WorkLocationSchema = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    type: { type: String, enum: ['office', 'branch', 'other'], default: 'office' },
    address: { type: String },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    radiusMeters: { type: Number, enum: [100, 200, 500], default: 200 },
    assignedUserIds: { type: [String], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

WorkLocationSchema.index({ tenantId: 1, name: 1 }, { unique: true });

export default mongoose.model<IWorkLocation>('WorkLocation', WorkLocationSchema);
