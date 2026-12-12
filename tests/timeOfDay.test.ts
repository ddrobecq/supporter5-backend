import test from 'node:test'
import assert from 'node:assert/strict'
import { assertTimeOfDay, validateTimeFields } from '../src/lib/dates'
import { AppError } from '../src/types'

function isBadRequest(error: unknown): boolean {
  return error instanceof AppError && error.statusCode === 400
}

test('accepts HH:MM within 00:00-23:59, empty string and null', () => {
  for (const value of ['00:00', '09:05', '16:00', '20:45', '23:59', '', null, undefined]) {
    assert.doesNotThrow(() => assertTimeOfDay(value), `value ${String(value)}`)
  }
})

test('rejects malformed times with a 400', () => {
  const invalid: unknown[] = [2045, 0, '2045', '20h00', '16:0', '6:00', '24:00', '23:60', ' 20:00', '20:00 ', '20:00:00', ' ', true, {}, []]
  for (const value of invalid) {
    assert.throws(() => assertTimeOfDay(value), isBadRequest, `value ${JSON.stringify(value)}`)
  }
})

test('error message names the field', () => {
  assert.throws(() => assertTimeOfDay('20h00', '(HEURE)'), { message: "L'heure (HEURE) est invalide." })
  assert.throws(() => assertTimeOfDay('20h00'), { message: "L'heure est invalide." })
})

test('validateTimeFields checks RENCO.HEURE and returns the body unchanged', () => {
  const body = { HEURE: '20:45', DATE: '2026-12-12' }
  assert.equal(validateTimeFields('RENCO', body), body)
  assert.deepEqual(body, { HEURE: '20:45', DATE: '2026-12-12' })
  assert.throws(() => validateTimeFields('RENCO', { HEURE: 2045 }), isBadRequest)
  assert.throws(() => validateTimeFields('renco', { heure: '24:00' }), isBadRequest)
})

test('validateTimeFields checks TOUR.TUHEURE and TOUR.TU_HEURETIRAGE', () => {
  assert.doesNotThrow(() => validateTimeFields('TOUR', { TUHEURE: '', TU_HEURETIRAGE: null }))
  assert.throws(() => validateTimeFields('TOUR', { TUHEURE: '16:0' }), isBadRequest)
  assert.throws(() => validateTimeFields('TOUR', { TU_HEURETIRAGE: '12h30' }), isBadRequest)
})

test('validateTimeFields ignores other tables and columns', () => {
  assert.doesNotThrow(() => validateTimeFields('CLUB', { HEURE: 'n/a' }))
  assert.doesNotThrow(() => validateTimeFields('RENCO', { COMMENT: '20h00' }))
})
