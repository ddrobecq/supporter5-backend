/**
 * Single implementation of the match outcome rule ("business rules.md" > Match > Issue d'une rencontre),
 * in TypeScript and in SQL, side by side so they cannot drift (tests/matchOutcome.test.ts checks they agree):
 * 1. READMIN 1..4 (administrative decision) decides and ends the computation, whatever the score and ETAT:
 *    1 home win, 2 away win, 3 draw, 4 both lose;
 * 2. otherwise the goals (BUTDOM / BUTEXT);
 * 3. a draw on goals is decided on penalties (TABDOM / TABEXT) only when the TourDef allows them
 *    (FIN_PROLONG = 3 or FIN_TPS_REG = 5).
 * Only the outcome follows READMIN: goals and penalties are still recorded as played (standings totals).
 */

export type MatchOutcome = 'dom-win' | 'ext-win' | 'draw' | 'both-loss';

/** Result of one club: V (win), N (draw), D (loss). */
export type TeamResult = 'V' | 'N' | 'D';

export const FIN_PROLONG_PENALTIES = 3;
export const FIN_TPS_REG_PENALTIES = 5;

export interface MatchOutcomeInput {
  BUTDOM: number | null;
  BUTEXT: number | null;
  TABDOM: number | null;
  TABEXT: number | null;
  READMIN: number | null;
}

const ADMIN_OUTCOMES: Record<number, MatchOutcome> = { 1: 'dom-win', 2: 'ext-win', 3: 'draw', 4: 'both-loss' };

/** True when READMIN is an administrative decision (1..4). */
export function isAdminDecision(readmin: number | null | undefined): boolean {
  return Number.isInteger(readmin) && (readmin as number) >= 1 && (readmin as number) <= 4;
}

/**
 * Counted match (standings, results): in progress or played (ETAT 2 / 3), or decided by the administration
 * (READMIN 1..4) whatever its ETAT. Upcoming, programmed or ignored (ETAT 4 without decision) matches have no result.
 */
export function isCountedMatch(etat: number | null | undefined, readmin: number | null | undefined): boolean {
  return isAdminDecision(readmin) || etat === 2 || etat === 3;
}

/** TourDef allows a draw to be decided on penalties. */
export function penaltiesAllowed(finProlong: number | null | undefined, finTpsReg: number | null | undefined): boolean {
  return finProlong === FIN_PROLONG_PENALTIES || finTpsReg === FIN_TPS_REG_PENALTIES;
}

export function determineMatchOutcome(match: MatchOutcomeInput, withPenalties: boolean): MatchOutcome {
  if (isAdminDecision(match.READMIN)) return ADMIN_OUTCOMES[match.READMIN as number];
  const butDom = match.BUTDOM ?? 0;
  const butExt = match.BUTEXT ?? 0;
  if (butDom > butExt) return 'dom-win';
  if (butDom < butExt) return 'ext-win';
  const tabDom = match.TABDOM ?? 0;
  const tabExt = match.TABEXT ?? 0;
  if (withPenalties && tabDom !== tabExt) return tabDom > tabExt ? 'dom-win' : 'ext-win';
  return 'draw';
}

export function teamResult(outcome: MatchOutcome, isHome: boolean): TeamResult {
  if (outcome === 'both-loss') return 'D';
  if (outcome === 'draw') return 'N';
  return (outcome === 'dom-win') === isHome ? 'V' : 'D';
}

/**
 * SQL boolean: the TourDef of the RENCO tour allows penalties. Correlated EXISTS on primary keys
 * TOUR -> TOURDEF (friendlies, TUCLEUNIK = 0, have no TourDef: no penalties).
 */
export function penaltiesAllowedSql(rencoAlias: string): string {
  return `EXISTS (
          SELECT 1 FROM TOUR mo_t
          INNER JOIN TOURDEF mo_td ON mo_td.TDCLEUNIK = mo_t.TDCLEUNIK
          WHERE mo_t.TUCLEUNIK = ${rencoAlias}.TUCLEUNIK
            AND (mo_td.FIN_PROLONG = ${FIN_PROLONG_PENALTIES} OR mo_td.FIN_TPS_REG = ${FIN_TPS_REG_PENALTIES})
        )`;
}

/** SQL boolean of isCountedMatch. No bound parameter. */
export function countedMatchSql(rencoAlias: string): string {
  return `(COALESCE(${rencoAlias}.READMIN, 0) BETWEEN 1 AND 4 OR COALESCE(${rencoAlias}.ETAT, 0) IN (2, 3))`;
}

/**
 * SQL expression of determineMatchOutcome: 'dom-win' | 'ext-win' | 'draw' | 'both-loss'.
 * `withPenaltiesSql` defaults to penaltiesAllowedSql(rencoAlias). No bound parameter.
 */
export function matchOutcomeSql(rencoAlias: string, withPenaltiesSql = penaltiesAllowedSql(rencoAlias)): string {
  const r = rencoAlias;
  return `(CASE
          WHEN COALESCE(${r}.READMIN, 0) = 1 THEN 'dom-win'
          WHEN COALESCE(${r}.READMIN, 0) = 2 THEN 'ext-win'
          WHEN COALESCE(${r}.READMIN, 0) = 3 THEN 'draw'
          WHEN COALESCE(${r}.READMIN, 0) = 4 THEN 'both-loss'
          WHEN COALESCE(${r}.BUTDOM, 0) > COALESCE(${r}.BUTEXT, 0) THEN 'dom-win'
          WHEN COALESCE(${r}.BUTDOM, 0) < COALESCE(${r}.BUTEXT, 0) THEN 'ext-win'
          WHEN COALESCE(${r}.TABDOM, 0) = COALESCE(${r}.TABEXT, 0) THEN 'draw'
          WHEN NOT (${withPenaltiesSql}) THEN 'draw'
          WHEN COALESCE(${r}.TABDOM, 0) > COALESCE(${r}.TABEXT, 0) THEN 'dom-win'
          ELSE 'ext-win'
        END)`;
}

/**
 * SQL expression of teamResult: 'V' | 'N' | 'D' for the club designated by `isHomeSql`
 * (SQL boolean, e.g. `r.DOMICILE = ?`, evaluated once: one bound parameter at most).
 */
export function teamResultSql(rencoAlias: string, isHomeSql: string, withPenaltiesSql?: string): string {
  const outcome = matchOutcomeSql(rencoAlias, withPenaltiesSql);
  return `(CASE ${outcome}
          WHEN 'both-loss' THEN 'D'
          WHEN 'draw' THEN 'N'
          ELSE CASE WHEN (${outcome} = 'dom-win') = (${isHomeSql}) THEN 'V' ELSE 'D' END
        END)`;
}

/** teamResultSql for a counted match (countedMatchSql), NULL otherwise (upcoming, programmed, ignored). */
export function countedTeamResultSql(rencoAlias: string, isHomeSql: string, withPenaltiesSql?: string): string {
  return `(CASE WHEN ${countedMatchSql(rencoAlias)} THEN ${teamResultSql(rencoAlias, isHomeSql, withPenaltiesSql)} END)`;
}
