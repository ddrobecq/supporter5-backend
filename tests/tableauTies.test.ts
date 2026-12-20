import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTies, orderTours } from '../src/services/tableau/tableauTies'
import type { RawMatch, RawParticip, RawTour } from '../src/services/tableau/tableauTypes'

let nextId = 1
function match(d: string, e: string, date: string, bd: number, be: number, extra: Partial<RawMatch> = {}): RawMatch {
  return { id: nextId++, d, e, date, bd, be, td: null, te: null, etat: 3, ...extra }
}
function part(club: string, groupe: string, rang: number): RawParticip {
  return { club, groupe, rang, pts: 0, diff: 0 }
}
function tour(id: number, ordre: number, matches: RawMatch[], parts: RawParticip[] = [], type: 1 | 2 = 2): RawTour {
  return { id, nom: `T${id}`, ordre, final: false, nbMatch: 1, type, part: parts, qualif: [], matches }
}

test('orders tours chronologically, TU_ORDRE as tie-break only', () => {
  const t1 = tour(1, 1, [match('A', 'B', '2024-11-15', 1, 0)])
  const t2 = tour(2, 2, [match('C', 'D', '2024-09-05', 1, 0)])
  assert.deepEqual(orderTours([t1, t2]).map((t) => t.id), [2, 1])
  const t3 = tour(3, 2, [match('A', 'B', '2024-10-01', 1, 0)])
  const t4 = tour(4, 1, [match('C', 'D', '2024-10-01', 1, 0)])
  assert.deepEqual(orderTours([t3, t4]).map((t) => t.id), [4, 3])
})

test('qualified club comes from PAClassement 1', () => {
  const t = tour(1, 1, [match('A', 'B', '2024-09-01', 1, 0)], [part('A', 'Match 01', 2), part('B', 'Match 01', 1)])
  const [tie] = buildTies(t)
  assert.equal(tie.winner, 'B')
  assert.equal(tie.key, '1:Match 01')
})

test('two-leg scores and tab per club', () => {
  const t = tour(1, 1, [
    match('A', 'B', '2024-09-01', 1, 0),
    match('B', 'A', '2024-09-08', 2, 1, { td: 4, te: 3 }),
  ])
  const [tie] = buildTies(t)
  assert.deepEqual(tie.legs.A, [1, 1])
  assert.deepEqual(tie.legs.B, [0, 2])
  assert.equal(tie.agg.A, 2)
  assert.equal(tie.agg.B, 2)
  assert.equal(tie.tab.B, 4)
  assert.equal(tie.tab.A, 3)
  assert.equal(tie.key, '1:A-B')
  assert.equal(tie.date, '2024-09-08')
  assert.equal(tie.lastRencontreId, t.matches[1].id)
  assert.ok(tie.played && tie.complete)
  const single = buildTies(tour(2, 1, [match('A', 'B', '2024-09-01', 1, 0)]))[0]
  assert.deepEqual(single.legs, { A: [], B: [] })
})

test('ETAT 4 excluded, ETAT 1 not counted', () => {
  const m1 = match('A', 'B', '2024-09-01', 2, 0)
  const m4 = match('B', 'A', '2024-09-08', 5, 0, { etat: 4 })
  const [tie] = buildTies(tour(1, 1, [m1, m4]))
  assert.equal(tie.agg.A, 2)
  assert.equal(tie.agg.B, 0)
  assert.equal(tie.lastRencontreId, m1.id)
  assert.equal(tie.complete, true)
  const [open] = buildTies(tour(2, 1, [match('A', 'B', '2024-09-01', 0, 0, { etat: 1 })]))
  assert.equal(open.played, false)
  assert.equal(open.complete, false)
})

test('tab 0-0 means no shoot-out', () => {
  const [tie] = buildTies(tour(1, 1, [match('A', 'B', '2024-09-01', 1, 1, { td: 0, te: 0 })]))
  assert.deepEqual(tie.tab, {})
})

test('pair with matches but no PARTICIP group still listed', () => {
  const [tie] = buildTies(tour(1, 1, [match('B', 'A', '2024-09-01', 1, 0)]))
  assert.equal(tie.winner, null)
  assert.equal(tie.a, 'B')
  assert.equal(tie.b, 'A')
})

test('malformed PARTICIP groups', () => {
  const t1 = tour(1, 1, [], [part('A', 'G1', 1)])
  assert.deepEqual(buildTies(t1), [])
  const t3 = tour(2, 1, [], [part('A', 'G1', 1), part('B', 'G1', 2), part('C', 'G1', 3)])
  assert.deepEqual(buildTies(t3), [])
  const tEmpty = tour(3, 1, [], [part('', 'G1', 1), part('B', 'G1', 2)])
  assert.deepEqual(buildTies(tEmpty), [])
})

test('empty club ids and empty dates are ignored', () => {
  const m = (id: number, d: string, e: string, date: string): RawMatch => ({ id, d, e, date, bd: 1, be: 0, td: null, te: null, etat: 3 })
  const tour: RawTour = {
    id: 1, nom: 'T', ordre: 1, final: false, nbMatch: 2, type: 2, part: [], qualif: [],
    matches: [m(1, 'A', '', '2024-05-01'), m(2, '', 'B', '2024-05-01'), m(3, 'C', 'D', '')],
  }
  assert.deepEqual(buildTies(tour).map((t) => t.key), ['1:C-D'])
  const [loaded] = orderTours([tour])
  assert.equal(loaded.clubs.has(''), false)
  assert.equal(loaded.first, '2024-05-01')
})

test('provisional PAClassement 1 is not a winner until the tie is completed', () => {
  const parts = [part('A', 'Match 01', 1), part('B', 'Match 01', 2)]
  const [pending] = buildTies(tour(1, 1, [match('A', 'B', '2024-09-01', 1, 0), match('B', 'A', '2024-09-08', 0, 0, { etat: 1 })], parts))
  assert.equal(pending.winner, null)
  const firstLegOnly: RawTour = { ...tour(2, 1, [match('A', 'B', '2024-09-01', 1, 0)], parts), allerRetour: true }
  assert.equal(buildTies(firstLegOnly)[0].winner, null)
  const [done] = buildTies({ ...tour(3, 1, [match('A', 'B', '2024-09-01', 1, 0), match('B', 'A', '2024-09-08', 0, 0)], parts), allerRetour: true })
  assert.equal(done.winner, 'A')
})

test('ETAT 4 leg decided by the administration finishes the tie, undecided ETAT 4 is ignored', () => {
  const parts = [part('A', 'Match 01', 1), part('B', 'Match 01', 2)]
  const legs = [match('A', 'B', '2024-09-01', 1, 0), match('B', 'A', '2024-09-08', 0, 0, { etat: 4, readmin: 2 })]
  const [decided] = buildTies({ ...tour(1, 1, legs, parts), allerRetour: true })
  assert.equal(decided.complete, true)
  assert.equal(decided.winner, 'A')
  assert.equal(decided.agg.A, 1)
  const undecided = [match('A', 'B', '2024-09-01', 1, 0), match('B', 'A', '2024-09-08', 0, 0, { etat: 4 })]
  assert.equal(buildTies({ ...tour(2, 1, undecided, parts), allerRetour: true })[0].winner, null)
})
