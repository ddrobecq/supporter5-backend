import test from 'node:test'
import assert from 'node:assert/strict'
import { orderTours } from '../src/services/tableau/tableauTies'
import { IssueCollector, buildTreeStage } from '../src/services/tableau/tableauTrees'
import type { TreeContext } from '../src/services/tableau/tableauTrees'
import type { LoadedTour, RawMatch, RawParticip, RawTour } from '../src/services/tableau/tableauTypes'

let nextId = 1

/** [home, away, winner (PAClassement 1) or null, played?] */
type Pair = [string, string, string | null, boolean?]

interface KoOptions {
  final?: boolean
  nbMatch?: number
}

function ko(id: number, nom: string, date: string, pairs: Pair[], opts: KoOptions = {}): RawTour {
  const matches: RawMatch[] = []
  const part: RawParticip[] = []
  pairs.forEach(([home, away, winner, played = true], i) => {
    const groupe = `Match ${i + 1}`
    matches.push({ id: nextId++, d: home, e: away, date, bd: 1, be: 0, td: null, te: null, etat: played ? 3 : 1 })
    part.push({ club: home, groupe, rang: winner === home ? 1 : winner ? 2 : 0, pts: 0, diff: 0 })
    part.push({ club: away, groupe, rang: winner === away ? 1 : winner ? 2 : 0, pts: 0, diff: 0 })
  })
  return { id, nom, ordre: id, final: opts.final ?? false, nbMatch: opts.nbMatch ?? pairs.length, type: 2, part, qualif: [], matches }
}

function ctxOf(tours: LoadedTour[], leagueOrigin: TreeContext['leagueOrigin'] = () => null): TreeContext {
  return { all: tours, names: new Map(), issues: new IssueCollector(), leagueOrigin }
}

const QF = 'Quarts de Finale'
const SF = 'Demi-finales'

function quarts(): RawTour {
  return ko(1, QF, '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C'], ['E', 'F', 'E'], ['G', 'H', 'G']])
}
function semis(): RawTour {
  return ko(2, SF, '2024-06-01', [['A', 'C', 'A'], ['E', 'G', 'E']])
}
function finale(): RawTour {
  return ko(4, 'Finale', '2024-07-02', [['A', 'E', 'A']], { final: true })
}

function fullCup(): RawTour[] {
  return [quarts(), semis(), ko(3, 'Petite finale X', '2024-07-01', [['C', 'G', 'C']]), finale()]
}

test('centered bracket rebuilt from IDCLUB', () => {
  const run = orderTours(fullCup())
  const stage = buildTreeStage(run, ctxOf(run))
  assert.equal(stage.centered, true)
  assert.equal(stage.final, true)
  assert.equal(stage.roots.length, 1)
  const root = stage.roots[0]
  assert.equal(root.tie.tourId, 4)
  const semiOfLine0 = root.kids[0]
  assert.ok(semiOfLine0)
  assert.ok(semiOfLine0.tie.lines.some((l) => l.clubId === root.tie.lines[0].clubId))
  assert.equal(semiOfLine0.tie.tourId, 2)
  for (const kid of root.kids) {
    assert.ok(kid)
    assert.equal(kid.kids[0]?.tie.tourId, 1)
    assert.equal(kid.kids[1]?.tie.tourId, 1)
  }
  assert.equal(root.kids[0]?.kids[0]?.tie.lines[0].clubId, 'A')
})

test('child tie keeps home club first when away club advances', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'B'], ['C', 'D', 'D']]),
    ko(2, SF, '2024-06-01', [['B', 'D', 'D']]),
  ])
  const stage = buildTreeStage(run, ctxOf(run))
  const root = stage.roots[0]
  assert.deepEqual(root.tie.lines.map((l) => l.clubId), ['B', 'D'])
  assert.deepEqual(root.kids[0]?.tie.lines.map((l) => l.clubId), ['A', 'B'])
  assert.deepEqual(root.kids[1]?.tie.lines.map((l) => l.clubId), ['C', 'D'])
  assert.equal(root.kids[0]?.tie.lines[1].qualified, true)
})

