import { dbAll, dbGet, dbRun } from '../config/database';
import { requireBodyObject, requireMaxLength, requirePositiveInt, requireText, requireUpperCaseCode, toText } from '../lib/coerce';
import { createEntityService } from '../lib/baseService';
import { levenshteinDistance, normalizeSearchText, rankSuggestions } from '../lib/searchUtils';
import { normalizeSaison } from '../lib/saisonRules';
import { normalizeDayDate } from '../lib/dates';
import { resolveTransactionSeason } from '../lib/transactionSeason';
import { fetchGridPage, type GridPageResult, type GridPagination } from '../lib/gridPagination';
import { AppError } from '../types';
import { qualifiedSideSql } from '../lib/qualifiedSide';

// Deliberately excludes PHOTO BLOB: image payloads are served via /api/images only.
const JOUEURRG_SELECT_COLS = [
  'IDJOUEUR',
  'NOM',
  'PRENOM',
  'NAISSANCE',
  'DECES',
  'IDNATIO',
  'POSTE',
  'BUT',
  'PASSE',
  'JAUNE',
  'ROUGE',
  'REMP',
  'TITULAIRE',
  'SURNOM',
  'COMMENT',
  'ENTRAINE',
  'IDVILLE',
  'VILLE_DECES',
  'APPARITION',
  'HAUTEUR',
  'POIDS',
] as const;

/** JOUEURRG = registre général des joueurs (nom, prénom, date de naissance…) */
const baseService = createEntityService({
  table:           'JOUEURRG',
  pk:              'IDJOUEUR',
  selectCols:      JOUEURRG_SELECT_COLS,
  allowedSortCols: ['IDJOUEUR', 'NOM', 'PRENOM', 'NAISSANCE', 'POSTE', 'BUT', 'TITULAIRE'],
  searchCols:      ['NOM', 'PRENOM', 'SURNOM'],
  filterCols:      ['POSTE', 'IDNATIO'],
});

const JOUEURRG_SELECT_SQL_WITH_ALIAS = JOUEURRG_SELECT_COLS.map((col) => `jr."${col}"`).join(', ');

export interface JoueurGridRow {
  JOCLEUNIK: number;
  IDJOUEUR: string;
  SAISON: string;
  POSTE: number;
  JOUEUR_NOM: string;
  POSTE_NOM: string;
  LAST_TRANSAC_SAISON: string | null;
  LAST_TRANSAC_STATUT: number | null;
  LAST_TRANSAC_TYPE: number | null;
}

export interface PosteOption {
  POS_ID: number;
  POS_NOM: string;
  POS_TYPE?: number;
}

export interface JoueurHistoryRow {
  JOCLEUNIK: number;
  SAISON: string;
  POSTE: number;
  POSTE_NOM: string;
  TITULAIRETOTAL: number;
  REMPTOTAL: number;
  BUTTOTAL: number;
  PASSETOTAL: number;
  JAUNETOTAL: number;
  ROUGETOTAL: number;
}

export interface JoueurTransactionRow {
  TNCLEUNIK: number;
  DATE: string;
  SAISON: string;
  TYPE: number;
  STATUT: number;
  IDCLUB: string | null;
  CLUB_NOM: string;
  CLUB_IDNATIO: string | null;
  SALAIRE: number | null;
  INDEMNITES: number | null;
  DVCLEUNIK: number;
  DEVISE_SYMBOLE: string;
  TN_ECHEANCE: string | null;
  TYT_LIBELLE: string;
  TYT_STATUT: number | null;
  TYT_CLUB: number | null;
  TYT_PHRASE_DEPART: string | null;
  TYT_PHRASE_ARRIVEE: string | null;
  TYT_PHRASE_NEUTRE: string | null;
}

export interface JoueurTransactionTypeOption {
  TYT_CLEUNIK: number;
  TYT_LIBELLE: string;
  TYT_VISIBLE: number;
  TYT_STATUT: number;
  TYT_SALAIRE: number | null;
  TYT_CLUB: number;
  TYT_INDEMNITES: number;
  TYT_ECHEANCE: number;
  TYT_PHRASE_DEPART: string | null;
  TYT_PHRASE_ARRIVEE: string | null;
  TYT_PHRASE_NEUTRE: string | null;
}

export interface JoueurTransactionDeviseOption {
  DVCLEUNIK: number;
  NOM: string;
  SYMBOLE: string;
  DVDEFAUT: number;
}

export interface JoueurTransactionOptions {
  types: JoueurTransactionTypeOption[];
  devises: JoueurTransactionDeviseOption[];
  defaultDeviseId: number | null;
}

export interface JoueurMatchEvent {
  type:
    | 'but'
    | 'passe'
    | 'entree'
    | 'sortie'
    | 'avertissement'
    | 'second-avertissement'
    | 'exclusion'
    | 'blessure'
    | 'penalty';
  minute: number;
  periode: number;
}

export interface JoueurMatchRow {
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
  POSTE_NOM: string | null;
  PARTICIPATION_TYPE: 'titulaire' | 'remplacant';
  /** 1 when the home club is the single 1st (provisional or final) of its group in an eliminatory tour, 0 otherwise. */
  DOM_QUALIFIE: number;
  /** Same as DOM_QUALIFIE for the away club. */
  EXT_QUALIFIE: number;
  events: JoueurMatchEvent[];
}

/**
 * Transaction body once its format is validated (400). Rules that depend on the transaction type
 * (fields not applicable, existing club / currency) are checked on write (422).
 */
export interface JoueurTransactionPayload {
  date: string;
  /** Sent by the client (the front proposes it from the date); never recomputed, but must match the date (422). */
  saison: string;
  typeId: number;
  /** 1, 2 or 3. */
  statut: number;
  /** Club as sent: its id, '' (empty string sent) or null (null / absent). */
  idClub: string | null;
  /** null = default currency. */
  deviseId: number | null;
  /** null = unknown. */
  salaire: number | null;
  /** NULL = unknown, 0 = no fee, > 0 = amount. */
  indemnites: number | null;
  /** '' = no due date. */
  echeance: string;
}

