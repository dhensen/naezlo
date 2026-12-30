import { storedBackgroundLabel } from '../backgrounds/presets'
import { formatDueDate } from '../items/due'
import { modeInfo } from '../lists/modes'
import type { ListMode } from '../lists/modes'
import { newItemsAtLabel } from '../lists/newItems'
import type { NewItemsAt } from '../lists/newItems'
import type { ListRole } from '../sharing/hooks'
import { ROLE_LABELS } from '../sharing/roles'
import type { AuditEvent } from './hooks'

// Turns an audit event into words. What an event carries in `details` is decided by the
// services that record it (DECISIONS.md, "Audit event recording"); everything is read
// defensively, because `details` is free-form JSON and old events stay as they were written.

/** Where the log is shown. In a project's log an event says which list it is about. */
export interface DescribeContext {
  scope: 'project' | 'list'
  /** The names of the project's lists by id; a deleted list is not in it. */
  listNames?: ReadonlyMap<string, string>
  /** The names by id of all lists the reader can see, also those of other projects. */
  visibleLists?: ReadonlyMap<string, string>
}

/** One changed field of an update, ready to show. */
export interface FieldChange {
  field: string
  label: string
  old: string
  new: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback
}

function quoted(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? `"${value}"` : fallback
}

function roleLabel(value: unknown): string {
  return typeof value === 'string' && value in ROLE_LABELS ? ROLE_LABELS[value as ListRole] : text(value, 'unknown')
}

/** The list an event of a project's log is about, as the end of a sentence. */
function listOf(event: AuditEvent, context: DescribeContext, preposition: string): string {
  if (context.scope === 'list') {
    return preposition === 'in' ? '' : ` ${preposition} this list`
  }
  const name = event.list_id === null ? undefined : context.listNames?.get(event.list_id)
  if (name !== undefined) {
    return ` ${preposition} the list "${name}"`
  }
  return preposition === 'in' ? '' : ` ${preposition} a list`
}

function isActor(event: AuditEvent, principal: Record<string, unknown>): boolean {
  return principal.kind === event.actor.kind && principal.id === event.actor.id
}

/** `made "X" a subtask of "Y"`, `made "X" an item of its own`, or `moved "X"` for another place. */
function movedSentence(event: AuditEvent, context: DescribeContext): string {
  const { title, parent, previous_parent: previous } = event.details
  const item = quoted(title, 'an item')
  const where = listOf(event, context, 'in')
  if (isRecord(parent)) {
    return `made ${item} a subtask of ${quoted(parent.title, 'an item')}${where}`
  }
  return isRecord(previous) ? `made ${item} an item of its own${where}` : `moved ${item}${where}`
}

/**
 * `moved "X" to the list "Y"`, or `here from the list "Y"` in the log of the list it went to.
 * The event has the lists' ids only: a list the reader cannot see (or that is gone) is
 * "another list".
 */
function movedToListSentence(event: AuditEvent, context: DescribeContext): string {
  const { title, from_list_id: from, to_list_id: to } = event.details
  const item = quoted(title, 'an item')
  const named = (id: unknown, fallback: string) => {
    const name = typeof id === 'string' ? (context.visibleLists?.get(id) ?? context.listNames?.get(id)) : undefined
    return name === undefined ? fallback : `the list "${name}"`
  }
  const arrived = event.list_id === to
  const other = named(arrived ? from : to, 'another list')
  if (context.scope === 'list') {
    return arrived ? `moved ${item} here from ${other}` : `moved ${item} to ${other}`
  }
  const own = named(event.list_id, 'a list')
  return arrived ? `moved ${item} to ${own} from ${other}` : `moved ${item} from ${own} to ${other}`
}

/** `picked up "X"` for the actor's own assignment, `assigned "X" to Grace` for someone else's. */
function assignmentSentence(event: AuditEvent, item: string): string {
  const key = event.action === 'item.assigned' ? 'assignee' : 'previous_assignee'
  const principal = isRecord(event.details[key]) ? event.details[key] : {}
  const name = text(principal.name, principal.kind === 'agent' ? 'an agent' : 'someone')
  if (event.action === 'item.assigned') {
    return isActor(event, principal) ? `picked up ${item}` : `assigned ${item} to ${name}`
  }
  return isActor(event, principal) ? `released ${item}` : `unassigned ${item} from ${name}`
}

/** The one change of an update that only changed the due date; null for any other update. */
function dueDateOnly(event: AuditEvent): { old: unknown; new: unknown } | null {
  const changes = event.details.changes
  if (event.action !== 'item.updated' || !isRecord(changes)) {
    return null
  }
  const fields = Object.keys(changes)
  const change = changes.due_on
  return fields.length === 1 && isRecord(change) ? { old: change.old, new: change.new } : null
}

/** `set the due date of "X" to 24 Dec 2026`, `removed the due date of "X"`, or `edited "X"`. */
function updatedSentence(event: AuditEvent, item: string): string {
  const due = dueDateOnly(event)
  if (due === null) {
    return `edited ${item}`
  }
  return typeof due.new === 'string' && due.new !== ''
    ? `set the due date of ${item} to ${formatDueDate(due.new)}`
    : `removed the due date of ${item}`
}

/** `deleted a comment on "X"`, naming the author when it was someone else's. */
function deletedCommentSentence(event: AuditEvent, item: string): string {
  const author = isRecord(event.details.author) ? event.details.author : {}
  if (isActor(event, author)) {
    return `deleted a comment on ${item}`
  }
  const name = text(author.name, author.kind === 'agent' ? 'an agent' : 'someone')
  return `deleted a comment by ${name} on ${item}`
}

