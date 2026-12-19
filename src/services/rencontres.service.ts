import type { Statement } from 'better-sqlite3';
import db, { dbAll, runInTransaction } from '../config/database';
import { createEntityService } from '../lib/baseService';
import { parseIntStrict, requirePositiveInt, toInt, toNum, toRawText, toText } from '../lib/coerce';
import { parsePaSource, type PaSourceRef } from '../lib/paSource';
import { ALL_SLOTS, STARTER_SLOTS } from '../lib/compo';
import { officialMatchSql, playedMatchSql } from '../lib/supportedMatches';
import { getSupportedClubIdFromEnv } from '../lib/supportedClub';
import { reassignTransactionSeasonsAround } from '../lib/transactionSeason';
import { AppError } from '../types';
import { assertTimeOfDay, normalizeDayDate, normalizeDayDateFields, validateTimeFields } from '../lib/dates';
import { getLatestTerrainForClub } from '../lib/clubTerrain';
import { buildCircCompletResolver, type CircCompletSourceRow } from '../lib/circComplet';
import { OWN_GOAL_PLAYER_CODE } from '../lib/matchEvents';
import { recomputeTourDates } from '../lib/tourDates';
import { qualifiedSideSql } from '../lib/qualifiedSide';

export interface CalendarMatchRow {
  RECLEUNIK: string | number;
  TUCLEUNIK: number;
  TYPE_TOUR?: number;
  DATE: string;
  HEURE: string;
  ETAT: number;
  IDCIRC: string | null;
  CIRC: string | null;
  TOUR_NOM: string;
  COMPET_NOM: string;
  COCLEUNIK: number | null;
  CO_WEB: string | null;
  SAISON: string;
  CO_ANNEE: number;
  SAISON_LABEL: string;
  DOMICILE: string;
  EXTERIEUR: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  DOMICILE_NOM: string;
  EXTERIEUR_NOM: string;
  /** 1 when the home club is the single 1st (provisional or final) of its group in an eliminatory tour, 0 otherwise. */
  DOM_QUALIFIE: number;
  /** Same as DOM_QUALIFIE for the away club. */
  EXT_QUALIFIE: number;
}

export interface RencontreDetailRow {
  RECLEUNIK: number;
  MACLEUNIK: number | null;
  DATE: string | null;
  HEURE: string | null;
  ETAT: number;
  DOMICILE: string;
  EXTERIEUR: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  IDCIRC: string | null;
  TUCLEUNIK: number;
  SAISON: string;
  READMIN: number | null;
  COMMENT: string | null;
  PADOMSource: string | null;
  PAEXTSource: string | null;
  COCLEUNIK: number;
  CIRC: string;
  TOUR_NOM: string;
  TYPE_TOUR: number;
  DOMICILE_ABREGE: string;
  EXTERIEUR_ABREGE: string;
  DOMICILE_FOND: string | null;
  DOMICILE_TEXTE: string | null;
  EXTERIEUR_FOND: string | null;
  EXTERIEUR_TEXTE: string | null;
  DOMICILE_NOM_EFFECTIF: string;
  EXTERIEUR_NOM_EFFECTIF: string;
  DOMICILE_NOM_COMPLET: string;
  EXTERIEUR_NOM_COMPLET: string;
  IDARBITRE: string | null;
  ARBITRE_NOM: string;
  ARBITRE_PRENOM: string;
  TECLEUNIK: string | null;
  TERRAIN_NOM: string;
  TERRAIN_VILLE: string;
  TERRAIN_DISPLAY: string;
  NBSPECT: number;
  HUIS_CLOS: number;
  EXTRATIME: number;
  PENALTY: number;
  FIN_TPS_REG: number;
  FIN_PROLONG: number;
  DUREE_TPS_REG: number;
  DUREE_TPS_PROLONG: number;
  SUPPORTED_CLUB_ID: string;
  IS_SUPPORTED_CLUB_MATCH: number;
  SUPPORTED_CLUB_SIDE: 'home' | 'away' | 'none';
}

type SupportedClubSide = 'home' | 'away' | 'none';

export interface RencontreHighlightEventRow {
  EVCLEUNIK: number;
  MINUTE: number;
  PERIODE: number;
  TYPE_EVENT: number;
  ADVERSAIRE: number;
  JOUEUR1: string | null;
  JOUEUR2: string | null;
  COMMENT: string | null;
  SIDE: 'home' | 'away' | null;
  TEXT: string;
}

export interface RencontreHighlightsRow {
  RECLEUNIK: number;
  MACLEUNIK: number | null;
  SUPPORTED_CLUB_ID: string;
  IS_SUPPORTED_CLUB_MATCH: number;
  SUPPORTED_CLUB_SIDE: SupportedClubSide;
  EVENTS: RencontreHighlightEventRow[];
}

interface RencontresRow {
  RECLEUNIK: number;
  DOMICILE: string;
  EXTERIEUR: string;
  DATE: string | null;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  IDCIRC: string | null;
  ETAT: number;
  TUCLEUNIK: number;
  HEURE: string | null;
  SAISON: string;
  READMIN: number | null;
  COMMENT: string | null;
  PADOMSource: string | null;
  PAEXTSource: string | null;
}

interface ParticipantDbRow {
  IDCLUB: string;
  TUCLEUNIK: number;
  GROUPE: string;
}

interface SourceTourMeta {
  typeId: number;
  allerRetour: number;
}

interface TourDefRules {
  VALEUR_VD: number;
  VALEUR_VE: number;
  VALEUR_ND: number;
  VALEUR_NE: number;
  VALEUR_DD: number;
  VALEUR_DE: number;
  BONUS_TYPE: number;
  BONUS_NB_BUT: number;
  VALEUR_BONUS_V: number;
  VALEUR_BONUS_N: number;
  VALEUR_BONUS_D: number;
  TDCLEFTRI: string;
  CLASS_GAD: number;
  TDCalculDiffBut: number;
  TDTYPETOUR: number;
  FIN_PROLONG: number;
  FIN_TPS_REG: number;
}

type SortDirection = '+' | '-';

interface ParticipantSortCriterion {
  direction: SortDirection;
  field: keyof ParticipantStats;
}

interface ParticipantStats {
  IDCLUB: string;
  PANbMatch: number;
  PANbPoints: number;
  PANbVD: number;
  PANbVE: number;
  PANbND: number;
  PANbNE: number;
  PANbDD: number;
  PANbDE: number;
  PANbBPD: number;
  PANbBCD: number;
  PABonus: number;
  PANbBPE: number;
  PANbBCE: number;
  PADiff: number;
  PANbBP: number;
  PANbV: number;
  PANbTaBP: number;
  PANbTaBC: number;
  PADiffTaB: number;
  PANbBC: number;
  PARatio: number;
}

type MatchOutcome = 'dom-win' | 'ext-win' | 'draw' | 'both-loss';
type TeamOutcome = 'V' | 'N' | 'D';
type TeamSide = 'dom' | 'ext';

function normalizeOptionalText(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  const text = toText(value);
  return text === '' ? null : text;
}

/** Name of club `clubRef` valid at the date of rencontre `r` (latest CLUB_NOM not after it, disappearances excluded). */
function clubNameAtMatchDateSql(clubRef: string): string {
  return `(
        SELECT cn.CN_NOM
        FROM CLUB_NOM cn
        WHERE cn.IDCLUB = ${clubRef}
          AND (cn.CN_ACTION IS NULL OR cn.CN_ACTION <> 3)
          AND (
            COALESCE(r.DATE, '') = ''
            OR COALESCE(cn.DATE, '') <= COALESCE(r.DATE, '')
          )
        ORDER BY COALESCE(cn.DATE, '') DESC, cn.IDCLUB_NOM DESC
        LIMIT 1
      )`;
}

const statementCache = new Map<string, Statement<unknown[]>>();

/** Statement prepared once and reused: for the lookups run per participant / per source during propagation. */
function cachedStatement(sql: string): Statement<unknown[]> {
  let statement = statementCache.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statementCache.set(sql, statement);
  }
  return statement;
}

function getClubNameById(clubId: string, cache: Map<string, string>): string {
  const normalized = toText(clubId);
  if (!normalized) {
    return '';
  }

  const cached = cache.get(normalized);
  if (cached !== undefined) {
    return cached;
  }

  const row = cachedStatement('SELECT COALESCE("CLUB", "IDCLUB") AS "CLUB" FROM "CLUB" WHERE "IDCLUB" = ? LIMIT 1')
    .get(normalized) as Record<string, unknown> | undefined;

  const label = row ? toText(row.CLUB) : normalized;
  cache.set(normalized, label || normalized);
  return label || normalized;
}

function resolveProgrammedCandidatesFromSource(
  sourceValue: string,
  visited: Set<string> = new Set(),
  cache: Map<string, string[]> = new Map(),
  clubNameCache: Map<string, string> = new Map(),
): string[] {
  const normalizedSource = toText(sourceValue);
  if (!normalizedSource) {
    return [];
  }

  const cached = cache.get(normalizedSource);
  if (cached) {
    return [...cached];
  }

  const parsed = parsePaSource(normalizedSource);
  if (!parsed) {
    cache.set(normalizedSource, []);
    return [];
  }

  const cycleKey = `${parsed.tourId}|${parsed.groupName}|${parsed.rank}`;
  if (visited.has(cycleKey)) {
    cache.set(normalizedSource, []);
    return [];
  }

  visited.add(cycleKey);

  // Eliminatoire ranks are provisional until the duel is completed: they never narrow the candidates before that.
  const sourceIsEliminatoire = getSourceTourMeta(parsed.tourId, new Map()).typeId === 2;
  const rankedRows = sourceIsEliminatoire && !canResolveSourceForPropagation(normalizedSource, new Map())
    ? []
    : cachedStatement(
      `SELECT
         COALESCE("IDCLUB", '') AS "IDCLUB",
         COALESCE("PASource", '') AS "PASource"
       FROM "PARTICIP"
       WHERE "TUCLEUNIK" = ?
         AND COALESCE("GROUPE", '') = ?
         AND COALESCE("PAClassement", 0) = ?`,
    ).all(parsed.tourId, parsed.groupName, parsed.rank) as Array<Record<string, unknown>>;

  // Eliminatoire source not decided yet (duel not completed or no participant at this rank): every participant
  // of the group remains a candidate.
  const rows = rankedRows.length === 0 && sourceIsEliminatoire
    ? cachedStatement(
      `SELECT
         COALESCE("IDCLUB", '') AS "IDCLUB",
         COALESCE("PASource", '') AS "PASource"
       FROM "PARTICIP"
       WHERE "TUCLEUNIK" = ?
         AND COALESCE("GROUPE", '') = ?`,
    ).all(parsed.tourId, parsed.groupName) as Array<Record<string, unknown>>
    : rankedRows;

  const names = new Set<string>();

  rows.forEach((row) => {
    const clubId = toText(row.IDCLUB);
    if (clubId) {
      names.add(getClubNameById(clubId, clubNameCache));
      return;
    }

    const nestedSource = toText(row.PASource);
    if (!nestedSource) {
      return;
    }

    resolveProgrammedCandidatesFromSource(nestedSource, visited, cache, clubNameCache)
      .forEach((name) => names.add(name));
  });

  visited.delete(cycleKey);
  const resolved = [...names].sort((left, right) => left.localeCompare(right, 'fr', { sensitivity: 'base' }));
  cache.set(normalizedSource, resolved);
  return resolved;
}

function resolveProgrammedClubIdFromSource(sourceValue: string): string | null {
  const parsed = parsePaSource(sourceValue);
  if (!parsed) {
    return null;
  }

  const rows = cachedStatement(
    `SELECT COALESCE("IDCLUB", '') AS "IDCLUB"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?
       AND COALESCE("GROUPE", '') = ?
       AND COALESCE("PAClassement", 0) = ?`,
  ).all(parsed.tourId, parsed.groupName, parsed.rank) as Array<Record<string, unknown>>;

  const resolved = Array.from(new Set(rows.map((row) => toText(row.IDCLUB)).filter((value) => value.length > 0)));
  if (resolved.length !== 1) {
    return null;
  }

  return resolved[0];
}

export function isTourCompleted(tourId: number): boolean {
  if (!Number.isInteger(tourId) || tourId <= 0) {
    return false;
  }

  const tour = cachedStatement(
    `SELECT COALESCE("NB_MATCH", 0) AS "NB_MATCH"
     FROM "TOUR"
     WHERE "TUCLEUNIK" = ?
     LIMIT 1`,
  ).get(tourId) as Record<string, unknown> | undefined;

  const expectedMatches = toInt(tour?.NB_MATCH, 0);
  if (expectedMatches <= 0) {
    return false;
  }

  const counters = cachedStatement(
    `SELECT
       COUNT(*) AS "TOTAL",
       SUM(CASE WHEN COALESCE("ETAT", 0) = 3 THEN 1 ELSE 0 END) AS "DONE"
     FROM "RENCO"
     WHERE "TUCLEUNIK" = ?`,
  ).get(tourId) as Record<string, unknown> | undefined;

  const total = toInt(counters?.TOTAL, 0);
  const done = toInt(counters?.DONE, 0);

  if (total < expectedMatches) {
    return false;
  }

  return done >= expectedMatches && total === done;
}

function getSourceTourMeta(tourId: number, cache: Map<number, SourceTourMeta>): SourceTourMeta {
  const cached = cache.get(tourId);
  if (cached) {
    return cached;
  }

  const row = cachedStatement(
    `SELECT
       COALESCE(td."TDTYPETOUR", 1) AS "TYPE_ID",
       COALESCE(td."ALLER_RETOUR", 0) AS "ALLER_RETOUR"
     FROM "TOUR" t
     LEFT JOIN "TOURDEF" td ON td."TDCLEUNIK" = t."TDCLEUNIK"
     WHERE t."TUCLEUNIK" = ?
     LIMIT 1`,
  ).get(tourId) as Record<string, unknown> | undefined;

  const meta: SourceTourMeta = {
    typeId: toInt(row?.TYPE_ID, 1),
    allerRetour: toInt(row?.ALLER_RETOUR, 0),
  };

  cache.set(tourId, meta);
  return meta;
}

function resolveParticipantClubIdForEliminatoireParticipant(participant: Record<string, unknown>): string {
  const directClubId = toText(participant.IDCLUB);
  if (directClubId) {
    return directClubId;
  }

  const nestedSource = toText(participant.PASource);
  if (!nestedSource) {
    return '';
  }

  return resolveProgrammedClubIdFromSource(nestedSource) ?? '';
}

function isEliminatoireSourceDuelCompleted(
  source: PaSourceRef,
  allerRetour: number,
): boolean {
  // The duel is the source group's two participants, whatever the group name.
  if (!toText(source.groupName)) {
    return false;
  }

  const participants = cachedStatement(
    `SELECT
       "PACLEUNIK",
       COALESCE("IDCLUB", '') AS "IDCLUB",
       COALESCE("PASource", '') AS "PASource"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?
       AND COALESCE("GROUPE", '') = ?`,
  ).all(source.tourId, source.groupName) as Array<Record<string, unknown>>;

  if (participants.length !== 2) {
    return false;
  }

  const [leftParticipant, rightParticipant] = participants;
  if (!leftParticipant || !rightParticipant) {
    return false;
  }

  const leftClubId = resolveParticipantClubIdForEliminatoireParticipant(leftParticipant);
  const rightClubId = resolveParticipantClubIdForEliminatoireParticipant(rightParticipant);
  if (!leftClubId || !rightClubId) {
    return false;
  }

  const requiredCompletedMatches = allerRetour === 1 ? 2 : 1;
  const counters = cachedStatement(
    `SELECT
       COUNT(*) AS "TOTAL",
       SUM(CASE WHEN COALESCE("ETAT", 0) = 3 THEN 1 ELSE 0 END) AS "DONE",
       SUM(CASE WHEN COALESCE("ETAT", 0) NOT IN (3, 4) THEN 1 ELSE 0 END) AS "PENDING"
     FROM "RENCO"
     WHERE "TUCLEUNIK" = ?
       AND (
         (COALESCE("DOMICILE", '') = ? AND COALESCE("EXTERIEUR", '') = ?)
         OR
         (COALESCE("DOMICILE", '') = ? AND COALESCE("EXTERIEUR", '') = ?)
       )`,
  ).get(source.tourId, leftClubId, rightClubId, rightClubId, leftClubId) as Record<string, unknown> | undefined;

  const total = toInt(counters?.TOTAL, 0);
  const done = toInt(counters?.DONE, 0);
  if (total < requiredCompletedMatches) {
    return false;
  }

  // Ranks are provisional while any match of the duel (replay, in-progress leg...) is still to be finished.
  return done >= requiredCompletedMatches && toInt(counters?.PENDING, 0) === 0;
}

function canResolveSourceForPropagation(sourceValue: string, metaCache: Map<number, SourceTourMeta>): boolean {
  const parsed = parsePaSource(sourceValue);
  if (!parsed) {
    return false;
  }

  const sourceTourMeta = getSourceTourMeta(parsed.tourId, metaCache);

  // Ligue: keep existing global completion rule at tour level.
  if (sourceTourMeta.typeId === 1) {
    return isTourCompleted(parsed.tourId);
  }

  // Eliminatoire: readiness is based on the referenced duel completion.
  if (sourceTourMeta.typeId === 2) {
    const duelCompleted = isEliminatoireSourceDuelCompleted(parsed, sourceTourMeta.allerRetour);
    if (duelCompleted) {
      return true;
    }

    // Fallback for unexpected source format in eliminatoire tours.
    return isTourCompleted(parsed.tourId);
  }

  return isTourCompleted(parsed.tourId);
}

function propagateProgrammedParticipantsAndMatches(): void {
  const sourceTourMetaCache = new Map<number, SourceTourMeta>();
  // Sargable filter + unary plus on the sort key: lets SQLite read the partial index
  // WDIDX_PARTICIP_PASOURCE_SET (~1 800 of 55 000 rows) and sort them, instead of scanning PARTICIP in rowid order.
  const unresolved = db.prepare(
    `SELECT
       "PACLEUNIK",
       "TUCLEUNIK",
       COALESCE("PASource", '') AS "PASource"
     FROM "PARTICIP"
     WHERE "PASource" <> ''
       AND ("IDCLUB" IS NULL OR TRIM(COALESCE("IDCLUB", '')) = '')
     ORDER BY +"PACLEUNIK" ASC`,
  ).all() as Array<Record<string, unknown>>;

  const resolvedSources = new Set<string>();
  const updateParticipantClub = db.prepare(
    `UPDATE "PARTICIP"
     SET "IDCLUB" = ?
     WHERE "PACLEUNIK" = ?`,
  );

  unresolved.forEach((row) => {
    const paSource = toText(row.PASource);
    if (!canResolveSourceForPropagation(paSource, sourceTourMetaCache)) {
      return;
    }

    const resolvedClubId = resolveProgrammedClubIdFromSource(paSource);
    if (!resolvedClubId) {
      return;
    }

    updateParticipantClub.run(resolvedClubId, toInt(row.PACLEUNIK));
    resolvedSources.add(paSource);
  });

  // `source` is never empty here (canResolveSourceForPropagation requires a parsable PASource), so
  // `"PADOMSource" = ?` matches exactly the rows of `COALESCE("PADOMSource", '') = ?`; the redundant
  // `<> ''` lets SQLite use the partial index WDIDX_RENCO_PADOMSOURCE / WDIDX_RENCO_PAEXTSOURCE.
  const updateDomicileFromSource = db.prepare(
    `UPDATE "RENCO"
     SET "DOMICILE" = ?
     WHERE "PADOMSource" = ?
       AND "PADOMSource" <> ''
       AND TRIM(COALESCE("DOMICILE", '')) = ''`,
  );
  const updateExterieurFromSource = db.prepare(
    `UPDATE "RENCO"
     SET "EXTERIEUR" = ?
     WHERE "PAEXTSource" = ?
       AND "PAEXTSource" <> ''
       AND TRIM(COALESCE("EXTERIEUR", '')) = ''`,
  );
  resolvedSources.forEach((source) => {
    const resolvedClubId = resolveProgrammedClubIdFromSource(source);
    if (!resolvedClubId) {
      return;
    }

    updateDomicileFromSource.run(resolvedClubId, source);
    updateExterieurFromSource.run(resolvedClubId, source);
  });

  // NULL never equals 5: same rows as COALESCE("ETAT", 0) = 5, but sargable (existing index WDIDX_RENCO_ETAT).
  db.prepare(
    `UPDATE "RENCO"
     SET "ETAT" = 1
     WHERE "ETAT" = 5
       AND TRIM(COALESCE("DOMICILE", '')) <> ''
       AND TRIM(COALESCE("EXTERIEUR", '')) <> ''`,
  ).run();
}

