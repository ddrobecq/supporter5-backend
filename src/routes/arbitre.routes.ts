import { Router } from 'express';
import ctrl, { getArbitreMatches, getArbitreStats, getArbitreSuggestions } from '../controllers/arbitre.controller';

const router = Router();

router.get('/suggest', getArbitreSuggestions);
router.get('/', ctrl.getAll);
router.get('/:id/matches', getArbitreMatches);
router.get('/:id/stats', getArbitreStats);
router.get('/:id', ctrl.getById);

export default router;
