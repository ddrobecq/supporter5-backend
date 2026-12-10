/**
 * Read-only check of the competition tableau against the reference competitions of the spec
 * (docs/superpowers/specs/2026-12-10-competition-tableau-design.md). Uses the app DB config (SQLITE_DB_PATH).
 * Usage: npm run check:tableau
 */
import { dbAll } from '../src/config/database'
import { getCompetitionTableau } from '../src/services/tableau/tableau.service'
import type { CompetitionTableau } from '../src/services/tableau/tableau.service'
import type { LanesStage, LeagueStage, Stage } from '../src/services/tableau/tableauStages'
import type { TreeStage } from '../src/services/tableau/tableauTrees'

interface Reference {
  nom: string
  saison: string
  check: (t: CompetitionTableau) => string | null
}

const kinds = (t: CompetitionTableau): string => t.stages.map((s) => s.kind).join(',')
const noIssue = (t: CompetitionTableau): string | null => (t.issues.length === 0 ? null : `${t.issues.length} incoherence(s): ${t.issues.map((i) => i.text).join(' | ')}`)
const firstOf = (...checks: (string | null)[]): string | null => checks.find((c) => c !== null) ?? null
const isTree = (s: Stage | undefined): s is TreeStage => s?.kind === 'tree'
const isLeague = (s: Stage | undefined): s is LeagueStage => s?.kind === 'league'
const isLanes = (s: Stage | undefined): s is LanesStage => s?.kind === 'lanes'

const REFERENCES: Reference[] = [
  {
    nom: 'Coupe du Monde',
    saison: '2022-2023',
    check: (t) => {
      const tree = t.stages.find(isTree)
      if (!tree) return `aucun arbre (etapes: ${kinds(t)})`
      return firstOf(
        tree.centered ? null : 'arbre non centre',
        tree.rounds.length === 4 ? null : `${tree.rounds.length} tours au lieu de 4`,
        tree.third ? null : 'pas de match pour la 3e place',
        noIssue(t),
      )
    },
  },
  {
    nom: 'Ligue des Nations UEFA',
    saison: '2024-2025',
    check: (t) => {
      const lanes = t.stages.find(isLanes)
      if (!lanes) return `aucune etape lanes (etapes: ${kinds(t)})`
      const barrages = lanes.lanes.filter((l) => l.barrage !== null).length
      return firstOf(
        lanes.lanes.length === 4 ? null : `${lanes.lanes.length} couloirs au lieu de 4`,
        barrages === 3 ? null : `${barrages} barrages au lieu de 3`,
        lanes.lanes[0].finalTree ? null : 'pas de phase finale sous la Ligue A',
        noIssue(t),
      )
    },
  },
  {
    nom: 'UEFA Champions League',
    saison: '2024-2025',
    check: (t) => {
      const [pre, league, tree] = t.stages
      if (!isTree(pre) || !isLeague(league) || !isTree(tree)) return `etapes ${kinds(t)} au lieu de tree,league,tree`
      return firstOf(
        pre.roots.length === 7 ? null : `${pre.roots.length} racines au lieu de 7`,
        league.zones.length === 3 ? null : `${league.zones.length} zones au lieu de 3`,
        tree.centered ? null : 'arbre final non centre',
        noIssue(t),
      )
    },
  },
  {
    nom: 'Coupe de France',
    saison: '2024-2025',
    check: (t) => {
      const [tree] = t.stages
      if (t.stages.length !== 1 || !isTree(tree)) return `etapes ${kinds(t)} au lieu d'un seul arbre`
      const origins = JSON.stringify(t.stages).match(/"origin":"[^"]+"/g)
      return firstOf(
        tree.centered ? null : 'arbre non centre',
        tree.rounds.length === 6 ? null : `${tree.rounds.length} tours au lieu de 6`,
        origins ? `origine non nulle: ${origins[0]}` : null,
        noIssue(t),
      )
    },
  },
  {
    nom: 'Ligue des Champions',
    saison: '2000-2001',
    check: (t) => firstOf(kinds(t) === 'tree,league,league,tree' ? null : `etapes ${kinds(t)} au lieu de tree,league,league,tree`, noIssue(t)),
  },
  {
    nom: 'Copa America',
    saison: '1991-1992',
    check: (t) => {
      const last = t.stages[1]
      return firstOf(
        kinds(t) === 'league,league' ? null : `etapes ${kinds(t)} au lieu de league,league`,
        isLeague(last) && last.winner?.name === 'Argentine' ? null : `vainqueur ${isLeague(last) ? (last.winner?.name ?? 'aucun') : '?'} au lieu de Argentine`,
      )
    },
  },
  {
    nom: 'Coupe de France',
    saison: '1977-1978',
    check: (t) => {
      if (t.issues.length !== 1) return `${t.issues.length} incoherence(s) au lieu de 1: ${t.issues.map((i) => i.text).join(' | ')}`
      const text = t.issues[0].text
      return text.includes('Sochaux') && text.includes('Marseille') ? null : `incoherence sans Sochaux/Marseille: ${text}`
    },
  },
]

async function main(): Promise<void> {
  let ok = 0
  for (const ref of REFERENCES) {
    const label = `${ref.nom} ${ref.saison}`
    const rows = await dbAll<{ id: number }>('SELECT COCLEUNIK AS id FROM COMPET WHERE NOM = ? AND SAISON = ?', [ref.nom, ref.saison])
    if (rows.length !== 1) {
      console.error(`ECART ${label}: ${rows.length} competition(s) trouvee(s) au lieu de 1`)
      process.exit(1)
    }
    const tableau = await getCompetitionTableau(rows[0].id)
    const problem = tableau ? ref.check(tableau) : 'tableau introuvable'
    if (problem) {
      console.error(`ECART ${label} (id ${rows[0].id}): ${problem}`)
      process.exit(1)
    }
    ok++
    console.log(`OK ${label} (id ${rows[0].id}): ${tableau ? kinds(tableau) : ''}`)
  }
  console.log(`${ok}/${REFERENCES.length} OK`)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
