import { createEntityService } from '../lib/baseService';
import { dbGet, dbAll } from '../config/database';
import { levenshteinDistance, normalizeSearchText, rankSuggestions } from '../lib/searchUtils';
import { requireBodyObject, requireText, requireUpperCaseCode, toText } from '../lib/coerce';
import { AppError } from '../types';
import { officialMatchSql, playedMatchSql } from '../lib/supportedMatches';
import { getSupportedClubIdFromEnv } from '../lib/supportedClub';
import { qualifiedSideSql } from '../lib/qualifiedSide';
import { joueurPresentSql } from './stats/joueur/joueurPresent';

/** Generates IDARBITRE (MAX + 1, 4 digits) when missing, then checks the required fields. */
async function prepareWrite(body: Record<string, unknown>, mode: 'create' | 'update'): Promise<Record<string, unknown>> {
  if (mode === 'update') return body;

  const clean = { ...body };
  const idarbitreValue = clean.IDARBITRE;
  if (!idarbitreValue || (typeof idarbitreValue === 'string' && idarbitreValue.trim() === '')) {
    const result = await dbGet<{ maxId: number | null }>(
      'SELECT COALESCE(MAX(CAST(IDARBITRE AS INTEGER)), 0) as maxId FROM ARBITRE',
    );
    const nextId = Math.max(0, Number(result?.maxId ?? 0)) + 1;
    clean.IDARBITRE = String(nextId).padStart(4, '0');
  }

  if (!clean.NOM || (typeof clean.NOM === 'string' && !clean.NOM.trim())) {
    throw new AppError(400, 'NOM est requis');
  }
  if (!clean.IDNATIO || (typeof clean.IDNATIO === 'string' && !clean.IDNATIO.trim())) {
    throw new AppError(400, 'IDNATIO (Nationalité) est requis');
  }
  return clean;
}

const baseService = createEntityService({
  table: 'ARBITRE',
  pk: 'IDARBITRE',
  selectCols: ['IDARBITRE', 'NOM', 'PRENOM', 'IDNATIO'],
  allowedSortCols: ['IDARBITRE', 'NOM', 'PRENOM', 'IDNATIO'],
  searchCols: ['IDARBITRE', 'NOM', 'PRENOM'],
  filterCols: ['IDNATIO'],
  searchStrategy: 'backend-memory',
  // ARB_PHOTO BLOB excluded from payloads (served via /api/images); placeholder keeps the form contract.
  extraSelectCols: ['NULL AS "ARB_PHOTO"'],
  prepareWrite,
});

export interface ArbitreSuggestionRow {
  IDARBITRE: string;
  NOM: string;
  PRENOM: string;
  IDNATIO: string;
  SCORE: number;
}

export interface ArbitreSuggestionsResponse {
  data: ArbitreSuggestionRow[];
}

function computeApproxScore(query: string, nom: string, prenom: string): number {
  const q = normalizeSearchText(query);
  if (!q) return 0;

  const n = normalizeSearchText(nom);
  const p = normalizeSearchText(prenom);
  const full = `${n}${p}`;

  let score = 0;
  if (n === q) score += 260;
  if (p === q) score += 120;
  if (full === q) score += 300;
  if (n.startsWith(q)) score += 150;
  if (p.startsWith(q)) score += 90;
  if (full.startsWith(q)) score += 180;
  if (n.includes(q)) score += 100;
  if (p.includes(q)) score += 60;
  if (full.includes(q)) score += 120;

  const distN = n ? levenshteinDistance(q, n.slice(0, Math.max(q.length + 6, 10))) : 99;
  const distP = p ? levenshteinDistance(q, p.slice(0, Math.max(q.length + 6, 10))) : 99;
  const best = Math.min(distN, distP);
  if (best <= 1) score += 130;
  else if (best === 2) score += 80;
  else if (best === 3) score += 30;

  return score;
}

export async function getArbitreSuggestions(search: string, limit = 12): Promise<ArbitreSuggestionsResponse> {
  const query = String(search ?? '').trim();
  if (!query) return { data: [] };

  const rows = await dbAll<{ IDARBITRE: string; NOM: string; PRENOM: string; IDNATIO: string }>(
    `SELECT IDARBITRE, NOM, PRENOM, IDNATIO
     FROM ARBITRE
     ORDER BY NOM ASC, PRENOM ASC, IDARBITRE ASC`,
  );

  const data = rankSuggestions(rows, (row) => computeApproxScore(query, String(row.NOM ?? ''), String(row.PRENOM ?? '')), {
    min: 20,
    limit: Math.max(1, Math.min(limit, 30)),
    tieBreak: (a, b) => String(a.NOM).localeCompare(String(b.NOM)) || String(a.PRENOM).localeCompare(String(b.PRENOM)),
  });

  return { data };
}

export interface ArbitreWizardPayload {
  nom: string;
  prenom: string;
  natioId: string;
}

