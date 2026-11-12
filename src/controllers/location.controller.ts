import { Response } from 'express';
import Center from '../models/Center';
import WorkLocation from '../models/WorkLocation';
import User from '../models/User';
import { AuthRequest } from '../middleware/auth.middleware';
import { distanceMeters } from '../utils/geo';

function tenantIdOf(req: AuthRequest) {
  return (req.user?.tenantId || '').trim();
}

async function findCenter(tenantId: string) {
  return Center.findOne({
    $or: [{ tenantName: tenantId }, { name: tenantId }],
  });
}

function serializeLocation(doc: any) {
  const o = doc.toObject ? doc.toObject() : doc;
  return { ...o, id: String(o._id) };
}

export const getLocationSettings = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(400).json({ message: 'No institute context' });

    const center = await findCenter(tenantId);
    const locations = await WorkLocation.find({ tenantId }).sort({ createdAt: -1 });

    res.status(200).json({
      locationPunchEnabled: Boolean(center?.locationPunchEnabled ?? center?.geofenceEnabled),
      geofenceEnabled: Boolean(center?.geofenceEnabled ?? center?.locationPunchEnabled),
      locations: locations.map(serializeLocation),
    });
  } catch (error) {
    res.status(500).json({ message: 'Error loading location settings', error });
  }
};

export const updateLocationSettings = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(400).json({ message: 'No institute context' });

    const enabled = Boolean(req.body.locationPunchEnabled);
    const center = await findCenter(tenantId);
    if (!center) return res.status(404).json({ message: 'Center not found' });

    center.locationPunchEnabled = enabled;
    center.geofenceEnabled = enabled;
    await center.save();

    res.status(200).json({
      locationPunchEnabled: enabled,
      geofenceEnabled: enabled,
    });
  } catch (error) {
    res.status(500).json({ message: 'Error updating location settings', error });
  }
};

export const listLocations = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    const locations = await WorkLocation.find({ tenantId }).sort({ createdAt: -1 });
    res.status(200).json(locations.map(serializeLocation));
  } catch (error) {
    res.status(500).json({ message: 'Error listing locations', error });
  }
};

export const createLocation = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return res.status(400).json({ message: 'No institute context' });

    const name = String(req.body.name || '').trim();
    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);
    const radiusMeters = [100, 200, 500].includes(Number(req.body.radiusMeters))
      ? Number(req.body.radiusMeters)
      : 200;
    const type = ['office', 'branch', 'other'].includes(req.body.type) ? req.body.type : 'office';

    if (!name) return res.status(400).json({ message: 'Location name is required' });
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return res.status(400).json({ message: 'Valid latitude and longitude are required' });
    }

    const row = await WorkLocation.create({
      tenantId,
      name,
      type,
      address: String(req.body.address || '').trim() || undefined,
      latitude,
      longitude,
      radiusMeters,
      assignedUserIds: Array.isArray(req.body.assignedUserIds)
        ? req.body.assignedUserIds.map(String)
        : [],
      active: req.body.active !== false,
    });

    res.status(201).json(serializeLocation(row));
  } catch (error: any) {
    if (error?.code === 11000) {
      return res.status(400).json({ message: 'A location with this name already exists' });
    }
    res.status(500).json({ message: 'Error creating location', error });
  }
};

export const updateLocation = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    const patch: Record<string, unknown> = {};
    if (req.body.name !== undefined) patch.name = String(req.body.name).trim();
    if (req.body.type !== undefined && ['office', 'branch', 'other'].includes(req.body.type)) {
      patch.type = req.body.type;
    }
    if (req.body.address !== undefined) patch.address = String(req.body.address).trim();
    if (req.body.latitude !== undefined) patch.latitude = Number(req.body.latitude);
    if (req.body.longitude !== undefined) patch.longitude = Number(req.body.longitude);
    if (req.body.radiusMeters !== undefined && [100, 200, 500].includes(Number(req.body.radiusMeters))) {
      patch.radiusMeters = Number(req.body.radiusMeters);
    }
    if (req.body.assignedUserIds !== undefined) {
      patch.assignedUserIds = Array.isArray(req.body.assignedUserIds)
        ? req.body.assignedUserIds.map(String)
        : [];
    }
    if (req.body.active !== undefined) patch.active = Boolean(req.body.active);

    const row = await WorkLocation.findOneAndUpdate(
      { _id: req.params.id, tenantId },
      patch,
      { returnDocument: 'after' }
    );
    if (!row) return res.status(404).json({ message: 'Location not found' });
    res.status(200).json(serializeLocation(row));
  } catch (error) {
    res.status(500).json({ message: 'Error updating location', error });
  }
};

