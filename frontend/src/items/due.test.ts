import { expect, test } from 'vitest'

import { dueLabel, formatDueDate } from './due'

// Saturday 12 December 2026, late in the evening where the browser is.
const NOW = new Date(2026, 11, 12, 23, 30)

test.each([
  ['2026-12-12', 'Today', false, 'Due today'],
  ['2026-12-13', 'Tomorrow', false, 'Due tomorrow'],
  ['2026-12-11', 'Yesterday', true, 'Due yesterday, overdue'],
  ['2026-12-14', 'Mon', false, 'Due Mon'],
  ['2026-12-18', 'Fri', false, 'Due Fri'],
  ['2026-12-19', '19 Dec', false, 'Due 19 Dec'],
  ['2026-12-10', '10 Dec', true, 'Due 10 Dec, overdue'],
  ['2026-01-05', '5 Jan', true, 'Due 5 Jan, overdue'],
  ['2027-01-04', '4 Jan 2027', false, 'Due 4 Jan 2027'],
  ['2025-12-24', '24 Dec 2025', true, 'Due 24 Dec 2025, overdue'],
])('%s seen on 12 Dec 2026 is "%s"', (iso, text, overdue, name) => {
  expect(dueLabel(iso, { now: NOW })).toEqual({ text, overdue, name })
})

test('a done item is never overdue', () => {
  expect(dueLabel('2026-12-10', { now: NOW, done: true })).toEqual({ text: '10 Dec', overdue: false, name: 'Due 10 Dec' })
})

test('the next six days go by their weekday across a month and a year', () => {
  const newYearsEve = new Date(2026, 11, 31, 9, 0)
  expect(dueLabel('2027-01-01', { now: newYearsEve }).text).toBe('Tomorrow')
  expect(dueLabel('2027-01-02', { now: newYearsEve }).text).toBe('Sat')
  expect(dueLabel('2027-01-06', { now: newYearsEve }).text).toBe('Wed')
  expect(dueLabel('2027-01-07', { now: newYearsEve }).text).toBe('7 Jan 2027')
})

test('today is the local day', () => {
  // Just after midnight where the browser is, whatever the time in UTC.
  expect(dueLabel('2027-01-03', { now: new Date(2027, 0, 3, 0, 5) }).text).toBe('Today')
  expect(dueLabel('2027-01-03', { now: new Date(2027, 0, 2, 23, 55) }).text).toBe('Tomorrow')
})

test('a due date in full', () => {
  expect(formatDueDate('2026-12-24')).toBe('24 Dec 2026')
  expect(formatDueDate('2027-03-01')).toBe('1 Mar 2027')
})
