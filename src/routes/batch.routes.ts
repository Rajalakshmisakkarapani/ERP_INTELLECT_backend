import { Router } from 'express';
import { getBatches, createBatch, updateBatch, updateBatchStatus, updateBatchStudentRemarks, issueBatchCertificates, revokeBatchCertificates, deleteBatch, getBatchById } from '../controllers/batch.controller';
import { verifyToken } from '../middleware/auth.middleware';

const router = Router();

router.use(verifyToken);

router.get('/', getBatches);
router.get('/:id', getBatchById);
router.post('/', createBatch);
router.put('/:id', updateBatch);
router.put('/:id/remarks', updateBatchStudentRemarks);
router.put('/:id/certificates', issueBatchCertificates);
router.delete('/:id/certificates', revokeBatchCertificates);
router.patch('/:id/status', updateBatchStatus);
router.delete('/:id', deleteBatch);


export default router;
