import { createEntityController } from '../lib/controllerFactory';
import { integrityCheckerFor } from '../lib/fkDependencies';
import { requirePositiveInt } from '../lib/coerce';
import { asyncHandler, jsonHandler, sendNotFound } from '../lib/responseHelpers';
import { getCompetitionTableau as loadCompetitionTableau } from '../services/tableau/tableau.service';
import competitionService, { parseCompetitionWizardPayload } from '../services/competition.service';

/** Checker shared by the /:id/can-delete route and the server-side guard on deletions. */
export const integrityChecker = integrityCheckerFor('competition');

const baseController = createEntityController(competitionService, { integrityChecker });

export const createCompetitionWithWizard = jsonHandler(
  (req) => competitionService.createCompetitionWithWizard(parseCompetitionWizardPayload(req.body)),
  201,
);

/** Public read-only tableau of a competition (404 when it does not exist). */
export const getCompetitionTableau = asyncHandler(async (req, res) => {
  const id = requirePositiveInt(req.params.id, 'Identifiant de competition invalide.');
  const data = await loadCompetitionTableau(id);
  if (!data) {
    sendNotFound(res);
    return;
  }
  res.status(200).json({ data });
});

export default baseController;
