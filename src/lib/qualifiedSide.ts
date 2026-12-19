/**
 * 1 when `clubExpr` is the single PAClassement = 1 of its PARTICIP group in the eliminatory tour `tourExpr`
 * (TOURDEF.TDTYPETOUR = 2), 0 otherwise (league tour, no single 1st, unknown club).
 * The rank may be provisional (duel not completed yet): the flag only tells who is ahead right now.
 * Correlated EXISTS on the indexes PARTICIP(TUCLEUNIK, IDCLUB) and PARTICIP(TUCLEUNIK, GROUPE, PAClassement):
 * no extra row, no alias conflict with the calling query.
 */
export function qualifiedSideSql(tourExpr: string, clubExpr: string): string {
  return `CASE WHEN COALESCE(${clubExpr}, '') <> '' AND EXISTS (
          SELECT 1 FROM PARTICIP qs_p
          INNER JOIN TOUR qs_t ON qs_t.TUCLEUNIK = qs_p.TUCLEUNIK
          INNER JOIN TOURDEF qs_td ON qs_td.TDCLEUNIK = qs_t.TDCLEUNIK
          WHERE qs_p.TUCLEUNIK = ${tourExpr}
            AND qs_p.IDCLUB = ${clubExpr}
            AND qs_p.PAClassement = 1
            AND qs_td.TDTYPETOUR = 2
            AND NOT EXISTS (
              SELECT 1 FROM PARTICIP qs_o
              WHERE qs_o.TUCLEUNIK = qs_p.TUCLEUNIK
                AND qs_o.GROUPE IS qs_p.GROUPE
                AND qs_o.PAClassement = 1
                AND qs_o.PACLEUNIK <> qs_p.PACLEUNIK
            )
        ) THEN 1 ELSE 0 END`;
}
