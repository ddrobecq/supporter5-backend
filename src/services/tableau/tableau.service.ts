import { dbAll, dbGet } from '../../config/database'
import { getSupportedClubIdFromEnv } from '../../lib/supportedClub'
import { IssueCollector } from './tableauTrees'
import type { Issue } from './tableauTrees'
import { buildStages } from './tableauStages'
import type { Stage } from './tableauStages'
import { orderTours } from './tableauTies'
import type { RawMatch, RawParticip, RawQualif, RawTour } from './tableauTypes'

export interface CompetitionTableau {
  competition: { id: number; nom: string; saison: string; idEpreuve: number }
  supportedClubId: string
  stages: Stage[]
  issues: Issue[]
}

interface CompetRow { id: number; nom: string; saison: string; idEpreuve: number }
interface TourRow { id: number; nom: string; ordre: number; final: number; nbMatch: number; type: number; allerRetour: number | null }
interface PartRow extends RawParticip { tourId: number }
interface QualifRow extends RawQualif { tourId: number }
interface MatchRow extends RawMatch { tourId: number }

function pushTo<T>(map: Map<number, T[]>, key: number, value: T): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** Tableau (stages) of a competition, or null when the competition does not exist. 6 queries, none per club or per tour. */
export async function getCompetitionTableau(id: number): Promise<CompetitionTableau | null> {
  const compet = await dbGet<CompetRow>(
    'SELECT COCLEUNIK AS id, NOM AS nom, SAISON AS saison, IDEPREUVE AS idEpreuve FROM COMPET WHERE COCLEUNIK = ?',
    [id],
  )
  if (!compet) return null

  const tourRows = await dbAll<TourRow>(
    `SELECT t.TUCLEUNIK AS id, t.NOM AS nom, t.TU_ORDRE AS ordre, t.TU_FINAL AS final, t.NB_MATCH AS nbMatch, d.TDTYPETOUR AS type,
            d.ALLER_RETOUR AS allerRetour
       FROM TOUR t JOIN TOURDEF d ON d.TDCLEUNIK = t.TDCLEUNIK
      WHERE t.COCLEUNIK = ?`,
    [id],
  )
  const partRows = await dbAll<PartRow>(
    `SELECT p.TUCLEUNIK AS tourId, p.IDCLUB AS club, COALESCE(p.GROUPE, '') AS groupe,
            COALESCE(p.PAClassement, 0) AS rang, COALESCE(p.PANbPoints, 0) AS pts, COALESCE(p.PADiff, 0) AS diff
       FROM PARTICIP p JOIN TOUR t ON t.TUCLEUNIK = p.TUCLEUNIK
      WHERE t.COCLEUNIK = ? AND p.IDCLUB IS NOT NULL AND TRIM(p.IDCLUB) <> ''`,
    [id],
  )
  const qualifRows = await dbAll<QualifRow>(
    `SELECT q.TUCLEUNIK AS tourId, q.CLASS_MinRang AS mn, q.CLASS_MaxRang AS mx, q.CLASS_Type AS type,
            COALESCE(q.CLASS_Abrege, '') AS abrege, COALESCE(q.CLASS_Libelle, '') AS libelle, q.CLASS_Couleur AS couleur
       FROM Qualif q JOIN TOUR t ON t.TUCLEUNIK = q.TUCLEUNIK
      WHERE t.COCLEUNIK = ?`,
    [id],
  )
  const matchRows = await dbAll<MatchRow>(
    `SELECT r.TUCLEUNIK AS tourId, r.RECLEUNIK AS id, r.DOMICILE AS d, r.EXTERIEUR AS e, COALESCE(r.DATE, '') AS date,
            COALESCE(r.BUTDOM, 0) AS bd, COALESCE(r.BUTEXT, 0) AS be, r.TABDOM AS td, r.TABEXT AS te, COALESCE(r.ETAT, 0) AS etat,
            COALESCE(r.READMIN, 0) AS readmin
       FROM RENCO r JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK
      WHERE t.COCLEUNIK = ?
      ORDER BY r.DATE, r.HEURE`,
    [id],
  )
  const clubRows = await dbAll<{ id: string; nom: string }>(
    `SELECT c.IDCLUB AS id, c.CLUB AS nom FROM CLUB c
      WHERE c.IDCLUB IN (
        SELECT p.IDCLUB FROM PARTICIP p JOIN TOUR t ON t.TUCLEUNIK = p.TUCLEUNIK WHERE t.COCLEUNIK = ?
        UNION SELECT r.DOMICILE FROM RENCO r JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK WHERE t.COCLEUNIK = ?
        UNION SELECT r.EXTERIEUR FROM RENCO r JOIN TOUR t ON t.TUCLEUNIK = r.TUCLEUNIK WHERE t.COCLEUNIK = ?)`,
    [id, id, id],
  )

  const parts = new Map<number, RawParticip[]>()
  for (const { tourId, ...p } of partRows) pushTo(parts, tourId, p)
  const qualifs = new Map<number, RawQualif[]>()
  for (const { tourId, ...q } of qualifRows) pushTo(qualifs, tourId, q)
  const matches = new Map<number, RawMatch[]>()
  for (const { tourId, ...m } of matchRows) pushTo(matches, tourId, m)

  const tours: RawTour[] = tourRows.map((t) => ({
    id: t.id,
    nom: t.nom ?? '',
    ordre: t.ordre ?? 0,
    final: t.final !== 0 && t.final !== null,
    nbMatch: t.nbMatch ?? 0,
    type: t.type === 1 ? 1 : 2,
    allerRetour: Number(t.allerRetour) === 1,
    part: parts.get(t.id) ?? [],
    qualif: qualifs.get(t.id) ?? [],
    matches: matches.get(t.id) ?? [],
  }))

  const names = new Map(clubRows.map((c) => [c.id, c.nom ?? c.id]))
  const issues = new IssueCollector()
  const stages = buildStages(orderTours(tours), names, issues)
  return {
    competition: { id: compet.id, nom: compet.nom, saison: compet.saison, idEpreuve: compet.idEpreuve },
    supportedClubId: getSupportedClubIdFromEnv(),
    stages,
    issues: issues.items,
  }
}
