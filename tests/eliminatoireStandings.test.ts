import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Throwaway database: must be set before config/database is loaded (dotenv never overrides it).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supporter-standings-'))
process.env.SQLITE_DB_PATH = path.join(tmpDir, 'standings.sqlite')

const db = (require('../src/config/database') as typeof import('../src/config/database')).default
const { recomputeTourStandings } = require('../src/services/rencontres.service') as typeof import('../src/services/rencontres.service')
const { qualifiedSideSql } = require('../src/lib/qualifiedSide') as typeof import('../src/lib/qualifiedSide')

const PARTICIP_STATS = [
  'PAClassement', 'PANbMatch', 'PANbPoints', 'PANbVD', 'PANbVE', 'PANbND', 'PANbNE', 'PANbDD', 'PANbDE',
  'PANbBPD', 'PANbBCD', 'PABonus', 'PANbBPE', 'PANbBCE', 'PADiff', 'PANbBP', 'PANbV', 'PANbTaBP', 'PANbTaBC',
  'PADiffTaB', 'PANbBC', 'PARatio',
]

db.exec(`
  CREATE TABLE TOURDEF (
    TDCLEUNIK INTEGER PRIMARY KEY, VALEUR_VD INTEGER, VALEUR_VE INTEGER, VALEUR_ND INTEGER, VALEUR_NE INTEGER,
    VALEUR_DD INTEGER, VALEUR_DE INTEGER, BONUS_TYPE INTEGER, BONUS_NB_BUT INTEGER, VALEUR_BONUS_V INTEGER,
    VALEUR_BONUS_N INTEGER, VALEUR_BONUS_D INTEGER, TDCLEFTRI TEXT, CLASS_GAD INTEGER, TDCalculDiffBut INTEGER,
    TDTYPETOUR INTEGER, FIN_PROLONG INTEGER, FIN_TPS_REG INTEGER, ALLER_RETOUR INTEGER
  );
  CREATE TABLE TOUR (TUCLEUNIK INTEGER PRIMARY KEY, TDCLEUNIK INTEGER, NB_MATCH INTEGER);
  CREATE TABLE PARTICIP (
    PACLEUNIK INTEGER PRIMARY KEY, IDCLUB TEXT NOT NULL, TUCLEUNIK INTEGER NOT NULL, GROUPE TEXT, PASource TEXT,
    ${PARTICIP_STATS.map((c) => `${c} INTEGER NOT NULL DEFAULT 0`).join(', ')}
  );
  CREATE TABLE RENCO (
    RECLEUNIK INTEGER PRIMARY KEY, DOMICILE TEXT, EXTERIEUR TEXT, DATE TEXT, BUTDOM INTEGER, BUTEXT INTEGER,
    TABDOM INTEGER, TABEXT INTEGER, IDCIRC TEXT, ETAT INTEGER, TUCLEUNIK INTEGER, HEURE TEXT, SAISON TEXT,
    READMIN INTEGER, COMMENT TEXT, PADOMSource TEXT, PAEXTSource TEXT
  );
  CREATE TABLE MALUS (MLCLEUNIK INTEGER PRIMARY KEY, PACLEUNIK INTEGER, MLPoints INTEGER);
`)