test('third place detected by clubs not by name', () => {
  const run = orderTours(fullCup())
  const stage = buildTreeStage(run, ctxOf(run))
  assert.ok(stage.third)
  assert.deepEqual(stage.third.lines.map((l) => l.clubId).sort(), ['C', 'G'])
  assert.deepEqual(stage.rounds.map((r) => r.nom), [QF, SF, 'Finale'])
})

test('winner of final', () => {
  const run = orderTours(fullCup())
  const stage = buildTreeStage(run, ctxOf(run))
  assert.deepEqual(stage.winner, { id: 'A', name: 'A' })
  assert.equal(stage.roots[0].tie.lines[0].qualified, true)
  assert.equal(stage.roots[0].tie.lines[1].qualified, false)
})

test('direct entry has no kid', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C'], ['E', 'F', 'E']]),
    semis(),
  ])
  const ctx = ctxOf(run)
  const stage = buildTreeStage(run, ctx)
  const semiEG = stage.roots.find((r) => r.tie.lines.some((l) => l.clubId === 'G'))
  assert.ok(semiEG)
  const gIdx = semiEG.tie.lines[0].clubId === 'G' ? 0 : 1
  assert.equal(semiEG.kids[gIdx], null)
  assert.ok(semiEG.kids[1 - gIdx])
  assert.deepEqual(ctx.issues.items, [])
})

test('eliminated club playing next round', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C']]),
    ko(2, SF, '2024-06-01', [['B', 'C', 'C']]),
  ])
  const ctx = ctxOf(run)
  const stage = buildTreeStage(run, ctx)
  const text = "B joue « Demi-finales » alors qu'il a été éliminé en « Quarts de Finale » par A."
  assert.ok(ctx.issues.items.some((i) => i.text === text))
  const root = stage.roots[0]
  assert.equal(root.kids[0]?.tie.hasIssue, true)
  assert.equal(root.tie.lines[0].issue, text)
  assert.equal(root.tie.lines[1].issue, null)
})

test('qualifié non renseigné', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', null]]),
    ko(2, SF, '2024-06-01', [['A', 'C', 'A']]),
  ])
  const ctx = ctxOf(run)
  const stage = buildTreeStage(run, ctx)
  assert.deepEqual(ctx.issues.items.map((i) => i.text), [
    'Qualifié non renseigné : A – B en « Quarts de Finale » (aucun PAClassement = 1).',
  ])
  assert.equal(stage.roots[0].kids[0]?.tie.hasIssue, true)
})

test('club in two ties of same round', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'A']]),
    ko(2, SF, '2024-06-01', [['A', 'C', 'A'], ['A', 'D', 'A']]),
  ])
  const ctx = ctxOf(run)
  buildTreeStage(run, ctx)
  const text = 'A apparaît dans deux confrontations de « Demi-finales ».'
  assert.deepEqual(ctx.issues.items.map((i) => i.text), [text, text])
  assert.equal(new Set(ctx.issues.items.map((i) => i.tieKey)).size, 2)
})

function orphanScenario(nbSemis: number): { run: LoadedTour[]; ctx: TreeContext } {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C']]),
    ko(2, SF, '2024-06-01', [['C', 'E', 'C']], { nbMatch: nbSemis }),
  ])
  return { run, ctx: ctxOf(run) }
}

test('orphan only flagged when next round complete', () => {
  const incomplete = orphanScenario(2)
  const s1 = buildTreeStage(incomplete.run, incomplete.ctx)
  assert.equal(s1.outside.length, 1)
  assert.equal(s1.outside[0].tourNom, QF)
  assert.deepEqual(s1.outside[0].ties[0].lines.map((l) => l.clubId), ['A', 'B'])
  assert.deepEqual(incomplete.ctx.issues.items, [])

  const complete = orphanScenario(1)
  const s2 = buildTreeStage(complete.run, complete.ctx)
  assert.equal(s2.outside.length, 1)
  assert.deepEqual(complete.ctx.issues.items.map((i) => i.text), [
    "A gagne en « Quarts de Finale » (A – B) mais n'apparaît pas au tour suivant.",
  ])
  assert.equal(s2.outside[0].ties[0].hasIssue, true)
})

