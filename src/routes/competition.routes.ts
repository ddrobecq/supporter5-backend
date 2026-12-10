import { Router } from 'express';
import ctrl, { getCompetitionTableau } from '../controllers/competition.controller';

const router = Router();

router.get('/', ctrl.getAll);
router.get('/:id/tableau', getCompetitionTableau);
router.get('/:id', ctrl.getById);

export default router;
