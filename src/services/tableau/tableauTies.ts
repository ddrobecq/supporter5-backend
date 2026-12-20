import type { LoadedTour, RawMatch, RawTour, Tie } from './tableauTypes'

const NO_DATE = '9999'

function pairKey(x: string, y: string): string {
  return x < y ? `${x}|${y}` : `${y}|${x}`
}

/** ETAT 4 match decided by the administration (READMIN 1..4): not played, but finished. */
function isDecided(m: RawMatch): boolean {
  return m.etat === 4 && (m.readmin ?? 0) >= 1 && (m.readmin ?? 0) <= 4
}

/** Played (ETAT 3) or decided by the administration. */
export function isFinished(m: RawMatch): boolean {
  return m.etat === 3 || isDecided(m)
}

/**
 * Same rule as the PASource propagation (isEliminatoireSourceDuelCompleted): every match of the tie
 * finished (ignored ETAT 4 already excluded) and at least one finished leg, two for a two-legged tie.
 */
function isTieCompleted(ms: RawMatch[], allerRetour: boolean): boolean {
  const finished = ms.filter(isFinished).length
  return finished === ms.length && finished >= (allerRetour ? 2 : 1)
}

/**
 * Builds the ties of a knockout tour. Ties come from PARTICIP groups of exactly two clubs
 * (qualified club = stored PAClassement 1, never recomputed, only once the tie is completed: the rank is
 * provisional before that); pairs that only have matches are listed too, without winner.
 * ETAT 4 matches are ignored entirely, unless decided by the administration (READMIN 1..4): they then
 * count as finished legs, without score.
 */
export function buildTies(tour: RawTour): Tie[] {
  const byPair = new Map<string, RawMatch[]>()
  for (const m of [...tour.matches].sort((x, y) => x.date.localeCompare(y.date))) {
    if (m.etat === 4 && !isDecided(m)) continue
    const k = pairKey(m.d, m.e)
    const list = byPair.get(k)
    if (list) list.push(m)
    else byPair.set(k, [m])
  }

  const groups = new Map<string, RawTour['part']>()
  for (const p of tour.part) {
    if (!p.club) continue
    const list = groups.get(p.groupe)
    if (list) list.push(p)
    else groups.set(p.groupe, [p])
  }

  interface Pair { a: string; b: string; winner: string | null; groupe: string }
  const pairs: Pair[] = []
  const seen = new Set<string>()
  for (const [groupe, ps] of groups) {
    if (ps.length !== 2 || ps[0].club === ps[1].club) continue
    const rank1 = ps.filter((p) => p.rang === 1)
    const completed = isTieCompleted(byPair.get(pairKey(ps[0].club, ps[1].club)) ?? [], tour.allerRetour === true)
    pairs.push({ a: ps[0].club, b: ps[1].club, winner: completed && rank1.length === 1 ? rank1[0].club : null, groupe })
    seen.add(pairKey(ps[0].club, ps[1].club))
  }
  for (const [k, ms] of byPair) {
    if (seen.has(k) || !ms[0].d || !ms[0].e || ms[0].d === ms[0].e) continue
    pairs.push({ a: ms[0].d, b: ms[0].e, winner: null, groupe: '' })
  }

  const ties: Tie[] = pairs.map(({ a: a0, b: b0, winner, groupe }) => {
    const ms = byPair.get(pairKey(a0, b0)) ?? []
    // Club "a" is the one hosting the first match
    const [a, b] = ms.length > 0 && ms[0].d === b0 ? [b0, a0] : [a0, b0]
    const played = ms.filter((m) => m.etat === 3)
    const agg: Record<string, number> = { [a]: 0, [b]: 0 }
    const legs: Record<string, number[]> = { [a]: [], [b]: [] }
    for (const m of played) {
      agg[m.d] += m.bd
      agg[m.e] += m.be
      legs[m.d].push(m.bd)
      legs[m.e].push(m.be)
    }
    let tab: Record<string, number> = {}
    if (played.length > 0) {
      const last = played[played.length - 1]
      if (last.td !== null && last.te !== null && (last.td !== 0 || last.te !== 0)) {
        tab = { [last.d]: last.td, [last.e]: last.te }
      }
    }
    const lastMatch = ms.length > 0 ? ms[ms.length - 1] : null
    return {
      key: groupe ? `${tour.id}:${groupe}` : `${tour.id}:${a}-${b}`,
      tourId: tour.id,
      a,
      b,
      winner,
      legs: ms.length > 1 ? legs : { [a]: [], [b]: [] },
      agg,
      tab,
      played: played.length > 0,
      complete: ms.length > 0 && ms.every(isFinished),
      grouped: groupe !== '',
      lastRencontreId: lastMatch ? lastMatch.id : null,
      date: lastMatch ? lastMatch.date : NO_DATE,
    }
  })
  ties.sort((x, y) => x.date.localeCompare(y.date))
  return ties
}

/** Orders tours chronologically (first match date, last match date), TU_ORDRE as last tie-break. */
export function orderTours(tours: RawTour[]): LoadedTour[] {
  const loaded: LoadedTour[] = tours.map((t) => {
    const dates = t.matches.map((m) => m.date).filter((d) => d !== '')
    const clubs = new Set<string>()
    for (const m of t.matches) {
      if (m.d) clubs.add(m.d)
      if (m.e) clubs.add(m.e)
    }
    for (const p of t.part) if (p.club) clubs.add(p.club)
    return {
      ...t,
      first: dates.length > 0 ? dates.reduce((x, y) => (y < x ? y : x)) : NO_DATE,
      last: dates.length > 0 ? dates.reduce((x, y) => (y > x ? y : x)) : NO_DATE,
      clubs,
      ties: t.type === 2 ? buildTies(t) : [],
    }
  })
  return loaded.sort((x, y) => x.first.localeCompare(y.first) || x.last.localeCompare(y.last) || x.ordre - y.ordre)
}
