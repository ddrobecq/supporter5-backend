import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Throwaway database: must be set before config/database is loaded (dotenv never overrides it).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supporter-palmares-'))
process.env.SQLITE_DB_PATH = path.join(tmpDir, 'palmares.sqlite')

const db = (require('../src/config/database') as typeof import('../src/config/database')).default
const { fetchPalmaresTitles } = require('../src/services/palmares.service') as typeof import('../src/services/palmares.service')

db.exec(`
  CREATE TABLE EPREUVE (IDEPREUVE INTEGER PRIMARY KEY, EPREUVE TEXT, OFFICIELLE INTEGER, SCOPE INTEGER);
  CREATE TABLE COMPET (COCLEUNIK INTEGER PRIMARY KEY, IDEPREUVE INTEGER, SAISON TEXT, CO_ANNEE INTEGER);
  CREATE TABLE TOUR (TUCLEUNIK INTEGER PRIMARY KEY, COCLEUNIK INTEGER, TU_ORDRE INTEGER, TU_FINAL INTEGER, DATE_DEBUT TEXT, DATE_FIN TEXT);
  CREATE TABLE RENCO (RECLEUNIK INTEGER PRIMARY KEY, TUCLEUNIK INTEGER, DATE TEXT, ETAT INTEGER, READMIN INTEGER);
  CREATE TABLE PARTICIP (PACLEUNIK INTEGER PRIMARY KEY, IDCLUB TEXT, TUCLEUNIK INTEGER, GROUPE TEXT, PAClassement INTEGER);
  CREATE TABLE CLUB (IDCLUB TEXT PRIMARY KEY, CLUB TEXT);
  INSERT INTO EPREUVE VALUES (1, 'Coupe', 1, 1);
  INSERT INTO CLUB VALUES ('A', 'Club A'), ('B', 'Club B');
`)

test.after(() => {
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Past competition whose single-match final (A vs B) has the given state; A is ranked 1st. */
function addCompetition(id: number, etat: number, readmin: number): void {
  db.prepare("INSERT INTO COMPET VALUES (?, 1, '2020-2021', 0)").run(id)
  db.prepare("INSERT INTO TOUR VALUES (?, ?, 1, 1, '', '')").run(id, id)
  db.prepare("INSERT INTO RENCO VALUES (?, ?, '2021-05-01', ?, ?)").run(id, id, etat, readmin)
  db.prepare("INSERT INTO PARTICIP (IDCLUB, TUCLEUNIK, GROUPE, PAClassement) VALUES ('A', ?, 'Match 01', 1), ('B', ?, 'Match 01', 2)").run(id, id)
}

test('a final decided by the administration awards the title, an ignored final does not', async () => {
  addCompetition(1, 4, 1)
  addCompetition(2, 4, 0)
  addCompetition(3, 3, 0)

  const winners = new Map((await fetchPalmaresTitles({ epreuveId: 1 })).map((t) => [t.COCLEUNIK, t.VAINQUEURS.map((w) => w.IDCLUB)]))
  assert.deepEqual(winners.get(1), ['A'])
  assert.deepEqual(winners.get(2), [])
  assert.deepEqual(winners.get(3), ['A'])
})
