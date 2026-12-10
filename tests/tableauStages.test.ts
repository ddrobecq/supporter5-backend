import test from 'node:test'
import assert from 'node:assert/strict'
import { orderTours } from '../src/services/tableau/tableauTies'
import { IssueCollector } from '../src/services/tableau/tableauTrees'
import { buildStages, leagueOrigin } from '../src/services/tableau/tableauStages'
import type { LeagueStage, LanesStage, Stage } from '../src/services/tableau/tableauStages'
import type { RawMatch, RawParticip, RawQualif, RawTour } from '../src/services/tableau/tableauTypes'

let nextId = 1000

/** [home, away, winner (PAClassement 1) or null] */
type Pair = [string, string, string | null]

function ko(id: number, nom: string, date: string, pairs: Pair[], final = false): RawTour {
  const matches: RawMatch[] = []
  const part: RawParticip[] = []
  pairs.forEach(([home, away, winner], i) => {
    const groupe = `Match ${i + 1}`
    matches.push({ id: nextId++, d: home, e: away, date, bd: 1, be: 0, td: null, te: null, etat: 3 })
    part.push({ club: home, groupe, rang: winner === home ? 1 : 2, pts: 0, diff: 0 })
    part.push({ club: away, groupe, rang: winner === away ? 1 : 2, pts: 0, diff: 0 })
  })
  return { id, nom, ordre: id, final, nbMatch: pairs.length, type: 2, part, qualif: [], matches }
}

/** rows: [club, groupe, rang]; one match per consecutive pair of clubs of a group, dated first and last. */
function league(id: number, nom: string, first: string, last: string, rows: [string, string, number][], opts: { final?: boolean; qualif?: RawQualif[] } = {}): RawTour {
  const part: RawParticip[] = rows.map(([club, groupe, rang]) => ({ club, groupe, rang, pts: 10 - rang, diff: 5 - rang }))
  const clubs = rows.map((r) => r[0])
  const matches: RawMatch[] = [first, last].map((date, i) => ({
    id: nextId++, d: clubs[i % clubs.length], e: clubs[(i + 1) % clubs.length], date, bd: 1, be: 1, td: null, te: null, etat: 3,
  }))
  return { id, nom, ordre: id, final: opts.final ?? false, nbMatch: 2, type: 1, part, qualif: opts.qualif ?? [], matches }
}

const names = new Map([['A1', 'Alpha'], ['E1', 'Echo']])

function stagesOf(tours: RawTour[]): { stages: Stage[]; issues: IssueCollector } {
  const issues = new IssueCollector()
  return { stages: buildStages(orderTours(tours), names, issues), issues }
}

test('stage sequence E,E,L,L,KO-final', () => {
  const { stages } = stagesOf([
    ko(1, 'Tour 1', '2024-07-01', [['P1', 'P2', 'P1'], ['P3', 'P4', 'P3']]),
    ko(2, 'Tour 2', '2024-07-15', [['P1', 'P3', 'P1']]),
    league(3, 'Phase de Ligue', '2024-09-01', '2024-12-01', [['P1', '', 1], ['L2', '', 2]]),
    league(4, 'Phase de Ligue 2', '2025-01-10', '2025-02-01', [['P1', '', 1], ['L2', '', 2]]),
    ko(5, 'Finale', '2025-05-01', [['P1', 'L2', 'P1']], true),
  ])
  assert.deepEqual(stages.map((s) => s.kind), ['tree', 'league', 'league', 'tree'])
  const first = stages[0]
  assert.ok(first.kind === 'tree')
  assert.equal(first.centered, false)
  assert.equal(first.title, 'Tours préliminaires')
  const last = stages[3]
  assert.ok(last.kind === 'tree')
  assert.equal(last.centered, true)
  assert.equal(last.title, 'Phase finale')
})

test('league origin labels', () => {
  const all = orderTours([
    league(1, '1er Tour', '2024-01-01', '2024-02-01', [['C1', 'Groupe C', 1], ['C2', 'Groupe C', 2]]),
    league(2, 'Ligue A', '2024-03-01', '2024-04-01', [['C3', 'Groupe 2', 3], ['C4', 'Groupe 2', 4]]),
    league(3, 'Phase de Ligue', '2024-05-01', '2024-06-01', [['C5', '', 5], ['C6', '', 6]]),
    ko(4, 'Barrage', '2024-02-15', [['K1', 'K2', 'K1']]),
    ko(5, 'Suite', '2024-08-01', [['K1', 'C1', 'K1']]),
  ])
  const issues = new IssueCollector()
  const at = (id: number): (typeof all)[number] => all.find((t) => t.id === id) as (typeof all)[number]
  assert.equal(leagueOrigin(all, at(5), 'C1', issues), '1er C')
  assert.equal(leagueOrigin(all, at(5), 'C3', issues), '3e A2')
  assert.equal(leagueOrigin(all, at(5), 'C5', issues), '5e Ph. ligue')
  assert.equal(leagueOrigin(all, at(5), 'K1', issues), null)
})

test('origin also on second group phase rows', () => {
  const { stages } = stagesOf([
    league(1, '1er Tour', '2024-01-01', '2024-02-01', [['C1', 'Groupe C', 1], ['C2', 'Groupe C', 2]]),
    league(2, '2e Tour', '2024-03-01', '2024-04-01', [['C1', 'Groupe D', 1], ['C2', 'Groupe D', 2]]),
  ])
  const second = stages[1] as LeagueStage
  assert.equal(second.groups[0].rows[0].origin, '1er C')
  assert.equal((stages[0] as LeagueStage).groups[0].rows[0].origin, null)
})