function resolveMatchSideDisplayName(
  clubIdValue: unknown,
  sourceValue: unknown,
  fallbackValue: unknown,
  candidateCache: Map<string, string[]>,
  clubNameCache: Map<string, string>,
): string {
  const clubId = toText(clubIdValue);
  if (clubId) {
    return getClubNameById(clubId, clubNameCache);
  }

  const source = toText(sourceValue);
  if (source) {
    const candidates = resolveProgrammedCandidatesFromSource(source, new Set(), candidateCache, clubNameCache);
    if (candidates.length > 0) {
      return candidates.join('/');
    }
    return `Programme (${source})`;
  }

  return toText(fallbackValue);
}

function normalizeClubIdentifier(value: unknown): string {
  const raw = toText(value);
  if (!raw) return '';
  if (/^\d+$/.test(raw)) {
    return String(Number(raw));
  }
  return raw.toUpperCase();
}

function resolveSupportedClubSide(
  domicileClubId: string,
  exterieurClubId: string,
  supportedClubId: string,
): SupportedClubSide {
  const normalizedSupported = normalizeClubIdentifier(supportedClubId);
  const normalizedDom = normalizeClubIdentifier(domicileClubId);
  const normalizedExt = normalizeClubIdentifier(exterieurClubId);

  if (normalizedSupported && normalizedSupported === normalizedDom) {
    return 'home';
  }
  if (normalizedSupported && normalizedSupported === normalizedExt) {
    return 'away';
  }
  return 'none';
}

function resolvePlayerDisplayName(prenom: unknown, nom: unknown, surnom: unknown, fallbackId: unknown): string {
  const surnomText = toText(surnom);
  if (surnomText) return surnomText;
  const prenomText = toText(prenom);
  const nomText = toText(nom);
  const full = [prenomText, nomText].filter(Boolean).join(' ');
  if (full) return full;
  return toText(fallbackId);
}

function buildSupportedEventText(eventRow: Record<string, unknown>): string {
  const comment = toText(eventRow.COMMENT);
  const adversaire = toInt(eventRow.ADVERSAIRE, 0) === 1;

  const typeEvent = toInt(eventRow.TYPE_EVENT, 0);
  const periode = toInt(eventRow.PERIODE, 0);

  if (typeEvent === 10) {
    const minutes = toInt(eventRow.COMMENT, 0);
    return `${minutes}' de temps additionnel`;
  }

  if (adversaire) {
    let baseText = '';
    if (typeEvent === 1) {
      baseText = 'But de';
    } else if (typeEvent === 2) {
      return comment;
    } else if (typeEvent === 3) {
      baseText = 'Carton jaune pour';
    } else if (typeEvent === 4) {
      baseText = 'Second carton jaune et expulsion pour';
    } else if (typeEvent === 5) {
      baseText = 'Carton rouge pour';
    } else if (typeEvent === 6) {
      baseText = 'Penalty sifflé pour';
    } else if (typeEvent === 7) {
      baseText = periode === 5 ? 'Tir au but marqué par' : 'Penalty marqué par';
    } else if (typeEvent === 8) {
      baseText = periode === 5 ? 'Tir au but manqué par' : 'Penalty manqué par';
    } else if (typeEvent === 9) {
      baseText = 'Blessure de';
    }
    return comment ? (baseText ? `${baseText} ${comment}` : comment) : baseText;
  }

  const joueur1 = resolvePlayerDisplayName(eventRow.J1_PRENOM, eventRow.J1_NOM, eventRow.J1_SURNOM, eventRow.JOUEUR1);
  const joueur2 = resolvePlayerDisplayName(eventRow.J2_PRENOM, eventRow.J2_NOM, eventRow.J2_SURNOM, eventRow.JOUEUR2);

  let baseText: string;
  if (typeEvent === 1 && toText(eventRow.JOUEUR1) === OWN_GOAL_PLAYER_CODE) {
    // Own goal: COMMENT holds the opponent scorer's name and is consumed here, not appended below.
    const ownGoalScorer = comment.trim().replace(/^de\s+/i, '');
    const scorer = ownGoalScorer ? `But de ${ownGoalScorer} contre son camp` : 'But contre son camp';
    return joueur2 ? `${scorer} sur une passe de ${joueur2}` : scorer;
  } else if (typeEvent === 1) {
    const scorer = `But de ${joueur1}`;
    baseText = joueur2 ? `${scorer} sur une passe de ${joueur2}` : scorer;
  } else if (typeEvent === 2) {
    const hasJoueur1 = Boolean(toText(eventRow.JOUEUR1));
    const hasJoueur2 = Boolean(toText(eventRow.JOUEUR2));
    if (hasJoueur1 && hasJoueur2) baseText = `${joueur2} remplace ${joueur1}`;
    else if (hasJoueur2) baseText = `Entrée de ${joueur2}`;
    else if (hasJoueur1) baseText = `Sortie de ${joueur1}`;
    else baseText = 'Remplacement';
  } else if (typeEvent === 3) {
    baseText = `Carton jaune pour ${joueur1}`;
  } else if (typeEvent === 4) {
    baseText = `Second carton jaune et expulsion pour ${joueur1}`;
  } else if (typeEvent === 5) {
    baseText = `Carton rouge pour ${joueur1}`;
  } else if (typeEvent === 6) {
    baseText = 'Penalty siffle';
  } else if (typeEvent === 7) {
    baseText = periode === 5
      ? `Tir au but marque par ${joueur1}`
      : `Penalty marque par ${joueur1}`;
  } else if (typeEvent === 8) {
    baseText = periode === 5
      ? `Tir au but manque par ${joueur1}`
      : `Penalty manque par ${joueur1}`;
  } else if (typeEvent === 9) {
    baseText = `${joueur1} sort sur blessure`;
  } else {
    baseText = 'Evenement';
  }

  if (comment) {
    return `${baseText} ${comment}`;
  }
  return baseText;
}

function readRencontreRowById(id: string | number): RencontresRow | undefined {
  const row = db.prepare(
    `SELECT
      "RECLEUNIK",
      "DOMICILE",
      "EXTERIEUR",
      "DATE",
      "BUTDOM",
      "BUTEXT",
      "TABDOM",
      "TABEXT",
      "IDCIRC",
      "ETAT",
      "TUCLEUNIK",
      "HEURE",
      "SAISON",
      "READMIN",
      "COMMENT",
      "PADOMSource",
      "PAEXTSource"
     FROM "RENCO"
     WHERE "RECLEUNIK" = ?
     LIMIT 1`,
  ).get(id) as Record<string, unknown> | undefined;

  if (!row) {
    return undefined;
  }

  return {
    RECLEUNIK: toInt(row.RECLEUNIK),
    DOMICILE: toText(row.DOMICILE),
    EXTERIEUR: toText(row.EXTERIEUR),
    DATE: row.DATE == null ? null : toText(row.DATE),
    BUTDOM: toInt(row.BUTDOM),
    BUTEXT: toInt(row.BUTEXT),
    TABDOM: toInt(row.TABDOM),
    TABEXT: toInt(row.TABEXT),
    IDCIRC: row.IDCIRC == null ? null : toText(row.IDCIRC),
    ETAT: toInt(row.ETAT),
    TUCLEUNIK: toInt(row.TUCLEUNIK),
    HEURE: row.HEURE == null ? null : toText(row.HEURE),
    SAISON: toText(row.SAISON),
    READMIN: row['READMIN'] == null ? null : toInt(row['READMIN']),
    COMMENT: row.COMMENT == null ? null : toRawText(row.COMMENT),
    PADOMSource: row.PADOMSource == null ? null : toRawText(row.PADOMSource),
    PAEXTSource: row.PAEXTSource == null ? null : toRawText(row.PAEXTSource),
  };
}

function readTourDefRulesByTourId(tourId: number): TourDefRules {
  const row = db.prepare(
    `SELECT
      td."VALEUR_VD",
      td."VALEUR_VE",
      td."VALEUR_ND",
      td."VALEUR_NE",
      td."VALEUR_DD",
      td."VALEUR_DE",
      td."BONUS_TYPE",
      td."BONUS_NB_BUT",
      td."VALEUR_BONUS_V",
      td."VALEUR_BONUS_N",
      td."VALEUR_BONUS_D",
      td."TDCLEFTRI",
      td."CLASS_GAD",
      td."TDCalculDiffBut",
      td."TDTYPETOUR",
      td."FIN_PROLONG",
      td."FIN_TPS_REG"
     FROM "TOUR" t
     JOIN "TOURDEF" td ON td."TDCLEUNIK" = t."TDCLEUNIK"
     WHERE t."TUCLEUNIK" = ?
     LIMIT 1`,
  ).get(tourId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new AppError(422, 'TourDef introuvable pour ce tour.');
  }

  return {
    VALEUR_VD: toNum(row.VALEUR_VD),
    VALEUR_VE: toNum(row.VALEUR_VE),
    VALEUR_ND: toNum(row.VALEUR_ND),
    VALEUR_NE: toNum(row.VALEUR_NE),
    VALEUR_DD: toNum(row.VALEUR_DD),
    VALEUR_DE: toNum(row.VALEUR_DE),
    BONUS_TYPE: toInt(row.BONUS_TYPE, 1),
    BONUS_NB_BUT: toNum(row.BONUS_NB_BUT),
    VALEUR_BONUS_V: toNum(row.VALEUR_BONUS_V),
    VALEUR_BONUS_N: toNum(row.VALEUR_BONUS_N),
    VALEUR_BONUS_D: toNum(row.VALEUR_BONUS_D),
    TDCLEFTRI: toText(row.TDCLEFTRI),
    CLASS_GAD: toInt(row.CLASS_GAD, 1),
    TDCalculDiffBut: toInt(row.TDCalculDiffBut, 1),
    TDTYPETOUR: toInt(row.TDTYPETOUR, 1),
    FIN_PROLONG: toInt(row.FIN_PROLONG, 0),
    FIN_TPS_REG: toInt(row.FIN_TPS_REG, 0),
  };
}

function readParticipantByTourAndClub(tourId: number, clubId: string): ParticipantDbRow | undefined {
  const row = db.prepare(
    `SELECT
      "IDCLUB",
      "TUCLEUNIK",
      COALESCE("GROUPE", '') AS "GROUPE"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ? AND "IDCLUB" = ?
     LIMIT 1`,
  ).get(tourId, clubId) as Record<string, unknown> | undefined;

  if (!row) {
    return undefined;
  }

  return {
    IDCLUB: toText(row.IDCLUB),
    TUCLEUNIK: toInt(row.TUCLEUNIK),
    GROUPE: toText(row.GROUPE),
  };
}

function readParticipantByTourAndMatchSide(
  tourId: number,
  clubId: string,
  sourceValue: string,
): { PACLEUNIK: number; GROUPE: string } | undefined {
  const source = toText(sourceValue);
  if (source) {
    const rowBySource = db.prepare(
      `SELECT
         "PACLEUNIK",
         COALESCE("GROUPE", '') AS "GROUPE"
       FROM "PARTICIP"
       WHERE "TUCLEUNIK" = ?
         AND COALESCE("PASource", '') = ?
       ORDER BY "PACLEUNIK" ASC
       LIMIT 1`,
    ).get(tourId, source) as Record<string, unknown> | undefined;

    if (rowBySource) {
      const participantId = toInt(rowBySource.PACLEUNIK, 0);
      if (Number.isInteger(participantId) && participantId > 0) {
        return {
          PACLEUNIK: participantId,
          GROUPE: toText(rowBySource.GROUPE),
        };
      }
    }
  }

  const normalizedClubId = toText(clubId);
  if (!normalizedClubId) {
    return undefined;
  }

  const rowByClub = db.prepare(
    `SELECT
       "PACLEUNIK",
       COALESCE("GROUPE", '') AS "GROUPE"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?
       AND "IDCLUB" = ?
     ORDER BY "PACLEUNIK" ASC
     LIMIT 1`,
  ).get(tourId, normalizedClubId) as Record<string, unknown> | undefined;

  if (!rowByClub) {
    return undefined;
  }

  const participantId = toInt(rowByClub.PACLEUNIK, 0);
  if (!Number.isInteger(participantId) || participantId <= 0) {
    return undefined;
  }

  return {
    PACLEUNIK: participantId,
    GROUPE: toText(rowByClub.GROUPE),
  };
}

function isEliminatoireTour(tourId: number): boolean {
  const row = db.prepare(
    `SELECT COALESCE(td."TDTYPETOUR", 1) AS "TYPE_ID"
     FROM "TOUR" t
     LEFT JOIN "TOURDEF" td ON td."TDCLEUNIK" = t."TDCLEUNIK"
     WHERE t."TUCLEUNIK" = ?
     LIMIT 1`,
  ).get(tourId) as Record<string, unknown> | undefined;

  return toInt(row?.TYPE_ID, 1) === 2;
}

function isGeneratedMatchGroupLabel(groupName: string): boolean {
  return /^Match\s+\d+$/i.test(toText(groupName));
}

function buildNextEliminatoireMatchGroupLabel(tourId: number): string {
  const rows = db.prepare(
    `SELECT COALESCE("GROUPE", '') AS "GROUPE"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?`,
  ).all(tourId) as Array<Record<string, unknown>>;

  let maxIndex = 0;
  rows.forEach((row) => {
    const groupName = toText(row.GROUPE);
    const match = /^Match\s+(\d+)$/i.exec(groupName);
    if (!match) {
      return;
    }
    const index = toInt(match[1], 0);
    if (index > maxIndex) {
      maxIndex = index;
    }
  });

  const nextIndex = maxIndex + 1;
  return `Match ${String(nextIndex).padStart(2, '0')}`;
}

function readParticipantsOfGeneratedGroup(
  tourId: number,
  groupName: string,
): Array<{ PACLEUNIK: number; GROUPE: string }> {
  return db.prepare(
    `SELECT
       "PACLEUNIK",
       COALESCE("GROUPE", '') AS "GROUPE"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?
       AND COALESCE("GROUPE", '') = ?
     ORDER BY "PACLEUNIK" ASC`,
  ).all(tourId, groupName) as Array<{ PACLEUNIK: number; GROUPE: string }>;
}

function resolveEliminatoireGroupForMatch(
  tourId: number,
  homeParticipant: { PACLEUNIK: number; GROUPE: string },
  awayParticipant: { PACLEUNIK: number; GROUPE: string },
): string {
  const homeGroup = toText(homeParticipant.GROUPE);
  const awayGroup = toText(awayParticipant.GROUPE);

  if (homeGroup && awayGroup && homeGroup !== awayGroup) {
    throw new AppError(409, 'Les deux participants appartiennent deja a des matchs differents.');
  }

  const existingGroup = homeGroup || awayGroup;
  if (!existingGroup) {
    return buildNextEliminatoireMatchGroupLabel(tourId);
  }

  const groupParticipants = readParticipantsOfGeneratedGroup(tourId, existingGroup);
  const expectedIds = new Set([homeParticipant.PACLEUNIK, awayParticipant.PACLEUNIK]);
  const hasBothParticipants = expectedIds.size === groupParticipants.filter(
    (participant) => expectedIds.has(participant.PACLEUNIK),
  ).length;
  const unexpectedParticipant = groupParticipants.some(
    (participant) => !expectedIds.has(participant.PACLEUNIK),
  );

  if (unexpectedParticipant || groupParticipants.length > 2 || (homeGroup && awayGroup && !hasBothParticipants)) {
    throw new AppError(409, `Le groupe ${existingGroup} est deja associe a un autre duel.`);
  }

  return existingGroup;
}

function assignEliminatoireGroupForMatch(
  tourId: number,
  domicile: string,
  exterieur: string,
  domicileSource: string,
  exterieurSource: string,
): void {
  if (!isEliminatoireTour(tourId)) return;

  const homeClubId = toText(domicile);
  const awayClubId = toText(exterieur);
  const homeSource = toText(domicileSource);
  const awaySource = toText(exterieurSource);
  if ((!homeClubId && !homeSource) || (!awayClubId && !awaySource)) return;
  if (homeClubId && awayClubId && homeClubId === awayClubId) return;

  const homeParticipant = readParticipantByTourAndMatchSide(tourId, homeClubId, homeSource);
  const awayParticipant = readParticipantByTourAndMatchSide(tourId, awayClubId, awaySource);
  if (!homeParticipant || !awayParticipant) return;
  if (homeParticipant.PACLEUNIK === awayParticipant.PACLEUNIK) return;

  const homeGroup = toText(homeParticipant.GROUPE);
  const awayGroup = toText(awayParticipant.GROUPE);
  const nextGroup = resolveEliminatoireGroupForMatch(tourId, homeParticipant, awayParticipant);

  if (!homeGroup) {
    db.prepare(`UPDATE "PARTICIP" SET "GROUPE" = ? WHERE "PACLEUNIK" = ?`)
      .run(nextGroup, homeParticipant.PACLEUNIK);
  }
  if (!awayGroup) {
    db.prepare(`UPDATE "PARTICIP" SET "GROUPE" = ? WHERE "PACLEUNIK" = ?`)
      .run(nextGroup, awayParticipant.PACLEUNIK);
  }
}