export function parseJoueurTransactionPayload(body: unknown): JoueurTransactionPayload {
  const raw = requireBodyObject(body);
  const date = normalizeDayDate(raw.date, { required: true, field: 'de la transaction' });
  const saison = normalizeSaison(requireText(raw.saison, 'La saison est requise.'));
  const typeId = requirePositiveInt(raw.type, 'Type de transaction invalide.');
  const statut = normalizeTransactionStatut(raw.statut);
  const clubId = normalizeOptionalClubId(raw.idClub);
  return {
    date,
    saison,
    typeId,
    statut,
    idClub: clubId ?? (raw.idClub == null ? null : ''),
    deviseId: normalizeDeviseId(raw.deviseId),
    salaire: normalizeMoney(raw.salaire, 'Salaire'),
    indemnites: normalizeMoney(raw.indemnites, 'Indemnites'),
    echeance: normalizeDayDate(raw.echeance, { field: "d'échéance" }),
  };
}

export interface JoueurHistoryPayload {
  saison: string;
  posteId: number;
}

export function parseJoueurHistoryPayload(body: unknown): JoueurHistoryPayload {
  const raw = requireBodyObject(body);
  return {
    saison: normalizeSaison(raw.saison),
    posteId: requirePositiveInt(raw.poste, 'Poste invalide.'),
  };
}

export interface JoueurWizardPayload {
  nom: string;
  prenom: string;
  alias: string;
  natioId: string;
  posteId: number;
  /** '' = unknown. */
  naissance: string;
}

/** Stored as sent (trimmed): the front writes NOM in upper case; too long values are rejected, never truncated. */
export function parseJoueurWizardPayload(body: unknown): JoueurWizardPayload {
  const raw = requireBodyObject(body);
  const nom = requireMaxLength(toText(raw.nom), 30, 'Nom');
  const prenom = requireMaxLength(toText(raw.prenom), 20, 'Prénom');
  const alias = requireMaxLength(toText(raw.alias), 20, 'Alias');
  const natioId = toText(raw.natioId);
  const naissance = normalizeDayDate(raw.naissance, { field: 'de naissance' });

  if (!nom) throw new AppError(400, 'Nom requis.');
  if (!natioId) throw new AppError(400, 'Nationalite requise.');
  requireUpperCaseCode(natioId, 'Le code pays doit être en majuscules.');
  const posteId = requirePositiveInt(raw.posteId, 'Poste requis.');
  return { nom, prenom, alias, natioId, posteId, naissance };
}

export interface JoueurSuggestionRow {
  IDJOUEUR: string;
  NOM: string;
  PRENOM: string;
  IDNATIO: string;
  SCORE: number;
}

function computeApproxScore(query: string, nom: string, prenom: string, surnom: string): number {
  const q = normalizeSearchText(query);
  if (!q) return 0;

  const n = normalizeSearchText(nom);
  const p = normalizeSearchText(prenom);
  const s = normalizeSearchText(surnom);
  const full = `${n}${p}`;

  let score = 0;
  if (n === q) score += 260;
  if (s === q) score += 300;
  if (full === q) score += 300;
  if (n.startsWith(q)) score += 150;
  if (p.startsWith(q)) score += 70;
  if (s.startsWith(q)) score += 180;
  if (full.startsWith(q)) score += 170;
  if (n.includes(q)) score += 100;
  if (p.includes(q)) score += 60;
  if (s.includes(q)) score += 120;
  if (full.includes(q)) score += 120;

  const distN = n ? levenshteinDistance(q, n.slice(0, Math.max(q.length + 6, 10))) : 99;
  const distS = s ? levenshteinDistance(q, s.slice(0, Math.max(q.length + 6, 10))) : 99;
  const best = Math.min(distN, distS);
  if (best <= 1) score += 130;
  else if (best === 2) score += 80;
  else if (best === 3) score += 30;

  return score;
}

export async function getJoueurSuggestions(search: string, limit = 12): Promise<{ data: JoueurSuggestionRow[] }> {
  const query = String(search ?? '').trim();
  if (!query) return { data: [] };

  const rows = await dbAll<{ IDJOUEUR: string; NOM: string; PRENOM: string; SURNOM: string; IDNATIO: string }>(
    `SELECT IDJOUEUR, NOM, PRENOM, SURNOM, IDNATIO
     FROM JOUEURRG
     ORDER BY NOM ASC, PRENOM ASC, IDJOUEUR ASC`,
  );

  const data = rankSuggestions(
    rows,
    (row) => computeApproxScore(query, String(row.NOM ?? ''), String(row.PRENOM ?? ''), String(row.SURNOM ?? '')),
    {
      min: 20,
      limit: Math.max(1, Math.min(limit, 30)),
      tieBreak: (a, b) => String(a.NOM).localeCompare(String(b.NOM)) || String(a.PRENOM).localeCompare(String(b.PRENOM)),
    },
  ).map((row) => ({
    IDJOUEUR: row.IDJOUEUR,
    NOM: row.NOM,
    PRENOM: row.PRENOM,
    IDNATIO: row.IDNATIO,
    SCORE: row.SCORE,
  }));

  return { data };
}

async function resolveNextJoueurId(): Promise<string> {
  const row = await dbGet<{ maxId: number | null }>('SELECT MAX(CAST(IDJOUEUR AS INTEGER)) AS maxId FROM JOUEURRG');
  const nextId = Math.max(0, Number(row?.maxId ?? 0)) + 1;
  if (nextId > 9999) {
    throw new AppError(422, 'Impossible de generer un identifiant joueur (limite 9999 atteinte).');
  }
  return String(nextId).padStart(4, '0');
}

