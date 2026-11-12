import { Router } from 'express';
import { requireRole, verifyToken } from '../middleware/auth.middleware';
import {
  createLocation,
  deleteLocation,
  getLocationSettings,
  getPunchPolicy,
  listAssignableStaff,
  listLocations,
  updateLocation,
  updateLocationSettings,
} from '../controllers/location.controller';

const router = Router();

router.use(verifyToken);

router.get('/punch-policy', requireRole(['bde', 'trainer', 'owner', 'super_admin']), getPunchPolicy);

router.get('/settings', requireRole(['owner', 'super_admin']), getLocationSettings);
router.put('/settings', requireRole(['owner', 'super_admin']), updateLocationSettings);

router.get('/staff', requireRole(['owner', 'super_admin']), listAssignableStaff);
router.get('/', requireRole(['owner', 'super_admin']), listLocations);
router.post('/', requireRole(['owner', 'super_admin']), createLocation);
router.put('/:id', requireRole(['owner', 'super_admin']), updateLocation);
router.delete('/:id', requireRole(['owner', 'super_admin']), deleteLocation);

export default router;