/** Wizard body (400 when malformed). Stored as sent (trimmed): the front writes NOM in upper case. */
export function parseArbitreWizardPayload(body: unknown): ArbitreWizardPayload {
  const raw = requireBodyObject(body);
  const nom = toText(raw.nom);
  const prenom = toText(raw.prenom);
  const natioId = toText(raw.natioId);

  if (!nom) throw new AppError(400, 'Nom requis.');
  if (!natioId) throw new AppError(400, 'Nationalite requise.');
  requireUpperCaseCode(natioId, 'Le code pays doit être en majuscules.');
  return { nom, prenom, natioId };
}

export async function createArbitreWithWizard({ nom, prenom, natioId }: ArbitreWizardPayload): Promise<Record<string, unknown> | undefined> {
  return baseService.create({
    NOM: nom,
    PRENOM: prenom,
    IDNATIO: natioId,
  });
}

export interface ArbitreMatchRow {
  RECLEUNIK: number;
  DATE: string;
  HEURE: string;
  DOMICILE: string;
  EXTERIEUR: string;
  DOMICILE_NOM: string;
  EXTERIEUR_NOM: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  ETAT: number;
  TOUR_NOM: string;
  COMPET_NOM: string;
  COCLEUNIK: number;
  SAISON: string;
  /** 1 when the home club is the single 1st (provisional or final) of its group in an eliminatory tour, 0 otherwise. */
  DOM_QUALIFIE: number;
  /** Same as DOM_QUALIFIE for the away club. */
  EXT_QUALIFIE: number;
}

/**
 * Every RENCO officiated by the referee (any MATCH row with this IDARBITRE), all seasons,
 * official or not, played or not. One row per RENCO; DATE ascending, empty dates last.
 */
export async function getArbitreMatches(arbitreId: string): Promise<ArbitreMatchRow[]> {
  const id = requireText(arbitreId, 'Identifiant arbitre invalide.');

  return dbAll<ArbitreMatchRow>(
    `SELECT
       r.RECLEUNIK,
       COALESCE(r.DATE, '') AS DATE,
       COALESCE(r.HEURE, '') AS HEURE,
       r.DOMICILE,
       r.EXTERIEUR,
       COALESCE(cd.CLUB, r.DOMICILE, '') AS DOMICILE_NOM,
       COALESCE(ce.CLUB, r.EXTERIEUR, '') AS EXTERIEUR_NOM,
       COALESCE(r.BUTDOM, 0) AS BUTDOM,
       COALESCE(r.BUTEXT, 0) AS BUTEXT,
       COALESCE(r.TABDOM, 0) AS TABDOM,
       COALESCE(r.TABEXT, 0) AS TABEXT,
       COALESCE(r.ETAT, 0) AS ETAT,
       COALESCE(tour.NOM, '') AS TOUR_NOM,
       COALESCE(co.NOM, '') AS COMPET_NOM,
       COALESCE(co.COCLEUNIK, 0) AS COCLEUNIK,
       COALESCE(r.SAISON, '') AS SAISON,
       ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS DOM_QUALIFIE,
       ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS EXT_QUALIFIE
     FROM RENCO r
     LEFT JOIN TOUR tour ON tour.TUCLEUNIK = r.TUCLEUNIK
     LEFT JOIN COMPET co ON co.COCLEUNIK = tour.COCLEUNIK
     LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
     LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
     WHERE EXISTS (SELECT 1 FROM MATCH m WHERE m.RECLEUNIK = r.RECLEUNIK AND m.IDARBITRE = ?)
     ORDER BY (COALESCE(r.DATE, '') = '') ASC, r.DATE ASC, r.RECLEUNIK ASC`,
    [id],
  );
}

export interface ArbitreStatJoueur {
  IDJOUEUR: string;
  NOM: string;
  PRENOM: string;
  SURNOM: string | null;
  IDNATIO: string | null;
  EN_CLUB: number;
  JAUNES: number;
  ROUGES: number;
}

export interface ArbitreStats {
  cartons: { jaunes: number; rouges: number };
  joueursSanctionnes: ArbitreStatJoueur[];
  resultats: { victoires: number; nuls: number; defaites: number };
}

/**
 * Supported-club players (EVENT.ADVERSAIRE = 0, JOUEUR1) with at least two cards (yellow 3/4 or red 5)
 * from the referee, matches in scope. Sorted by weighted score (1 red = 2 yellows), then name.
 */
