import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import {
  countedMatchSql, countedTeamResultSql, determineMatchOutcome, isCountedMatch, matchOutcomeSql, teamResult, teamResultSql,
  type MatchOutcome, type MatchOutcomeInput,
} from '../src/lib/matchOutcome'

interface Case extends MatchOutcomeInput { penalties: boolean; expected: MatchOutcome }

const CASES: Case[] = [
  { BUTDOM: 2, BUTEXT: 1, TABDOM: 0, TABEXT: 0, READMIN: 0, penalties: false, expected: 'dom-win' },
  { BUTDOM: 0, BUTEXT: 3, TABDOM: 0, TABEXT: 0, READMIN: null, penalties: true, expected: 'ext-win' },
  { BUTDOM: 1, BUTEXT: 1, TABDOM: 0, TABEXT: 0, READMIN: 0, penalties: true, expected: 'draw' },
  { BUTDOM: 1, BUTEXT: 1, TABDOM: 4, TABEXT: 3, READMIN: 0, penalties: true, expected: 'dom-win' },
  { BUTDOM: 1, BUTEXT: 1, TABDOM: 2, TABEXT: 4, READMIN: 0, penalties: true, expected: 'ext-win' },
  { BUTDOM: 1, BUTEXT: 1, TABDOM: 4, TABEXT: 3, READMIN: 0, penalties: false, expected: 'draw' },
  { BUTDOM: 2, BUTEXT: 1, TABDOM: 3, TABEXT: 5, READMIN: 0, penalties: true, expected: 'dom-win' },
  { BUTDOM: 3, BUTEXT: 0, TABDOM: 0, TABEXT: 0, READMIN: 2, penalties: false, expected: 'ext-win' },
  { BUTDOM: 0, BUTEXT: 3, TABDOM: 0, TABEXT: 0, READMIN: 1, penalties: false, expected: 'dom-win' },
  { BUTDOM: 1, BUTEXT: 1, TABDOM: 5, TABEXT: 4, READMIN: 3, penalties: true, expected: 'draw' },
  { BUTDOM: 2, BUTEXT: 0, TABDOM: 0, TABEXT: 0, READMIN: 4, penalties: false, expected: 'both-loss' },
  { BUTDOM: null, BUTEXT: null, TABDOM: null, TABEXT: null, READMIN: null, penalties: true, expected: 'draw' },
]