export const deleteLocation = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    const row = await WorkLocation.findOneAndDelete({ _id: req.params.id, tenantId });
    if (!row) return res.status(404).json({ message: 'Location not found' });
    res.status(200).json({ message: 'Location deleted', id: req.params.id });
  } catch (error) {
    res.status(500).json({ message: 'Error deleting location', error });
  }
};

/** Punch policy for the current user (BDE / staff). */
export const getPunchPolicy = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    const userId = String(req.user?.id || '');
    const center = await findCenter(tenantId);
    const enabled = Boolean(center?.locationPunchEnabled ?? center?.geofenceEnabled);

    if (!enabled) {
      return res.status(200).json({ locationPunchEnabled: false, locations: [] });
    }

    const all = await WorkLocation.find({ tenantId, active: true });
    const assigned = all.filter((l) => (l.assignedUserIds || []).includes(userId));
    const locations = (assigned.length > 0 ? assigned : all).map((l) => ({
      id: String(l._id),
      name: l.name,
      type: l.type,
      address: l.address,
      latitude: l.latitude,
      longitude: l.longitude,
      radiusMeters: l.radiusMeters,
    }));

    res.status(200).json({ locationPunchEnabled: true, locations });
  } catch (error) {
    res.status(500).json({ message: 'Error loading punch policy', error });
  }
};

export const listAssignableStaff = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = tenantIdOf(req);
    const users = await User.find({
      tenantId,
      role: { $in: ['bde', 'trainer', 'employee', 'owner'] },
    }).select('name email role');
    res.status(200).json(
      users.map((u) => ({
        id: String(u._id),
        name: u.name,
        email: u.email,
        role: u.role,
      }))
    );
  } catch (error) {
    res.status(500).json({ message: 'Error listing staff', error });
  }
};

/** Shared helper used by punchAttendance */
export async function assertPunchWithinGeofence(
  tenantId: string | undefined,
  userId: string,
  location: { latitude: number; longitude: number } | undefined
) {
  if (!tenantId) return { ok: true as const };

  const center = await findCenter(tenantId);
  const enabled = Boolean(center?.locationPunchEnabled ?? center?.geofenceEnabled);
  if (!enabled) return { ok: true as const };

  if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) {
    return {
      ok: false as const,
      status: 400,
      message: 'Location is required for punch in / punch out at this institute.',
    };
  }

  const all = await WorkLocation.find({ tenantId, active: true });
  if (all.length === 0) {
    return {
      ok: false as const,
      status: 400,
      message: 'No work locations are configured. Ask the owner to add office/branch locations.',
    };
  }

  const assigned = all.filter((l) => (l.assignedUserIds || []).includes(userId));
  const candidates = assigned.length > 0 ? assigned : all;

  let nearest: { name: string; distance: number; radius: number } | null = null;
  for (const loc of candidates) {
    const d = distanceMeters(location.latitude, location.longitude, loc.latitude, loc.longitude);
    if (!nearest || d < nearest.distance) {
      nearest = { name: loc.name, distance: d, radius: loc.radiusMeters };
    }
    if (d <= loc.radiusMeters) {
      return {
        ok: true as const,
        matchedLocation: { id: String(loc._id), name: loc.name, distanceMeters: Math.round(d) },
      };
    }
  }

  return {
    ok: false as const,
    status: 403,
    message: nearest
      ? `You are outside the permitted radius. Nearest location “${nearest.name}” is ${Math.round(nearest.distance)}m away (allowed ${nearest.radius}m).`
      : 'You are outside all permitted work locations.',
  };
}