function getSanctionedPlayers(arbitreId: string): Promise<ArbitreStatJoueur[]> {
  return dbAll<ArbitreStatJoueur>(
    `SELECT
       jr.IDJOUEUR,
       jr.NOM,
       jr.PRENOM,
       jr.SURNOM,
       jr.IDNATIO,
       CASE WHEN ${joueurPresentSql()} THEN 1 ELSE 0 END AS EN_CLUB,
       SUM(CASE WHEN e.TYPE_EVENT IN (3, 4) THEN 1 ELSE 0 END) AS JAUNES,
       SUM(CASE WHEN e.TYPE_EVENT = 5 THEN 1 ELSE 0 END) AS ROUGES
     FROM EVENT e
     INNER JOIN MATCH m ON m.MACLEUNIK = e.MACLEUNIK
     INNER JOIN RENCO r ON r.RECLEUNIK = m.RECLEUNIK
     INNER JOIN JOUEURRG jr ON jr.IDJOUEUR = e.JOUEUR1
     WHERE m.IDARBITRE = ?
       AND ${officialMatchSql('r')}
       AND ${playedMatchSql('r')}
       AND e.ADVERSAIRE = 0
       AND e.TYPE_EVENT IN (3, 4, 5)
     GROUP BY jr.IDJOUEUR, jr.NOM, jr.PRENOM, jr.SURNOM, jr.IDNATIO
     HAVING COUNT(*) >= 2
     ORDER BY (JAUNES + 2 * ROUGES) DESC, jr.NOM ASC, jr.PRENOM ASC`,
    [arbitreId],
  );
}

/**
 * Stats of the referee over the official and played matches he officiated (MATCH.IDARBITRE).
 * Cards: events of his MATCH rows only. Results: one per RENCO involving the supported club, winner decided
 * by READMIN (4 = double defeat), else score, else shoot-out.
 */
export async function getArbitreStats(arbitreId: string): Promise<ArbitreStats> {
  const id = requireText(arbitreId, 'Identifiant arbitre invalide.');
  const supportedClubId = getSupportedClubIdFromEnv();

  const cartons = await dbGet<{ JAUNES: number | null; ROUGES: number | null }>(
    `SELECT
       SUM(CASE WHEN e.TYPE_EVENT IN (3, 4) THEN 1 ELSE 0 END) AS JAUNES,
       SUM(CASE WHEN e.TYPE_EVENT = 5 THEN 1 ELSE 0 END) AS ROUGES
     FROM EVENT e
     INNER JOIN MATCH m ON m.MACLEUNIK = e.MACLEUNIK
     INNER JOIN RENCO r ON r.RECLEUNIK = m.RECLEUNIK
     WHERE m.IDARBITRE = ?
       AND ${officialMatchSql('r')}
       AND ${playedMatchSql('r')}
       AND e.TYPE_EVENT IN (3, 4, 5)`,
    [id],
  );

  const resultats = await dbGet<{ VICTOIRES: number | null; NULS: number | null; DEFAITES: number | null }>(
    `WITH outcomes AS (
       SELECT
         CASE
           WHEN COALESCE(r.READMIN, 0) = 4 THEN 'D'
           WHEN COALESCE(r.READMIN, 0) = 3 THEN 'N'
           WHEN COALESCE(r.READMIN, 0) IN (1, 2) THEN
             CASE WHEN (r.READMIN = 1) = (r.DOMICILE = ?) THEN 'V' ELSE 'D' END
           WHEN COALESCE(r.BUTDOM, 0) <> COALESCE(r.BUTEXT, 0) THEN
             CASE WHEN (COALESCE(r.BUTDOM, 0) > COALESCE(r.BUTEXT, 0)) = (r.DOMICILE = ?) THEN 'V' ELSE 'D' END
           WHEN COALESCE(r.TABDOM, 0) <> COALESCE(r.TABEXT, 0) THEN
             CASE WHEN (COALESCE(r.TABDOM, 0) > COALESCE(r.TABEXT, 0)) = (r.DOMICILE = ?) THEN 'V' ELSE 'D' END
           ELSE 'N'
         END AS OUTCOME
       FROM RENCO r
       WHERE EXISTS (SELECT 1 FROM MATCH m WHERE m.RECLEUNIK = r.RECLEUNIK AND m.IDARBITRE = ?)
         AND ${officialMatchSql('r')}
         AND ${playedMatchSql('r')}
         AND (r.DOMICILE = ? OR r.EXTERIEUR = ?)
     )
     SELECT
       SUM(CASE WHEN OUTCOME = 'V' THEN 1 ELSE 0 END) AS VICTOIRES,
       SUM(CASE WHEN OUTCOME = 'N' THEN 1 ELSE 0 END) AS NULS,
       SUM(CASE WHEN OUTCOME = 'D' THEN 1 ELSE 0 END) AS DEFAITES
     FROM outcomes`,
    [supportedClubId, supportedClubId, supportedClubId, id, supportedClubId, supportedClubId],
  );

  const joueursSanctionnes = await getSanctionedPlayers(id);

  return {
    cartons: { jaunes: Number(cartons?.JAUNES ?? 0), rouges: Number(cartons?.ROUGES ?? 0) },
    joueursSanctionnes,
    resultats: {
      victoires: Number(resultats?.VICTOIRES ?? 0),
      nuls: Number(resultats?.NULS ?? 0),
      defaites: Number(resultats?.DEFAITES ?? 0),
    },
  };
}

export default {
  ...baseService,
  getArbitreSuggestions,
  createArbitreWithWizard,
  getArbitreMatches,
  getArbitreStats,
};
