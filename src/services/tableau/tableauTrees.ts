import type { LoadedTour, Tie } from './tableauTypes'
import { isFinished } from './tableauTies'

export interface TieLine {
  clubId: string
  clubName: string
  legs: number[]
  agg: number | null
  tab: number | null
  qualified: boolean
  origin: string | null
  issue: string | null
}

export interface TieView {
  key: string
  tourId: number
  lines: [TieLine, TieLine]
  lastRencontreId: number | null
  hasIssue: boolean
}

/** kids[i] is the tie lines[i] comes from (null for a direct entry). */
export interface TreeNode {
  tie: TieView
  kids: [TreeNode | null, TreeNode | null]
}

export interface TreeStage {
  kind: 'tree'
  title: string
  rounds: { tourId: number; nom: string }[]
  centered: boolean
  roots: TreeNode[]
  third: TieView | null
  final: boolean
  winner: { id: string; name: string } | null
  outside: { tourNom: string; ties: TieView[] }[]
}

export interface Issue {
  text: string
  tieKey: string | null
}

export class IssueCollector {
  items: Issue[] = []
  private badTies = new Set<string>()
  private badLines = new Map<string, string>()

  add(text: string, tieKey?: string, line?: { tourId: number; clubId: string }): void {
    const key = tieKey ?? null
    if (!this.items.some((i) => i.text === text && i.tieKey === key)) this.items.push({ text, tieKey: key })
    if (tieKey !== undefined) this.badTies.add(tieKey)
    if (line) this.badLines.set(`${line.tourId}:${line.clubId}`, text)
  }

  hasTie(tieKey: string): boolean {
    return this.badTies.has(tieKey)
  }

  lineIssue(tourId: number, clubId: string): string | null {
    return this.badLines.get(`${tourId}:${clubId}`) ?? null
  }
}

export interface TreeContext {
  all: LoadedTour[]
  names: Map<string, string>
  issues: IssueCollector
  leagueOrigin(tour: LoadedTour, clubId: string): string | null
}

interface RawNode {
  tie: Tie
  level: number
  order: [string, string]
  kids: [RawNode | null, RawNode | null]
}

const tieOf = (tour: LoadedTour, club: string): Tie | undefined => tour.ties.find((t) => t.a === club || t.b === club)

/** A tour is a third-place tour when all its clubs are the losers of the previous tour of the run. */
function isThird(run: LoadedTour[], i: number): boolean {
  const tour = run[i]
  if (i === 0 || tour.ties.length === 0) return false
  const losers = new Set<string>()
  for (const t of run[i - 1].ties) if (t.winner) losers.add(t.winner === t.a ? t.b : t.a)
  return tour.ties.every((t) => losers.has(t.a) && losers.has(t.b))
}

/** Per-tour checks: a club in several ties of the tour, and a played tie without qualified club. */
function checkTour(tour: LoadedTour, ctx: TreeContext): void {
  const name = (id: string): string => ctx.names.get(id) ?? id
  const tiesOfClub = new Map<string, Tie[]>()
  for (const t of tour.ties) {
    for (const club of [t.a, t.b]) {
      const list = tiesOfClub.get(club)
      if (list) list.push(t)
      else tiesOfClub.set(club, [t])
    }
  }
  for (const [club, ties] of tiesOfClub) {
    if (ties.length < 2) continue
    for (const t of ties) ctx.issues.add(`${name(club)} apparaît dans deux confrontations de « ${tour.nom} ».`, t.key)
  }
  for (const t of tour.ties) {
    if (!t.complete || t.winner) continue
    const pair = `${name(t.a)} – ${name(t.b)} en « ${tour.nom} »`
    ctx.issues.add(
      t.grouped ? `Qualifié non renseigné : ${pair} (aucun PAClassement = 1).` : `Confrontation sans groupe PARTICIP : ${pair}.`,
      t.key,
    )
  }
}