test.after(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Eliminatory TourDef ranked on points then goal difference (no direct goal average), TaB at the end of regular time. */
function addEliminatoireTour(tourId: number, allerRetour: 0 | 1): void {
  db.prepare(
    `INSERT INTO TOURDEF VALUES (?, 3, 3, 1, 1, 0, 0, 1, 0, 0, 0, 0, ?, 2, 1, 2, 0, 5, ?)`,
  ).run(tourId, '-Points\tPANbPoints\n-Diff\tPADiff', allerRetour)
  db.prepare('INSERT INTO TOUR VALUES (?, ?, 0)').run(tourId, tourId)
}

function addParticipant(tourId: number, groupe: string, club: string, source = ''): void {
  db.prepare('INSERT INTO PARTICIP (IDCLUB, TUCLEUNIK, GROUPE, PASource) VALUES (?, ?, ?, ?)').run(club, tourId, groupe, source)
}

function addMatch(id: number, tourId: number, dom: string, ext: string, score: [number, number, number, number], etat: number): void {
  db.prepare(
    `INSERT INTO RENCO VALUES (?, ?, ?, '2026-12-20', ?, ?, ?, ?, NULL, ?, ?, '', '2026-2027', 0, '', '', '')`,
  ).run(id, dom, ext, score[0], score[1], score[2], score[3], etat, tourId)
}

function participant(tourId: number, club: string): Record<string, number> {
  return db.prepare('SELECT PAClassement, PANbV, PANbND, PANbNE, PANbPoints FROM PARTICIP WHERE TUCLEUNIK = ? AND IDCLUB = ?')
    .get(tourId, club) as Record<string, number>
}

test('eliminatory draw decided on penalties counts as win / loss', () => {
  addEliminatoireTour(10, 0)
  addParticipant(10, 'Match 01', 'A')
  addParticipant(10, 'Match 01', 'B')
  addMatch(1001, 10, 'A', 'B', [1, 1, 4, 3], 3)

  recomputeTourStandings(10)

  assert.deepEqual(participant(10, 'A'), { PAClassement: 1, PANbV: 1, PANbND: 0, PANbNE: 0, PANbPoints: 3 })
  assert.deepEqual(participant(10, 'B'), { PAClassement: 2, PANbV: 0, PANbND: 0, PANbNE: 0, PANbPoints: 0 })
})

test('eliminatory group without counted match stays rank 0, exempt club is ranked', () => {
  addEliminatoireTour(20, 0)
  addParticipant(20, 'Match 01', 'C')
  addParticipant(20, 'Match 01', 'D')
  addMatch(2001, 20, 'C', 'D', [0, 0, 0, 0], 1)
  addParticipant(20, 'Match 02', 'E')

  recomputeTourStandings(20)

  assert.equal(participant(20, 'C').PAClassement, 0)
  assert.equal(participant(20, 'D').PAClassement, 0)
  assert.equal(participant(20, 'E').PAClassement, 1)
})

test('two-legged tie: provisional rank after the first leg, PASource resolved only once completed', () => {
  addEliminatoireTour(30, 1)
  addParticipant(30, 'Match 01', 'F')
  addParticipant(30, 'Match 01', 'G')
  addMatch(3001, 30, 'F', 'G', [2, 0, 0, 0], 3)
  addMatch(3002, 30, 'G', 'F', [0, 0, 0, 0], 1)
  addEliminatoireTour(31, 0)
  addParticipant(31, 'Match 01', '', '30,Match 01,1')

  recomputeTourStandings(30)

  assert.equal(participant(30, 'F').PAClassement, 1)
  assert.equal(participant(30, 'G').PAClassement, 2)
  const pending = db.prepare("SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 31").get() as { IDCLUB: string }
  assert.equal(pending.IDCLUB, '')

  const flags = db.prepare(
    `SELECT ${qualifiedSideSql('r.TUCLEUNIK', 'r.DOMICILE')} AS DQ, ${qualifiedSideSql('r.TUCLEUNIK', 'r.EXTERIEUR')} AS EQ
     FROM RENCO r WHERE r.RECLEUNIK = 3002`,
  ).get() as { DQ: number; EQ: number }
  assert.deepEqual({ ...flags }, { DQ: 0, EQ: 1 })

  db.prepare('UPDATE RENCO SET BUTDOM = 3, BUTEXT = 0, ETAT = 3 WHERE RECLEUNIK = 3002').run()
  recomputeTourStandings(30)

  assert.equal(participant(30, 'G').PAClassement, 1)
  const resolved = db.prepare("SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 31").get() as { IDCLUB: string }
  assert.equal(resolved.IDCLUB, 'G')
})

test('single-leg tie with a replay in progress: provisional leader, PASource not resolved', () => {
  addEliminatoireTour(40, 0)
  addParticipant(40, 'Match 01', 'H')
  addParticipant(40, 'Match 01', 'I')
  addMatch(4001, 40, 'H', 'I', [1, 1, 0, 0], 3)
  addMatch(4002, 40, 'I', 'H', [0, 1, 0, 0], 2)
  addEliminatoireTour(41, 0)
  addParticipant(41, 'Match 01', '', '40,Match 01,1')

  recomputeTourStandings(40)

  assert.equal(participant(40, 'H').PAClassement, 1)
  const pending = db.prepare('SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 41').get() as { IDCLUB: string }
  assert.equal(pending.IDCLUB, '')
})

test('ETAT 4 match decided by the administration completes the duel, ETAT 4 without decision does not', () => {
  addEliminatoireTour(60, 0)
  addParticipant(60, 'Match 01', 'M')
  addParticipant(60, 'Match 01', 'N')
  addMatch(6001, 60, 'M', 'N', [0, 0, 0, 0], 4)
  addEliminatoireTour(61, 0)
  addParticipant(61, 'Match 01', '', '60,Match 01,1')

  recomputeTourStandings(60)
  assert.equal((db.prepare('SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 61').get() as { IDCLUB: string }).IDCLUB, '')

  db.prepare('UPDATE RENCO SET READMIN = 2 WHERE RECLEUNIK = 6001').run()
  recomputeTourStandings(60)

  assert.equal(participant(60, 'N').PAClassement, 1)
  assert.equal((db.prepare('SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 61').get() as { IDCLUB: string }).IDCLUB, 'N')
})

test('a resolved downstream match never moves when the upstream result changes', () => {
  addEliminatoireTour(50, 0)
  addParticipant(50, 'Match 01', 'J')
  addParticipant(50, 'Match 01', 'K')
  addMatch(5001, 50, 'J', 'K', [1, 0, 0, 0], 3)
  addEliminatoireTour(51, 0)
  addParticipant(51, 'Match 01', '', '50,Match 01,1')
  addParticipant(51, 'Match 01', 'L')
  db.prepare(
    `INSERT INTO RENCO VALUES (5101, '', 'L', '2027-01-10', 0, 0, 0, 0, NULL, 5, 51, '', '2026-2027', 0, '', '50,Match 01,1', '')`,
  ).run()

  recomputeTourStandings(50)
  const downstream = () => ({
    participant: (db.prepare("SELECT IDCLUB FROM PARTICIP WHERE TUCLEUNIK = 51 AND PASource <> ''").get() as { IDCLUB: string }).IDCLUB,
    match: { ...(db.prepare('SELECT DOMICILE, EXTERIEUR, ETAT FROM RENCO WHERE RECLEUNIK = 5101').get() as object) },
  })
  assert.deepEqual(downstream(), { participant: 'J', match: { DOMICILE: 'J', EXTERIEUR: 'L', ETAT: 1 } })

  db.prepare('UPDATE RENCO SET BUTDOM = 0, BUTEXT = 2 WHERE RECLEUNIK = 5001').run()
  recomputeTourStandings(50)

  assert.equal(participant(50, 'K').PAClassement, 1)
  assert.deepEqual(downstream(), { participant: 'J', match: { DOMICILE: 'J', EXTERIEUR: 'L', ETAT: 1 } })
})

test('READMIN decides the outcome, scores stay recorded, no goal bonus', () => {
  // League TourDef: 3/1/0 points, bonus of 1 when scoring at least 3 goals (BONUS_TYPE 2).
  db.prepare(`INSERT INTO TOURDEF VALUES (70, 3, 3, 1, 1, 0, 0, 2, 3, 1, 1, 1, ?, 2, 1, 1, 0, 0, 0)`)
    .run('-Points\tPANbPoints')
  db.prepare('INSERT INTO TOUR VALUES (70, 70, 0)').run()
  addParticipant(70, '', 'O')
  addParticipant(70, '', 'P')
  addParticipant(70, '', 'Q')
  addMatch(7001, 70, 'O', 'P', [3, 0, 0, 0], 3)
  db.prepare('UPDATE RENCO SET READMIN = 2 WHERE RECLEUNIK = 7001').run()
  addMatch(7002, 70, 'Q', 'P', [4, 1, 0, 0], 3)

  recomputeTourStandings(70)

  const stats = (club: string) => db.prepare(
    'SELECT PANbV, PANbDD, PANbVE, PANbBP, PANbBC, PABonus, PANbPoints FROM PARTICIP WHERE TUCLEUNIK = 70 AND IDCLUB = ?',
  ).get(club) as Record<string, number>
  assert.deepEqual({ ...stats('O') }, { PANbV: 0, PANbDD: 1, PANbVE: 0, PANbBP: 3, PANbBC: 0, PABonus: 0, PANbPoints: 0 })
  assert.deepEqual({ ...stats('P') }, { PANbV: 1, PANbDD: 0, PANbVE: 1, PANbBP: 1, PANbBC: 7, PABonus: 0, PANbPoints: 3 })
  assert.deepEqual({ ...stats('Q') }, { PANbV: 1, PANbDD: 0, PANbVE: 0, PANbBP: 4, PANbBC: 1, PABonus: 1, PANbPoints: 4 })
})
