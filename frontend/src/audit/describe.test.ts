import { expect, test } from 'vitest'

import { ACME, ADA, auditEvent, project, todoList } from '../test/api'
import { describeEvent, eventChanges, eventExcerpt } from './describe'

const WEBSITE = project(ACME, 'p1', 'Website')
const BACKLOG = todoList(WEBSITE, 'l1', 'Backlog')
const IN_LIST = { scope: 'list' } as const
const IN_PROJECT = { scope: 'project', listNames: new Map([[BACKLOG.id, BACKLOG.name]]) } as const
const GRACE = { kind: 'user', id: 'u2', name: 'Grace Hopper' }
// A grant for someone who is invited and has not signed in yet.
const INVITED = { kind: 'invitation', id: 'i2', name: 'alan@example.com' }
// The actor of the `auditEvent` fixture.
const ADA_ACTOR = { kind: 'user', id: ADA.user.id, name: ADA.user.name }

test.each([
  ['project.created', { name: 'Website' }, 'created the project "Website"'],
  ['project.updated', { name: 'Website', changes: {} }, 'changed the project "Website"'],
  ['project.deleted', { name: 'Website' }, 'deleted the project "Website"'],
  ['list.created', { name: 'Backlog', mode: 'mixed' }, 'created the list "Backlog"'],
  ['list.updated', { name: 'Backlog', changes: {} }, 'changed the list "Backlog"'],
  ['list.deleted', { name: 'Backlog' }, 'deleted the list "Backlog"'],
  ['item.created', { title: 'Buy milk' }, 'added "Buy milk"'],
  [
    'item.created',
    { title: 'Buy milk', parent: { id: 'p1', title: 'Bake a cake' } },
    'added "Buy milk" as a subtask of "Bake a cake"',
  ],
  ['item.updated', { title: 'Buy milk', changes: {} }, 'edited "Buy milk"'],
  [
    'item.updated',
    { title: 'Buy milk', changes: { due_on: { old: null, new: '2026-12-24' } } },
    'set the due date of "Buy milk" to 24 Dec 2026',
  ],
  [
    'item.updated',
    { title: 'Buy milk', changes: { due_on: { old: '2026-12-24', new: null } } },
    'removed the due date of "Buy milk"',
  ],
  [
    'item.updated',
    { title: 'Buy milk', changes: { due_on: { old: null, new: '2026-12-24' }, notes: { old: null, new: 'Oat' } } },
    'edited "Buy milk"',
  ],
  ['item.completed', { title: 'Buy milk' }, 'completed "Buy milk"'],
  ['item.reopened', { title: 'Buy milk' }, 'reopened "Buy milk"'],
  ['item.moved', { title: 'Buy milk', changes: {} }, 'moved "Buy milk"'],
  [
    'item.moved',
    { title: 'Buy milk', parent: { id: 'p1', title: 'Bake a cake' }, previous_parent: null },
    'made "Buy milk" a subtask of "Bake a cake"',
  ],
  [
    'item.moved',
    { title: 'Buy milk', parent: null, previous_parent: { id: 'p1', title: 'Bake a cake' } },
    'made "Buy milk" an item of its own',
  ],
  ['item.deleted', { title: 'Buy milk' }, 'deleted "Buy milk"'],
  ['item.assigned', { title: 'Buy milk', assignee: GRACE, previous_assignee: null }, 'assigned "Buy milk" to Grace Hopper'],
  ['item.assigned', { title: 'Buy milk', assignee: ADA_ACTOR, previous_assignee: GRACE }, 'picked up "Buy milk"'],
  ['item.unassigned', { title: 'Buy milk', previous_assignee: GRACE }, 'unassigned "Buy milk" from Grace Hopper'],
  ['item.unassigned', { title: 'Buy milk', previous_assignee: ADA_ACTOR }, 'released "Buy milk"'],
  ['item.commented', { title: 'Buy milk', comment_id: 'c1', excerpt: 'Oat milk?' }, 'commented on "Buy milk"'],
  ['item.comment_deleted', { title: 'Buy milk', comment_id: 'c1', author: ADA_ACTOR }, 'deleted a comment on "Buy milk"'],
  ['item.comment_deleted', { title: 'Buy milk', comment_id: 'c1', author: GRACE }, 'deleted a comment by Grace Hopper on "Buy milk"'],
  ['project_grant.set', { principal: GRACE, role: { old: null, new: 'editor' } }, 'gave Grace Hopper the role Editor on the project'],
  ['project_grant.set', { principal: GRACE, role: { old: 'viewer', new: 'editor' } }, 'changed the role of Grace Hopper on the project'],
  ['project_grant.revoked', { principal: GRACE, role: 'editor' }, 'removed the role Editor of Grace Hopper on the project'],
  ['list_grant.set', { principal: GRACE, role: { old: null, new: 'viewer' } }, 'gave Grace Hopper the role Viewer on this list'],
  ['list_grant.set', { principal: GRACE, role: { old: null, new: 'none' } }, 'gave Grace Hopper no access on this list'],
  ['list_grant.revoked', { principal: GRACE, role: 'none' }, 'removed the role No access of Grace Hopper on this list'],
  [
    'project_grant.set',
    { principal: INVITED, role: { old: null, new: 'viewer' } },
    'gave alan@example.com (invited) the role Viewer on the project',
  ],
  ['list_grant.revoked', { principal: INVITED, role: 'editor' }, 'removed the role Editor of alan@example.com (invited) on this list'],
  [
    'project_grant.accepted',
    { principal: GRACE, role: { old: null, new: 'editor' }, invitation: { id: 'i1', email: 'grace@example.com' } },
    'accepted the invitation and got the role Editor on the project',
  ],
  ['list_grant.accepted', { principal: GRACE, role: { old: null, new: 'none' } }, 'accepted the invitation, with no access on this list'],
  ['token.issued', {}, 'did something else (token.issued)'],
])('%s in a list log: %s', (action, details, sentence) => {
  expect(describeEvent(auditEvent(BACKLOG, action, details), IN_LIST)).toBe(sentence)
})