export function buildTreeStage(run: LoadedTour[], ctx: TreeContext): TreeStage {
  const name = (id: string): string => ctx.names.get(id) ?? id
  for (const tour of run) checkTour(tour, ctx)
  const thirdTours = run.filter((_, i) => isThird(run, i))
  const main = run.filter((t) => !thirdTours.includes(t))

  // Root: last tour of the run that has at least one tie
  let last = main.length - 1
  while (last >= 0 && main[last].ties.length === 0) last--
  const rounds = main.slice(0, last + 1)
  const L = rounds.length - 1

  const used: Set<string>[] = rounds.map(() => new Set<string>())

  const buildNode = (level: number, tie: Tie, order: [string, string]): RawNode => {
    used[level].add(tie.key)
    const node: RawNode = { tie, level, order, kids: [null, null] }
    if (level === 0) return node
    const prev = rounds[level - 1]
    order.forEach((club, k) => {
      const ct = tieOf(prev, club)
      if (!ct) return
      if (ct.winner && ct.winner !== club) {
        ctx.issues.add(
          `${name(club)} joue « ${rounds[level].nom} » alors qu'il a été éliminé en « ${prev.nom} » par ${name(ct.winner)}.`,
          ct.key,
          { tourId: rounds[level].id, clubId: club },
        )
      }
      // Already drawn under another tie (both clubs of ct continue): flagged above, not drawn twice
      if (used[level - 1].has(ct.key)) return
      node.kids[k] = buildNode(level - 1, ct, [club, ct.a === club ? ct.b : ct.a])
    })
    return node
  }

  const rawRoots: RawNode[] = L < 0 ? [] : rounds[L].ties.map((t) => buildNode(L, t, [t.a, t.b]))

  // Ties not reached from the root level: listed outside, flagged only when the next round is complete
  const lostByLevel: { tour: LoadedTour; ties: Tie[] }[] = []
  for (let lv = 0; lv < L; lv++) {
    const next = rounds[lv + 1]
    const nextComplete = next.nbMatch > 0 && next.matches.filter(isFinished).length >= next.nbMatch
    const lost = rounds[lv].ties.filter((t) => !used[lv].has(t.key))
    if (lost.length > 0) lostByLevel.push({ tour: rounds[lv], ties: lost })
    for (const t of lost) {
      if (t.winner && nextComplete) {
        ctx.issues.add(`${name(t.winner)} gagne en « ${rounds[lv].nom} » (${name(t.a)} – ${name(t.b)}) mais n'apparaît pas au tour suivant.`, t.key)
      }
    }
  }

  // Views are built once all issues are known
  const toView = (tie: Tie, tour: LoadedTour, order: [string, string], hasKid: [boolean, boolean]): TieView => {
    const line = (club: string, k: number): TieLine => ({
      clubId: club,
      clubName: name(club),
      legs: tie.legs[club] ?? [],
      agg: tie.played ? (tie.agg[club] ?? 0) : null,
      tab: tie.tab[club] ?? null,
      qualified: tie.winner === club,
      origin: hasKid[k] ? null : ctx.leagueOrigin(tour, club),
      issue: ctx.issues.lineIssue(tour.id, club),
    })
    return {
      key: tie.key,
      tourId: tie.tourId,
      lines: [line(order[0], 0), line(order[1], 1)],
      lastRencontreId: tie.lastRencontreId,
      hasIssue: ctx.issues.hasTie(tie.key),
    }
  }
  const toNode = (n: RawNode): TreeNode => ({
    tie: toView(n.tie, rounds[n.level], n.order, [n.kids[0] !== null, n.kids[1] !== null]),
    kids: [n.kids[0] ? toNode(n.kids[0]) : null, n.kids[1] ? toNode(n.kids[1]) : null],
  })
  const plain = (tie: Tie, tour: LoadedTour): TieView => toView(tie, tour, [tie.a, tie.b], [false, false])

  const rootTour = L >= 0 ? rounds[L] : null
  const final = rootTour?.final ?? false
  const centered = final && rootTour !== null && rootTour.ties.length === 1
  const finalWinner = centered && rootTour ? rootTour.ties[0].winner : null
  const thirdTie = thirdTours.length > 0 ? thirdTours[0].ties[0] : null
  const laterLeague = (() => {
    const idx = run.length > 0 ? ctx.all.indexOf(run[run.length - 1]) : -1
    return idx >= 0 && ctx.all.slice(idx + 1).some((t) => t.type === 1)
  })()

  return {
    kind: 'tree',
    title: centered ? 'Phase finale' : laterLeague ? 'Tours préliminaires' : 'Élimination directe',
    rounds: rounds.map((t) => ({ tourId: t.id, nom: t.nom })),
    centered,
    roots: rawRoots.map(toNode),
    third: thirdTie ? plain(thirdTie, thirdTours[0]) : null,
    final,
    winner: finalWinner ? { id: finalWinner, name: name(finalWinner) } : null,
    outside: lostByLevel.map(({ tour, ties }) => ({ tourNom: tour.nom, ties: ties.map((t) => plain(t, tour)) })),
  }
}