function clearEliminatoireGroupForMatchIfUnused(
  tourId: number,
  domicile: string,
  exterieur: string,
  domicileSource: string,
  exterieurSource: string,
): void {
  if (!isEliminatoireTour(tourId)) {
    return;
  }

  const homeClubId = toText(domicile);
  const awayClubId = toText(exterieur);
  const homeSource = toText(domicileSource);
  const awaySource = toText(exterieurSource);
  if ((!homeClubId && !homeSource) || (!awayClubId && !awaySource)) {
    return;
  }

  const remainingMatches = db.prepare(
    `SELECT
       "DOMICILE",
       "EXTERIEUR",
       COALESCE("PADOMSource", '') AS "PADOMSource",
       COALESCE("PAEXTSource", '') AS "PAEXTSource"
     FROM "RENCO"
     WHERE "TUCLEUNIK" = ?`,
  ).all(tourId) as Array<Record<string, unknown>>;

  const identity = (clubId: unknown, source: unknown): string => {
    const normalizedClubId = toText(clubId);
    return normalizedClubId || toText(source);
  };
  const homeIdentity = identity(homeClubId, homeSource);
  const awayIdentity = identity(awayClubId, awaySource);
  const remainingMatch = remainingMatches.find((match) => {
    const matchHome = identity(match.DOMICILE, match.PADOMSource);
    const matchAway = identity(match.EXTERIEUR, match.PAEXTSource);
    return (matchHome === homeIdentity && matchAway === awayIdentity)
      || (matchHome === awayIdentity && matchAway === homeIdentity);
  });

  if (remainingMatch) {
    return;
  }

  const homeParticipant = readParticipantByTourAndMatchSide(tourId, homeClubId, homeSource);
  const awayParticipant = readParticipantByTourAndMatchSide(tourId, awayClubId, awaySource);
  if (!homeParticipant || !awayParticipant) {
    return;
  }

  const homeGroup = toText(homeParticipant.GROUPE);
  const awayGroup = toText(awayParticipant.GROUPE);
  const canClear = homeGroup && awayGroup && homeGroup === awayGroup && isGeneratedMatchGroupLabel(homeGroup);
  if (!canClear) {
    return;
  }

  db.prepare(
    `UPDATE "PARTICIP"
     SET "GROUPE" = ''
     WHERE "PACLEUNIK" IN (?, ?)`
  ).run(homeParticipant.PACLEUNIK, awayParticipant.PACLEUNIK);
}

function shouldCountMatch(row: RencontresRow): boolean {
  const readmin = toInt(row['READMIN'] ?? 0);
  if (readmin >= 1 && readmin <= 4) {
    return true;
  }
  const etat = toInt(row.ETAT, 0);
  return etat === 2 || etat === 3;
}

function determineOutcome(row: RencontresRow): MatchOutcome {
  const adminDecision = toInt(row['READMIN'] ?? 0);
  if (adminDecision === 1) return 'dom-win';
  if (adminDecision === 2) return 'ext-win';
  if (adminDecision === 3) return 'draw';
  if (adminDecision === 4) return 'both-loss';

  if (row.BUTDOM > row.BUTEXT) return 'dom-win';
  if (row.BUTDOM < row.BUTEXT) return 'ext-win';
  return 'draw';
}

/**
 * FIN_PROLONG = 3 (tirs au but apres prolongation) ou FIN_TPS_REG = 5 (tirs au but des la fin du temps reglementaire) :
 * un nul departage aux TaB compte comme victoire / defaite, quel que soit le type de tour (poule ou eliminatoire).
 */
const FIN_PROLONG_PENALTIES = 3;
const FIN_TPS_REG_PENALTIES = 5;

/** Resultat retenu pour le classement d'un groupe (points, V/N/D, confrontations directes). */
function determineStandingsOutcome(row: RencontresRow, rules: TourDefRules): MatchOutcome {
  const outcome = determineOutcome(row);
  const adminDecision = toInt(row['READMIN'] ?? 0);
  if (outcome !== 'draw' || (adminDecision >= 1 && adminDecision <= 4)) return outcome;
  const penaltiesDecide =
    toInt(rules.FIN_PROLONG) === FIN_PROLONG_PENALTIES || toInt(rules.FIN_TPS_REG) === FIN_TPS_REG_PENALTIES;
  if (!penaltiesDecide) return outcome;
  if (row.TABDOM === row.TABEXT) return outcome;
  return row.TABDOM > row.TABEXT ? 'dom-win' : 'ext-win';
}

function resolveTeamOutcome(side: TeamSide, outcome: MatchOutcome): TeamOutcome {
  if (outcome === 'both-loss') return 'D';
  if (outcome === 'draw') return 'N';
  if (outcome === 'dom-win') return side === 'dom' ? 'V' : 'D';
  return side === 'ext' ? 'V' : 'D';
}

function createEmptyParticipantStats(clubId: string): ParticipantStats {
  return {
    IDCLUB: clubId,
    PANbMatch: 0,
    PANbPoints: 0,
    PANbVD: 0,
    PANbVE: 0,
    PANbND: 0,
    PANbNE: 0,
    PANbDD: 0,
    PANbDE: 0,
    PANbBPD: 0,
    PANbBCD: 0,
    PABonus: 0,
    PANbBPE: 0,
    PANbBCE: 0,
    PADiff: 0,
    PANbBP: 0,
    PANbV: 0,
    PANbTaBP: 0,
    PANbTaBC: 0,
    PADiffTaB: 0,
    PANbBC: 0,
    PARatio: 0,
  };
}

function resolvePointsForOutcome(rules: TourDefRules, side: TeamSide, outcome: TeamOutcome): number {
  if (side === 'dom') {
    if (outcome === 'V') return rules.VALEUR_VD;
    if (outcome === 'N') return rules.VALEUR_ND;
    return rules.VALEUR_DD;
  }
  if (outcome === 'V') return rules.VALEUR_VE;
  if (outcome === 'N') return rules.VALEUR_NE;
  return rules.VALEUR_DE;
}

function resolveBonusValueForOutcome(rules: TourDefRules, outcome: TeamOutcome): number {
  if (outcome === 'V') return rules.VALEUR_BONUS_V;
  if (outcome === 'N') return rules.VALEUR_BONUS_N;
  return rules.VALEUR_BONUS_D;
}

function resolveMatchBonus(
  rules: TourDefRules,
  outcome: TeamOutcome,
  butsPour: number,
  butsContre: number,
): number {
  const bonusType = toInt(rules.BONUS_TYPE, 1);
  const bonusBase = resolveBonusValueForOutcome(rules, outcome);
  const threshold = toNum(rules.BONUS_NB_BUT, 0);

  // BONUS_NB_BUT est un seuil inclusif (confirme par les PABonus historiques).
  if (bonusType === 2) {
    return butsPour >= threshold ? bonusBase : 0;
  }

  if (bonusType === 3) {
    const diff = butsPour - butsContre;
    return diff >= threshold ? bonusBase : 0;
  }

  if (bonusType === 4) {
    if (butsPour < threshold) return 0;
    return (butsPour - threshold + 1) * bonusBase;
  }

  return 0;
}

function applyMatchToParticipant(
  stats: ParticipantStats,
  side: TeamSide,
  row: RencontresRow,
  rules: TourDefRules,
): void {
  const outcome = determineStandingsOutcome(row, rules);
  const teamOutcome = resolveTeamOutcome(side, outcome);

  const butsPour = side === 'dom' ? row.BUTDOM : row.BUTEXT;
  const butsContre = side === 'dom' ? row.BUTEXT : row.BUTDOM;
  const tabPour = side === 'dom' ? row.TABDOM : row.TABEXT;
  const tabContre = side === 'dom' ? row.TABEXT : row.TABDOM;

  stats.PANbMatch += 1;

  if (side === 'dom') {
    if (teamOutcome === 'V') stats.PANbVD += 1;
    if (teamOutcome === 'N') stats.PANbND += 1;
    if (teamOutcome === 'D') stats.PANbDD += 1;
    stats.PANbBPD += butsPour;
    stats.PANbBCD += butsContre;
  } else {
    if (teamOutcome === 'V') stats.PANbVE += 1;
    if (teamOutcome === 'N') stats.PANbNE += 1;
    if (teamOutcome === 'D') stats.PANbDE += 1;
    stats.PANbBPE += butsPour;
    stats.PANbBCE += butsContre;
  }

  stats.PANbTaBP += tabPour;
  stats.PANbTaBC += tabContre;

  const points = resolvePointsForOutcome(rules, side, teamOutcome);
  const bonus = resolveMatchBonus(rules, teamOutcome, butsPour, butsContre);

  stats.PANbPoints += points + bonus;
  stats.PABonus += bonus;
}

function finalizeParticipantStats(stats: ParticipantStats): ParticipantStats {
  const butsPour = stats.PANbBPD + stats.PANbBPE;
  const butsContre = stats.PANbBCD + stats.PANbBCE;
  stats.PANbBP = butsPour;
  stats.PANbBC = butsContre;
  stats.PADiff = butsPour - butsContre;
  stats.PANbV = stats.PANbVD + stats.PANbVE;
  stats.PADiffTaB = stats.PANbTaBP - stats.PANbTaBC;
  stats.PARatio = butsContre === 0 ? 99999 : butsPour / butsContre;
  return stats;
}

const DEFAULT_SORT_CRITERIA: ParticipantSortCriterion[] = [{ direction: '-', field: 'PANbPoints' }];

interface HeadToHeadMatch {
  home: string;
  away: string;
  homePoints: number;
  awayPoints: number;
  homeGoals: number;
  awayGoals: number;
}

interface HeadToHeadContext {
  enabled: boolean;
  calculDiffBut: number;
  matches: HeadToHeadMatch[];
}

const DISABLED_HEAD_TO_HEAD: HeadToHeadContext = {
  enabled: false,
  calculDiffBut: 1,
  matches: [],
};

/** CLASS_GAD = 1 : les egalites de points sont departagees par les confrontations directes. */
function buildHeadToHeadContext(matchRows: RencontresRow[], rules: TourDefRules): HeadToHeadContext {
  const calculDiffBut = toInt(rules.TDCalculDiffBut, 1);
  if (toInt(rules.CLASS_GAD, 1) !== 1) {
    return { enabled: false, calculDiffBut, matches: [] };
  }

  const matches: HeadToHeadMatch[] = [];
  matchRows.forEach((row) => {
    if (!shouldCountMatch(row)) {
      return;
    }
    const outcome = determineStandingsOutcome(row, rules);
    const homeOutcome = resolveTeamOutcome('dom', outcome);
    const awayOutcome = resolveTeamOutcome('ext', outcome);
    matches.push({
      home: row.DOMICILE,
      away: row.EXTERIEUR,
      homePoints: resolvePointsForOutcome(rules, 'dom', homeOutcome)
        + resolveMatchBonus(rules, homeOutcome, row.BUTDOM, row.BUTEXT),
      awayPoints: resolvePointsForOutcome(rules, 'ext', awayOutcome)
        + resolveMatchBonus(rules, awayOutcome, row.BUTEXT, row.BUTDOM),
      homeGoals: row.BUTDOM,
      awayGoals: row.BUTEXT,
    });
  });

  return { enabled: true, calculDiffBut, matches };
}

function hasParticipantStatsField(field: string): field is keyof ParticipantStats {
  const sample = createEmptyParticipantStats('__sample__');
  return Object.prototype.hasOwnProperty.call(sample, field);
}

function parseParticipantSortCriteria(raw: string): ParticipantSortCriterion[] {
  const lines = String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const parsed: ParticipantSortCriterion[] = [];

  for (const line of lines) {
    const match = line.match(/^([+-]).*\t\s*([A-Za-z0-9_]+)\s*$/);
    if (!match) continue;

    const direction = match[1] as SortDirection;
    const field = match[2].trim();
    if (!hasParticipantStatsField(field)) continue;
    if (field === 'IDCLUB') continue;

    parsed.push({ direction, field });
  }

  if (parsed.length === 0) {
    return DEFAULT_SORT_CRITERIA;
  }

  return parsed;
}

function compareByClubId(a: ParticipantStats, b: ParticipantStats): number {
  return a.IDCLUB.localeCompare(b.IDCLUB, 'fr', { sensitivity: 'base' });
}

/** Repartit les lignes en paquets de meme valeur, ordonnes du meilleur au moins bon. */
function bucketParticipants(
  rows: ParticipantStats[],
  valueOf: (row: ParticipantStats) => number,
  direction: SortDirection,
): ParticipantStats[][] {
  const buckets = new Map<number, ParticipantStats[]>();
  rows.forEach((row) => {
    const value = valueOf(row);
    const bucket = buckets.get(value);
    if (bucket) {
      bucket.push(row);
      return;
    }
    buckets.set(value, [row]);
  });

  return [...buckets.keys()]
    .sort((left, right) => (direction === '-' ? right - left : left - right))
    .map((value) => buckets.get(value)!);
}

/**
 * Mini-classement entre clubs a egalite de points, sur leurs seuls matchs entre eux :
 * points, difference de buts particuliere (ou ratio si TDCalculDiffBut = 2), buts marques particuliers.
 * Les clubs encore a egalite sont departages par les criteres generaux suivants de TDCLEFTRI.
 */
function orderTiedByHeadToHead(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[],
  nextIndex: number,
  context: HeadToHeadContext,
): ParticipantStats[][] {
  const table = new Map<string, { points: number; goalsFor: number; goalsAgainst: number }>();
  rows.forEach((row) => table.set(row.IDCLUB, { points: 0, goalsFor: 0, goalsAgainst: 0 }));
  context.matches.forEach((match) => {
    const home = table.get(match.home);
    const away = table.get(match.away);
    if (!home || !away) return;
    home.points += match.homePoints;
    home.goalsFor += match.homeGoals;
    home.goalsAgainst += match.awayGoals;
    away.points += match.awayPoints;
    away.goalsFor += match.awayGoals;
    away.goalsAgainst += match.homeGoals;
  });

  const entry = (row: ParticipantStats) => table.get(row.IDCLUB)!;
  const goalAverage = context.calculDiffBut === 2
    ? (row: ParticipantStats) => (entry(row).goalsAgainst === 0 ? 99999 : entry(row).goalsFor / entry(row).goalsAgainst)
    : (row: ParticipantStats) => entry(row).goalsFor - entry(row).goalsAgainst;
  const keys = [
    (row: ParticipantStats) => entry(row).points,
    goalAverage,
    (row: ParticipantStats) => entry(row).goalsFor,
  ];

  let groups: ParticipantStats[][] = [rows];
  keys.forEach((valueOf) => {
    groups = groups.flatMap((group) => (group.length > 1 ? bucketParticipants(group, valueOf, '-') : [group]));
  });

  return groups.flatMap((group) => (
    group.length > 1 ? orderParticipantGroups(group, criteria, nextIndex, DISABLED_HEAD_TO_HEAD) : [group]
  ));
}

/** Ordonne les participants et retourne des paquets de clubs a egalite parfaite (meme rang). */
function orderParticipantGroups(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[],
  index: number,
  context: HeadToHeadContext,
): ParticipantStats[][] {
  if (rows.length === 0) {
    return [];
  }

  if (rows.length === 1 || index >= criteria.length) {
    return [[...rows].sort(compareByClubId)];
  }

  const criterion = criteria[index];
  const buckets = bucketParticipants(rows, (row) => toNum(row[criterion.field]), criterion.direction);

  return buckets.flatMap((bucket) => {
    if (bucket.length > 1 && context.enabled && criterion.field === 'PANbPoints') {
      return orderTiedByHeadToHead(bucket, criteria, index + 1, context);
    }
    return orderParticipantGroups(bucket, criteria, index + 1, context);
  });
}

/** Classement d'un groupe : paquets ordonnes, les clubs d'un meme paquet partagent le rang. */
function sortParticipantsByPointsDesc(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[] = DEFAULT_SORT_CRITERIA,
  context: HeadToHeadContext = DISABLED_HEAD_TO_HEAD,
): ParticipantStats[][] {
  return orderParticipantGroups(rows, criteria, 0, context);
}

// --- Tours hors poule (elimination directe) : algorithme de classement historique, inchange. ---
// Le goal-average direct (CLASS_GAD = 1) y est evalue club contre club au critere PADiff/PARatio de TDCLEFTRI.

const GOAL_AVERAGE_FIELDS = new Set<keyof ParticipantStats>(['PADiff', 'PARatio']);

interface HeadToHeadTotals {
  butsPour: number;
  butsContre: number;
}

interface PairwiseHeadToHeadContext {
  enabled: boolean;
  calculDiffBut: number;
  totals: Map<string, HeadToHeadTotals>;
}

function headToHeadKey(clubId: string, opponentId: string): string {
  return `${clubId}\u0000${opponentId}`;
}

function addHeadToHeadGoals(
  totals: Map<string, HeadToHeadTotals>,
  clubId: string,
  opponentId: string,
  butsPour: number,
  butsContre: number,
): void {
  const key = headToHeadKey(clubId, opponentId);
  const current = totals.get(key) ?? { butsPour: 0, butsContre: 0 };
  current.butsPour += butsPour;
  current.butsContre += butsContre;
  totals.set(key, current);
}

/** Agrege les confrontations directes (aller-retour compris) entre clubs d'un meme groupe. */
function buildPairwiseHeadToHeadContext(matchRows: RencontresRow[], rules: TourDefRules): PairwiseHeadToHeadContext {
  const calculDiffBut = toInt(rules.TDCalculDiffBut, 1);
  if (toInt(rules.CLASS_GAD, 1) !== 1) {
    return { enabled: false, calculDiffBut, totals: new Map() };
  }

  const totals = new Map<string, HeadToHeadTotals>();
  matchRows.forEach((row) => {
    if (!shouldCountMatch(row)) {
      return;
    }
    addHeadToHeadGoals(totals, row.DOMICILE, row.EXTERIEUR, row.BUTDOM, row.BUTEXT);
    addHeadToHeadGoals(totals, row.EXTERIEUR, row.DOMICILE, row.BUTEXT, row.BUTDOM);
  });

  return { enabled: true, calculDiffBut, totals };
}

/** Retourne 1 si le club a devance b sur leurs confrontations directes, -1 si b devance a, 0 sinon. */
function compareHeadToHeadGoalAverage(
  a: ParticipantStats,
  b: ParticipantStats,
  context: PairwiseHeadToHeadContext,
): number | null {
  const totals = context.totals.get(headToHeadKey(a.IDCLUB, b.IDCLUB));
  if (!totals) {
    return null;
  }

  if (context.calculDiffBut === 2) {
    // Ratio croise : (BP/BC) compare a (BC/BP) revient a comparer BP^2 et BC^2.
    const left = totals.butsPour * totals.butsPour;
    const right = totals.butsContre * totals.butsContre;
    if (left === right) return 0;
    return left > right ? 1 : -1;
  }

  const diff = totals.butsPour - totals.butsContre;
  if (diff === 0) return 0;
  return diff > 0 ? 1 : -1;
}

function compareParticipantsAtCriterion(
  a: ParticipantStats,
  b: ParticipantStats,
  criterion: ParticipantSortCriterion,
  context: PairwiseHeadToHeadContext,
): number {
  if (GOAL_AVERAGE_FIELDS.has(criterion.field) && context.enabled) {
    const direct = compareHeadToHeadGoalAverage(a, b, context);
    if (direct !== null) {
      if (direct === 0) return 0;
      return criterion.direction === '-' ? -direct : direct;
    }
  }

  const left = toNum(a[criterion.field]);
  const right = toNum(b[criterion.field]);
  if (left === right) return 0;
  if (criterion.direction === '-') {
    return right - left;
  }
  return left - right;
}

function compareParticipantsByCriteria(
  a: ParticipantStats,
  b: ParticipantStats,
  criteria: ParticipantSortCriterion[],
  context: PairwiseHeadToHeadContext,
): number {
  for (const criterion of criteria) {
    const compare = compareParticipantsAtCriterion(a, b, criterion, context);
    if (compare !== 0) {
      return compare;
    }
  }
  return 0;
}