export async function createJoueurWithWizard(payload: JoueurWizardPayload): Promise<Record<string, unknown> | undefined> {
  const { nom, prenom, alias, natioId, posteId, naissance } = payload;

  const country = await dbGet<{ IDNATIO: string }>('SELECT IDNATIO FROM NATIO WHERE IDNATIO = ?', [natioId]);
  if (!country) {
    throw new AppError(422, 'Le pays selectionne est introuvable.');
  }

  const poste = await dbGet<{ POS_ID: number }>('SELECT POS_ID FROM Poste WHERE POS_ID = ? AND POS_TYPE = 1', [posteId]);
  if (!poste) {
    throw new AppError(422, 'Le poste selectionne est introuvable.');
  }

  const idJoueur = await resolveNextJoueurId();

  await dbRun(
    `INSERT INTO JOUEURRG (
      IDJOUEUR, NOM, PRENOM, NAISSANCE, IDNATIO, POSTE, BUT, PASSE, JAUNE, ROUGE,
      REMP, TITULAIRE, SURNOM, COMMENT, ENTRAINE, IDVILLE, APPARITION
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      idJoueur,
      nom,
      prenom,
      naissance,
      natioId,
      posteId,
      0,
      0,
      0,
      0,
      0,
      0,
      alias,
      '',
      0,
      0,
      0,
    ],
  );

  return getJoueurByIdWithVille(idJoueur);
}

export async function getJoueurPostes(): Promise<PosteOption[]> {
  return dbAll<PosteOption>(
    `SELECT POS_ID, POS_NOM, POS_TYPE
     FROM Poste
     WHERE POS_TYPE = 1
     ORDER BY POS_NOM ASC, POS_ID ASC`,
  );
}

export interface PosteOption {
  POS_ID: number;
  POS_NOM: string;
  POS_TYPE?: number;
}

export async function getJoueurByIdWithVille(id: string | number): Promise<Record<string, unknown> | undefined> {
  return dbGet<Record<string, unknown>>(
    `SELECT
      ${JOUEURRG_SELECT_SQL_WITH_ALIAS},
      vb.NOM AS VILLE_NOM,
      vd.NOM AS VILLE_DECES_NOM
     FROM JOUEURRG jr
     LEFT JOIN VILLE vb ON vb.VICLEUNIK = jr.IDVILLE
     LEFT JOIN VILLE vd ON vd.VICLEUNIK = jr.VILLE_DECES
     WHERE jr.IDJOUEUR = ?`,
    [id],
  );
}

/** Display name of player `jr` (JOUEURRG): nickname, otherwise "NOM Prenom". */
const PLAYER_DISPLAY_NAME_SQL = `COALESCE(
        NULLIF(TRIM(jr.SURNOM), ''),
        TRIM(UPPER(COALESCE(jr.NOM, '')) || ' ' || COALESCE(jr.PRENOM, ''))
      )`;

/**
 * Latest TRANSAC row of each player (by DATE then TNCLEUNIK), as `t1` with the given columns.
 * `latestFilter` restricts the transactions considered (WHERE clause on TRANSAC).
 */
function latestTransactionSql(columns: string, latestFilter = ''): string {
  return `
       SELECT ${columns}
       FROM TRANSAC t1
       INNER JOIN (
         SELECT IDJOUEUR, MAX(DATE || '-' || printf('%010d', TNCLEUNIK)) AS latest_key
         FROM TRANSAC
         ${latestFilter}
         GROUP BY IDJOUEUR
       ) latest
         ON latest.IDJOUEUR = t1.IDJOUEUR
        AND (t1.DATE || '-' || printf('%010d', t1.TNCLEUNIK)) = latest.latest_key
     `;
}

/** Hard row limit of the unpaginated players grid (75 rows max per season, ~1200 players across all seasons in the dev database, 2026-11). */
const JOUEURS_GRID_MAX_ROWS = 2_000;

/**
 * Players grid. `season` = 'xxxx-yyyy' lists the JOUEUR rows of that season; empty `season` searches across
 * all seasons and returns one row per player: their JOUEUR row of the latest SAISON with a Poste of `posType`
 * (tie-break on highest JOCLEUNIK).
 */
export async function getJoueursGridBySeason(
  season: string,
  search: string,
  posType = 1,
  pagination?: GridPagination,
): Promise<GridPageResult<JoueurGridRow>> {
  const normalizedSearch = normalizeSearchText(search);
  const likeSearch = `%${normalizedSearch}%`;
  const allSeasons = season === '';

  const joueurSource = allSeasons
    ? `(
         SELECT j0.*, ROW_NUMBER() OVER (PARTITION BY j0.IDJOUEUR ORDER BY j0.SAISON DESC, j0.JOCLEUNIK DESC) AS RN
         FROM JOUEUR j0
         INNER JOIN Poste p0 ON p0.POS_ID = j0.POSTE
         WHERE p0.POS_TYPE = ?
       ) j`
    : 'JOUEUR j';
  const seasonFilter = allSeasons ? 'j.RN = 1' : 'j.SAISON = ?';
  const sourceParams: unknown[] = allSeasons ? [posType] : [];
  const seasonParams: unknown[] = allSeasons ? [] : [season];

  return fetchGridPage<JoueurGridRow>(
    `SELECT
      j.JOCLEUNIK,
      j.IDJOUEUR,
      j.SAISON,
      j.POSTE,
      ${PLAYER_DISPLAY_NAME_SQL} AS JOUEUR_NOM,
      p.POS_NOM AS POSTE_NOM,
      tx.SAISON AS LAST_TRANSAC_SAISON,
      tx.STATUT AS LAST_TRANSAC_STATUT,
      tx.TYPE AS LAST_TRANSAC_TYPE
     FROM ${joueurSource}
     INNER JOIN JOUEURRG jr ON jr.IDJOUEUR = j.IDJOUEUR
     INNER JOIN Poste p ON p.POS_ID = j.POSTE
     LEFT JOIN (${latestTransactionSql('t1.IDJOUEUR, t1.SAISON, t1.STATUT, t1.TYPE')}) tx ON tx.IDJOUEUR = j.IDJOUEUR
     WHERE ${seasonFilter}
       AND p.POS_TYPE = ?
       AND (
         ? = ''
         OR fold(jr.SURNOM) LIKE ?
         OR fold(jr.NOM) LIKE ?
         OR fold(jr.PRENOM) LIKE ?
         OR fold(p.POS_NOM) LIKE ?
       )
     ORDER BY JOUEUR_NOM ASC, j.JOCLEUNIK ASC`,
    [...sourceParams, ...seasonParams, posType, normalizedSearch, likeSearch, likeSearch, likeSearch, likeSearch],
    pagination,
    JOUEURS_GRID_MAX_ROWS,
  );
}

export interface JoueurSeasonWizardRow {
  JOCLEUNIK: number;
  IDJOUEUR: string;
  NOM: string | null;
  PRENOM: string | null;
  SURNOM: string | null;
  IDNATIO: string | null;
  JOUEUR_NOM: string;
  POSTE: number;
  POSTE_NOM: string;
  CONTRAT_FIN: string | null;
}

/** Effectif joueurs (POS_TYPE=1) d'une saison, avec la derniere date de fin de contrat connue (TRANSAC.TN_ECHEANCE). Utilise par le wizard de creation de saison. */
export async function getJoueurRosterForSeasonWizard(season: string): Promise<JoueurSeasonWizardRow[]> {
  const normalizedSeason = normalizeSaison(season);

  return dbAll<JoueurSeasonWizardRow>(
    `SELECT
      j.JOCLEUNIK,
      j.IDJOUEUR,
      jr.NOM,
      jr.PRENOM,
      jr.SURNOM,
      jr.IDNATIO,
      ${PLAYER_DISPLAY_NAME_SQL} AS JOUEUR_NOM,
      j.POSTE,
      p.POS_NOM AS POSTE_NOM,
      tx.TN_ECHEANCE AS CONTRAT_FIN
     FROM JOUEUR j
     INNER JOIN JOUEURRG jr ON jr.IDJOUEUR = j.IDJOUEUR
     INNER JOIN Poste p ON p.POS_ID = j.POSTE
     LEFT JOIN (${latestTransactionSql('t1.IDJOUEUR, t1.TN_ECHEANCE', "WHERE TN_ECHEANCE IS NOT NULL AND TRIM(TN_ECHEANCE) <> ''")}) tx ON tx.IDJOUEUR = j.IDJOUEUR
     WHERE j.SAISON = ?
       AND p.POS_TYPE = 1
     ORDER BY JOUEUR_NOM ASC, j.JOCLEUNIK ASC`,
    [normalizedSeason],
  );
}

export async function getJoueurHistoryById(idJoueur: string | number): Promise<JoueurHistoryRow[]> {
  return dbAll<JoueurHistoryRow>(
    `SELECT
      j.JOCLEUNIK,
      j.SAISON,
      j.POSTE,
      COALESCE(p.POS_NOM, '') AS POSTE_NOM,
      COALESCE(j.TITULAIRETOTAL, 0) AS TITULAIRETOTAL,
      COALESCE(j.REMPTOTAL, 0) AS REMPTOTAL,
      COALESCE(j.BUTTOTAL, 0) AS BUTTOTAL,
      COALESCE(j.PASSETOTAL, 0) AS PASSETOTAL,
      COALESCE(j.JAUNETOTAL, 0) AS JAUNETOTAL,
      COALESCE(j.ROUGETOTAL, 0) AS ROUGETOTAL
     FROM JOUEUR j
     LEFT JOIN Poste p ON p.POS_ID = j.POSTE
     WHERE j.IDJOUEUR = ?
     ORDER BY j.SAISON DESC, j.JOCLEUNIK DESC`,
    [idJoueur],
  );
}

export async function getJoueurTransactionsById(idJoueur: string | number): Promise<JoueurTransactionRow[]> {
  const joueurId = requireText(idJoueur, 'Identifiant joueur invalide.');

  return dbAll<JoueurTransactionRow>(
    `SELECT
      t.TNCLEUNIK,
      t.DATE,
      t.SAISON,
      t.TYPE,
      t.STATUT,
      t.IDCLUB,
      COALESCE(c.CLUB, '') AS CLUB_NOM,
      c.IDNATIO AS CLUB_IDNATIO,
      t.SALAIRE,
      t.INDEMNITES,
      t.DVCLEUNIK,
      COALESCE(d.SYMBOLE, '') AS DEVISE_SYMBOLE,
      t.TN_ECHEANCE,
      COALESCE(tt.TYT_LIBELLE, '') AS TYT_LIBELLE,
      tt.TYT_STATUT,
      tt.TYT_CLUB,
      tt.TYT_PHRASE_DEPART,
      tt.TYT_PHRASE_ARRIVEE,
      tt.TYT_PHRASE_NEUTRE
     FROM TRANSAC t
     LEFT JOIN CLUB c ON c.IDCLUB = t.IDCLUB
     LEFT JOIN DEVISE d ON d.DVCLEUNIK = t.DVCLEUNIK
     LEFT JOIN TYPE_TRANSACTION tt ON tt.TYT_CLEUNIK = t.TYPE
     WHERE t.IDJOUEUR = ?
     ORDER BY t.DATE DESC, t.TNCLEUNIK DESC`,
    [joueurId],
  );
}

function normalizeJoueurId(idJoueur: string | number): string {
  return requireText(idJoueur, 'Identifiant joueur invalide.');
}

function normalizeTransactionId(transactionId: string | number): number {
  return requirePositiveInt(transactionId, 'Identifiant transaction invalide.');
}

function normalizeOptionalClubId(value: unknown): string | null {
  const text = toText(value);
  return text ? text : null;
}

/** Amount as sent: empty -> NULL (unknown), otherwise a finite number >= 0 ("," accepted as decimal separator), else 400. */
function normalizeMoney(value: unknown, fieldName: string): number | null {
  const text = toText(value);
  if (!text) {
    return null;
  }
  const amount = Number(text.replace(',', '.'));
  if (!Number.isFinite(amount) || amount < 0) {
    throw new AppError(400, `${fieldName} invalide.`);
  }
  return amount;
}

function normalizeDeviseId(value: unknown): number | null {
  const text = toText(value);
  if (!text || Number(text) === 0) {
    return null;
  }
  const deviseId = Number(text);
  if (!Number.isInteger(deviseId) || deviseId <= 0) {
    throw new AppError(400, 'Devise invalide.');
  }
  return deviseId;
}

/** TRANSAC.STATUT as sent (1, 2 or 3): required, never replaced by the default of the transaction type. */
function normalizeTransactionStatut(value: unknown): number {
  const statut = Number(requireText(value, 'Le statut de la transaction est requis.'));
  if (statut !== 1 && statut !== 2 && statut !== 3) {
    throw new AppError(400, 'Statut de transaction invalide (1, 2 ou 3 attendu).');
  }
  return statut;
}

async function getTransactionTypeById(typeId: number): Promise<JoueurTransactionTypeOption> {
  const type = await dbGet<JoueurTransactionTypeOption>(
    `SELECT
      TYT_CLEUNIK,
      TYT_LIBELLE,
      TYT_VISIBLE,
      TYT_STATUT,
      TYT_SALAIRE,
      TYT_CLUB,
      TYT_INDEMNITES,
      TYT_ECHEANCE,
      TYT_PHRASE_DEPART,
      TYT_PHRASE_ARRIVEE,
      TYT_PHRASE_NEUTRE
     FROM TYPE_TRANSACTION
     WHERE TYT_CLEUNIK = ?`,
    [typeId],
  );
  if (!type) {
    throw new AppError(422, 'Type de transaction introuvable.');
  }
  return type;
}

async function ensureJoueurExists(joueurId: string): Promise<void> {
  const joueur = await dbGet<{ IDJOUEUR: string }>('SELECT IDJOUEUR FROM JOUEURRG WHERE IDJOUEUR = ?', [joueurId]);
  if (!joueur) {
    throw new AppError(404, 'Joueur introuvable.');
  }
}

async function ensureClubExists(clubId: string): Promise<void> {
  const club = await dbGet<{ IDCLUB: string }>('SELECT IDCLUB FROM CLUB WHERE IDCLUB = ?', [clubId]);
  if (!club) {
    throw new AppError(422, 'Club introuvable.');
  }
}

async function ensureDeviseExists(deviseId: number): Promise<void> {
  const devise = await dbGet<{ DVCLEUNIK: number }>('SELECT DVCLEUNIK FROM DEVISE WHERE DVCLEUNIK = ?', [deviseId]);
  if (!devise) {
    throw new AppError(422, 'Devise introuvable.');
  }
}

async function getDefaultDeviseId(): Promise<number | null> {
  const devise = await dbGet<{ DVCLEUNIK: number }>(
    `SELECT DVCLEUNIK
     FROM DEVISE
     WHERE DVDEFAUT <> 0
     ORDER BY DVDEFAUT DESC, NOM ASC, DVCLEUNIK ASC
     LIMIT 1`,
  );
  return devise?.DVCLEUNIK ?? null;
}

async function resolveDeviseId(sentDeviseId: number | null): Promise<number> {
  const deviseId = sentDeviseId ?? await getDefaultDeviseId();
  if (deviseId === null) {
    throw new AppError(422, 'La devise est requise.');
  }
  return deviseId;
}

async function getJoueurTransactionById(idJoueur: string, transactionId: number): Promise<JoueurTransactionRow | undefined> {
  return dbGet<JoueurTransactionRow>(
    `SELECT
      t.TNCLEUNIK,
      t.DATE,
      t.SAISON,
      t.TYPE,
      t.STATUT,
      t.IDCLUB,
      COALESCE(c.CLUB, '') AS CLUB_NOM,
      c.IDNATIO AS CLUB_IDNATIO,
      t.SALAIRE,
      t.INDEMNITES,
      t.DVCLEUNIK,
      COALESCE(d.SYMBOLE, '') AS DEVISE_SYMBOLE,
      t.TN_ECHEANCE,
      COALESCE(tt.TYT_LIBELLE, '') AS TYT_LIBELLE,
      tt.TYT_STATUT,
      tt.TYT_CLUB,
      tt.TYT_PHRASE_DEPART,
      tt.TYT_PHRASE_ARRIVEE,
      tt.TYT_PHRASE_NEUTRE
     FROM TRANSAC t
     LEFT JOIN CLUB c ON c.IDCLUB = t.IDCLUB
     LEFT JOIN DEVISE d ON d.DVCLEUNIK = t.DVCLEUNIK
     LEFT JOIN TYPE_TRANSACTION tt ON tt.TYT_CLEUNIK = t.TYPE
     WHERE t.IDJOUEUR = ? AND t.TNCLEUNIK = ?
     LIMIT 1`,
    [idJoueur, transactionId],
  );
}

export async function getJoueurTransactionOptions(_idJoueur: string | number): Promise<JoueurTransactionOptions> {
  const types = await dbAll<JoueurTransactionTypeOption>(
    `SELECT
      TYT_CLEUNIK,
      TYT_LIBELLE,
      TYT_VISIBLE,
      TYT_STATUT,
      TYT_SALAIRE,
      TYT_CLUB,
      TYT_INDEMNITES,
      TYT_ECHEANCE,
      TYT_PHRASE_DEPART,
      TYT_PHRASE_ARRIVEE,
      TYT_PHRASE_NEUTRE
     FROM TYPE_TRANSACTION
     ORDER BY TYT_STATUT ASC, TYT_LIBELLE ASC, TYT_CLEUNIK ASC`,
  );

  const devises = await dbAll<JoueurTransactionDeviseOption>(
    `SELECT DVCLEUNIK, NOM, SYMBOLE, DVDEFAUT
     FROM DEVISE
     ORDER BY DVDEFAUT DESC, NOM ASC, DVCLEUNIK ASC`,
  );

  return {
    types,
    devises,
    defaultDeviseId: devises.find((devise) => Number(devise.DVDEFAUT) !== 0)?.DVCLEUNIK ?? devises[0]?.DVCLEUNIK ?? null,
  };
}

/**
 * Validated TRANSAC values of a transaction payload, in the column order of the INSERT ('create',
 * IDJOUEUR included) or of the UPDATE SET clause ('update'). Values are stored as sent (after trim and
 * parsing) or rejected: 400 for a bad format, 422 for a business rule. INDEMNITES: NULL = unknown, 0 = no fee, > 0 = amount.
 */
async function buildTransactionValues(
  joueurId: string,
  payload: JoueurTransactionPayload,
  mode: 'create' | 'update',
): Promise<unknown[]> {
  const { date, saison: season, typeId, statut, salaire, indemnites, echeance } = payload;
  const transactionType = await getTransactionTypeById(typeId);

  // The season is stored as sent, but must be the season of movements covering the date (lib/transactionSeason).
  const expectedSeason = resolveTransactionSeason(date);
  if (season !== expectedSeason) {
    throw new AppError(422, `La saison ${season} ne correspond pas à la date ${date} : saison attendue ${expectedSeason}.`);
  }

  // Fields the type does not use must arrive empty: a value is rejected (422), never silently dropped.
  // Fields the type uses stay optional (e.g. the club may be unknown or absent, as for a free agent on trial).
  const usesClub = Number(transactionType.TYT_CLUB) !== 0;
  const usesSalaire = Number(transactionType.TYT_SALAIRE ?? 0) !== 0;
  const usesIndemnites = Number(transactionType.TYT_INDEMNITES ?? 0) !== 0;
  const usesEcheance = Number(transactionType.TYT_ECHEANCE ?? 0) !== 0;

  const clubId = payload.idClub || null;
  if (clubId) {
    if (!usesClub) {
      throw new AppError(422, "Le club n'est pas applicable à ce type de transaction.");
    }
    await ensureClubExists(clubId);
  }
  // An empty club is stored as sent: NULL for null/absent, '' for an empty string.
  const storedClubId = payload.idClub;

  const deviseId = await resolveDeviseId(payload.deviseId);
  await ensureDeviseExists(deviseId);

  // Salary: empty -> NULL. On a type without salary, only empty or 0 (historical value of 2 275 rows) is accepted.
  if (!usesSalaire && salaire !== null && salaire !== 0) {
    throw new AppError(422, "Le salaire n'est pas applicable à ce type de transaction.");
  }

  // Fees (option A): empty or NULL -> NULL (unknown), 0 = no fee (known), > 0 = amount; negatives are a 400.
  // On a type without fees, only NULL is accepted (0 would claim a known "no fee").
  if (!usesIndemnites && indemnites !== null) {
    throw new AppError(422, "Les indemnités ne sont pas applicables à ce type de transaction.");
  }

  if (!usesEcheance && echeance) {
    throw new AppError(422, "L'échéance n'est pas applicable à ce type de transaction.");
  }

  return mode === 'create'
    ? [date, typeId, salaire, storedClubId, season, joueurId, statut, indemnites, deviseId, echeance]
    : [date, typeId, salaire, storedClubId, season, statut, indemnites, deviseId, echeance];
}

export async function createJoueurTransactionById(
  idJoueur: string | number,
  payload: JoueurTransactionPayload,
): Promise<JoueurTransactionRow> {
  const joueurId = normalizeJoueurId(idJoueur);
  await ensureJoueurExists(joueurId);

  const values = await buildTransactionValues(joueurId, payload, 'create');

  // TNCLEUNIK is the INTEGER PRIMARY KEY (rowid alias): the inserted id is lastInsertRowid.
  const inserted = await dbRun(
    `INSERT INTO TRANSAC (
      DATE, TYPE, SALAIRE, IDCLUB, SAISON, IDJOUEUR, STATUT, INDEMNITES, DVCLEUNIK, TN_ECHEANCE
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    values,
  );

  if (inserted.lastInsertRowid === undefined) {
    throw new AppError(500, 'Création de transaction échouée.');
  }

  const row = await getJoueurTransactionById(joueurId, Number(inserted.lastInsertRowid));
  if (!row) {
    throw new AppError(500, 'Transaction créée mais introuvable.');
  }
  return row;
}

export async function updateJoueurTransactionById(
  idJoueur: string | number,
  transactionId: string | number,
  payload: JoueurTransactionPayload,
): Promise<JoueurTransactionRow | undefined> {
  const joueurId = normalizeJoueurId(idJoueur);
  const rowId = normalizeTransactionId(transactionId);
  await ensureJoueurExists(joueurId);

  const existing = await dbGet<{ TNCLEUNIK: number }>(
    'SELECT TNCLEUNIK FROM TRANSAC WHERE IDJOUEUR = ? AND TNCLEUNIK = ? LIMIT 1',
    [joueurId, rowId],
  );
  if (!existing) {
    return undefined;
  }

  const values = await buildTransactionValues(joueurId, payload, 'update');

  await dbRun(
    `UPDATE TRANSAC
     SET DATE = ?, TYPE = ?, SALAIRE = ?, IDCLUB = ?, SAISON = ?, STATUT = ?, INDEMNITES = ?, DVCLEUNIK = ?, TN_ECHEANCE = ?
     WHERE IDJOUEUR = ? AND TNCLEUNIK = ?`,
    [...values, joueurId, rowId],
  );

  return getJoueurTransactionById(joueurId, rowId);
}

export async function deleteJoueurTransactionById(idJoueur: string | number, transactionId: string | number): Promise<boolean> {
  const joueurId = normalizeJoueurId(idJoueur);
  const rowId = normalizeTransactionId(transactionId);

  const result = await dbRun('DELETE FROM TRANSAC WHERE IDJOUEUR = ? AND TNCLEUNIK = ?', [joueurId, rowId]);
  return result.changes > 0;
}

/** JOUEUR (season history) row of the player, with the position name. */
function readJoueurHistoryById(jocleunik: number, joueurId: string): Promise<JoueurHistoryRow | undefined> {
  return dbGet<JoueurHistoryRow>(
    `SELECT
      j.JOCLEUNIK,
      j.SAISON,
      j.POSTE,
      COALESCE(p.POS_NOM, '') AS POSTE_NOM,
      COALESCE(j.TITULAIRETOTAL, 0) AS TITULAIRETOTAL,
      COALESCE(j.REMPTOTAL, 0) AS REMPTOTAL,
      COALESCE(j.BUTTOTAL, 0) AS BUTTOTAL,
      COALESCE(j.PASSETOTAL, 0) AS PASSETOTAL,
      COALESCE(j.JAUNETOTAL, 0) AS JAUNETOTAL,
      COALESCE(j.ROUGETOTAL, 0) AS ROUGETOTAL
     FROM JOUEUR j
     LEFT JOIN Poste p ON p.POS_ID = j.POSTE
     WHERE j.JOCLEUNIK = ? AND j.IDJOUEUR = ?
     LIMIT 1`,
    [jocleunik, joueurId],
  );
}

export async function createJoueurHistoryById(
  idJoueur: string | number,
  payload: JoueurHistoryPayload,
): Promise<JoueurHistoryRow | undefined> {
  const joueurId = requireText(idJoueur, 'Identifiant joueur invalide.');

  const joueur = await dbGet<{ IDJOUEUR: string }>('SELECT IDJOUEUR FROM JOUEURRG WHERE IDJOUEUR = ?', [joueurId]);
  if (!joueur) {
    return undefined;
  }

  const { saison, posteId } = payload;
  await ensurePosteJoueurExists(posteId);

  const existing = await dbGet<{ JOCLEUNIK: number }>(
    'SELECT JOCLEUNIK FROM JOUEUR WHERE IDJOUEUR = ? AND SAISON = ? LIMIT 1',
    [joueurId, saison],
  );
  if (existing) {
    throw new AppError(422, 'Une ligne existe deja pour cette saison.');
  }

  const inserted = await dbRun(
    `INSERT INTO JOUEUR (
      IDJOUEUR, SAISON, INTERNATIONAL, BUTTOTAL, POSTE, PASSETOTAL,
      JAUNETOTAL, ROUGETOTAL, TITULAIRETOTAL, REMPTOTAL, TEMPSTOTAL
    ) VALUES (?, ?, 0, 0, ?, 0, 0, 0, 0, 0, 0)`,
    [joueurId, saison, posteId],
  );

  return readJoueurHistoryById(Number(inserted.lastInsertRowid), joueurId);
}

export async function updateJoueurHistoryById(
  idJoueur: string | number,
  historyId: string,
  payload: JoueurHistoryPayload,
): Promise<JoueurHistoryRow | undefined> {
  const joueurId = requireText(idJoueur, 'Identifiant joueur invalide.');
  const rowId = requirePositiveInt(historyId, 'Identifiant historique invalide.');

  const existing = await dbGet<{ JOCLEUNIK: number }>(
    'SELECT JOCLEUNIK FROM JOUEUR WHERE JOCLEUNIK = ? AND IDJOUEUR = ? LIMIT 1',
    [rowId, joueurId],
  );
  if (!existing) {
    return undefined;
  }

  const { saison, posteId } = payload;
  await ensurePosteJoueurExists(posteId);

  const duplicate = await dbGet<{ JOCLEUNIK: number }>(
    'SELECT JOCLEUNIK FROM JOUEUR WHERE IDJOUEUR = ? AND SAISON = ? AND JOCLEUNIK <> ? LIMIT 1',
    [joueurId, saison, rowId],
  );
  if (duplicate) {
    throw new AppError(422, 'Une ligne existe deja pour cette saison.');
  }

  await dbRun(
    `UPDATE JOUEUR
     SET SAISON = ?, POSTE = ?
     WHERE JOCLEUNIK = ? AND IDJOUEUR = ?`,
    [saison, posteId, rowId, joueurId],
  );

  return readJoueurHistoryById(rowId, joueurId);
}

export async function deleteJoueurHistoryById(idJoueur: string | number, historyId: string): Promise<boolean> {
  const joueurId = requireText(idJoueur, 'Identifiant joueur invalide.');
  const rowId = requirePositiveInt(historyId, 'Identifiant historique invalide.');

  const result = await dbRun('DELETE FROM JOUEUR WHERE JOCLEUNIK = ? AND IDJOUEUR = ?', [rowId, joueurId]);
  return result.changes > 0;
}

async function ensurePosteJoueurExists(posteId: number): Promise<void> {
  const poste = await dbGet<{ POS_ID: number }>('SELECT POS_ID FROM Poste WHERE POS_ID = ? AND POS_TYPE = 1', [posteId]);
  if (!poste) {
    throw new AppError(422, 'Le poste selectionne est introuvable.');
  }
}

export async function getJoueurSeasonsByPlayedMatches(joueurId: string): Promise<string[]> {
  const id = requireText(joueurId, 'Identifiant joueur invalide.');

  // Get seasons from player history (JOUEUR table)
  const rows = await dbAll<{ SAISON: string }>(
    `SELECT DISTINCT j.SAISON
     FROM JOUEUR j
     WHERE j.IDJOUEUR = ?
       AND COALESCE(j.SAISON, '') != ''
     ORDER BY j.SAISON DESC`,
    [id],
  );

  return rows.map((row) => row.SAISON).filter((s) => s.length > 0);
}

export async function getJoueurMatchesForSeason(
  joueurId: string,
  saison: string,
): Promise<JoueurMatchRow[]> {
  const season = normalizeSaison(saison);
  const id = requireText(joueurId, 'Identifiant joueur invalide.');

  // EQUIPE has one column per position (GOAL, DLG, ..., AVC) - no IDJOUEUR column
  const POS_COLS = 'e.GOAL=? OR e.DLG=? OR e.DLD=? OR e.DCG=? OR e.DCD=? OR e.LIB=? OR e.STO=? OR e.MDLD=? OR e.MDLG=? OR e.MDCD=? OR e.MDCG=? OR e.MOLD=? OR e.MOLG=? OR e.MOCD=? OR e.MOCG=? OR e.MOCC=? OR e.MDCC=? OR e.ALD=? OR e.ALG=? OR e.ACD=? OR e.ACG=? OR e.AVC=?';
  const posParams = Array(22).fill(id) as string[];

  const rawRows = await dbAll<{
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
    POSTE_NOM: string | null;
    PARTICIPATION_TYPE: 'titulaire' | 'remplacant';
    DOM_QUALIFIE: number;
    EXT_QUALIFIE: number;
    EVENTS_JSON: string;
  }>(
    `SELECT
       matches.RECLEUNIK, matches.DATE, matches.HEURE, matches.DOMICILE, matches.EXTERIEUR,
       matches.DOMICILE_NOM, matches.EXTERIEUR_NOM,
       matches.BUTDOM, matches.BUTEXT, matches.TABDOM, matches.TABEXT, matches.ETAT,
       matches.TOUR_NOM, matches.COMPET_NOM, matches.COCLEUNIK, matches.SAISON,
       matches.POSTE_NOM, matches.PARTICIPATION_TYPE, matches.DOM_QUALIFIE, matches.EXT_QUALIFIE,
       COALESCE((
         SELECT json_group_array(json_object('type', evo.etype, 'minute', evo.minute, 'periode', evo.periode))
         FROM (
           SELECT
             CASE
               WHEN ev.TYPE_EVENT = 1 AND ev.JOUEUR1 = ? THEN 'but'
               WHEN ev.TYPE_EVENT = 1 AND ev.JOUEUR2 = ? THEN 'passe'
               WHEN ev.TYPE_EVENT = 2 AND ev.JOUEUR2 = ? THEN 'entree'
               WHEN ev.TYPE_EVENT = 2 AND ev.JOUEUR1 = ? THEN 'sortie'
               WHEN ev.TYPE_EVENT = 3 AND ev.JOUEUR1 = ? THEN 'avertissement'
               WHEN ev.TYPE_EVENT = 4 AND ev.JOUEUR1 = ? THEN 'second-avertissement'
               WHEN ev.TYPE_EVENT = 5 AND ev.JOUEUR1 = ? THEN 'exclusion'
               WHEN ev.TYPE_EVENT = 9 AND ev.JOUEUR1 = ? THEN 'blessure'
               WHEN ev.TYPE_EVENT = 7 AND ev.JOUEUR1 = ? AND COALESCE(ev.PERIODE, 0) <> 5 THEN 'penalty'
             END AS etype,
             ev.MINUTE AS minute,
             ev.PERIODE AS periode
           FROM EVENT ev
           INNER JOIN MATCH mx ON mx.MACLEUNIK = ev.MACLEUNIK
           WHERE mx.RECLEUNIK = matches.RECLEUNIK
             AND (
               (ev.TYPE_EVENT = 1 AND (ev.JOUEUR1 = ? OR ev.JOUEUR2 = ?))
               OR (ev.TYPE_EVENT = 2 AND (ev.JOUEUR1 = ? OR ev.JOUEUR2 = ?))
               OR (ev.TYPE_EVENT = 3 AND ev.JOUEUR1 = ?)
               OR (ev.TYPE_EVENT = 4 AND ev.JOUEUR1 = ?)
               OR (ev.TYPE_EVENT = 5 AND ev.JOUEUR1 = ?)
               OR (ev.TYPE_EVENT = 9 AND ev.JOUEUR1 = ?)
               OR (ev.TYPE_EVENT = 7 AND ev.JOUEUR1 = ? AND COALESCE(ev.PERIODE, 0) <> 5)
             )
           ORDER BY ev.PERIODE ASC, ev.MINUTE ASC
         ) evo
         WHERE evo.etype IS NOT NULL
       ), '[]') AS EVENTS_JSON
     FROM (
       SELECT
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
         COALESCE(p.POS_NOM, '') AS POSTE_NOM,
         'titulaire' AS PARTICIPATION_TYPE,
         ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS DOM_QUALIFIE,
         ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS EXT_QUALIFIE
       FROM RENCO r
       INNER JOIN MATCH m ON m.RECLEUNIK = r.RECLEUNIK
       INNER JOIN EQUIPE e ON e.MACLEUNIK = m.MACLEUNIK
       LEFT JOIN JOUEURRG jr ON jr.IDJOUEUR = ?
       LEFT JOIN Poste p ON p.POS_ID = jr.POSTE
       LEFT JOIN TOUR tour ON tour.TUCLEUNIK = r.TUCLEUNIK
       LEFT JOIN COMPET co ON co.COCLEUNIK = tour.COCLEUNIK
       LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
       LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
       WHERE COALESCE(r.SAISON, '') = ?
         AND (${POS_COLS})
       UNION ALL
       SELECT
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
         '' AS POSTE_NOM,
         'remplacant' AS PARTICIPATION_TYPE,
         ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS DOM_QUALIFIE,
         ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS EXT_QUALIFIE
       FROM RENCO r
       INNER JOIN MATCH m ON m.RECLEUNIK = r.RECLEUNIK
       INNER JOIN EVENT ev ON ev.MACLEUNIK = m.MACLEUNIK
       LEFT JOIN TOUR tour ON tour.TUCLEUNIK = r.TUCLEUNIK
       LEFT JOIN COMPET co ON co.COCLEUNIK = tour.COCLEUNIK
       LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
       LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
       WHERE COALESCE(r.SAISON, '') = ?
         AND ev.JOUEUR2 = ?
         AND ev.TYPE_EVENT = 2
     ) matches
     ORDER BY matches.DATE DESC`,
    [id, id, id, id, id, id, id, id, id, id, id, id, id, id, id, id, id, id, id, season, ...posParams, season, id],
  );

  const rows: JoueurMatchRow[] = rawRows.map((row) => {
    const { EVENTS_JSON, ...rest } = row;
    let events: JoueurMatchEvent[];
    try {
      events = JSON.parse(EVENTS_JSON ?? '[]') as JoueurMatchEvent[];
    } catch {
      events = [];
    }
    return { ...rest, events };
  });

  return rows;
}

export default {
  ...baseService,
  getJoueursGridBySeason,
  getJoueurRosterForSeasonWizard,
  getJoueurPostes,
  getJoueurByIdWithVille,
  getJoueurHistoryById,
  getJoueurTransactionsById,
  getJoueurTransactionOptions,
  createJoueurTransactionById,
  updateJoueurTransactionById,
  deleteJoueurTransactionById,
  createJoueurHistoryById,
  updateJoueurHistoryById,
  deleteJoueurHistoryById,
  getJoueurSuggestions,
  createJoueurWithWizard,
  getJoueurSeasonsByPlayedMatches,
  getJoueurMatchesForSeason,
};
