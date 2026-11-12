import { Response } from 'express';
import Trainer from '../models/Trainer';
import User from '../models/User';
import bcrypt from 'bcryptjs';
import { AuthRequest } from '../middleware/auth.middleware';
import { computeTrainerStats, loadTrainerStatsContext } from '../utils/trainerStats';
import { assertCapacity } from '../utils/centerPolicy';
import {
  buildTrainerDashboardPayload,
  getTrainerStudentsForUser,
  resolveTrainerByUser,
} from '../utils/trainerPortal';
import { punchStaffShift, resetStaffShift, type ShiftAction } from '../utils/shiftPunch';

async function resolveTrainerShiftEntity(req: AuthRequest) {
  const userId = String(req.user?.id);
  const resolved = await resolveTrainerByUser(userId);
  if (!resolved?.user) {
    return { error: { status: 404 as const, message: 'Trainer user not found' } };
  }
  if (!resolved.trainer) {
    return {
      error: {
        status: 404 as const,
        message: 'Trainer profile not found. Ask the owner to create your trainer record.',
      },
    };
  }
  return {
    userId,
    tenantId: req.user?.tenantId || resolved.trainer.tenantId || 'ERP',
    entityId: String(resolved.trainer._id),
    name: resolved.trainer.name || resolved.user.name || 'Trainer',
  };
}

export const punchTrainerAttendance = async (req: AuthRequest, res: Response) => {
  try {
    const resolved = await resolveTrainerShiftEntity(req);
    if ('error' in resolved && resolved.error) {
      return res.status(resolved.error.status).json({ message: resolved.error.message });
    }

    const { action, location: locationRaw } = req.body as { action: ShiftAction; location?: unknown };
    const result = await punchStaffShift({
      action,
      type: 'trainer',
      entityId: resolved.entityId!,
      tenantId: resolved.tenantId!,
      userId: resolved.userId!,
      name: resolved.name!,
      locationRaw,
    });

    return res.status(result.status).json(result.body);
  } catch (error) {
    res.status(400).json({ message: 'Error updating trainer attendance', error });
  }
};

export const resetTrainerShiftAttendance = async (req: AuthRequest, res: Response) => {
  try {
    const resolved = await resolveTrainerShiftEntity(req);
    if ('error' in resolved && resolved.error) {
      return res.status(resolved.error.status).json({ message: resolved.error.message });
    }

    const body = await resetStaffShift({
      type: 'trainer',
      entityId: resolved.entityId!,
      tenantId: resolved.tenantId!,
    });
    return res.status(200).json(body);
  } catch (error) {
    res.status(400).json({ message: 'Error resetting trainer shift', error });
  }
};

async function findTrainerLoginUser(trainerEmail?: string) {
  if (!trainerEmail?.trim()) return null;
  const escaped = trainerEmail.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return User.findOne({
    role: 'trainer',
    email: { $regex: new RegExp(`^${escaped}$`, 'i') },
  }).select('name email role');
}

async function withTrainerStats(trainers: any[], tenantId?: string) {
  const { batches, attendanceRecords } = await loadTrainerStatsContext(tenantId);

  return Promise.all(
    trainers.map(async (trainer) => {
      const stats = await computeTrainerStats(trainer, batches, attendanceRecords);
      const base = {
        ...trainer.toObject(),
        id: trainer._id,
        activeBatches: stats.activeBatches,
        hoursThisWeek: stats.hoursThisWeek,
      };
      const loginUser = await findTrainerLoginUser(base.email);
      const hasLoginAccount = Boolean(loginUser);
      return {
        ...base,
        createAccount: hasLoginAccount || Boolean(base.createAccount),
        hasLoginAccount,
        username: loginUser?.email || (base.createAccount ? base.email : ''),
      };
    })
  );
}

export const getTrainerProfileMe = async (req: AuthRequest, res: Response) => {
  try {
    const payload = await buildTrainerDashboardPayload(
      String(req.user?.id),
      req.user?.tenantId
    );
    res.status(200).json({
      profile: payload.profile,
      metrics: payload.metrics,
    });
  } catch (error: any) {
    res.status(404).json({ message: error.message || 'Trainer profile not found' });
  }
};

export const getTrainerStudentsMine = async (req: AuthRequest, res: Response) => {
  try {
    const students = await getTrainerStudentsForUser(
      String(req.user?.id),
      req.user?.tenantId
    );
    res.status(200).json(students);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching trainer students', error });
  }
};

export const getTrainers = async (req: AuthRequest, res: Response) => {
  try {
    const filter: any = {};
    if (req.user?.role === 'owner' && req.user.tenantId) {
      filter.tenantId = req.user.tenantId;
    }
    const trainers = await Trainer.find(filter).sort({ createdAt: -1 });
    const enriched = await withTrainerStats(trainers, req.user?.tenantId);
    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching trainers', error });
  }
};

export const getTrainerById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const trainer = await Trainer.findById(id);
    if (!trainer) {
      return res.status(404).json({ message: 'Trainer not found' });
    }
    const [enriched] = await withTrainerStats([trainer], req.user?.tenantId);
    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching trainer', error });
  }
};