function grantSentence(event: AuditEvent, where: string): string {
  const principal = isRecord(event.details.principal) ? event.details.principal : {}
  // A grant for an invitation waits for the sign-in; its name is the invited address.
  const name =
    principal.kind === 'invitation'
      ? `${text(principal.name, 'someone')} (invited)`
      : text(principal.name, principal.kind === 'agent' ? 'an agent' : 'someone')
  const role = event.details.role
  if (event.action.endsWith('.accepted')) {
    const accepted = isRecord(role) ? role.new : undefined
    return accepted === 'none'
      ? `accepted the invitation, with no access ${where}`
      : `accepted the invitation and got the role ${roleLabel(accepted)} ${where}`
  }
  if (event.action.endsWith('.revoked')) {
    return `removed the role ${roleLabel(role)} of ${name} ${where}`
  }
  const { old, new: next } = isRecord(role) ? role : { old: null, new: undefined }
  if (old !== null && old !== undefined) {
    return `changed the role of ${name} ${where}`
  }
  return next === 'none' ? `gave ${name} no access ${where}` : `gave ${name} the role ${roleLabel(next)} ${where}`
}

/**
 * What the actor did, to follow their name: `completed "Write tests"`. An action this
 * version does not know is named as it is stored.
 */
export function describeEvent(event: AuditEvent, context: DescribeContext): string {
  const { details } = event
  const item = `${quoted(details.title, 'an item')}${listOf(event, context, 'in')}`
  const project = `the project ${quoted(details.name, '')}`.trimEnd()
  const list = `the list ${quoted(details.name, '')}`.trimEnd()
  switch (event.action) {
    case 'project.created':
      return `created ${project}`
    case 'project.updated':
      return `changed ${project}`
    case 'project.deleted':
      return `deleted ${project}`
    case 'list.created':
      return `created ${list}`
    case 'list.updated':
      return `changed ${list}`
    case 'list.deleted':
      return `deleted ${list}`
    case 'item.created':
      return isRecord(details.parent)
        ? `added ${quoted(details.title, 'an item')} as a subtask of ${quoted(details.parent.title, 'an item')}${listOf(event, context, 'in')}`
        : `added ${item}`
    case 'item.updated':
      return updatedSentence(event, item)
    case 'item.completed':
      return `completed ${item}`
    case 'item.reopened':
      return `reopened ${item}`
    case 'item.moved':
      return movedSentence(event, context)
    case 'item.moved_to_list':
      return movedToListSentence(event, context)
    case 'item.deleted':
      return `deleted ${item}`
    case 'item.assigned':
    case 'item.unassigned':
      return assignmentSentence(event, item)
    case 'item.commented':
      return `commented on ${item}`
    case 'item.comment_deleted':
      return deletedCommentSentence(event, item)
    case 'project_grant.set':
    case 'project_grant.revoked':
    case 'project_grant.accepted':
      return grantSentence(event, 'on the project')
    case 'list_grant.set':
    case 'list_grant.revoked':
    case 'list_grant.accepted':
      return grantSentence(event, listOf(event, context, 'on').trimStart())
    default:
      return `did something else (${event.action})`
  }
}

/**
 * The start of a comment, kept by its `item.commented` event; null when there is none (also
 * once the comment was deleted, which takes it out of the log).
 */
export function eventExcerpt(event: AuditEvent): string | null {
  return event.action === 'item.commented' && typeof event.details.excerpt === 'string' && event.details.excerpt !== ''
    ? event.details.excerpt
    : null
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  mode: 'Mode',
  assignment_required: 'Assignment required',
  new_items_at: 'New items go',
  background: 'Background',
  allow_personal_background: 'Own backgrounds',
  title: 'Title',
  notes: 'Notes',
  agent_session: 'Agent session',
  due_on: 'Due date',
  position: 'Position',
  role: 'Role',
}

function shown(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return 'nothing'
  }
  if (field === 'mode' && typeof value === 'string') {
    return modeInfo(value as ListMode).label
  }
  if (field === 'new_items_at' && typeof value === 'string') {
    return newItemsAtLabel(value as NewItemsAt)
  }
  if (field === 'background' && typeof value === 'string') {
    return storedBackgroundLabel(value)
  }
  if (field === 'role') {
    return roleLabel(value)
  }
  if (field === 'due_on' && typeof value === 'string') {
    return formatDueDate(value)
  }
  if (typeof value === 'boolean') {
    return value ? 'on' : 'off'
  }
  if (typeof value === 'string') {
    return `"${value}"`
  }
  return typeof value === 'number' ? String(value) : JSON.stringify(value)
}

/**
 * The fields an event changed, with the value before and after: the `changes` of an update
 * or a move, and the role of a grant that was changed (not of a new one).
 */
export function eventChanges(event: AuditEvent): FieldChange[] {
  if (dueDateOnly(event) !== null) {
    // The sentence says it all ("set the due date of … to …").
    return []
  }
  const changes: Record<string, unknown> = isRecord(event.details.changes) ? { ...event.details.changes } : {}
  const role = event.details.role
  if (event.action.endsWith('_grant.set') && isRecord(role) && role.old !== null && role.old !== undefined) {
    changes.role = role
  }
  return Object.entries(changes).flatMap(([field, change]) =>
    isRecord(change)
      ? [
          {
            field,
            label: FIELD_LABELS[field] ?? field,
            old: shown(field, change.old),
            new: shown(field, change.new),
          },
        ]
      : [],
  )
}
