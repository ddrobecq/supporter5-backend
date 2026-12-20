/**
 * Finished match, for tour / duel / final completion: played (ETAT 3) or not played but decided by the
 * administration (ETAT 4 with READMIN 1..4). ETAT 4 without decision is not finished (ignored).
 * `prefix` = RENCO alias with its dot (e.g. 'r.'), '' for an unaliased RENCO.
 */
export function finishedMatchSql(prefix = ''): string {
  return `(COALESCE(${prefix}"ETAT", 0) = 3 OR (COALESCE(${prefix}"ETAT", 0) = 4 AND COALESCE(${prefix}"READMIN", 0) BETWEEN 1 AND 4))`;
}
