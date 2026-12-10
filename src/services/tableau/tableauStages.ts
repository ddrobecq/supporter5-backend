import { IssueCollector, buildTreeStage } from './tableauTrees'
import type { TieView, TreeContext, TreeStage } from './tableauTrees'
import type { LoadedTour, RawQualif } from './tableauTypes'

export interface LeagueRow {
  rang: number
  clubId: string
  clubName: string
  pts: number
  diff: number
  qualif: { abrege: string; libelle: string; couleur: string | null } | null
  origin: string | null
}

export interface LeagueStage {
  kind: 'league'
  tourId: number
  title: string
  groups: { name: string; rows: LeagueRow[] }[]
  zones: { min: number; max: number; abrege: string; libelle: string; couleur: string | null }[]
  final: boolean
  winner: { id: string; name: string } | null
}

export interface LanesStage {
  kind: 'lanes'
  lanes: {
    league: LeagueStage
    finalTree: TreeStage | null
    barrage: { title: string; between: [string, string]; ties: TieView[] } | null
  }[]
}

export type Stage = LeagueStage | TreeStage | LanesStage

const NO_DATE = '9999'

const qualifOf = (tour: LoadedTour, rang: number): RawQualif | undefined => tour.qualif.find((q) => q.mn <= rang && rang <= q.mx)

/**
 * Origin label of a club entering `tour`: only when its latest previous tour is a league
 * (e.g. "1er C", "3e A2", "5e Ph. ligue"); null otherwise. Flags a type 5 (eliminated) zone
 * the club came out of. `names` is only used to word that issue.
 */
export function leagueOrigin(
  all: LoadedTour[],
  tour: LoadedTour,
  clubId: string,
  issues: IssueCollector,
  names: Map<string, string> = new Map(),
): string | null {
  const earlier = all.filter((t) => t !== tour && t.last < tour.first).sort((x, y) => x.last.localeCompare(y.last))
  for (let i = earlier.length - 1; i >= 0; i--) {
    const t = earlier[i]
    if (!t.clubs.has(clubId)) continue
    if (t.type !== 1) return null
    const p = t.part.find((x) => x.club === clubId)
    if (!p) return null
    const group = p.groupe.replace('Groupe ', '')
    const lg = t.nom.startsWith('Ligue ') ? t.nom.slice('Ligue '.length) : ''
    const rk = `${p.rang}${p.rang === 1 ? 'er' : 'e'}`
    const q = qualifOf(t, p.rang)
    if (q && q.type === 5) {
      issues.add(
        `${names.get(clubId) ?? clubId} joue « ${tour.nom} » alors qu'il a fini ${rk} (${q.libelle}) en « ${t.nom} ».`,
        undefined,
        { tourId: tour.id, clubId },
      )
    }
    if (group) return `${rk} ${lg}${group}`
    return `${rk} ${t.nom.toLowerCase().includes('phase') ? 'Ph. ligue' : t.nom}`
  }
  return null
}

function buildLeagueStage(tour: LoadedTour, ctx: TreeContext): LeagueStage {
  const name = (id: string): string => ctx.names.get(id) ?? id
  const byGroup = new Map<string, LoadedTour['part']>()
  for (const p of tour.part) {
    if (!p.club) continue
    const list = byGroup.get(p.groupe)
    if (list) list.push(p)
    else byGroup.set(p.groupe, [p])
  }
  const groups = [...byGroup.keys()].sort().map((g) => ({
    name: g || tour.nom,
    rows: [...(byGroup.get(g) ?? [])]
      .sort((x, y) => x.rang - y.rang)
      .map((p): LeagueRow => {
        const q = qualifOf(tour, p.rang)
        return {
          rang: p.rang,
          clubId: p.club,
          clubName: name(p.club),
          pts: p.pts,
          diff: p.diff,
          qualif: q ? { abrege: q.abrege, libelle: q.libelle, couleur: q.couleur } : null,
          origin: ctx.leagueOrigin(tour, p.club),
        }
      }),
  }))
  const top = tour.final ? tour.part.find((p) => p.club && p.rang === 1) : undefined
  return {
    kind: 'league',
    tourId: tour.id,
    title: tour.nom,
    groups,
    zones: [...tour.qualif]
      .sort((x, y) => x.mn - y.mn)
      .map((q) => ({ min: q.mn, max: q.mx, abrege: q.abrege, libelle: q.libelle, couleur: q.couleur })),
    final: tour.final,
    winner: top ? { id: top.club, name: name(top.club) } : null,
  }
}