test('an item that went to another list: named when the reader can see that list', () => {
  const details = { title: 'Buy milk', from_list_id: BACKLOG.id, to_list_id: 'l2' }
  const left = auditEvent(BACKLOG, 'item.moved_to_list', details)
  const arrived = auditEvent({ ...BACKLOG, id: 'l2' }, 'item.moved_to_list', details)
  const visibleLists = new Map([
    [BACKLOG.id, BACKLOG.name],
    ['l2', 'Groceries'],
  ])

  expect(describeEvent(left, IN_LIST)).toBe('moved "Buy milk" to another list')
  expect(describeEvent(arrived, IN_LIST)).toBe('moved "Buy milk" here from another list')
  expect(describeEvent(left, { ...IN_LIST, visibleLists })).toBe('moved "Buy milk" to the list "Groceries"')
  expect(describeEvent(arrived, { ...IN_LIST, visibleLists })).toBe('moved "Buy milk" here from the list "Backlog"')
  expect(describeEvent(left, IN_PROJECT)).toBe('moved "Buy milk" from the list "Backlog" to another list')
  expect(describeEvent(arrived, { ...IN_PROJECT, visibleLists })).toBe(
    'moved "Buy milk" to the list "Groceries" from the list "Backlog"',
  )
})

test('a project log names the list of an item or a list grant, when the list still exists', () => {
  const added = auditEvent(BACKLOG, 'item.created', { title: 'Buy milk' })
  expect(describeEvent(added, IN_PROJECT)).toBe('added "Buy milk" in the list "Backlog"')
  expect(describeEvent({ ...added, list_id: 'gone' }, IN_PROJECT)).toBe('added "Buy milk"')

  const granted = auditEvent(BACKLOG, 'list_grant.set', { principal: GRACE, role: { old: null, new: 'admin' } })
  expect(describeEvent(granted, IN_PROJECT)).toBe('gave Grace Hopper the role Admin on the list "Backlog"')
  expect(describeEvent({ ...granted, list_id: 'gone' }, IN_PROJECT)).toBe('gave Grace Hopper the role Admin on a list')
  // The list's own events carry its name already.
  expect(describeEvent(auditEvent(BACKLOG, 'list.created', { name: 'Backlog' }), IN_PROJECT)).toBe(
    'created the list "Backlog"',
  )
})

test('details that are missing or odd still give a sentence', () => {
  expect(describeEvent(auditEvent(BACKLOG, 'item.completed', {}), IN_LIST)).toBe('completed an item')
  expect(describeEvent(auditEvent(BACKLOG, 'list.deleted', { name: 7 }), IN_LIST)).toBe('deleted the list')
  expect(describeEvent(auditEvent(BACKLOG, 'list_grant.set', { principal: { kind: 'agent' } }), IN_LIST)).toBe(
    'gave an agent the role unknown on this list',
  )
  expect(eventChanges(auditEvent(BACKLOG, 'item.updated', { changes: 'no' }))).toEqual([])
})