/**
 * Regroupe les clubs mutuellement accessibles dans le graphe de precedence.
 * Un cycle signifie que le critere ne departage pas ces clubs.
 */
function buildPrecedenceComponents(rows: ParticipantStats[], beats: boolean[][]): number[] {
  const size = rows.length;
  const reachable = beats.map((line) => [...line]);

  for (let via = 0; via < size; via += 1) {
    for (let from = 0; from < size; from += 1) {
      if (!reachable[from][via]) continue;
      for (let to = 0; to < size; to += 1) {
        if (reachable[via][to]) reachable[from][to] = true;
      }
    }
  }

  const componentByIndex = new Array<number>(size).fill(-1);
  let nextComponent = 0;

  for (let index = 0; index < size; index += 1) {
    if (componentByIndex[index] >= 0) continue;
    componentByIndex[index] = nextComponent;
    for (let other = index + 1; other < size; other += 1) {
      if (componentByIndex[other] >= 0) continue;
      if (reachable[index][other] && reachable[other][index]) {
        componentByIndex[other] = nextComponent;
      }
    }
    nextComponent += 1;
  }

  return componentByIndex;
}

/**
 * Ordonne les clubs sur un critere de goal-average direct.
 * Les precedences etablies par les confrontations sont conservees ; les clubs
 * non departages sont ordonnes par les criteres suivants de TDCLEFTRI.
 */
function orderParticipantsByPairwiseHeadToHead(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[],
  index: number,
  context: PairwiseHeadToHeadContext,
): ParticipantStats[] {
  const criterion = criteria[index];
  const size = rows.length;
  const beats: boolean[][] = rows.map(() => new Array<boolean>(size).fill(false));

  for (let left = 0; left < size; left += 1) {
    for (let right = left + 1; right < size; right += 1) {
      const compare = compareParticipantsAtCriterion(rows[left], rows[right], criterion, context);
      if (compare < 0) beats[left][right] = true;
      if (compare > 0) beats[right][left] = true;
    }
  }

  const componentByIndex = buildPrecedenceComponents(rows, beats);
  const componentCount = Math.max(...componentByIndex) + 1;
  const members: number[][] = Array.from({ length: componentCount }, () => []);
  componentByIndex.forEach((componentId, rowIndex) => members[componentId].push(rowIndex));
  const orderedMembers = members.map((rowIndexes) => (
    orderParticipantsPairwise(rowIndexes.map((rowIndex) => rows[rowIndex]), criteria, index + 1, context)
  ));

  const successors: Set<number>[] = Array.from({ length: componentCount }, () => new Set<number>());
  const inDegree = new Array<number>(componentCount).fill(0);
  for (let left = 0; left < size; left += 1) {
    for (let right = 0; right < size; right += 1) {
      if (!beats[left][right]) continue;
      const from = componentByIndex[left];
      const to = componentByIndex[right];
      if (from === to || successors[from].has(to)) continue;
      successors[from].add(to);
      inDegree[to] += 1;
    }
  }

  const remaining = new Set<number>(members.map((_, componentId) => componentId));
  const ordered: ParticipantStats[] = [];
  while (remaining.size > 0) {
    const available = [...remaining].filter((componentId) => inDegree[componentId] === 0);
    const candidates = available.length > 0 ? available : [...remaining];
    candidates.sort((left, right) => {
      const compare = compareParticipantsByCriteria(
        orderedMembers[left][0],
        orderedMembers[right][0],
        criteria.slice(index + 1),
        context,
      );
      if (compare !== 0) return compare;
      return compareByClubId(orderedMembers[left][0], orderedMembers[right][0]);
    });
    const selected = candidates[0];
    remaining.delete(selected);
    ordered.push(...orderedMembers[selected]);
    successors[selected].forEach((target) => {
      if (remaining.has(target)) inDegree[target] -= 1;
    });
  }

  return ordered;
}

function orderParticipantsPairwise(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[],
  index: number,
  context: PairwiseHeadToHeadContext,
): ParticipantStats[] {
  if (rows.length <= 1) {
    return [...rows];
  }

  if (index >= criteria.length) {
    return [...rows].sort(compareByClubId);
  }

  const criterion = criteria[index];
  if (GOAL_AVERAGE_FIELDS.has(criterion.field) && context.enabled) {
    return orderParticipantsByPairwiseHeadToHead(rows, criteria, index, context);
  }

  const buckets = new Map<number, ParticipantStats[]>();
  rows.forEach((row) => {
    const value = toNum(row[criterion.field]);
    const bucket = buckets.get(value);
    if (bucket) {
      bucket.push(row);
      return;
    }
    buckets.set(value, [row]);
  });

  const values = [...buckets.keys()].sort((left, right) => (
    criterion.direction === '-' ? right - left : left - right
  ));

  return values.flatMap((value) => orderParticipantsPairwise(buckets.get(value)!, criteria, index + 1, context));
}


/** Classement historique en paquets : clubs consecutifs egaux sur tous les criteres = meme rang. */
function rankParticipantsPairwise(
  rows: ParticipantStats[],
  criteria: ParticipantSortCriterion[],
  context: PairwiseHeadToHeadContext,
): ParticipantStats[][] {
  const groups: ParticipantStats[][] = [];
  let previous: ParticipantStats | null = null;
  orderParticipantsPairwise(rows, criteria, 0, context).forEach((row) => {
    if (previous == null || compareParticipantsByCriteria(previous, row, criteria, context) !== 0) {
      groups.push([row]);
    } else {
      groups[groups.length - 1].push(row);
    }
    previous = row;
  });
  return groups;
}

/**
 * Groupe eliminatoire sans aucune rencontre comptee (shouldCountMatch) : rang non tranche (0), sinon un club
 * seul connu ou des clubs tous a egalite paraitraient qualifies sans avoir joue. Un groupe d'un seul
 * participant (exempt) reste classe : il est qualifie d'office.
 */
function hasNoCountedEliminatoireMatch(participantCount: number, matchRows: RencontresRow[]): boolean {
  return participantCount > 1 && !matchRows.some((row) => shouldCountMatch(row));
}

/** ranksDecided = false : stats ecrites, PAClassement = 0 (aucun match compte, classement non tranche). */
function writeParticipantStats(
  tourId: number,
  groupName: string,
  rankedGroups: ParticipantStats[][],
  ranksDecided: boolean,
): void {
  const updateStmt = db.prepare(
    `UPDATE "PARTICIP" SET
      "PAClassement" = ?,
      "PANbMatch" = ?,
      "PANbPoints" = ?,
      "PANbVD" = ?,
      "PANbVE" = ?,
      "PANbND" = ?,
      "PANbNE" = ?,
      "PANbDD" = ?,
      "PANbDE" = ?,
      "PANbBPD" = ?,
      "PANbBCD" = ?,
      "PABonus" = ?,
      "PANbBPE" = ?,
      "PANbBCE" = ?,
      "PADiff" = ?,
      "PANbBP" = ?,
      "PANbV" = ?,
      "PANbTaBP" = ?,
      "PANbTaBC" = ?,
      "PADiffTaB" = ?,
      "PANbBC" = ?,
      "PARatio" = ?
     WHERE "TUCLEUNIK" = ?
       AND "IDCLUB" = ?
       AND COALESCE("GROUPE", '') = ?`,
  );

  let currentRank = 1;

  rankedGroups.forEach((group) => {
    group.forEach((row) => updateStmt.run(
      ranksDecided ? currentRank : 0,
      row.PANbMatch,
      row.PANbPoints,
      row.PANbVD,
      row.PANbVE,
      row.PANbND,
      row.PANbNE,
      row.PANbDD,
      row.PANbDE,
      row.PANbBPD,
      row.PANbBCD,
      row.PABonus,
      row.PANbBPE,
      row.PANbBCE,
      row.PADiff,
      row.PANbBP,
      row.PANbV,
      row.PANbTaBP,
      row.PANbTaBC,
      row.PADiffTaB,
      row.PANbBC,
      row.PARatio,
      tourId,
      row.IDCLUB,
      groupName,
    ));
    currentRank += group.length;
  });
}

function recomputeGroupStandings(tourId: number, groupName: string): void {
  const participants = db.prepare(
    `SELECT
      p."IDCLUB",
      p."TUCLEUNIK",
      COALESCE(p."GROUPE", '') AS "GROUPE",
      COALESCE((SELECT SUM(m."MLPoints") FROM "MALUS" m WHERE m."PACLEUNIK" = p."PACLEUNIK"), 0) AS "MALUS_POINTS"
     FROM "PARTICIP" p
     WHERE p."TUCLEUNIK" = ? AND COALESCE(p."GROUPE", '') = ?
     ORDER BY p."IDCLUB" ASC`,
  ).all(tourId, groupName) as Array<Record<string, unknown>>;

  if (participants.length === 0) {
    return;
  }

  const rules = readTourDefRulesByTourId(tourId);
  const clubIds = participants.map((row) => toText(row.IDCLUB)).filter((value) => value.length > 0);

  const statsByClub = new Map<string, ParticipantStats>();
  clubIds.forEach((clubId) => {
    statsByClub.set(clubId, createEmptyParticipantStats(clubId));
  });

  const placeholders = clubIds.map(() => '?').join(', ');
  const matchRowsRaw = db.prepare(
    `SELECT
      "RECLEUNIK",
      "DOMICILE",
      "EXTERIEUR",
      "DATE",
      "BUTDOM",
      "BUTEXT",
      "TABDOM",
      "TABEXT",
      "IDCIRC",
      "ETAT",
      "TUCLEUNIK",
      "HEURE",
      "SAISON",
      "READMIN",
      "COMMENT",
      "PADOMSource",
      "PAEXTSource"
     FROM "RENCO"
     WHERE "TUCLEUNIK" = ?
       AND "DOMICILE" IN (${placeholders})
       AND "EXTERIEUR" IN (${placeholders})
     ORDER BY "RECLEUNIK" ASC`,
  ).all(tourId, ...clubIds, ...clubIds) as Array<Record<string, unknown>>;

  const matchRows: RencontresRow[] = matchRowsRaw.map((row) => ({
    RECLEUNIK: toInt(row.RECLEUNIK),
    DOMICILE: toText(row.DOMICILE),
    EXTERIEUR: toText(row.EXTERIEUR),
    DATE: row.DATE == null ? null : toText(row.DATE),
    BUTDOM: toInt(row.BUTDOM),
    BUTEXT: toInt(row.BUTEXT),
    TABDOM: toInt(row.TABDOM),
    TABEXT: toInt(row.TABEXT),
    IDCIRC: row.IDCIRC == null ? null : toText(row.IDCIRC),
    ETAT: toInt(row.ETAT),
    TUCLEUNIK: toInt(row.TUCLEUNIK),
    HEURE: row.HEURE == null ? null : toText(row.HEURE),
    SAISON: toText(row.SAISON),
    READMIN: row['READMIN'] == null ? null : toInt(row['READMIN']),
    COMMENT: row.COMMENT == null ? null : toRawText(row.COMMENT),
    PADOMSource: row.PADOMSource == null ? null : toRawText(row.PADOMSource),
    PAEXTSource: row.PAEXTSource == null ? null : toRawText(row.PAEXTSource),
  }));

  matchRows.forEach((row) => {
    if (!shouldCountMatch(row)) {
      return;
    }

    const domStats = statsByClub.get(row.DOMICILE);
    const extStats = statsByClub.get(row.EXTERIEUR);
    if (!domStats || !extStats) {
      return;
    }

    applyMatchToParticipant(domStats, 'dom', row, rules);
    applyMatchToParticipant(extStats, 'ext', row, rules);
  });

  // Total des MALUS du participant (saisis a la main, jamais ecrits ici) retire des points avant le classement.
  const malusByClub = new Map<string, number>();
  participants.forEach((row) => malusByClub.set(toText(row.IDCLUB), toInt(row.MALUS_POINTS)));
  const finalized = Array.from(statsByClub.values()).map((row) => {
    const stats = finalizeParticipantStats(row);
    stats.PANbPoints -= malusByClub.get(stats.IDCLUB) ?? 0;
    return stats;
  });
  const criteria = parseParticipantSortCriteria(rules.TDCLEFTRI);
  // Mini-classement par confrontation directe : tours de poule uniquement.
  const ranked = toInt(rules.TDTYPETOUR, 1) === 1
    ? sortParticipantsByPointsDesc(finalized, criteria, buildHeadToHeadContext(matchRows, rules))
    : rankParticipantsPairwise(finalized, criteria, buildPairwiseHeadToHeadContext(matchRows, rules));
  // Eliminatoire : classement provisoire tenu a jour (match en cours, aller seul joue), rang 0 tant qu'aucun
  // match n'est compte. Les PASource ne sont resolus qu'une fois le duel termine (canResolveSourceForPropagation).
  const ranksDecided = toInt(rules.TDTYPETOUR, 1) !== 2
    || !hasNoCountedEliminatoireMatch(participants.length, matchRows);
  writeParticipantStats(tourId, groupName, ranked, ranksDecided);
}

function recomputeAllGroupsForTour(tourId: number): void {
  if (!Number.isInteger(tourId) || tourId <= 0) {
    return;
  }

  const groups = db.prepare(
    `SELECT DISTINCT COALESCE("GROUPE", '') AS "GROUPE"
     FROM "PARTICIP"
     WHERE "TUCLEUNIK" = ?`,
  ).all(tourId) as Array<Record<string, unknown>>;

  groups.forEach((row) => {
    const groupName = toText(row.GROUPE);
    recomputeGroupStandings(tourId, groupName);
  });
}

/** Recalcule les stats/classements de tous les groupes d'un tour, puis resout les participants programmes qui en dependent. */
export function recomputeTourStandings(tourId: number): void {
  db.transaction(() => {
    recomputeAllGroupsForTour(tourId);
    propagateProgrammedParticipantsAndMatches();
  })();
}

function assertValidRencontreBody(body: Record<string, unknown>): void {
  const domicile = toText(body.DOMICILE);
  const exterieur = toText(body.EXTERIEUR);
  const paDomSource = toText(body.PADOMSource);
  const paExtSource = toText(body.PAEXTSource);
  const tourId = toInt(body.TUCLEUNIK);

  if (!domicile && !paDomSource) {
    throw new AppError(400, 'DOMICILE ou PADOMSource est requis.');
  }
  if (!exterieur && !paExtSource) {
    throw new AppError(400, 'EXTERIEUR ou PAEXTSource est requis.');
  }

  if (domicile && exterieur && domicile === exterieur) {
    throw new AppError(422, 'DOMICILE et EXTERIEUR doivent etre differents.');
  }

  if (paDomSource && paExtSource && paDomSource === paExtSource) {
    throw new AppError(422, 'PADOMSource et PAEXTSource doivent etre differents.');
  }

  if (!Number.isInteger(tourId) || tourId < 0) {
    throw new AppError(400, 'TUCLEUNIK invalide.');
  }
}

async function createWithImpact(body: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  assertValidRencontreBody(body);

  const payload = validateTimeFields('RENCO', normalizeDayDateFields('RENCO', baseService.pickWritableFields(body, { allowPk: true })));
  if (Object.prototype.hasOwnProperty.call(payload, 'IDCIRC')) {
    payload.IDCIRC = normalizeOptionalText(payload.IDCIRC);
  }

  const keys = Object.keys(payload);
  if (keys.length === 0) {
    throw new AppError(400, 'No fields provided');
  }

  const cols = keys.map((c) => `"${c}"`).join(', ');
  const marks = keys.map(() => '?').join(', ');
  const values = Object.values(payload);

  const transaction = db.transaction((payloadValues: unknown[]) => {
    const result = db.prepare(`INSERT INTO "RENCO" (${cols}) VALUES (${marks})`).run(...payloadValues as []);
    const insertedIdRaw = payload.RECLEUNIK ?? result.lastInsertRowid;
    const insertedId = toInt(typeof insertedIdRaw === 'bigint' ? Number(insertedIdRaw) : insertedIdRaw);
    if (!Number.isInteger(insertedId) || insertedId <= 0) {
      throw new AppError(500, 'Impossible de determiner la rencontre creee.');
    }

    const insertedRow = readRencontreRowById(insertedId);
    if (!insertedRow) {
      throw new AppError(500, 'Rencontre creee introuvable.');
    }

    assignEliminatoireGroupForMatch(
      insertedRow.TUCLEUNIK,
      insertedRow.DOMICILE,
      insertedRow.EXTERIEUR,
      insertedRow.PADOMSource ?? '',
      insertedRow.PAEXTSource ?? '',
    );

    propagateProgrammedParticipantsAndMatches();
    recomputeAllGroupsForTour(insertedRow.TUCLEUNIK);
    recomputeTourDates([insertedRow.TUCLEUNIK]);
    recomputeSupportedClubPlayerStatsForSeasons([supportedClubStatsSeason(insertedRow)]);

    return insertedId;
  });

  const insertedId = transaction(values);
  return baseService.getById(insertedId);
}

async function updateWithImpact(id: string | number, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const rencontreId = requirePositiveInt(id, 'Identifiant de rencontre invalide.');

  const normalizedBody = validateTimeFields('RENCO', normalizeDayDateFields('RENCO', baseService.pickWritableFields(body, { allowPk: false })));
  if (Object.prototype.hasOwnProperty.call(normalizedBody, 'IDCIRC')) {
    normalizedBody.IDCIRC = normalizeOptionalText(normalizedBody.IDCIRC);
  }

  const keys = Object.keys(normalizedBody);
  if (keys.length === 0) {
    throw new AppError(400, 'No fields provided');
  }

  const transaction = db.transaction(() => {
    const beforeRow = readRencontreRowById(rencontreId);
    if (!beforeRow) {
      return false;
    }
    // Saison resolue avant l'UPDATE : un changement de tour peut changer la saison de stats.
    const beforeStatsSeason = supportedClubStatsSeason(beforeRow);

    const sets = keys.map((c) => `"${c}" = ?`).join(', ');
    db.prepare(`UPDATE "RENCO" SET ${sets} WHERE "RECLEUNIK" = ?`).run(...Object.values(normalizedBody) as [], rencontreId);

    const afterRow = readRencontreRowById(rencontreId);
    if (!afterRow) {
      throw new AppError(500, 'Impossible de relire la rencontre modifiee.');
    }

    const impactedTours = new Set<number>();
    impactedTours.add(beforeRow.TUCLEUNIK);
    impactedTours.add(afterRow.TUCLEUNIK);

    impactedTours.forEach((tourId) => {
      recomputeAllGroupsForTour(tourId);
    });
    recomputeTourDates([...impactedTours]);

    propagateProgrammedParticipantsAndMatches();
    recomputeSupportedClubPlayerStatsForSeasons([beforeStatsSeason, supportedClubStatsSeason(afterRow)]);

    return true;
  });

  const updated = transaction();
  if (!updated) {
    return undefined;
  }
  return baseService.getById(rencontreId);
}