const overlaps = (a: LoadedTour, b: LoadedTour): boolean => a.first <= b.last && b.first <= a.last
const disjoint = (a: LoadedTour, b: LoadedTour): boolean => [...a.clubs].every((c) => !b.clubs.has(c))

/** Parallel leagues: overlapping periods and pairwise disjoint club sets, grown from `seed`. */
function laneCluster(seed: LoadedTour, leagues: LoadedTour[], consumed: Set<LoadedTour>): LoadedTour[] {
  const cluster = [seed]
  if (seed.first === NO_DATE) return cluster
  for (const u of leagues) {
    if (u === seed || consumed.has(u) || u.first === NO_DATE) continue
    if (cluster.some((c) => overlaps(c, u)) && cluster.every((c) => disjoint(c, u))) cluster.push(u)
  }
  return cluster
}

export function buildStages(tours: LoadedTour[], names: Map<string, string>, issues: IssueCollector): Stage[] {
  const ts = tours.filter((t) => t.matches.length > 0 || t.part.length > 0)
  const ctx: TreeContext = {
    all: ts,
    names,
    issues,
    leagueOrigin: (tour, clubId) => leagueOrigin(ts, tour, clubId, issues, names),
  }
  const leagues = ts.filter((t) => t.type === 1)
  const consumed = new Set<LoadedTour>()
  const out: Stage[] = []

  const buildLanes = (rawCluster: LoadedTour[], from: number): Stage[] => {
    // Lanes follow the league rank (TU_ORDRE), not the chronology
    const cluster = [...rawCluster].sort((x, y) => x.ordre - y.ordre || x.nom.localeCompare(y.nom))
    const lanes: LanesStage['lanes'] = cluster.map((l) => ({ league: buildLeagueStage(l, ctx), finalTree: null, barrage: null }))
    const union = new Set<string>()
    for (const l of cluster) for (const c of l.clubs) union.add(c)
    const lastEnd = cluster.reduce((m, l) => (l.last > m ? l.last : m), '')
    const runs: LoadedTour[][] = cluster.map(() => [])
    const apart: LoadedTour[] = []
    for (let k = from; k < ts.length; k++) {
      const t = ts[k]
      if (consumed.has(t) || t.type !== 2 || t.first <= lastEnd) continue
      if (![...t.clubs].every((c) => union.has(c))) break
      const origins = cluster.map((l, n) => ([...t.clubs].some((c) => l.clubs.has(c)) ? n : -1)).filter((n) => n >= 0)
      if (origins.length === 0) continue
      consumed.add(t)
      if (origins.length === 1) {
        runs[origins[0]].push(t)
      } else if (origins.length === 2 && lanes[origins[0]].barrage === null) {
        const [upper, lower] = origins
        const ties = buildTreeStage([t], ctx).roots.map((r) => r.tie)
        lanes[upper].barrage = { title: t.nom, between: [lanes[upper].league.title, lanes[lower].league.title], ties }
      } else {
        apart.push(t)
      }
    }
    runs.forEach((run, n) => {
      if (run.length > 0) lanes[n].finalTree = buildTreeStage(run, ctx)
    })
    return [{ kind: 'lanes', lanes }, ...apart.map((t) => buildTreeStage([t], ctx))]
  }

  let i = 0
  while (i < ts.length) {
    const t = ts[i]
    if (consumed.has(t)) {
      i++
      continue
    }
    if (t.type === 1) {
      const cluster = laneCluster(t, leagues, consumed)
      if (cluster.length >= 2) {
        for (const l of cluster) consumed.add(l)
        out.push(...buildLanes(cluster, i + 1))
      } else {
        consumed.add(t)
        out.push(buildLeagueStage(t, ctx))
      }
      i++
      continue
    }
    let j = i
    while (j < ts.length && ts[j].type === 2 && !consumed.has(ts[j])) j++
    out.push(buildTreeStage(ts.slice(i, j), ctx))
    i = j
  }
  return out
}
