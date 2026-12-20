export interface RawMatch {
  id: number
  d: string
  e: string
  date: string
  bd: number
  be: number
  td: number | null
  te: number | null
  etat: number
  /** RENCO.READMIN: 1..4 on an ETAT 4 match = not played but decided by the administration (finished). */
  readmin?: number
}

export interface RawParticip {
  club: string
  groupe: string
  rang: number
  pts: number
  diff: number
}

export interface RawQualif {
  mn: number
  mx: number
  type: number
  abrege: string
  libelle: string
  couleur: string | null
}

export interface RawTour {
  id: number
  nom: string
  ordre: number
  final: boolean
  nbMatch: number
  type: 1 | 2
  /** TOURDEF.ALLER_RETOUR: a knockout tie needs two played legs to be completed. Single leg when absent. */
  allerRetour?: boolean
  part: RawParticip[]
  qualif: RawQualif[]
  matches: RawMatch[]
}

export interface Tie {
  key: string
  tourId: number
  a: string
  b: string
  winner: string | null
  legs: Record<string, number[]>
  agg: Record<string, number>
  tab: Record<string, number>
  played: boolean
  complete: boolean
  /** True when the tie comes from a PARTICIP group (which carries the qualified club). */
  grouped: boolean
  lastRencontreId: number | null
  date: string
}

export interface LoadedTour extends RawTour {
  first: string
  last: string
  clubs: Set<string>
  ties: Tie[]
}