test('type-5 zone continuing is an issue', () => {
  const zone = (type: number): RawQualif[] => [{ mn: 4, mx: 4, type, abrege: 'E', libelle: 'Éliminé', couleur: '#ff0000' }]
  const build = (type: number): IssueCollector => stagesOf([
    league(1, 'Ligue A', '2024-01-01', '2024-02-01', [['X1', '', 1], ['A1', '', 4]], { qualif: zone(type) }),
    ko(2, 'Barrage', '2024-03-01', [['A1', 'X1', 'A1']]),
  ]).issues
  assert.deepEqual(build(5).items.map((i) => i.text), ["Alpha joue « Barrage » alors qu'il a fini 4e (Éliminé) en « Ligue A »."])
  assert.equal(build(4).items.length, 0)
})

test('final league winner', () => {
  const { stages } = stagesOf([
    league(1, 'Championnat', '2024-01-01', '2024-05-01', [['A1', '', 2], ['E1', '', 1]], { final: true }),
  ])
  const l = stages[0] as LeagueStage
  assert.equal(l.final, true)
  assert.deepEqual(l.winner, { id: 'E1', name: 'Echo' })
})

test('isolated knockout tour without final', () => {
  const { stages } = stagesOf([
    league(1, 'Championnat', '2024-01-01', '2024-05-01', [['A1', '', 1], ['E1', '', 2]]),
    ko(2, 'Barrage', '2024-06-01', [['E1', 'Z1', 'E1']]),
  ])
  assert.deepEqual(stages.map((s) => s.kind), ['league', 'tree'])
  const t = stages[1]
  assert.ok(t.kind === 'tree')
  assert.equal(t.centered, false)
  assert.equal(t.roots.length, 1)
  assert.equal(t.final, false)
  assert.equal(t.winner, null)
})

test('parallel leagues become lanes', () => {
  const { stages } = stagesOf([
    league(1, 'Ligue A', '2024-09-01', '2024-11-01', [['A1', '', 1], ['A2', '', 2], ['A3', '', 3], ['A4', '', 4]]),
    league(2, 'Ligue B', '2024-09-02', '2024-11-02', [['B1', '', 1], ['B2', '', 2], ['B3', '', 3], ['B4', '', 4]]),
    ko(3, 'Barrages A-B', '2025-03-01', [['A4', 'B1', 'B1']]),
    ko(4, 'Finale', '2025-06-01', [['A1', 'A2', 'A1']], true),
  ])
  assert.deepEqual(stages.map((s) => s.kind), ['lanes'])
  const lanes = (stages[0] as LanesStage).lanes
  assert.equal(lanes.length, 2)
  assert.equal(lanes[0].league.title, 'Ligue A')
  assert.equal(lanes[0].finalTree?.centered, true)
  assert.deepEqual(lanes[0].barrage?.between, ['Ligue A', 'Ligue B'])
  assert.equal(lanes[0].barrage?.ties.length, 1)
  assert.equal(lanes[1].barrage, null)
  assert.equal(lanes[1].finalTree, null)
})

test('league-only and empty competitions', () => {
  const { stages } = stagesOf([league(1, 'Ligue', '2024-01-01', '2024-05-01', [['A1', '', 1], ['E1', '', 2]])])
  assert.deepEqual(stages.map((s) => s.kind), ['league'])
  assert.deepEqual(stagesOf([]).stages, [])
})

function lane(id: number, nom: string, first: string, prefix: string): RawTour {
  return league(id, nom, first, '2024-11-10', [[`${prefix}1`, '', 1], [`${prefix}2`, '', 2], [`${prefix}3`, '', 3]])
}

test('lanes follow league order, not chronology', () => {
  const { stages } = stagesOf([
    lane(1, 'Ligue A', '2024-09-05', 'A'),
    lane(3, 'Ligue B', '2024-09-06', 'B'),
    lane(5, 'Ligue C', '2024-09-05', 'C'),
    ko(7, 'Barrages Ligue B-Ligue C', '2025-03-20', [['B3', 'C1', 'C1']]),
    ko(8, 'Barrages Ligue A-Ligue B', '2025-03-21', [['A3', 'B1', 'A3']]),
  ])
  assert.deepEqual(stages.map((s) => s.kind), ['lanes'])
  const lanes = (stages[0] as LanesStage).lanes
  assert.deepEqual(lanes.map((l) => l.league.title), ['Ligue A', 'Ligue B', 'Ligue C'])
  assert.deepEqual(lanes[0].barrage?.between, ['Ligue A', 'Ligue B'])
  assert.deepEqual(lanes[1].barrage?.between, ['Ligue B', 'Ligue C'])
  assert.equal(lanes[2].barrage, null)
})

test('barrage whose lane is already taken becomes its own tree stage', () => {
  const { stages } = stagesOf([
    lane(1, 'Ligue A', '2024-09-05', 'A'),
    lane(3, 'Ligue B', '2024-09-06', 'B'),
    ko(7, 'Barrage 1', '2025-03-20', [['A3', 'B1', 'A3']]),
    ko(8, 'Barrage 2', '2025-03-21', [['A2', 'B2', 'A2']]),
  ])
  assert.deepEqual(stages.map((s) => s.kind), ['lanes', 'tree'])
  const lanes = (stages[0] as LanesStage).lanes
  assert.equal(lanes[0].barrage?.title, 'Barrage 1')
  const tree = stages[1]
  assert.ok(tree.kind === 'tree')
  assert.equal(tree.rounds[0].nom, 'Barrage 2')
})