test('forest when run does not end on final tour', () => {
  const run = orderTours([
    ko(1, 'Préliminaire 1', '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C']]),
    ko(2, 'Préliminaire 2', '2024-06-01', [['A', 'E', 'A'], ['C', 'F', 'F']]),
    ko(3, 'Préliminaire 3', '2024-07-01', [['A', 'G', 'A'], ['F', 'H', 'F']]),
  ])
  const stage = buildTreeStage(run, ctxOf(run))
  assert.equal(stage.centered, false)
  assert.equal(stage.final, false)
  assert.equal(stage.winner, null)
  assert.equal(stage.roots.length, 2)
  assert.equal(stage.rounds.length, 3)
})

test('in-progress competition', () => {
  const emptyFinal: RawTour = { ...ko(4, 'Finale', '2024-07-02', [], { final: true, nbMatch: 1 }) }
  const run = orderTours([quarts(), semis(), emptyFinal])
  const stage = buildTreeStage(run, ctxOf(run))
  assert.equal(stage.centered, false)
  assert.equal(stage.final, false)
  assert.equal(stage.roots.length, 2)
  assert.equal(stage.winner, null)
  assert.deepEqual(stage.rounds.map((r) => r.nom), [QF, SF])
})

test('origin only where no kid', () => {
  const run = orderTours([
    ko(1, QF, '2024-05-01', [['A', 'B', 'A'], ['C', 'D', 'C'], ['E', 'F', 'E']]),
    semis(),
  ])
  const stage = buildTreeStage(run, ctxOf(run, (tour, clubId) => `LO:${tour.id}:${clubId}`))
  const semiEG = stage.roots.find((r) => r.tie.lines.some((l) => l.clubId === 'G'))
  assert.ok(semiEG)
  for (const [i, line] of semiEG.tie.lines.entries()) {
    if (semiEG.kids[i] === null) assert.equal(line.origin, `LO:2:${line.clubId}`)
    else assert.equal(line.origin, null)
  }
  const qf = semiEG.kids.find((k) => k !== null)
  assert.ok(qf)
  assert.ok(qf.tie.lines.every((l) => l.origin === `LO:1:${l.clubId}`))
})

test('qualifié non renseigné on the final tour (root)', () => {
  const run = orderTours([ko(1, 'Finale', '2024-07-01', [['A', 'B', null]], { final: true })])
  const ctx = ctxOf(run)
  buildTreeStage(run, ctx)
  assert.deepEqual(ctx.issues.items.map((i) => i.text), [
    'Qualifié non renseigné : A – B en « Finale » (aucun PAClassement = 1).',
  ])
})

test('played pair without PARTICIP group gets its own text', () => {
  const tour = ko(1, 'Finale', '2024-07-01', [['A', 'B', null]], { final: true })
  const run = orderTours([{ ...tour, part: [] }])
  const ctx = ctxOf(run)
  buildTreeStage(run, ctx)
  assert.deepEqual(ctx.issues.items.map((i) => i.text), ['Confrontation sans groupe PARTICIP : A – B en « Finale ».'])
})

test('same text raised for two ties keeps one issue entry per tieKey', () => {
  const issues = new IssueCollector()
  issues.add('X apparaît dans deux confrontations', 'a:1')
  issues.add('X apparaît dans deux confrontations', 'b:2')
  issues.add('X apparaît dans deux confrontations', 'b:2')
  assert.deepEqual(issues.items.map((i) => i.tieKey), ['a:1', 'b:2'])
  assert.ok(issues.hasTie('a:1') && issues.hasTie('b:2'))
})
