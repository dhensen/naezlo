import { expect, test } from 'vitest'

import { ACME, item, project, todoList } from '../test/api'
import { addItem, applyItemChange, doneItemsNewestFirst, moveAmongOpen } from './hooks'

const LIST = todoList(project(ACME, 'p1', 'Website'), 'l1', 'Backlog')
const MILK = item(LIST, 'i1', 'Buy milk')
const BREAD = item(LIST, 'i2', 'Bake bread', { position: 2 })
const ME = { kind: 'user' as const, id: 'u1', name: 'Ada' }

function shape(items: { title: string; position: number }[]) {
  return items.map((one) => [one.title, one.position])
}

test('an added item goes to the end, or to the top when the list says so', () => {
  const atEnd = applyItemChange([MILK, BREAD], addItem(LIST.id, ' Wash car ', 'bottom'), ME)
  expect(shape(atEnd)).toEqual([
    ['Buy milk', 1],
    ['Bake bread', 2],
    ['Wash car', 3],
  ])

  const change = addItem(LIST.id, 'Wash car', 'top')
  const atTop = applyItemChange([MILK, BREAD], change, ME)
  expect(shape(atTop)).toEqual([
    ['Wash car', 1],
    ['Buy milk', 2],
    ['Bake bread', 3],
  ])
  // Applying it again, or the server's answer, keeps one copy in its place.
  const again = applyItemChange(atTop, change, ME)
  expect(again.map((one) => [one.id, one.position])).toEqual(atTop.map((one) => [one.id, one.position]))
  const saved = item(LIST, 'new-1', 'Wash car', { position: 1 })
  const confirmed = applyItemChange(atTop, change, ME, saved)
  expect(confirmed.map((one) => one.id)).toEqual(['new-1', MILK.id, BREAD.id])
  expect(applyItemChange(confirmed, change, ME, saved)).toEqual(confirmed)
})

test('two quick additions at the top keep their order and positions 1 to n', () => {
  const first = addItem(LIST.id, 'First', 'top')
  const second = addItem(LIST.id, 'Second', 'top')
  let items = applyItemChange(applyItemChange([MILK], first, ME), second, ME)
  // The server answers the first one before it knows the second.
  items = applyItemChange(items, first, ME, item(LIST, 'n1', 'First', { position: 1 }))
  expect(shape(items)).toEqual([
    ['Second', 1],
    ['First', 2],
    ['Buy milk', 3],
  ])
})

test('done items: the last one completed first, open items left out', () => {
  const done = (id: string, position: number, at: string) =>
    item(LIST, id, id, { position, status: 'done', completed_at: at, completed_by: ME })
  const items = [
    done('a', 1, '2026-11-02T08:00:00Z'),
    MILK,
    done('b', 3, '2026-11-02T10:00:00Z'),
    done('c', 4, '2026-11-02T08:00:00Z'),
  ]
  expect(doneItemsNewestFirst(items).map((one) => one.id)).toEqual(['b', 'a', 'c'])
})

test('moving among the open items: one change to the new place, done items keep theirs', () => {
  const done = (id: string, position: number) => item(LIST, id, id, { position, status: 'done' })
  const eggs = item(LIST, 'i3', 'Boil eggs', { position: 4 })
  const tea = item(LIST, 'i4', 'Make tea', { position: 6 })
  // Open: milk, bread, eggs, tea; done ones before, between and after them.
  const items = [MILK, { ...BREAD, position: 2 }, done('d1', 3), eggs, done('d2', 5), tea, done('d3', 7)]
  const target = (change: ReturnType<typeof moveAmongOpen>) => (change?.kind === 'move' ? change.beforeItemId : 'none')

  // Down: right after the open item it passes, before what followed that one.
  expect(target(moveAmongOpen(items, MILK, 1))).toBe('d1')
  expect(target(moveAmongOpen(items, MILK, 2))).toBe('d2')
  // To the bottom: after the last open item, so the done items after it stay behind it too.
  expect(target(moveAmongOpen(items, MILK, 3))).toBe('d3')
  expect(target(moveAmongOpen([MILK, { ...BREAD, position: 2 }], MILK, 1))).toBeNull()
  // Up: right before the open item it passes.
  expect(target(moveAmongOpen(items, tea, 2))).toBe(eggs.id)
  expect(target(moveAmongOpen(items, tea, 0))).toBe(MILK.id)
  // Where it is already, or out of range: no change, so no request.
  expect(moveAmongOpen(items, eggs, 2)).toBeNull()
  expect(moveAmongOpen(items, eggs, 4)).toBeNull()
  expect(moveAmongOpen(items, done('d1', 3), 0)).toBeNull()

  // The expected list: the order the user dropped it in.
  const change = moveAmongOpen(items, MILK, 2)
  expect(change).not.toBeNull()
  const moved = applyItemChange(items, change!, ME)
  expect(moved.filter((one) => one.status === 'open').map((one) => one.title)).toEqual([
    'Bake bread',
    'Boil eggs',
    'Buy milk',
    'Make tea',
  ])
})