test('changes: the fields of an update with the old and the new value', () => {
  const edited = auditEvent(BACKLOG, 'item.updated', {
    title: 'Buy oat milk',
    changes: { title: { old: 'Buy milk', new: 'Buy oat milk' }, notes: { old: null, new: 'Two cartons.' } },
  })
  expect(eventChanges(edited)).toEqual([
    { field: 'title', label: 'Title', old: '"Buy milk"', new: '"Buy oat milk"' },
    { field: 'notes', label: 'Notes', old: 'nothing', new: '"Two cartons."' },
  ])
  const session = auditEvent(BACKLOG, 'item.updated', {
    title: 'Buy milk',
    changes: { agent_session: { old: null, new: 'claude --resume abc' } },
  })
  expect(eventChanges(session)).toEqual([
    { field: 'agent_session', label: 'Agent session', old: 'nothing', new: '"claude --resume abc"' },
  ])
  // A due date changed together with something else shows as a change; alone the sentence says it.
  const dueAndTitle = auditEvent(BACKLOG, 'item.updated', {
    title: 'Buy milk',
    changes: { title: { old: 'Milk', new: 'Buy milk' }, due_on: { old: '2026-12-24', new: null } },
  })
  expect(eventChanges(dueAndTitle)).toEqual([
    { field: 'title', label: 'Title', old: '"Milk"', new: '"Buy milk"' },
    { field: 'due_on', label: 'Due date', old: '24 Dec 2026', new: 'nothing' },
  ])
  const dueOnly = auditEvent(BACKLOG, 'item.updated', {
    title: 'Buy milk',
    changes: { due_on: { old: null, new: '2026-12-24' } },
  })
  expect(eventChanges(dueOnly)).toEqual([])

  const list = auditEvent(BACKLOG, 'list.updated', { name: 'Backlog', changes: { mode: { old: 'human_only', new: 'mixed' } } })
  expect(eventChanges(list)).toEqual([{ field: 'mode', label: 'Mode', old: 'Human only', new: 'Mixed' }])
  const newItems = auditEvent(BACKLOG, 'list.updated', {
    name: 'Backlog',
    changes: { new_items_at: { old: 'bottom', new: 'top' } },
  })
  expect(eventChanges(newItems)).toEqual([
    { field: 'new_items_at', label: 'New items go', old: 'At the bottom', new: 'At the top' },
  ])
  const background = auditEvent(BACKLOG, 'list.updated', {
    name: 'Backlog',
    changes: {
      background: { old: 'sunset-gradient', new: 'image:0190a000-0000-7000-8000-0000000000f1' },
      allow_personal_background: { old: false, new: true },
    },
  })
  expect(eventChanges(background)).toEqual([
    { field: 'background', label: 'Background', old: 'Sunset', new: 'an uploaded image' },
    { field: 'allow_personal_background', label: 'Own backgrounds', old: 'off', new: 'on' },
  ])

  const moved = auditEvent(BACKLOG, 'item.moved', { title: 'Buy milk', changes: { position: { old: 3, new: 1 } } })
  expect(eventChanges(moved)).toEqual([{ field: 'position', label: 'Position', old: '3', new: '1' }])

  // A changed grant shows both roles; a new one says its role in the sentence.
  const changed = auditEvent(BACKLOG, 'list_grant.set', { principal: GRACE, role: { old: 'viewer', new: 'none' } })
  expect(eventChanges(changed)).toEqual([{ field: 'role', label: 'Role', old: 'Viewer', new: 'No access' }])
  const fresh = auditEvent(BACKLOG, 'list_grant.set', { principal: GRACE, role: { old: null, new: 'viewer' } })
  expect(eventChanges(fresh)).toEqual([])
  expect(eventChanges(auditEvent(BACKLOG, 'item.completed', { title: 'Buy milk' }))).toEqual([])
})

test('excerpt: the start of a comment, while the comment exists', () => {
  expect(eventExcerpt(auditEvent(BACKLOG, 'item.commented', { title: 'Buy milk', excerpt: 'Oat milk?' }))).toBe('Oat milk?')
  // A deleted comment's event has no excerpt any more.
  expect(eventExcerpt(auditEvent(BACKLOG, 'item.commented', { title: 'Buy milk', comment_id: 'c1' }))).toBeNull()
  expect(eventExcerpt(auditEvent(BACKLOG, 'item.created', { title: 'Buy milk', excerpt: 'x' }))).toBeNull()
})
