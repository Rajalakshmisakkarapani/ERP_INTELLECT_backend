import Attendance from '../models/Attendance';
import { buildShiftPayload, formatShiftTime } from './shiftTimer';
import { assertPunchWithinGeofence } from '../controllers/location.controller';

export type ShiftAction = 'login' | 'pause' | 'resume' | 'logout';
export type ShiftStaffType = 'bde' | 'trainer';

export function normalizePunchLocation(raw: unknown) {
  if (!raw || typeof raw !== 'object') return undefined;
  const loc = raw as Record<string, unknown>;
  const latitude = Number(loc.latitude);
  const longitude = Number(loc.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  return {
    latitude,
    longitude,
    accuracy: Number.isFinite(Number(loc.accuracy)) ? Number(loc.accuracy) : undefined,
    address: typeof loc.address === 'string' && loc.address.trim() ? loc.address.trim() : undefined,
    capturedAt: typeof loc.capturedAt === 'string' ? loc.capturedAt : new Date().toISOString(),
  };
}

export async function punchStaffShift(opts: {
  action: ShiftAction;
  type: ShiftStaffType;
  entityId: string;
  tenantId: string;
  userId: string;
  name: string;
  locationRaw?: unknown;
}) {
  const { action, type, entityId, tenantId, userId, name, locationRaw } = opts;
  if (!action || !['login', 'pause', 'resume', 'logout'].includes(action)) {
    return { status: 400 as const, body: { message: 'action must be login, pause, resume, or logout' } };
  }

  const today = new Date().toISOString().split('T')[0];
  const now = new Date();
  const nowIso = now.toISOString();
  const nowLabel = formatShiftTime(now);
  const location = normalizePunchLocation(locationRaw);

  if (action === 'login' || action === 'logout') {
    const geo = await assertPunchWithinGeofence(tenantId, userId, location);
    if (!geo.ok) {
      return { status: geo.status as 400 | 403, body: { message: geo.message } };
    }
  }

  const filter = { tenantId, date: today, type, entityId };

  if (action === 'login') {
    const existing = await Attendance.findOne(filter);
    if (existing?.shiftStatus === 'finished' || existing?.logoutAt) {
      return { status: 400 as const, body: { message: 'Shift already completed for today' } };
    }

    const record = await Attendance.findOneAndUpdate(
      filter,
      {
        name,
        status: 'present',
        shiftStatus: 'active',
        loginAt: nowIso,
        loginTime: nowLabel,
        logoutAt: null,
        logoutTime: null,
        pausedAt: null,
        totalPausedSeconds: existing?.totalPausedSeconds ?? 0,
        ...(location ? { loginLocation: location } : {}),
        logoutLocation: null,
      },
      { upsert: true, new: true }
    );

    return { status: 200 as const, body: buildShiftPayload(record!.toObject()) };
  }

  const record = await Attendance.findOne(filter);
  if (!record?.loginAt) {
    return { status: 400 as const, body: { message: 'Punch in before using pause or logout' } };
  }

  if (record.shiftStatus === 'finished' || record.logoutAt) {
    return { status: 400 as const, body: { message: 'Shift already completed for today' } };
  }

  if (action === 'pause') {
    if (record.shiftStatus === 'paused') {
      return { status: 400 as const, body: { message: 'Shift is already paused' } };
    }

    const updated = await Attendance.findOneAndUpdate(
      filter,
      { shiftStatus: 'paused', pausedAt: nowIso },
      { new: true }
    );

    return { status: 200 as const, body: buildShiftPayload(updated!.toObject()) };
  }

  if (action === 'resume') {
    if (record.shiftStatus !== 'paused' || !record.pausedAt) {
      return { status: 400 as const, body: { message: 'Shift is not paused' } };
    }

    const pauseDuration = Math.floor((now.getTime() - new Date(record.pausedAt).getTime()) / 1000);
    const updated = await Attendance.findOneAndUpdate(
      filter,
      {
        shiftStatus: 'active',
        pausedAt: null,
        totalPausedSeconds: (record.totalPausedSeconds ?? 0) + pauseDuration,
      },
      { new: true }
    );

    return { status: 200 as const, body: buildShiftPayload(updated!.toObject()) };
  }

  let totalPaused = record.totalPausedSeconds ?? 0;
  if (record.shiftStatus === 'paused' && record.pausedAt) {
    totalPaused += Math.floor((now.getTime() - new Date(record.pausedAt).getTime()) / 1000);
  }

  const updated = await Attendance.findOneAndUpdate(
    filter,
    {
      shiftStatus: 'finished',
      logoutAt: nowIso,
      logoutTime: nowLabel,
      pausedAt: null,
      totalPausedSeconds: totalPaused,
      ...(location ? { logoutLocation: location } : {}),
    },
    { new: true }
  );

  return { status: 200 as const, body: buildShiftPayload(updated!.toObject()) };
}

export async function resetStaffShift(opts: {
  type: ShiftStaffType;
  entityId: string;
  tenantId: string;
}) {
  const today = new Date().toISOString().split('T')[0];
  await Attendance.deleteOne({
    tenantId: opts.tenantId,
    date: today,
    type: opts.type,
    entityId: opts.entityId,
  });
  return { message: 'Shift reset successfully', attendance: null };
}
