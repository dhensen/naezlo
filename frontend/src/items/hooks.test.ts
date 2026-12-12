import { expect, test } from 'vitest'

import { ACME, item, project, todoList } from '../test/api'
import { addItem, applyItemChange, doneItemsNewestFirst } from './hooks'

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
