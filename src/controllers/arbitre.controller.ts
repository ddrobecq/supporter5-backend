import { createEntityController } from '../lib/controllerFactory';
import { integrityCheckerFor } from '../lib/fkDependencies';
import { parseSuggestQuery } from '../lib/requestQuery';
import { dataHandler, jsonHandler } from '../lib/responseHelpers';
import arbitreService, { parseArbitreWizardPayload } from '../services/arbitre.service';

/** Checker shared by the /:id/can-delete route and the server-side guard on deletions. */
export const integrityChecker = integrityCheckerFor('arbitre');

const baseController = createEntityController(arbitreService, { integrityChecker });

export const getArbitreSuggestions = jsonHandler((req) => {
	const { search, limit } = parseSuggestQuery(req);
	return arbitreService.getArbitreSuggestions(search, limit);
});

export const getArbitreMatches = dataHandler((req) => arbitreService.getArbitreMatches(req.params.id));

export const getArbitreStats = dataHandler((req) => arbitreService.getArbitreStats(req.params.id));

export const createArbitreWithWizard = jsonHandler(
	(req) => arbitreService.createArbitreWithWizard(parseArbitreWizardPayload(req.body)),
	201,
);

export default baseController;