export const createTrainer = async (req: AuthRequest, res: Response) => {
  try {
    const trainerData = { ...req.body };
    if (req.user?.tenantId && !trainerData.tenantId) {
      trainerData.tenantId = req.user.tenantId;
    }

    // Check duplicate email
    const existingTrainer = await Trainer.findOne({ email: trainerData.email });
    if (existingTrainer) {
      return res.status(400).json({ message: 'A trainer with this email already exists.' });
    }

    const capacity = await assertCapacity(trainerData.tenantId, 'trainers', req.user?.role);
    if (!capacity.ok) {
      return res.status(403).json({
        message: capacity.message,
        code: 'CAPACITY_LIMIT',
        limit: capacity.limit,
        current: capacity.current,
      });
    }

    // Auto-generate trainerId
    const count = await Trainer.countDocuments();
    trainerData.trainerId = `TRN-${1001 + count}`;

    const { username, temporaryPassword } = req.body;
    delete trainerData.username;
    delete trainerData.temporaryPassword;

    // Create login account if requested
    if (trainerData.createAccount) {
      if (!username || !temporaryPassword) {
        return res.status(400).json({ message: 'Username and temporary password are required for login access.' });
      }

      const existingUser = await User.findOne({ email: username });
      if (existingUser) {
        return res.status(400).json({ message: 'A user login account with this email already exists.' });
      }

      const avatar = trainerData.name.split(' ').map((n: string) => n[0]).join('').toUpperCase().substring(0, 2);
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(temporaryPassword, salt);

      const newUser = new User({
        name: trainerData.name,
        email: username,
        password: hashedPassword,
        role: 'trainer',
        tenantId: trainerData.tenantId,
        avatar
      });
      await newUser.save();
    }

    const newTrainer = new Trainer(trainerData);
    await newTrainer.save();
    res.status(201).json({ ...newTrainer.toObject(), id: newTrainer._id });
  } catch (error: any) {
    res.status(500).json({ message: error.message || 'Error creating trainer', error });
  }
};


export const updateTrainer = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const existing = await Trainer.findById(id);
    if (!existing) {
      return res.status(404).json({ message: 'Trainer not found' });
    }

    const {
      username,
      temporaryPassword,
      createAccount,
      ...trainerFields
    } = req.body as Record<string, unknown>;

    delete (trainerFields as any).temporaryPassword;
    delete (trainerFields as any).username;

    const trainer = await Trainer.findByIdAndUpdate(id, trainerFields, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (!trainer) {
      return res.status(404).json({ message: 'Trainer not found' });
    }

    const loginEmail =
      (typeof username === 'string' && username.trim()) ||
      trainer.email;

    let loginUser = await findTrainerLoginUser(existing.email);
    if (!loginUser && loginEmail !== existing.email) {
      loginUser = await findTrainerLoginUser(loginEmail);
    }

    if (createAccount && !loginUser) {
      if (!temporaryPassword || String(temporaryPassword).length < 6) {
        return res.status(400).json({
          message: 'Temporary password (min 6 characters) is required to create login access.',
        });
      }
      const conflict = await User.findOne({ email: loginEmail });
      if (conflict) {
        return res.status(400).json({ message: 'A user login account with this email already exists.' });
      }
      const avatar = trainer.name
        .split(' ')
        .map((n: string) => n[0])
        .join('')
        .toUpperCase()
        .substring(0, 2);
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(String(temporaryPassword), salt);
      loginUser = await User.create({
        name: trainer.name,
        email: loginEmail,
        password: hashedPassword,
        role: 'trainer',
        tenantId: trainer.tenantId,
        avatar,
      });
      trainer.createAccount = true;
      await trainer.save();
    } else if (loginUser && temporaryPassword && String(temporaryPassword).length >= 6) {
      const salt = await bcrypt.genSalt(10);
      loginUser.password = await bcrypt.hash(String(temporaryPassword), salt);
      if (trainer.name) loginUser.name = trainer.name;
      if (loginEmail && loginUser.email !== loginEmail) {
        const conflict = await User.findOne({
          email: loginEmail,
          _id: { $ne: loginUser._id },
        });
        if (conflict) {
          return res.status(400).json({ message: 'A user login account with this email already exists.' });
        }
        loginUser.email = loginEmail;
      }
      await loginUser.save();
      trainer.createAccount = true;
      await trainer.save();
    }

    const refreshed = await findTrainerLoginUser(trainer.email);
    res.status(200).json({
      ...trainer.toObject(),
      id: trainer._id,
      createAccount: Boolean(refreshed) || Boolean(trainer.createAccount),
      hasLoginAccount: Boolean(refreshed),
      username: refreshed?.email || (trainer.createAccount ? trainer.email : ''),
    });
  } catch (error: any) {
    res.status(500).json({ message: error.message || 'Error updating trainer', error });
  }
};

export const deleteTrainer = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const trainer = await Trainer.findByIdAndDelete(id);
    if (!trainer) {
      return res.status(404).json({ message: 'Trainer not found' });
    }
    res.status(200).json({ message: 'Trainer deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Error deleting trainer', error });
  }
};