async function removeWithImpact(id: string | number): Promise<boolean> {
  const rencontreId = requirePositiveInt(id, 'Identifiant de rencontre invalide.');

  const transaction = db.transaction(() => {
    const row = readRencontreRowById(rencontreId);
    if (!row) {
      return false;
    }

    const statsSeason = supportedClubStatsSeason(row);

    db.prepare(
      'DELETE FROM "EVENT" WHERE "MACLEUNIK" IN (SELECT "MACLEUNIK" FROM "MATCH" WHERE "RECLEUNIK" = ?)',
    ).run(rencontreId);
    db.prepare(
      'DELETE FROM "EQUIPE" WHERE "MACLEUNIK" IN (SELECT "MACLEUNIK" FROM "MATCH" WHERE "RECLEUNIK" = ?)',
    ).run(rencontreId);
    db.prepare('DELETE FROM "MATCH" WHERE "RECLEUNIK" = ?').run(rencontreId);
    db.prepare('DELETE FROM "RENCO" WHERE "RECLEUNIK" = ?').run(rencontreId);
    clearEliminatoireGroupForMatchIfUnused(
      row.TUCLEUNIK,
      row.DOMICILE,
      row.EXTERIEUR,
      row.PADOMSource ?? '',
      row.PAEXTSource ?? '',
    );
    propagateProgrammedParticipantsAndMatches();
    recomputeAllGroupsForTour(row.TUCLEUNIK);
    recomputeTourDates([row.TUCLEUNIK]);
    recomputeSupportedClubPlayerStatsForSeasons([statsSeason]);
    return true;
  });

  return transaction();
}

export interface ImportRencontreRow {
  DATE?: unknown;
  HEURE?: unknown;
  IDCIRC?: unknown;
  DOMICILE?: unknown;
  EXTERIEUR?: unknown;
  BUTDOM?: unknown;
  BUTEXT?: unknown;
  TABDOM?: unknown;
  TABEXT?: unknown;
  GROUPE?: unknown;
}

/** Cree la ligne PARTICIP du club si le tour ne la contient pas encore (version synchrone, utilisable en transaction). */
function ensureTourParticipant(tourId: number, clubId: string, groupe: string): void {
  const existing = readParticipantByTourAndClub(tourId, clubId);
  if (existing) {
    if (groupe && groupe !== existing.GROUPE) {
      db.prepare(`UPDATE "PARTICIP" SET "GROUPE" = ? WHERE "TUCLEUNIK" = ? AND "IDCLUB" = ?`)
        .run(groupe, tourId, clubId);
    }
    return;
  }

  db.prepare(
    `INSERT INTO "PARTICIP" (
      "IDCLUB", "TUCLEUNIK", "GROUPE", "PAClassement", "PANbMatch", "PANbPoints",
      "PANbVD", "PANbVE", "PANbND", "PANbNE", "PANbDD", "PANbDE",
      "PANbBPD", "PANbBCD", "PABonus", "PANbBPE", "PANbBCE", "PADiff",
      "PANbBP", "PANbV", "PANbTaBP", "PANbTaBC", "PADiffTaB", "PANbBC",
      "PASource", "PARatio"
    ) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '', 0)`,
  ).run(clubId, tourId, groupe);
}

/** Outils > Rencontres > Importer : insere en masse les rencontres d'un fichier dans un tour, puis recalcule le classement. */
export async function importRencontresForTour(
  tourIdInput: string | number,
  saisonInput: string,
  rowsInput: ImportRencontreRow[],
): Promise<{ imported: number }> {
  const tourId = toInt(tourIdInput);
  if (!Number.isInteger(tourId) || tourId <= 0) {
    throw new AppError(400, 'Tour invalide.');
  }
  const saison = toText(saisonInput);
  if (!saison) {
    throw new AppError(400, 'Saison invalide.');
  }
  const rows = Array.isArray(rowsInput) ? rowsInput : [];
  if (rows.length === 0) {
    throw new AppError(400, 'Aucune rencontre a importer.');
  }

  const prepared = rows.map((row, index) => {
    const date = normalizeDayDate(row.DATE, { required: true, field: `de la ligne ${index + 1}` });
    assertTimeOfDay(row.HEURE, `de la ligne ${index + 1}`);
    const domicile = toText(row.DOMICILE);
    const exterieur = toText(row.EXTERIEUR);
    if (!domicile || !exterieur) {
      throw new AppError(422, `Ligne ${index + 1}: club domicile ou exterieur non associe.`);
    }
    if (domicile === exterieur) {
      throw new AppError(422, `Ligne ${index + 1}: le club domicile et le club exterieur sont identiques.`);
    }

    const butDom = toInt(row.BUTDOM);
    const butExt = toInt(row.BUTEXT);
    const hasScore = toText(row.BUTDOM) !== '' && toText(row.BUTEXT) !== '';

    return {
      DATE: date,
      HEURE: toText(row.HEURE),
      IDCIRC: normalizeOptionalText(row.IDCIRC),
      DOMICILE: domicile,
      EXTERIEUR: exterieur,
      BUTDOM: butDom,
      BUTEXT: butExt,
      TABDOM: toInt(row.TABDOM),
      TABEXT: toInt(row.TABEXT),
      GROUPE: toText(row.GROUPE),
      ETAT: hasScore ? 3 : 1,
    };
  });

  const transaction = db.transaction(() => {
    const insert = db.prepare(
      `INSERT INTO "RENCO" (
        "DOMICILE", "EXTERIEUR", "DATE", "BUTDOM", "BUTEXT", "TABDOM", "TABEXT",
        "IDCIRC", "ETAT", "TUCLEUNIK", "HEURE", "SAISON", "READMIN", "COMMENT",
        "PADOMSource", "PAEXTSource"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', '')`,
    );

    prepared.forEach((row) => {
      ensureTourParticipant(tourId, row.DOMICILE, row.GROUPE);
      ensureTourParticipant(tourId, row.EXTERIEUR, row.GROUPE);
      insert.run(
        row.DOMICILE, row.EXTERIEUR, row.DATE, row.BUTDOM, row.BUTEXT, row.TABDOM, row.TABEXT,
        row.IDCIRC, row.ETAT, tourId, row.HEURE, saison,
      );
    });

    propagateProgrammedParticipantsAndMatches();
    recomputeAllGroupsForTour(tourId);
    recomputeTourDates([tourId]);
  });

  transaction();
  return { imported: prepared.length };
}

const baseService = createEntityService({
  table:           'RENCO',
  pk:              'RECLEUNIK',
  selectCols:      [
    'RECLEUNIK',
    'DOMICILE',
    'EXTERIEUR',
    'DATE',
    'BUTDOM',
    'BUTEXT',
    'TABDOM',
    'TABEXT',
    'IDCIRC',
    'ETAT',
    'TUCLEUNIK',
    'HEURE',
    'SAISON',
    'READMIN',
    'COMMENT',
    'PADOMSource',
    'PAEXTSource',
  ],
  allowedSortCols: ['RECLEUNIK', 'DATE', 'SAISON', 'BUTDOM', 'BUTEXT', 'HEURE'],
  searchCols:      ['COMMENT'],
  filterCols:      ['SAISON', 'DOMICILE', 'EXTERIEUR', 'ETAT', 'TUCLEUNIK'],
});

export async function getCalendarByDate(date: string): Promise<CalendarMatchRow[]> {
  const rows = await dbAll<Omit<CalendarMatchRow, 'SAISON_LABEL'> & { PADOMSource?: string | null; PAEXTSource?: string | null }>(
    `SELECT
      r.RECLEUNIK,
      r.TUCLEUNIK,
      COALESCE(td.TDTYPETOUR, 1) AS TYPE_TOUR,
      r.DATE,
      r.HEURE,
      r.ETAT,
      r.IDCIRC,
      c.CIRC,
      COALESCE(t.NOM, '') AS TOUR_NOM,
      COALESCE(co.NOM, '') AS COMPET_NOM,
      co.COCLEUNIK,
      NULLIF(TRIM(COALESCE(co.CO_WEB, '')), '') AS CO_WEB,
      COALESCE(co.SAISON, r.SAISON, '') AS SAISON,
      COALESCE(co.CO_ANNEE, 0) AS CO_ANNEE,
      r.DOMICILE,
      r.EXTERIEUR,
      r.BUTDOM,
      r.BUTEXT,
      r.TABDOM,
      r.TABEXT,
      r.PADOMSource,
      r.PAEXTSource,
      COALESCE(cd.CLUB, r.DOMICILE) AS DOMICILE_NOM,
      COALESCE(ce.CLUB, r.EXTERIEUR) AS EXTERIEUR_NOM,
      ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS DOM_QUALIFIE,
      ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS EXT_QUALIFIE
     FROM RENCO r
         LEFT JOIN CIRC c ON c.IDCIRC = r.IDCIRC
         LEFT JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK
         LEFT JOIN TOURDEF td ON td.TDCLEUNIK = t.TDCLEUNIK
         LEFT JOIN COMPET co ON co.COCLEUNIK = t.COCLEUNIK
     LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
     LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
     WHERE r.DATE = ?
     ORDER BY r.HEURE ASC, r.RECLEUNIK ASC`,
    [date],
  );

  const candidateCache = new Map<string, string[]>();
  const clubNameCache = new Map<string, string>();
  const { saison: resolveSeasonLabel } = await buildCircCompletResolver(rows);

  return rows.map((row) => ({
    ...row,
    SAISON_LABEL: resolveSeasonLabel(row),
    DOMICILE_NOM: resolveMatchSideDisplayName(
      row.DOMICILE,
      row.PADOMSource,
      row.DOMICILE_NOM,
      candidateCache,
      clubNameCache,
    ),
    EXTERIEUR_NOM: resolveMatchSideDisplayName(
      row.EXTERIEUR,
      row.PAEXTSource,
      row.EXTERIEUR_NOM,
      candidateCache,
      clubNameCache,
    ),
  }));
}

export async function getRencontreDetailById(id: string | number): Promise<RencontreDetailRow | undefined> {
  return dbAll<Omit<RencontreDetailRow, 'SUPPORTED_CLUB_ID' | 'IS_SUPPORTED_CLUB_MATCH' | 'SUPPORTED_CLUB_SIDE'>>(
    `SELECT
      r.RECLEUNIK,
      m.MACLEUNIK,
      r.DATE,
      r.HEURE,
      r.ETAT,
      r.DOMICILE,
      r.EXTERIEUR,
      r.BUTDOM,
      r.BUTEXT,
      r.TABDOM,
      r.TABEXT,
      r.IDCIRC,
      r.TUCLEUNIK,
      r.SAISON,
      r."READMIN" AS READMIN,
      r.COMMENT,
      r.PADOMSource,
      r.PAEXTSource,
      t.COCLEUNIK,
      COALESCE(ci.CIRC, '') AS CIRC,
      COALESCE(t.NOM, '') AS TOUR_NOM,
      COALESCE(td.TDTYPETOUR, 1) AS TYPE_TOUR,
      COALESCE(cd.CLUB, '') AS DOMICILE_ABREGE,
      COALESCE(ce.CLUB, '') AS EXTERIEUR_ABREGE,
      cd.FOND AS DOMICILE_FOND,
      cd.TEXTE AS DOMICILE_TEXTE,
      ce.FOND AS EXTERIEUR_FOND,
      ce.TEXTE AS EXTERIEUR_TEXTE,
      COALESCE(${clubNameAtMatchDateSql('r.DOMICILE')}, COALESCE(cd.CLUB, ''), '') AS DOMICILE_NOM_COMPLET,
      COALESCE(${clubNameAtMatchDateSql('r.EXTERIEUR')}, COALESCE(ce.CLUB, ''), '') AS EXTERIEUR_NOM_COMPLET,
      NULLIF(TRIM(COALESCE(m.IDARBITRE, '')), '') AS IDARBITRE,
      COALESCE(a.NOM, '') AS ARBITRE_NOM,
      COALESCE(a.PRENOM, '') AS ARBITRE_PRENOM,
      NULLIF(TRIM(COALESCE(m.TECLEUNIK, '')), '') AS TECLEUNIK,
      COALESCE(te.STADE, '') AS TERRAIN_NOM,
      COALESCE(vt.NOM, '') AS TERRAIN_VILLE,
      COALESCE(m.NBSPECT, 0) AS NBSPECT,
      COALESCE(m.HUIS_CLOS, 0) AS HUIS_CLOS,
      COALESCE(m.EXTRATIME, 0) AS EXTRATIME,
      COALESCE(m.PENALTY, 0) AS PENALTY,
      COALESCE(td.FIN_TPS_REG, 0) AS FIN_TPS_REG,
      COALESCE(td.FIN_PROLONG, 0) AS FIN_PROLONG,
      COALESCE(td.DUREE_TPS_REG, m.MADUREE, 90) AS DUREE_TPS_REG,
      COALESCE(td.DUREE_TPS_PROLONG, 0) AS DUREE_TPS_PROLONG
     FROM RENCO r
     LEFT JOIN MATCH m ON m.RECLEUNIK = r.RECLEUNIK
     LEFT JOIN CIRC ci ON ci.IDCIRC = r.IDCIRC
     LEFT JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK
     LEFT JOIN TOURDEF td ON td.TDCLEUNIK = t.TDCLEUNIK
     LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
     LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
     LEFT JOIN ARBITRE a ON a.IDARBITRE = m.IDARBITRE
     LEFT JOIN TERRAIN te ON te.TECLEUNIK = m.TECLEUNIK
    LEFT JOIN VILLE vt ON vt.VICLEUNIK = te.IDVILLE
     WHERE r.RECLEUNIK = ?
     LIMIT 1`,
    [id],
  ).then((rows) => {
    const detail = rows[0];
    if (!detail) {
      return undefined;
    }

    const candidateCache = new Map<string, string[]>();
    const clubNameCache = new Map<string, string>();

    const domicileEffectiveName = resolveMatchSideDisplayName(
      detail.DOMICILE,
      detail.PADOMSource,
      detail.DOMICILE_NOM_COMPLET,
      candidateCache,
      clubNameCache,
    );

    const exterieurEffectiveName = resolveMatchSideDisplayName(
      detail.EXTERIEUR,
      detail.PAEXTSource,
      detail.EXTERIEUR_NOM_COMPLET,
      candidateCache,
      clubNameCache,
    );

    const supportedClubId = getSupportedClubIdFromEnv();
    const supportedSide = resolveSupportedClubSide(detail.DOMICILE, detail.EXTERIEUR, supportedClubId);

    if (supportedSide !== 'none' && detail.MACLEUNIK == null) {
      const { macleunik } = ensureMatchRowForRencontre(toInt(detail.RECLEUNIK));
      detail.MACLEUNIK = macleunik;
    }

    let terrainId = toText(detail.TECLEUNIK);
    let terrainName = toText(detail.TERRAIN_NOM);
    let terrainVille = toText(detail.TERRAIN_VILLE);

    if (!terrainId && supportedSide !== 'none') {
      const defaultTerrain = getLatestTerrainForClub(toText(detail.DOMICILE));
      if (defaultTerrain) {
        terrainId = defaultTerrain.TERRAIN_ID;
        terrainName = defaultTerrain.TERRAIN_NOM;
        terrainVille = defaultTerrain.TERRAIN_VILLE;
      }
    }

    const opponentClubId = supportedSide === 'home'
      ? toText(detail.EXTERIEUR)
      : supportedSide === 'away'
        ? toText(detail.DOMICILE)
        : '';
    const isSupportedClubTerrain = terrainId ? clubHasTerrain(supportedClubId, terrainId) : false;
    const isOpponentClubTerrain = terrainId && opponentClubId ? clubHasTerrain(opponentClubId, terrainId) : false;
    const terrainDisplay = terrainName && !isSupportedClubTerrain && !isOpponentClubTerrain && terrainVille
      ? `${terrainName} (${terrainVille})`
      : terrainName;

    return {
      ...detail,
      TECLEUNIK: terrainId || null,
      TERRAIN_NOM: terrainName,
      TERRAIN_VILLE: terrainVille,
      DOMICILE_NOM_EFFECTIF: domicileEffectiveName,
      EXTERIEUR_NOM_EFFECTIF: exterieurEffectiveName,
      TERRAIN_DISPLAY: terrainDisplay,
      SUPPORTED_CLUB_ID: supportedClubId,
      IS_SUPPORTED_CLUB_MATCH: supportedSide === 'none' ? 0 : 1,
      SUPPORTED_CLUB_SIDE: supportedSide,
    };
  });
}