test('TS and SQL outcome rules agree on every case', () => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE TOURDEF (TDCLEUNIK INTEGER PRIMARY KEY, FIN_PROLONG INTEGER, FIN_TPS_REG INTEGER);
    CREATE TABLE TOUR (TUCLEUNIK INTEGER PRIMARY KEY, TDCLEUNIK INTEGER);
    CREATE TABLE RENCO (RECLEUNIK INTEGER PRIMARY KEY, TUCLEUNIK INTEGER, DOMICILE TEXT, EXTERIEUR TEXT,
      BUTDOM INTEGER, BUTEXT INTEGER, TABDOM INTEGER, TABEXT INTEGER, READMIN INTEGER);
    INSERT INTO TOURDEF VALUES (1, 0, 0), (2, 3, 0), (3, 2, 5);
    INSERT INTO TOUR VALUES (10, 1), (20, 2), (30, 3);
  `)
  const insert = db.prepare('INSERT INTO RENCO VALUES (?, ?, \'H\', \'A\', ?, ?, ?, ?, ?)')
  CASES.forEach((c, index) => {
    // Penalties allowed through FIN_PROLONG = 3 (tour 20) or FIN_TPS_REG = 5 (tour 30), alternately.
    const tour = c.penalties ? (index % 2 === 0 ? 20 : 30) : 10
    insert.run(index + 1, tour, c.BUTDOM, c.BUTEXT, c.TABDOM, c.TABEXT, c.READMIN)
  })
  const rows = db.prepare(
    `SELECT r.RECLEUNIK, ${matchOutcomeSql('r')} AS OUTCOME,
            ${teamResultSql('r', 'r.DOMICILE = ?')} AS HOME, ${teamResultSql('r', 'r.DOMICILE = ?')} AS AWAY
     FROM RENCO r ORDER BY r.RECLEUNIK`,
  ).all('H', 'A') as Array<{ RECLEUNIK: number; OUTCOME: string; HOME: string; AWAY: string }>

  rows.forEach((row) => {
    const c = CASES[row.RECLEUNIK - 1]
    const outcome = determineMatchOutcome(c, c.penalties)
    assert.equal(outcome, c.expected, `TS case ${row.RECLEUNIK}`)
    assert.equal(row.OUTCOME, outcome, `SQL case ${row.RECLEUNIK}`)
    assert.equal(row.HOME, teamResult(outcome, true), `SQL home result case ${row.RECLEUNIK}`)
    assert.equal(row.AWAY, teamResult(outcome, false), `SQL away result case ${row.RECLEUNIK}`)
  })
  db.close()
})

test('team result from the outcome', () => {
  assert.equal(teamResult('dom-win', true), 'V')
  assert.equal(teamResult('dom-win', false), 'D')
  assert.equal(teamResult('ext-win', false), 'V')
  assert.equal(teamResult('draw', true), 'N')
  assert.equal(teamResult('both-loss', true), 'D')
  assert.equal(teamResult('both-loss', false), 'D')
})

test('TS and SQL agree on counted matches; result is NULL for a match not counted', () => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE TOURDEF (TDCLEUNIK INTEGER PRIMARY KEY, FIN_PROLONG INTEGER, FIN_TPS_REG INTEGER);
    CREATE TABLE TOUR (TUCLEUNIK INTEGER PRIMARY KEY, TDCLEUNIK INTEGER);
    CREATE TABLE RENCO (RECLEUNIK INTEGER PRIMARY KEY, TUCLEUNIK INTEGER, DOMICILE TEXT, EXTERIEUR TEXT, ETAT INTEGER,
      BUTDOM INTEGER, BUTEXT INTEGER, TABDOM INTEGER, TABEXT INTEGER, READMIN INTEGER);
    INSERT INTO TOURDEF VALUES (1, 0, 0);
    INSERT INTO TOUR VALUES (10, 1);
  `)
  const cases: Array<{ etat: number | null; readmin: number | null; counted: boolean }> = [
    { etat: 1, readmin: 0, counted: false },
    { etat: 2, readmin: 0, counted: true },
    { etat: 3, readmin: null, counted: true },
    { etat: 4, readmin: 0, counted: false },
    { etat: 5, readmin: 0, counted: false },
    { etat: null, readmin: null, counted: false },
    { etat: 4, readmin: 2, counted: true },
    { etat: 1, readmin: 3, counted: true },
    { etat: 3, readmin: 4, counted: true },
  ]
  const insert = db.prepare("INSERT INTO RENCO VALUES (?, 10, 'H', 'A', ?, 0, 0, 0, 0, ?)")
  cases.forEach((c, index) => insert.run(index + 1, c.etat, c.readmin))
  const rows = db.prepare(
    `SELECT r.RECLEUNIK, CASE WHEN ${countedMatchSql('r')} THEN 1 ELSE 0 END AS COUNTED,
            ${countedTeamResultSql('r', 'r.DOMICILE = ?')} AS HOME
     FROM RENCO r ORDER BY r.RECLEUNIK`,
  ).all('H') as Array<{ RECLEUNIK: number; COUNTED: number; HOME: string | null }>

  rows.forEach((row) => {
    const c = cases[row.RECLEUNIK - 1]
    assert.equal(isCountedMatch(c.etat, c.readmin), c.counted, `TS case ${row.RECLEUNIK}`)
    assert.equal(row.COUNTED === 1, c.counted, `SQL case ${row.RECLEUNIK}`)
    const expected = c.counted
      ? teamResult(determineMatchOutcome({ BUTDOM: 0, BUTEXT: 0, TABDOM: 0, TABEXT: 0, READMIN: c.readmin }, false), true)
      : null
    assert.equal(row.HOME, expected, `SQL result case ${row.RECLEUNIK}`)
  })
  db.close()
})