export async function getRencontreHighlightsById(id: string | number): Promise<RencontreHighlightsRow | undefined> {
  const recleunik = requirePositiveInt(id, 'Identifiant de rencontre invalide.');

  const baseRow = db.prepare(
    `SELECT
      r."RECLEUNIK",
      r."DOMICILE",
      r."EXTERIEUR",
      m."MACLEUNIK"
     FROM "RENCO" r
     LEFT JOIN "MATCH" m ON m."RECLEUNIK" = r."RECLEUNIK"
     WHERE r."RECLEUNIK" = ?
     LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (!baseRow) {
    return undefined;
  }

  const domicile = toText(baseRow.DOMICILE);
  const exterieur = toText(baseRow.EXTERIEUR);
  const macleunik = baseRow.MACLEUNIK == null ? null : toInt(baseRow.MACLEUNIK);
  const supportedClubId = getSupportedClubIdFromEnv();
  const supportedSide = resolveSupportedClubSide(domicile, exterieur, supportedClubId);

  if (!macleunik) {
    return {
      RECLEUNIK: recleunik,
      MACLEUNIK: null,
      SUPPORTED_CLUB_ID: supportedClubId,
      IS_SUPPORTED_CLUB_MATCH: supportedSide === 'none' ? 0 : 1,
      SUPPORTED_CLUB_SIDE: supportedSide,
      EVENTS: [],
    };
  }

  const eventsRaw = db.prepare(
    `SELECT
      e."EVCLEUNIK",
      e."MINUTE",
      e."PERIODE",
      e."TYPE_EVENT",
      e."ADVERSAIRE",
      e."JOUEUR1",
      e."JOUEUR2",
      e."COMMENT",
      j1."PRENOM" AS "J1_PRENOM",
      j1."NOM" AS "J1_NOM",
      j1."SURNOM" AS "J1_SURNOM",
      j2."PRENOM" AS "J2_PRENOM",
      j2."NOM" AS "J2_NOM",
      j2."SURNOM" AS "J2_SURNOM"
     FROM "EVENT" e
     LEFT JOIN "JOUEURRG" j1 ON j1."IDJOUEUR" = e."JOUEUR1"
     LEFT JOIN "JOUEURRG" j2 ON j2."IDJOUEUR" = e."JOUEUR2"
     WHERE e."MACLEUNIK" = ?
     ORDER BY e."PERIODE" ASC, e."MINUTE" ASC, e."EVCLEUNIK" ASC`,
  ).all(macleunik) as Array<Record<string, unknown>>;

  const events: RencontreHighlightEventRow[] = eventsRaw.map((row) => {
    const adversaire = toInt(row.ADVERSAIRE, 0) === 1;
    const typeEvent = toInt(row.TYPE_EVENT, 0);
    let side: 'home' | 'away' | null = null;
    // Le temps additionnel est un fait de match neutre, il n'appartient a aucun cote.
    if (typeEvent !== 10) {
      if (supportedSide === 'home') {
        side = adversaire ? 'away' : 'home';
      } else if (supportedSide === 'away') {
        side = adversaire ? 'home' : 'away';
      }
    }

    return {
      EVCLEUNIK: toInt(row.EVCLEUNIK),
      MINUTE: toInt(row.MINUTE),
      PERIODE: toInt(row.PERIODE),
      TYPE_EVENT: toInt(row.TYPE_EVENT),
      ADVERSAIRE: adversaire ? 1 : 0,
      JOUEUR1: row.JOUEUR1 == null ? null : toText(row.JOUEUR1),
      JOUEUR2: row.JOUEUR2 == null ? null : toText(row.JOUEUR2),
      COMMENT: row.COMMENT == null ? null : toRawText(row.COMMENT),
      SIDE: side,
      TEXT: buildSupportedEventText(row),
    };
  });

  return {
    RECLEUNIK: recleunik,
    MACLEUNIK: macleunik,
    SUPPORTED_CLUB_ID: supportedClubId,
    IS_SUPPORTED_CLUB_MATCH: supportedSide === 'none' ? 0 : 1,
    SUPPORTED_CLUB_SIDE: supportedSide,
    EVENTS: events,
  };
}

export interface OnThisDayMatchRow {
  RECLEUNIK: number;
  DATE: string;
  HEURE: string;
  ETAT: number;
  DOMICILE: string;
  EXTERIEUR: string;
  DOMICILE_NOM: string;
  EXTERIEUR_NOM: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  TERRAIN_NOM: string;
  CIRC_COMPLET: string;
  SAISON: string;
  SUPPORTED_CLUB_ID: string;
  SUPPORTED_CLUB_SIDE: 'home' | 'away';
  /** Résumé du match : COMMENT (rencontre) si renseigné, sinon reconstruit à partir des buts (EVENT). */
  RESUME: string;
  RESUME_SOURCE: 'comment' | 'events' | 'none';
  YEARS_AGO: number;
  /** 0 si un match existe exactement à dd/mm ; sinon décalage (jours) du jour de repli retenu. */
  DAYS_OFFSET: number;
}

interface OnThisDayCandidateRow extends CircCompletSourceRow {
  RECLEUNIK: number;
  DATE: string;
  HEURE: string | null;
  ETAT: number;
  DOMICILE: string;
  EXTERIEUR: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  COMMENT: string | null;
  DOMICILE_NOM: string;
  EXTERIEUR_NOM: string;
  TERRAIN_NOM: string;
  MACLEUNIK: number | null;
  EVENT_COUNT: number;
}

/** Repli en cas d'absence de match exact à dd/mm (ex: trêve estivale) : jour exact puis proximité croissante. */
const ON_THIS_DAY_OFFSETS = [0, -1, 1, -2, 2, -3, 3];

function parisDateParts(date: Date): { year: number; month: number; day: number } {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  const [year, month, day] = formatted.split('-').map((part) => Number(part));
  return { year, month, day };
}

function findOnThisDayCandidate(supportedClubId: string, mmdd: string): OnThisDayCandidateRow | undefined {
  return db.prepare(
    `SELECT
      r.RECLEUNIK, r.DATE, r.HEURE, r.ETAT, r.DOMICILE, r.EXTERIEUR,
      r.BUTDOM, r.BUTEXT, r.TABDOM, r.TABEXT, r.COMMENT, r.TUCLEUNIK,
      t.COCLEUNIK,
      COALESCE(ci.CIRC, '') AS CIRC,
      COALESCE(t.NOM, '') AS TOUR_NOM,
      COALESCE(co.NOM, '') AS COMPET_NOM,
      COALESCE(co.SAISON, r.SAISON, '') AS SAISON,
      COALESCE(co.CO_ANNEE, 0) AS CO_ANNEE,
      COALESCE(cd.CLUB, r.DOMICILE, '') AS DOMICILE_NOM,
      COALESCE(ce.CLUB, r.EXTERIEUR, '') AS EXTERIEUR_NOM,
      COALESCE(te.STADE, '') AS TERRAIN_NOM,
      m.MACLEUNIK,
      COALESCE((SELECT COUNT(*) FROM EVENT e WHERE e.MACLEUNIK = m.MACLEUNIK), 0) AS EVENT_COUNT
     FROM RENCO r
     LEFT JOIN CIRC ci ON ci.IDCIRC = r.IDCIRC
     LEFT JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK
     LEFT JOIN COMPET co ON co.COCLEUNIK = t.COCLEUNIK
     LEFT JOIN CLUB cd ON cd.IDCLUB = r.DOMICILE
     LEFT JOIN CLUB ce ON ce.IDCLUB = r.EXTERIEUR
     LEFT JOIN MATCH m ON m.RECLEUNIK = r.RECLEUNIK
     LEFT JOIN TERRAIN te ON te.TECLEUNIK = m.TECLEUNIK
     WHERE r.ETAT = 3
       AND r.DATE IS NOT NULL
       AND (r.DOMICILE = ? OR r.EXTERIEUR = ?)
       AND strftime('%m-%d', r.DATE) = ?
     ORDER BY
       (CASE WHEN COALESCE(r.COMMENT, '') <> '' THEN 1 ELSE 0 END) DESC,
       EVENT_COUNT DESC,
       r.DATE ASC
     LIMIT 1`,
  ).get(supportedClubId, supportedClubId, mmdd) as OnThisDayCandidateRow | undefined;
}

function buildOnThisDayResume(candidate: OnThisDayCandidateRow): { text: string; source: OnThisDayMatchRow['RESUME_SOURCE'] } {
  const comment = toText(candidate.COMMENT);
  if (comment) {
    return { text: comment, source: 'comment' };
  }

  if (!candidate.MACLEUNIK) {
    return { text: '', source: 'none' };
  }

  const goalRows = db.prepare(
    `SELECT e.EVCLEUNIK, e.MINUTE, e.PERIODE, e.TYPE_EVENT, e.ADVERSAIRE, e.JOUEUR1, e.JOUEUR2, e.COMMENT,
            j1.PRENOM AS J1_PRENOM, j1.NOM AS J1_NOM, j1.SURNOM AS J1_SURNOM,
            j2.PRENOM AS J2_PRENOM, j2.NOM AS J2_NOM, j2.SURNOM AS J2_SURNOM
     FROM EVENT e
     LEFT JOIN JOUEURRG j1 ON j1.IDJOUEUR = e.JOUEUR1
     LEFT JOIN JOUEURRG j2 ON j2.IDJOUEUR = e.JOUEUR2
     WHERE e.MACLEUNIK = ? AND e.TYPE_EVENT = 1
     ORDER BY e.PERIODE ASC, e.MINUTE ASC, e.EVCLEUNIK ASC`,
  ).all(candidate.MACLEUNIK) as Array<Record<string, unknown>>;

  if (goalRows.length === 0) {
    return { text: '', source: 'none' };
  }

  const text = goalRows
    .map((row) => `${toInt(row.MINUTE)}' ${buildSupportedEventText(row)}`.trim())
    .join(' · ');
  return { text, source: 'events' };
}

/**
 * Match "anniversaire" du club soutenu : joué le même jour/mois qu'aujourd'hui dans le passé.
 * A defaut de match exact, elargit la recherche de proche en proche (ON_THIS_DAY_OFFSETS) pour
 * rester utile meme en treve (ex: coupure estivale sans aucun match a dd/mm exact).
 */
export async function getOnThisDayMatch(referenceDate: Date = new Date()): Promise<OnThisDayMatchRow | undefined> {
  const supportedClubId = getSupportedClubIdFromEnv();
  const { year: todayYear, month: todayMonth, day: todayDay } = parisDateParts(referenceDate);
  const todayUtc = Date.UTC(todayYear, todayMonth - 1, todayDay);

  for (const offset of ON_THIS_DAY_OFFSETS) {
    const target = new Date(todayUtc + offset * 86_400_000);
    const mmdd = `${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(target.getUTCDate()).padStart(2, '0')}`;

    const candidate = findOnThisDayCandidate(supportedClubId, mmdd);
    if (!candidate) continue;

    const { saison, circComplet } = await buildCircCompletResolver([candidate]);
    const side: 'home' | 'away' = normalizeClubIdentifier(candidate.DOMICILE) === normalizeClubIdentifier(supportedClubId) ? 'home' : 'away';
    const matchYear = Number(toText(candidate.DATE).slice(0, 4)) || todayYear;
    const resume = buildOnThisDayResume(candidate);

    return {
      RECLEUNIK: toInt(candidate.RECLEUNIK),
      DATE: toText(candidate.DATE),
      HEURE: toText(candidate.HEURE),
      ETAT: toInt(candidate.ETAT),
      DOMICILE: toText(candidate.DOMICILE),
      EXTERIEUR: toText(candidate.EXTERIEUR),
      DOMICILE_NOM: toText(candidate.DOMICILE_NOM),
      EXTERIEUR_NOM: toText(candidate.EXTERIEUR_NOM),
      BUTDOM: toInt(candidate.BUTDOM),
      BUTEXT: toInt(candidate.BUTEXT),
      TABDOM: toInt(candidate.TABDOM),
      TABEXT: toInt(candidate.TABEXT),
      TERRAIN_NOM: toText(candidate.TERRAIN_NOM),
      CIRC_COMPLET: circComplet(candidate),
      SAISON: saison(candidate),
      SUPPORTED_CLUB_ID: supportedClubId,
      SUPPORTED_CLUB_SIDE: side,
      RESUME: resume.text,
      RESUME_SOURCE: resume.source,
      YEARS_AGO: Math.max(0, todayYear - matchYear),
      DAYS_OFFSET: offset,
    };
  }

  return undefined;
}

export interface TourMatchWithNamesRow {
  RECLEUNIK: number;
  DATE: string;
  HEURE: string | null;
  DOMICILE: string;
  EXTERIEUR: string;
  DOMICILE_NOM: string;
  EXTERIEUR_NOM: string;
  BUTDOM: number;
  BUTEXT: number;
  TABDOM: number;
  TABEXT: number;
  ETAT: number;
  IDCIRC: string | null;
  /** 1 when the home club is the single 1st (provisional or final) of its group in an eliminatory tour, 0 otherwise. */
  DOM_QUALIFIE: number;
  /** Same as DOM_QUALIFIE for the away club. */
  EXT_QUALIFIE: number;
}

export async function getTourMatchesForRencontre(id: string | number): Promise<TourMatchWithNamesRow[]> {
  const recleunik = requirePositiveInt(id, 'Identifiant de rencontre invalide.');

  const rows = db.prepare(
    `SELECT
       r."RECLEUNIK",
       r."DATE",
       r."HEURE",
       r."DOMICILE",
       r."EXTERIEUR",
       r."BUTDOM",
       r."BUTEXT",
       r."TABDOM",
       r."TABEXT",
       r."ETAT",
       r."IDCIRC",
      r."PADOMSource",
      r."PAEXTSource",
       COALESCE(cd."CLUB", r."DOMICILE") AS "DOMICILE_NOM",
       COALESCE(ce."CLUB", r."EXTERIEUR") AS "EXTERIEUR_NOM",
       ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS "DOM_QUALIFIE",
       ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS "EXT_QUALIFIE"
     FROM "RENCO" r
     LEFT JOIN "CLUB" cd ON cd."IDCLUB" = r."DOMICILE"
     LEFT JOIN "CLUB" ce ON ce."IDCLUB" = r."EXTERIEUR"
     WHERE r."TUCLEUNIK" = (SELECT "TUCLEUNIK" FROM "RENCO" WHERE "RECLEUNIK" = ?)
       AND r."IDCIRC" IS (SELECT "IDCIRC" FROM "RENCO" WHERE "RECLEUNIK" = ?)
       AND r."RECLEUNIK" != ?
     ORDER BY r."DATE" ASC, r."HEURE" ASC, r."RECLEUNIK" ASC`,
  ).all(recleunik, recleunik, recleunik) as Array<Record<string, unknown>>;

  const candidateCache = new Map<string, string[]>();
  const clubNameCache = new Map<string, string>();

  return rows.map((row) => ({
    RECLEUNIK: toInt(row.RECLEUNIK),
    DATE: toText(row.DATE),
    HEURE: row.HEURE == null ? null : toText(row.HEURE),
    DOMICILE: toText(row.DOMICILE),
    EXTERIEUR: toText(row.EXTERIEUR),
    DOMICILE_NOM: resolveMatchSideDisplayName(
      row.DOMICILE,
      row.PADOMSource,
      row.DOMICILE_NOM,
      candidateCache,
      clubNameCache,
    ),
    EXTERIEUR_NOM: resolveMatchSideDisplayName(
      row.EXTERIEUR,
      row.PAEXTSource,
      row.EXTERIEUR_NOM,
      candidateCache,
      clubNameCache,
    ),
    BUTDOM: toInt(row.BUTDOM),
    BUTEXT: toInt(row.BUTEXT),
    TABDOM: toInt(row.TABDOM),
    TABEXT: toInt(row.TABEXT),
    ETAT: toInt(row.ETAT, 1) || 1,
    IDCIRC: row.IDCIRC == null ? null : toText(row.IDCIRC),
    DOM_QUALIFIE: toInt(row.DOM_QUALIFIE),
    EXT_QUALIFIE: toInt(row.EXT_QUALIFIE),
  }));
}

const COMPO_FIELDS = [...ALL_SLOTS, 'ENTRAINEUR'] as const;

/** Poste.POS_ID du poste "Entraineur" : ligne staff prioritaire pour les matchs dirigés. */
const COACH_POSTE_ID = 5;

interface PlayerMatchTotals {
  TITULAIRETOTAL: number;
  REMPTOTAL: number;
  BUTTOTAL: number;
  PASSETOTAL: number;
  JAUNETOTAL: number;
  ROUGETOTAL: number;
  TEMPSTOTAL: number;
}

function emptyPlayerMatchTotals(): PlayerMatchTotals {
  return {
    TITULAIRETOTAL: 0,
    REMPTOTAL: 0,
    BUTTOTAL: 0,
    PASSETOTAL: 0,
    JAUNETOTAL: 0,
    ROUGETOTAL: 0,
    TEMPSTOTAL: 0,
  };
}

function addPlayerMatchTotals(
  totalsByPlayer: Map<string, PlayerMatchTotals>,
  playerId: string,
  update: (totals: PlayerMatchTotals) => void,
): void {
  const normalizedId = toText(playerId);
  if (!normalizedId) return;
  const totals = totalsByPlayer.get(normalizedId) ?? emptyPlayerMatchTotals();
  update(totals);
  totalsByPlayer.set(normalizedId, totals);
}

function resolveStatsSeasonForRencontre(recleunik: number): string {
  const row = db.prepare(
    `SELECT COALESCE(NULLIF(TRIM(co."SAISON"), ''), '') AS "SAISON"
     FROM "RENCO" r
     LEFT JOIN "TOUR" t ON t."TUCLEUNIK" = r."TUCLEUNIK"
     LEFT JOIN "COMPET" co ON co."COCLEUNIK" = t."COCLEUNIK"
     WHERE r."RECLEUNIK" = ? AND r."TUCLEUNIK" > 0
     LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  return toText(row?.SAISON);
}

/**
 * Saison de stats a recalculer pour une rencontre, ou '' si le club supporte n'y joue pas : meme critere
 * que la requete de recalcul (DOMICILE/EXTERIEUR = club supporte), donc ignorer ces rencontres ne change rien.
 * A evaluer sur l'etat AVANT et APRES une ecriture.
 */
function supportedClubStatsSeason(row: { RECLEUNIK: number; DOMICILE: string; EXTERIEUR: string } | undefined): string {
  if (!row) return '';
  const supportedClubId = getSupportedClubIdFromEnv();
  if (row.DOMICILE !== supportedClubId && row.EXTERIEUR !== supportedClubId) return '';
  return resolveStatsSeasonForRencontre(row.RECLEUNIK);
}

function supportedClubStatsSeasonForRencontreId(recleunik: unknown): string {
  const id = toInt(recleunik);
  if (!Number.isInteger(id) || id <= 0) return '';
  const row = db.prepare(`SELECT "DOMICILE", "EXTERIEUR" FROM "RENCO" WHERE "RECLEUNIK" = ? LIMIT 1`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return '';
  return supportedClubStatsSeason({ RECLEUNIK: id, DOMICILE: toText(row.DOMICILE), EXTERIEUR: toText(row.EXTERIEUR) });
}

/** Recalcule une seule fois chaque saison non vide (dedoublonnage avant/apres, lots de matchs). */
function recomputeSupportedClubPlayerStatsForSeasons(seasons: Iterable<string>): void {
  new Set(Array.from(seasons).filter(Boolean)).forEach((season) => recomputeSupportedClubPlayerStatsForSeason(season));
}

/** Pour les ecritures sur MATCH : recalcule les saisons des rencontres donnees impliquant le club supporte. */
export function recomputeSupportedClubStatsForRencontreIds(recleuniks: Iterable<unknown>): void {
  const ids = new Set(Array.from(recleuniks).map((value) => toInt(value)).filter((id) => Number.isInteger(id) && id > 0));
  recomputeSupportedClubPlayerStatsForSeasons(Array.from(ids, (id) => supportedClubStatsSeasonForRencontreId(id)));
}

/** Remise a zero puis reecriture des totaux de la saison : tout ou rien (savepoint si deja en transaction). */
function recomputeSupportedClubPlayerStatsForSeason(season: string): void {
  db.transaction(writeSupportedClubPlayerStatsForSeason)(season);
}

function writeSupportedClubPlayerStatsForSeason(season: string): void {
  const normalizedSeason = toText(season);
  if (!normalizedSeason) return;

  const supportedClubId = getSupportedClubIdFromEnv();
  const matchRows = db.prepare(
    `SELECT
       r."RECLEUNIK",
       r."SAISON",
      co."SAISON" AS "STATS_SAISON",
       r."DOMICILE",
       r."EXTERIEUR",
       m."MACLEUNIK",
       CASE
         WHEN r."TUCLEUNIK" > 0
           THEN COALESCE(td."DUREE_TPS_REG", m."MADUREE", 90)
             + CASE WHEN COALESCE(m."EXTRATIME", 0) = 1 THEN COALESCE(td."DUREE_TPS_PROLONG", 0) ELSE 0 END
         ELSE COALESCE(m."MADUREE", 90)
       END AS "MATCH_DURATION",
       COALESCE(m."EXTRATIME", 0) AS "MATCH_EXTRATIME",
       ${STARTER_SLOTS.map((slot) => `q."${slot}"`).join(', ')},
       q."ENTRAINEUR",
       e."EVCLEUNIK", e."MINUTE", e."PERIODE", e."TYPE_EVENT", e."ADVERSAIRE", e."JOUEUR1", e."JOUEUR2", e."COMMENT"
     FROM "RENCO" r
     LEFT JOIN "MATCH" m ON m."RECLEUNIK" = r."RECLEUNIK"
     LEFT JOIN "TOUR" t ON t."TUCLEUNIK" = r."TUCLEUNIK"
     LEFT JOIN "TOURDEF" td ON td."TDCLEUNIK" = t."TDCLEUNIK"
    LEFT JOIN "COMPET" co ON co."COCLEUNIK" = t."COCLEUNIK"
     LEFT JOIN "EQUIPE" q ON q."MACLEUNIK" = m."MACLEUNIK"
     LEFT JOIN "EVENT" e ON e."MACLEUNIK" = m."MACLEUNIK"
     -- Same rules as the public stats: official match (official EPREUVE) and played (ETAT = 3).
     WHERE ${officialMatchSql('r')}
       AND ${playedMatchSql('r')}
       AND NULLIF(TRIM(co."SAISON"), '') = ?
       AND (r."DOMICILE" = ? OR r."EXTERIEUR" = ?)
     ORDER BY r."RECLEUNIK" ASC, e."EVCLEUNIK" ASC`,
  ).all(normalizedSeason, supportedClubId, supportedClubId) as Array<Record<string, unknown>>;

  const totalsByPlayer = new Map<string, PlayerMatchTotals>();
  const matches = new Map<number, {
    duration: number;
    extratime: boolean;
    starters: Set<string>;
    coaches: Set<string>;
    eventIds: Set<number>;
    events: Array<Record<string, unknown>>;
  }>();

  matchRows.forEach((row) => {
    const recleunik = toInt(row.RECLEUNIK);
    if (!recleunik) return;

    let match = matches.get(recleunik);
    if (!match) {
      match = {
        duration: Math.max(1, toInt(row.MATCH_DURATION, 90)),
        extratime: toInt(row.MATCH_EXTRATIME) === 1,
        starters: new Set<string>(),
        coaches: new Set<string>(),
        eventIds: new Set<number>(),
        events: [],
      };
      matches.set(recleunik, match);
    }

    STARTER_SLOTS.forEach((field) => {
      const playerId = toText(row[field]);
      if (playerId) {
        match.starters.add(playerId);
      }
    });
    const coachId = toText(row.ENTRAINEUR);
    if (coachId) match.coaches.add(coachId);
    const evcleunik = toInt(row.EVCLEUNIK);
    // La jointure EQUIPE x EVENT peut repeter le meme evenement: on ne le garde qu'une fois.
    if (evcleunik && !match.eventIds.has(evcleunik)) {
      match.eventIds.add(evcleunik);
      match.events.push(row);
    }
  });

  const coachedMatchesByPlayer = new Map<string, number>();
  // Cartons recus hors joueurs du match, comptes sur une ligne staff : par l'entraineur du match
  // (staffCardsByPlayer) ou par une autre personne du banc (benchCardsByPlayer).
  const staffCardsByPlayer = new Map<string, PlayerMatchTotals>();
  const benchCardsByPlayer = new Map<string, PlayerMatchTotals>();
  matches.forEach((match) => {
    match.coaches.forEach((coachId) => {
      coachedMatchesByPlayer.set(coachId, (coachedMatchesByPlayer.get(coachId) ?? 0) + 1);
    });

    // Temps additionnel (TYPE_EVENT=10) : allonge la duree du match pour les joueurs
    // presents jusqu'au bout d'une periode (titulaires/entrants jamais sortis).
    // Les periodes 3/4 (prolongation) ne comptent que si le match a EXTRATIME=1.
    let extraMinutes = 0;
    match.events.forEach((event) => {
      if (toInt(event.TYPE_EVENT) !== 10 || toInt(event.ADVERSAIRE) !== 0) return;
      const periode = toInt(event.PERIODE);
      const appliesToPeriode = periode === 1 || periode === 2
        || ((periode === 3 || periode === 4) && match.extratime);
      if (!appliesToPeriode) return;
      extraMinutes += Math.max(0, toInt(event.COMMENT));
    });
    if (extraMinutes > 0) match.duration += extraMinutes;

    // Joueurs du match : titulaires et entrants. Eux seuls recoivent des stats de joueur.
    const matchPlayers = new Set<string>(match.starters);
    match.events.forEach((event) => {
      if (toInt(event.ADVERSAIRE) !== 0 || toInt(event.TYPE_EVENT) !== 2) return;
      const joueur2 = toText(event.JOUEUR2);
      if (joueur2) matchPlayers.add(joueur2);
    });
    const addMatchPlayerTotals = (playerId: string, update: (totals: PlayerMatchTotals) => void) => {
      if (matchPlayers.has(playerId)) addPlayerMatchTotals(totalsByPlayer, playerId, update);
    };
    const addCard = (playerId: string, field: 'JAUNETOTAL' | 'ROUGETOTAL') => {
      if (matchPlayers.has(playerId)) {
        addPlayerMatchTotals(totalsByPlayer, playerId, (totals) => { totals[field] += 1; });
      } else {
        const cards = match.coaches.has(playerId) ? staffCardsByPlayer : benchCardsByPlayer;
        addPlayerMatchTotals(cards, playerId, (totals) => { totals[field] += 1; });
      }
    };

    // Temps de jeu calcule match par match (intervalle entree -> sortie), puis cumule sur la saison.
    // Seuls les joueurs du match ont un intervalle : pas de minutes fictives pour un non-joueur.
    const spans = new Map<string, { start: number; end: number }>();
    const markExit = (playerId: string, minute: number) => {
      if (!matchPlayers.has(playerId)) return;
      const span = spans.get(playerId);
      if (span) span.end = Math.min(span.end, minute);
      else spans.set(playerId, { start: 0, end: minute });
    };

    match.starters.forEach((playerId) => {
      spans.set(playerId, { start: 0, end: match.duration });
      addPlayerMatchTotals(totalsByPlayer, playerId, (totals) => {
        totals.TITULAIRETOTAL += 1;
      });
    });

    match.events.forEach((event) => {
      if (toInt(event.ADVERSAIRE) !== 0) return;

      const typeEvent = toInt(event.TYPE_EVENT);
      const minute = Math.max(0, Math.min(match.duration, toInt(event.MINUTE)));
      const joueur1 = toText(event.JOUEUR1);
      const joueur2 = toText(event.JOUEUR2);

      if (typeEvent === 2) {
        // Each side is independent: exit without replacement, or entry without known outgoing player.
        if (joueur1) markExit(joueur1, minute);
        if (joueur2) {
          const entrant = spans.get(joueur2);
          if (entrant) entrant.start = Math.max(entrant.start, minute);
          else spans.set(joueur2, { start: minute, end: match.duration });
          addPlayerMatchTotals(totalsByPlayer, joueur2, (totals) => {
            totals.REMPTOTAL += 1;
          });
        }
      } else if (typeEvent === 9 && joueur1) {
        markExit(joueur1, minute);
      }

      if ((typeEvent === 1 || (typeEvent === 7 && toInt(event.PERIODE) !== 5)) && joueur1) {
        addMatchPlayerTotals(joueur1, (totals) => { totals.BUTTOTAL += 1; });
        if (joueur2) {
          addMatchPlayerTotals(joueur2, (totals) => { totals.PASSETOTAL += 1; });
        }
      }
      if ((typeEvent === 3 || typeEvent === 4) && joueur1) {
        addCard(joueur1, 'JAUNETOTAL');
      }
      if ((typeEvent === 4 || typeEvent === 5) && joueur1) {
        addCard(joueur1, 'ROUGETOTAL');
        markExit(joueur1, minute);
      }
    });

    spans.forEach((span, playerId) => {
      const played = Math.max(0, span.end - span.start);
      if (played === 0) return;
      addPlayerMatchTotals(totalsByPlayer, playerId, (totals) => {
        totals.TEMPSTOTAL += played;
      });
    });
  });

  db.prepare(
    `UPDATE "JOUEUR"
     SET "BUTTOTAL" = 0,
         "PASSETOTAL" = 0,
         "JAUNETOTAL" = 0,
         "ROUGETOTAL" = 0,
         "TITULAIRETOTAL" = 0,
         "REMPTOTAL" = 0,
         "TEMPSTOTAL" = 0
      WHERE "SAISON" = ?`,
    ).run(normalizedSeason);

    if (
      totalsByPlayer.size === 0
      && coachedMatchesByPlayer.size === 0
      && staffCardsByPlayer.size === 0
      && benchCardsByPlayer.size === 0
    ) return;

  // Ligne "joueur" : poste de type 1, ou poste inconnu de la table Poste.
  const seasonRows = db.prepare(
    `SELECT j."JOCLEUNIK", j."IDJOUEUR", j."POSTE",
            CASE WHEN p."POS_ID" IS NULL OR p."POS_TYPE" = 1 THEN 1 ELSE 0 END AS "IS_PLAYER_ROW"
     FROM "JOUEUR" j
     LEFT JOIN "Poste" p ON p."POS_ID" = j."POSTE"
     WHERE j."SAISON" = ?
     ORDER BY j."JOCLEUNIK" ASC`,
  ).all(normalizedSeason) as Array<{ JOCLEUNIK: number; IDJOUEUR: unknown; POSTE: number; IS_PLAYER_ROW: number }>;

  const rowsByPlayer = new Map<string, Array<{ id: number; poste: number; isPlayerRow: boolean }>>();
  seasonRows.forEach((row) => {
    const playerId = toText(row.IDJOUEUR);
    if (!playerId) return;
    const rows = rowsByPlayer.get(playerId) ?? [];
    rows.push({ id: row.JOCLEUNIK, poste: toInt(row.POSTE), isPlayerRow: row.IS_PLAYER_ROW === 1 });
    rowsByPlayer.set(playerId, rows);
  });

  const update = db.prepare(
    `UPDATE "JOUEUR" SET
       "BUTTOTAL" = ?, "PASSETOTAL" = ?, "JAUNETOTAL" = ?, "ROUGETOTAL" = ?,
       "TITULAIRETOTAL" = ?, "REMPTOTAL" = ?, "TEMPSTOTAL" = ?
     WHERE "JOCLEUNIK" = ?`,
  );
  const writeTotals = (rowId: number, totals: PlayerMatchTotals) => {
    update.run(
      totals.BUTTOTAL,
      totals.PASSETOTAL,
      totals.JAUNETOTAL,
      totals.ROUGETOTAL,
      totals.TITULAIRETOTAL,
      totals.REMPTOTAL,
      totals.TEMPSTOTAL,
      rowId,
    );
  };

  rowsByPlayer.forEach((rows, playerId) => {
    const playerTotals = totalsByPlayer.get(playerId);
    const hasPlayerRow = rows.some((row) => row.isPlayerRow);
    if (playerTotals && !hasPlayerRow) {
      // Pas de ligne de type joueur : on conserve les stats de joueur sur les lignes existantes.
      rows.forEach((row) => writeTotals(row.id, playerTotals));
      return;
    }
    if (playerTotals) {
      rows.filter((row) => row.isPlayerRow).forEach((row) => writeTotals(row.id, playerTotals));
    }

    // Stats staff ecrites sur une seule ligne staff (rows est trie par JOCLEUNIK) :
    // ligne "Entraineur" en priorite pour ce qui releve de l'ENTRAINEUR du match, sinon la premiere ligne staff.
    const staffRows = rows.filter((row) => !row.isPlayerRow);
    if (staffRows.length === 0) return;
    const firstStaffRow = staffRows[0];
    const coachRow = staffRows.find((row) => row.poste === COACH_POSTE_ID) ?? firstStaffRow;
    const staffTotalsByRow = new Map<number, PlayerMatchTotals>();
    const addStaffTotals = (rowId: number, titulaire: number, cards: PlayerMatchTotals | undefined) => {
      if (titulaire === 0 && !cards) return;
      const totals = staffTotalsByRow.get(rowId) ?? emptyPlayerMatchTotals();
      totals.TITULAIRETOTAL += titulaire;
      totals.JAUNETOTAL += cards?.JAUNETOTAL ?? 0;
      totals.ROUGETOTAL += cards?.ROUGETOTAL ?? 0;
      staffTotalsByRow.set(rowId, totals);
    };
    addStaffTotals(coachRow.id, coachedMatchesByPlayer.get(playerId) ?? 0, staffCardsByPlayer.get(playerId));
    addStaffTotals(firstStaffRow.id, 0, benchCardsByPlayer.get(playerId));
    staffTotalsByRow.forEach((totals, rowId) => writeTotals(rowId, totals));
  });
}

export interface CompositionRow {
  EQCLEUNIK: number | null;
  MACLEUNIK: number | null;
  [key: string]: unknown;
}

function ensureMatchRowForRencontre(recleunik: number): { macleunik: number } {
  const matchRow = db.prepare(
    `SELECT m."MACLEUNIK" FROM "MATCH" m WHERE m."RECLEUNIK" = ? LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (matchRow) {
    return {
      macleunik: toInt(matchRow.MACLEUNIK),
    };
  }

  const rencoExists = db.prepare(`SELECT 1 FROM "RENCO" WHERE "RECLEUNIK" = ? LIMIT 1`)
    .get(recleunik) as Record<string, unknown> | undefined;

  if (!rencoExists) throw new AppError(404, 'Rencontre introuvable.');

  const inserted = db.prepare(
    `INSERT INTO "MATCH" ("RECLEUNIK", "NBSPECT", "CALCULE", "EXTRATIME", "PENALTY", "CLIMAT", "TV", "PELOUSE", "MADUREE")
     VALUES (?, 0, 1, 0, 0, 0, 0, 0, 90)`,
  ).run(recleunik);

  return {
    macleunik: toInt(inserted.lastInsertRowid),
  };
}

/**
 * Recalcul explicite (route /recompute-stats, bouton "Enregistrer" de la fiche match) : toujours execute,
 * sans garde sur le club supporte. Les ecritures automatiques passent par recomputeSupportedClubStatsForRencontreIds.
 */
export function recomputeStatsForRencontreId(recleunik: string | number | null | undefined): void {
  const id = toInt(recleunik);
  if (!Number.isInteger(id) || id <= 0) return;
  recomputeSupportedClubPlayerStatsForSeason(resolveStatsSeasonForRencontre(id));
}

export async function upsertArbitreForRencontre(rencontreId: string | number, idarbitre: string | null): Promise<void> {
  const recleunik = requirePositiveInt(rencontreId, 'Identifiant de rencontre invalide.');

  const normalizedArbitre = idarbitre ? String(idarbitre).trim() || null : null;

  await runInTransaction(() => {
    const { macleunik } = ensureMatchRowForRencontre(recleunik);
    db.prepare(`UPDATE "MATCH" SET "IDARBITRE" = ? WHERE "MACLEUNIK" = ?`)
      .run(normalizedArbitre, macleunik);
    // Pas de recalcul des stats joueurs : il ne lit ni MATCH.IDARBITRE ni aucune donnee arbitre.
  });
}

export interface RencontreMatchMetaPayload {
  IDARBITRE?: string | null;
  TECLEUNIK?: string | null;
  // Already validated by the caller (parseNbSpect / parseFlag); undefined = not sent, column left unchanged.
  NBSPECT?: number;
  HUIS_CLOS?: 0 | 1;
  EXTRATIME?: 0 | 1;
  PENALTY?: 0 | 1;
}

function clubHasTerrain(clubId: string, tecleunik: string): boolean {
  if (!clubId || !tecleunik) return false;
  // CLUB_TERRAIN.TECLEUNIK is an INTEGER column: CAST(... AS TEXT) only ever matched the canonical
  // decimal form, so convert that form to a number here and keep the column sargable.
  if (!/^(0|-?[1-9]\d*)$/.test(tecleunik)) return false;
  const row = db.prepare(
    `SELECT 1
     FROM "CLUB_TERRAIN"
     WHERE "IDCLUB" = ? AND "TECLEUNIK" = ?
     LIMIT 1`,
  ).get(clubId, Number(tecleunik)) as Record<string, unknown> | undefined;
  return !!row;
}

/** MATCH.NBSPECT as sent: integer >= 0 (number or digit string); -1 is no longer a closed-doors marker (HUIS_CLOS). */
export function parseNbSpect(value: unknown): number {
  const raw = typeof value === 'string' ? value.trim() : value;
  const numeric = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new AppError(400, 'NBSPECT invalide (entier positif ou nul attendu).');
  }
  return numeric;
}

export async function upsertMatchMetaForRencontre(rencontreId: string | number, payload: RencontreMatchMetaPayload): Promise<void> {
  const recleunik = requirePositiveInt(rencontreId, 'Identifiant de rencontre invalide.');

  await runInTransaction(() => {
    const { macleunik } = ensureMatchRowForRencontre(recleunik);
    const normalizedArbitre = payload.IDARBITRE == null ? null : (String(payload.IDARBITRE).trim() || null);
    const normalizedTerrain = payload.TECLEUNIK == null ? null : (String(payload.TECLEUNIK).trim() || null);
    // NBSPECT, HUIS_CLOS, EXTRATIME and PENALTY are written only when sent (stored as received).
    const optional: Array<[string, unknown]> = [];
    const { NBSPECT: nbSpect, HUIS_CLOS: huisClos } = payload;
    if (nbSpect !== undefined) optional.push(['NBSPECT', nbSpect]);
    if (huisClos !== undefined) optional.push(['HUIS_CLOS', huisClos]);
    if (payload.EXTRATIME !== undefined) optional.push(['EXTRATIME', payload.EXTRATIME]);
    if (payload.PENALTY !== undefined) optional.push(['PENALTY', payload.PENALTY]);

    // Business rule on the resulting row (sent values, else stored ones): no spectators behind closed doors.
    const stored = db.prepare('SELECT "NBSPECT", "HUIS_CLOS" FROM "MATCH" WHERE "MACLEUNIK" = ?')
      .get(macleunik) as { NBSPECT: number; HUIS_CLOS: number };
    if ((huisClos ?? toInt(stored.HUIS_CLOS)) === 1 && (nbSpect ?? toInt(stored.NBSPECT)) > 0) {
      throw new AppError(422, 'Un match à huis clos ne peut pas avoir de spectateurs (NBSPECT doit valoir 0).');
    }

    db.prepare(
      `UPDATE "MATCH"
       SET "IDARBITRE" = ?, "TECLEUNIK" = ?${optional.map(([col]) => `, "${col}" = ?`).join('')}
       WHERE "MACLEUNIK" = ?`,
    ).run(normalizedArbitre, normalizedTerrain, ...optional.map(([, value]) => value), macleunik);

    recomputeSupportedClubStatsForRencontreIds([recleunik]);
  });
}

export async function getCompositionForRencontre(id: string | number): Promise<CompositionRow | null> {
  const recleunik = requirePositiveInt(id, 'Identifiant invalide.');

  const row = db.prepare(
    `SELECT e."EQCLEUNIK", ${ALL_SLOTS.map((slot) => `e."${slot}"`).join(', ')}, e."ENTRAINEUR", e."MACLEUNIK",
            m."RECLEUNIK", m."MACLEUNIK" AS "MATCH_MACLEUNIK", COALESCE(m."IDARBITRE", '') AS "IDARBITRE", COALESCE(m."MACOMPOADVERSAIRE", '') AS "MACOMPOADVERSAIRE"
     FROM "MATCH" m
     LEFT JOIN "EQUIPE" e ON e."MACLEUNIK" = m."MACLEUNIK"
     WHERE m."RECLEUNIK" = ? LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (!row) return null;
  return row as CompositionRow;
}

const MAX_STARTERS = 11;

/**
 * A player occupies at most one slot among starters and substitutes (ALL_SLOTS). ENTRAINEUR is not checked:
 * player-coaches exist (22 historical line-ups, e.g. 0574 in 1924-1925).
 */
function assertNoDuplicatePlayer(payload: Record<string, unknown>): void {
  const slotsByPlayer = new Map<string, string[]>();
  for (const slot of ALL_SLOTS) {
    const id = payload[slot] == null ? '' : toText(payload[slot]);
    if (id) slotsByPlayer.set(id, [...(slotsByPlayer.get(id) ?? []), slot]);
  }
  const duplicate = Array.from(slotsByPlayer.entries()).find(([, slots]) => slots.length > 1);
  if (!duplicate) return;
  const [idJoueur, slots] = duplicate;
  const player = db.prepare('SELECT "NOM", "PRENOM" FROM "JOUEURRG" WHERE "IDJOUEUR" = ?').get(idJoueur) as
    { NOM: string | null; PRENOM: string | null } | undefined;
  const name = player ? `${toText(player.NOM)} ${toText(player.PRENOM)}`.trim() : '';
  throw new AppError(422, `Le joueur ${name ? `${name} (${idJoueur})` : idJoueur} figure sur plusieurs cases : ${slots.join(', ')}.`);
}

export async function upsertCompositionForRencontre(
  id: string | number,
  payload: Record<string, unknown>,
): Promise<(CompositionRow & { warnings: string[] }) | null> {
  const recleunik = requirePositiveInt(id, 'Identifiant invalide.');

  const matchRow = db.prepare(
    `SELECT m."MACLEUNIK"
     FROM "MATCH" m INNER JOIN "RENCO" r ON r."RECLEUNIK" = m."RECLEUNIK"
     WHERE m."RECLEUNIK" = ? LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (!matchRow) throw new AppError(404, 'Match introuvable pour cette rencontre.');

  const macleunik = toInt(matchRow.MACLEUNIK);
  const opponentCompositionRaw = payload.MACOMPOADVERSAIRE;
  const opponentComposition = opponentCompositionRaw == null ? null : toRawText(opponentCompositionRaw);
  const normalizedOpponentComposition = opponentComposition && opponentComposition.trim() ? opponentComposition : null;

  const fieldsToSave: string[] = [];
  const values: unknown[] = [];
  for (const field of COMPO_FIELDS) {
    fieldsToSave.push(field);
    const val = payload[field];
    values.push(val === '' || val == null ? null : toText(val));
  }

  // business rules.md (Compo): never more than 11 starters (error, nothing saved); fewer is only a warning.
  const starterCount = STARTER_SLOTS.filter((slot) => {
    const val = payload[slot];
    return !(val === '' || val == null || toText(val) === '');
  }).length;
  if (starterCount > MAX_STARTERS) {
    throw new AppError(422, `Composition invalide : ${starterCount} titulaires (${MAX_STARTERS} maximum).`);
  }
  const warnings = starterCount < MAX_STARTERS
    ? [`Composition incomplète : ${starterCount} titulaire(s) sur ${MAX_STARTERS}.`]
    : [];
  assertNoDuplicatePlayer(payload);

  // EQUIPE, MATCH.MACOMPOADVERSAIRE et les stats de la saison sont enregistres ensemble : tout ou rien.
  await runInTransaction(() => {
    const existing = db.prepare('SELECT 1 FROM "EQUIPE" WHERE "MACLEUNIK" = ? LIMIT 1').get(macleunik) as Record<string, unknown> | undefined;

    if (existing) {
      const sets = fieldsToSave.map((f) => `"${f}" = ?`).join(', ');
      db.prepare(`UPDATE "EQUIPE" SET ${sets} WHERE "MACLEUNIK" = ?`).run(...values, macleunik);
    } else {
      const cols = ['MACLEUNIK', ...fieldsToSave].map((f) => `"${f}"`).join(', ');
      const marks = ['?', ...fieldsToSave.map(() => '?')].join(', ');
      db.prepare(`INSERT INTO "EQUIPE" (${cols}) VALUES (${marks})`).run(macleunik, ...values);
    }

    db.prepare(`UPDATE "MATCH" SET "MACOMPOADVERSAIRE" = ? WHERE "MACLEUNIK" = ?`).run(normalizedOpponentComposition, macleunik);
    recomputeSupportedClubStatsForRencontreIds([recleunik]);
  });

  const saved = await getCompositionForRencontre(id);
  return saved ? { ...saved, warnings } : null;
}

export interface SquadPlayerRow {
  IDJOUEUR: string;
  NOM: string;
  PRENOM: string;
  SURNOM: string | null;
  POSTE: number | null;
  POS_TYPE: number | null;
  IDNATIO: string | null;
}

export async function getSquadForRencontre(id: string | number): Promise<SquadPlayerRow[]> {
  const recleunik = requirePositiveInt(id, 'Identifiant invalide.');

  const rencoRow = db.prepare(
    `SELECT "SAISON", "DATE" FROM "RENCO" WHERE "RECLEUNIK" = ? LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (!rencoRow) return [];

  const saison = toText(rencoRow.SAISON);
  const matchDate = rencoRow.DATE == null ? null : toText(rencoRow.DATE);

  // A player is available if:
  // - they have no transactions at all (historical data), OR
  // - their last transaction across ALL seasons on/before the match date is not a departure (STATUT != 1), OR
  // - they have no transaction on/before the match date and their first transaction after it is a departure
  //   (the player was already at the club before the first recorded movement)
  // STATUT=1=departure, STATUT=2=arrival, STATUT=3=contract/renewal
  const rows = db.prepare(
    `SELECT jr."IDJOUEUR", jr."NOM", jr."PRENOM", jr."SURNOM", jr."POSTE", p."POS_TYPE", jr."IDNATIO"
     FROM "JOUEURRG" jr
     INNER JOIN "JOUEUR" j ON j."IDJOUEUR" = jr."IDJOUEUR" AND j."SAISON" = ?
     INNER JOIN "Poste" p ON p."POS_ID" = j."POSTE" AND p."POS_TYPE" IN (1, 2)
     WHERE (
       NOT EXISTS (
         SELECT 1 FROM "TRANSAC" t WHERE t."IDJOUEUR" = jr."IDJOUEUR"
       )
       OR COALESCE((
         SELECT t_last."STATUT"
         FROM "TRANSAC" t_last
         WHERE t_last."IDJOUEUR" = jr."IDJOUEUR"
           AND t_last."DATE" <= ?
         ORDER BY t_last."DATE" DESC, t_last."TNCLEUNIK" DESC
         LIMIT 1
       ), CASE WHEN (
         SELECT t_next."STATUT"
         FROM "TRANSAC" t_next
         WHERE t_next."IDJOUEUR" = jr."IDJOUEUR"
           AND t_next."DATE" > ?
         ORDER BY t_next."DATE" ASC, t_next."TNCLEUNIK" ASC
         LIMIT 1
       ) = 1 THEN 0 ELSE 1 END) != 1
     )
     ORDER BY COALESCE(NULLIF(TRIM(jr."SURNOM"), ''), jr."NOM")`,
  ).all(saison, matchDate, matchDate) as SquadPlayerRow[];

  return rows.map((row) => ({
    IDJOUEUR: toText(row.IDJOUEUR),
    NOM: toText(row.NOM),
    PRENOM: toText(row.PRENOM),
    SURNOM: row.SURNOM == null ? null : toText(row.SURNOM),
    POSTE: row.POSTE == null ? null : toInt(row.POSTE),
    POS_TYPE: row.POS_TYPE == null ? null : toInt(row.POS_TYPE as unknown),
    IDNATIO: row.IDNATIO == null ? null : toText(row.IDNATIO),
  }));
}

export interface EventPayload {
  adversaire: 0 | 1;
  minute: number;
  periode: number;
  typeEvent: number;
  joueur1: string | null;
  joueur2: string | null;
  comment: string | null;
}

function optionalPlayerId(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new AppError(400, `${field} invalide.`);
  return toText(value) || null;
}

/**
 * Event format (400 when malformed): TYPE_EVENT integer 1..10, PERIODE 1..5 (business rules.md, Event),
 * MINUTE integer >= 0, ADVERSAIRE 0/1 (or boolean), players and comment as text or empty.
 */
export function parseEventPayload(body: unknown): EventPayload {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'Événement invalide.');
  const raw = body as Record<string, unknown>;

  const typeEvent = parseIntStrict(raw.typeEvent);
  if (!Number.isInteger(typeEvent) || typeEvent < 1 || typeEvent > 10) {
    throw new AppError(400, 'TYPE_EVENT invalide (entier de 1 à 10 attendu).');
  }
  const periode = parseIntStrict(raw.periode);
  if (!Number.isInteger(periode) || periode < 1 || periode > 5) {
    throw new AppError(400, 'PERIODE invalide (entier de 1 à 5 attendu).');
  }
  const minute = parseIntStrict(raw.minute);
  if (!Number.isInteger(minute) || minute < 0) {
    throw new AppError(400, 'MINUTE invalide (entier positif ou nul attendu).');
  }
  const adversaire = typeof raw.adversaire === 'boolean' ? Number(raw.adversaire) : parseIntStrict(raw.adversaire ?? 0);
  if (adversaire !== 0 && adversaire !== 1) {
    throw new AppError(400, 'ADVERSAIRE invalide (0 ou 1 attendu).');
  }
  if (raw.comment != null && typeof raw.comment !== 'string' && typeof raw.comment !== 'number') {
    throw new AppError(400, 'COMMENT invalide.');
  }

  return {
    adversaire,
    minute,
    periode,
    typeEvent,
    joueur1: optionalPlayerId(raw.joueur1, 'JOUEUR1'),
    joueur2: optionalPlayerId(raw.joueur2, 'JOUEUR2'),
    comment: raw.comment == null || raw.comment === '' ? null : String(raw.comment),
  };
}

/**
 * Business rules (422) for supported-club events. Only rules that no existing data violates are enforced:
 * types 6 (penalty whistled) and 10 (additional time) carry no player. "JOUEUR1 required", "JOUEUR2 required"
 * and "JOUEUR2 empty" are violated by historical events, so they are not enforced yet.
 * Type 2 (substitution): JOUEUR1 (outgoing) and JOUEUR2 (incoming) are each optional, but at least one is required.
 */
/** business rules.md (Event): types whose JOUEUR1 is required, with the 422 message naming the type. */
const JOUEUR1_REQUIRED_MESSAGES: Readonly<Record<number, string>> = {
  1: 'Le joueur est requis pour un but.',
  3: 'Le joueur est requis pour un carton jaune.',
  4: 'Le joueur est requis pour un second carton jaune.',
  5: 'Le joueur est requis pour un carton rouge.',
  7: 'Le joueur est requis pour un tir au but ou un penalty marqué.',
  8: 'Le joueur est requis pour un tir au but ou un penalty manqué.',
  9: 'Le joueur est requis pour une blessure.',
};

function assertEventBusinessRules(payload: EventPayload): void {
  // Additional time is a neutral fact, always stored with ADVERSAIRE = 0.
  const ownClubEvent = payload.adversaire === 0 || payload.typeEvent === 10;
  if (!ownClubEvent) return; // opponent event: only the comment matters
  if ((payload.typeEvent === 6 || payload.typeEvent === 10) && (payload.joueur1 || payload.joueur2)) {
    throw new AppError(422, payload.typeEvent === 6
      ? 'Un penalty sifflé ne désigne aucun joueur (JOUEUR1 et JOUEUR2 vides).'
      : 'Le temps additionnel ne concerne aucun joueur (JOUEUR1 et JOUEUR2 vides).');
  }
  const joueur1Required = JOUEUR1_REQUIRED_MESSAGES[payload.typeEvent];
  if (joueur1Required && !payload.joueur1) {
    throw new AppError(422, joueur1Required);
  }
  if (payload.typeEvent === 2 && !payload.joueur1 && !payload.joueur2) {
    throw new AppError(422, 'Un remplacement doit indiquer au moins le joueur sortant ou le joueur entrant.');
  }
  // JOUEUR2 stays optional (unknown assist or incoming player), but never the same player as JOUEUR1.
  if (payload.joueur1 && payload.joueur2 && payload.joueur1 === payload.joueur2) {
    throw new AppError(422, payload.typeEvent === 1
      ? 'Le passeur doit être différent du buteur.'
      : payload.typeEvent === 2
        ? 'Le joueur entrant doit être différent du joueur sortant.'
        : 'JOUEUR2 doit être différent de JOUEUR1.');
  }
}

/** Event id and MACLEUNIK; 404 when the event does not exist or belongs to another rencontre. */
function readEventOfRencontre(rencontreId: string | number, evcleunik: string | number): { id: number; macleunik: number } {
  const recleunik = requirePositiveInt(rencontreId, 'Identifiant invalide.');
  const id = requirePositiveInt(evcleunik, 'Identifiant invalide.');
  const row = db.prepare(
    `SELECT e."MACLEUNIK" FROM "EVENT" e INNER JOIN "MATCH" m ON m."MACLEUNIK" = e."MACLEUNIK"
     WHERE e."EVCLEUNIK" = ? AND m."RECLEUNIK" = ? LIMIT 1`,
  ).get(id, recleunik) as Record<string, unknown> | undefined;
  if (!row) throw new AppError(404, 'Événement introuvable.');
  return { id, macleunik: toInt(row.MACLEUNIK) };
}

// TYPE_EVENT=10 (temps additionnel) : aucun joueur, aucune equipe (fait de match neutre),
// une seule declaration par periode, et les prolongations (3/4) exigent MATCH.EXTRATIME=1.
function validateAdditionalTimeEvent(payload: EventPayload, macleunik: number, excludeEvcleunik: number): void {
  if (payload.typeEvent !== 10) return;

  if (payload.periode < 1 || payload.periode > 4) {
    throw new AppError(422, "Le temps additionnel ne peut concerner que le temps reglementaire ou la prolongation, pas les tirs au but.");
  }

  if (payload.periode === 3 || payload.periode === 4) {
    const matchRow = db.prepare(
      `SELECT "EXTRATIME" FROM "MATCH" WHERE "MACLEUNIK" = ? LIMIT 1`,
    ).get(macleunik) as Record<string, unknown> | undefined;
    if (toInt(matchRow?.EXTRATIME) !== 1) {
      throw new AppError(422, "Ce match n'a pas de prolongation : impossible d'ajouter du temps additionnel pour cette periode.");
    }
  }

  const minutes = parseInt(toText(payload.comment), 10);
  if (!Number.isInteger(minutes) || minutes < 1) {
    throw new AppError(422, 'Le temps additionnel doit etre un nombre entier de minutes superieur a 0.');
  }

  const duplicate = db.prepare(
    `SELECT "EVCLEUNIK" FROM "EVENT"
     WHERE "MACLEUNIK" = ? AND "TYPE_EVENT" = 10 AND "PERIODE" = ? AND "EVCLEUNIK" != ?
     LIMIT 1`,
  ).get(macleunik, payload.periode, excludeEvcleunik) as Record<string, unknown> | undefined;
  if (duplicate) {
    throw new AppError(409, "Un temps additionnel est deja defini pour cette periode. Modifiez l'evenement existant plutot que d'en creer un nouveau.");
  }
}

export async function createEventForRencontre(rencontreId: string | number, body: unknown): Promise<void> {
  const recleunik = requirePositiveInt(rencontreId, 'Identifiant invalide.');
  const payload = parseEventPayload(body);
  assertEventBusinessRules(payload);

  const row = db.prepare(
    `SELECT m."MACLEUNIK"
     FROM "MATCH" m
     WHERE m."RECLEUNIK" = ? LIMIT 1`,
  ).get(recleunik) as Record<string, unknown> | undefined;

  if (!row) throw new AppError(404, 'Match introuvable pour cette rencontre.');

  const macleunik = toInt(row.MACLEUNIK);
  validateAdditionalTimeEvent(payload, macleunik, 0);
  const isAdditionalTime = payload.typeEvent === 10;

  db.prepare(
    `INSERT INTO "EVENT" ("MACLEUNIK","MINUTE","PERIODE","TYPE_EVENT","ADVERSAIRE","JOUEUR1","JOUEUR2","COMMENT")
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    macleunik,
    payload.minute,
    payload.periode,
    payload.typeEvent,
    isAdditionalTime ? 0 : payload.adversaire,
    isAdditionalTime ? null : (payload.joueur1 || null),
    isAdditionalTime ? null : (payload.joueur2 || null),
    payload.comment || null,
  );
  // Pas de recalcul ici : les stats sont recalculees explicitement quand l'utilisateur clique sur "Enregistrer"
  // dans la fiche match (cf. recomputeStatsForRencontreId et la route /recompute-stats).
}

export async function updateEventForRencontre(
  rencontreId: string | number,
  evcleunik: string | number,
  body: unknown,
): Promise<void> {
  const { id, macleunik } = readEventOfRencontre(rencontreId, evcleunik);
  const payload = parseEventPayload(body);
  assertEventBusinessRules(payload);
  validateAdditionalTimeEvent(payload, macleunik, id);
  const isAdditionalTime = payload.typeEvent === 10;

  const result = db.prepare(
    `UPDATE "EVENT" SET "MINUTE"=?,"PERIODE"=?,"TYPE_EVENT"=?,"ADVERSAIRE"=?,"JOUEUR1"=?,"JOUEUR2"=?,"COMMENT"=?
     WHERE "EVCLEUNIK"=?`,
  ).run(
    payload.minute,
    payload.periode,
    payload.typeEvent,
    isAdditionalTime ? 0 : payload.adversaire,
    isAdditionalTime ? null : (payload.joueur1 || null),
    isAdditionalTime ? null : (payload.joueur2 || null),
    payload.comment || null,
    id,
  );

  if (result.changes === 0) throw new AppError(404, 'Événement introuvable.');

  // Pas de recalcul ici : les stats sont recalculees explicitement quand l'utilisateur clique sur "Enregistrer".
}

export async function deleteEventForRencontre(rencontreId: string | number, evcleunik: string | number): Promise<void> {
  const { id } = readEventOfRencontre(rencontreId, evcleunik);

  const result = db.prepare(`DELETE FROM "EVENT" WHERE "EVCLEUNIK" = ?`).run(id);
  if (result.changes === 0) throw new AppError(404, 'Événement introuvable.');

  // Pas de recalcul ici : les stats sont recalculees explicitement quand l'utilisateur clique sur "Enregistrer".
}

/**
 * Outils > Statistiques : rejoue, saison par saison, le meme recalcul que lors de l'enregistrement d'un match,
 * puis reaffecte TRANSAC.SAISON autour de chaque saison (lib/transactionSeason). Tout ou rien.
 */
export async function recomputePlayerStatsForSeasons(
  seasons: string[],
): Promise<{ saisons: string[]; transactionsReaffectees: number }> {
  const normalized = Array.from(new Set(
    (Array.isArray(seasons) ? seasons : []).map((season) => toText(season)).filter(Boolean),
  ));
  if (normalized.length === 0) throw new AppError(400, 'Aucune saison selectionnee.');

  const transactionsReaffectees = db.transaction(() => {
    normalized.forEach((season) => recomputeSupportedClubPlayerStatsForSeason(season));
    return normalized.reduce((total, season) => total + reassignTransactionSeasonsAround(season), 0);
  })();

  return { saisons: normalized, transactionsReaffectees };
}

export default {
  ...baseService,
  importRencontresForTour,
  recomputePlayerStatsForSeasons,
  getCalendarByDate,
  getRencontreDetailById,
  getRencontreHighlightsById,
  getOnThisDayMatch,
  getTourMatchesForRencontre,
  getCompositionForRencontre,
  upsertCompositionForRencontre,
  upsertArbitreForRencontre,
  upsertMatchMetaForRencontre,
  recomputeStatsForRencontreId,
  recomputeSupportedClubStatsForRencontreIds,
  recomputeTourStandings,
  getSquadForRencontre,
  createEventForRencontre,
  updateEventForRencontre,
  deleteEventForRencontre,
  createWithImpact,
  updateWithImpact,
  removeWithImpact,
};





