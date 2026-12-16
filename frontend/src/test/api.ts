import { vi } from 'vitest'

import type { AppConfig, Me, Schemas } from '../api/client'

type Answer = Response | ((request: Request) => Response | Promise<Response>)

/** A JSON response, as the backend would send it. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** The backend's error shape. */
export function apiError(status: number, code: string, detail: string): Response {
  return json({ detail, code }, status)
}

export const NOT_SIGNED_IN = () => apiError(401, 'not_authenticated', 'Not signed in')

/**
 * Replace `fetch` with a fake backend for one test: `routes` maps `'GET /api/me'` to a
 * response or a function that makes one. `routes` may be changed while the test runs; a
 * request without a route fails the call. Returns the mock, to inspect the requests.
 */
export function mockApi(routes: Record<string, Answer>) {
  const fetchMock = vi.fn(async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const answer = routes[`${request.method} ${url.pathname}`]
    if (answer === undefined) {
      throw new Error(`No mocked route for ${request.method} ${url.pathname}`)
    }
    // A Response can be read once, so every call gets its own copy.
    return typeof answer === 'function' ? answer(request) : answer.clone()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

export const ADA: Me = {
  user: { id: '0190a000-0000-7000-8000-000000000001', email: 'ada@example.com', name: 'Ada Lovelace', avatar_url: null },
  organizations: [],
  appearance: { theme: 'system', accent: 'blue' },
}

export const ACME: Schemas['MyOrganizationOut'] = {
  id: '0190a000-0000-7000-8000-0000000000a1',
  name: 'Acme',
  slug: 'acme',
  role: 'owner',
}

export const BETA: Schemas['MyOrganizationOut'] = {
  id: '0190a000-0000-7000-8000-0000000000a2',
  name: 'Beta Works',
  slug: 'beta-works',
  role: 'member',
}

/** Ada as a member of Acme and Beta Works. Mock `GET /api/orgs/<id>/projects` for the sidebar. */
export const ADA_IN_ORGS: Me = { ...ADA, organizations: [ACME, BETA] }

/** A project as the API returns it. */
export function project(
  organization: Schemas['MyOrganizationOut'],
  id: string,
  name: string,
  overrides: Partial<Schemas['ProjectOut']> = {},
): Schemas['ProjectOut'] {
  return {
    id,
    organization_id: organization.id,
    name,
    description: null,
    created_by: ADA.user.id,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    role: 'admin',
    default_list_mode: 'human_only',
    open_item_count: 0,
    background: null,
    allow_personal_background: false,
    effective_background: null,
    personal_background_allowed: false,
    has_personal_background: false,
    ...overrides,
  }
}

/** A list as the API returns it. */
export function todoList(
  of: Schemas['ProjectOut'],
  id: string,
  name: string,
  overrides: Partial<Schemas['ListOut']> = {},
): Schemas['ListOut'] {
  return {
    id,
    project_id: of.id,
    project_name: of.name,
    organization_id: of.organization_id,
    name,
    description: null,
    mode: 'human_only',
    assignment_required: false,
    new_items_at: 'bottom',
    display: 'standard',
    position: 1,
    open_item_count: 0,
    role: 'admin',
    actions: ['read', 'change_items', 'comment', 'edit_list', 'administer'],
    background: null,
    allow_personal_background: false,
    effective_background: null,
    personal_background_allowed: false,
    has_personal_background: false,
    created_by: ADA.user.id,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    ...overrides,
  }
}

/** An item as the API returns it: open, without notes, added by Ada. */
export function item(
  of: Schemas['ListOut'],
  id: string,
  title: string,
  overrides: Partial<Schemas['ItemOut']> = {},
): Schemas['ItemOut'] {
  return {
    id,
    list_id: of.id,
    parent_id: null,
    title,
    notes: null,
    status: 'open',
    position: 1,
    created_by: { kind: 'user', id: ADA.user.id, name: ADA.user.name },
    completed_by: null,
    completed_at: null,
    assignee: null,
    comment_count: 0,
    agent_session: null,
    due_on: null,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    ...overrides,
  }
}

/** A comment as the API returns it: by Ada, who may delete it. */
export function comment(
  on: Schemas['ItemOut'],
  id: string,
  text: string,
  overrides: Partial<Schemas['CommentOut']> = {},
): Schemas['CommentOut'] {
  return {
    id,
    item_id: on.id,
    author: { kind: 'user', id: ADA.user.id, name: ADA.user.name },
    text,
    agent_session: null,
    created_at: '2026-11-02T09:30:00Z',
    can_delete: true,
    ...overrides,
  }
}

export const APP_URL = 'https://todos.example.com'
export const MCP_URL = `${APP_URL}/mcp`

export function config(overrides: Partial<AppConfig> = {}): Response {
  return json({
    dev_login_enabled: false,
    google_login_enabled: false,
    mcp_url: MCP_URL,
    public_base_url: APP_URL,
    email_enabled: false,
    ...overrides,
  })
}

export const GRACE: Schemas['MemberOut'] = {
  user_id: '0190a000-0000-7000-8000-000000000002',
  email: 'grace@example.com',
  name: 'Grace Hopper',
  role: 'member',
}

/** Ada as the owner of Acme, as the members API returns her. */
export const ADA_MEMBER: Schemas['MemberOut'] = {
  user_id: ADA.user.id,
  email: ADA.user.email,
  name: ADA.user.name,
  role: 'owner',
}

export const CLAUDE_AGENT: Schemas['AgentOut'] = {
  id: '0190a000-0000-7000-8000-0000000000f1',
  name: 'Claude',
  description: null,
  created_by: ADA.user.id,
  project_count: 0,
  list_count: 0,
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-01T10:00:00Z',
}

/** A grant for a member as the project and the list grants API return it. */
export function userGrant<Role extends Schemas['ListRole']>(id: string, member: Schemas['MemberOut'], role: Role) {
  return {
    id,
    principal_kind: 'user' as const,
    principal_id: member.user_id,
    name: member.name,
    email: member.email,
    role,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
  }
}

/** A grant for an agent as the project and the list grants API return it. */
export function agentGrant<Role extends Schemas['ListRole']>(id: string, agent: Schemas['AgentOut'], role: Role) {
  return {
    id,
    principal_kind: 'agent' as const,
    principal_id: agent.id,
    name: agent.name,
    email: null,
    role,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
  }
}

/** Someone invited to Acme who has not signed in yet, as `GET /api/orgs/<id>/invitees` returns them. */
export const ALAN_INVITED: Schemas['InviteeOut'] = {
  id: '0190a000-0000-7000-8000-0000000000e1',
  email: 'alan@example.com',
}

/** A pending grant for an invitation as the project and the list grants API return it. */
export function invitationGrant<Role extends Schemas['ListRole']>(
  id: string,
  invitee: Schemas['InviteeOut'],
  role: Role,
) {
  return {
    id,
    principal_kind: 'invitation' as const,
    principal_id: invitee.id,
    name: invitee.email,
    email: invitee.email,
    role,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
  }
}

let auditEvents = 0

/**
 * An audit event as the API returns it, done by Ada in a list. Every call gets its own id
 * and a later minute; `details` is what the action's service records (DECISIONS.md).
 */
export function auditEvent(
  of: Schemas['ListOut'],
  action: string,
  details: Record<string, unknown>,
  overrides: Partial<Schemas['AuditEventOut']> = {},
): Schemas['AuditEventOut'] {
  auditEvents += 1
  const number = String(auditEvents).padStart(4, '0')
  return {
    id: `0190a000-0000-7000-8000-00000000${number}`,
    created_at: `2026-11-02T10:${String(auditEvents % 60).padStart(2, '0')}:00Z`,
    actor: { kind: 'user', id: ADA.user.id, name: ADA.user.name },
    action,
    target_kind: action.split('.')[0],
    target_id: `0190a000-0000-7000-8000-10000000${number}`,
    project_id: of.project_id,
    list_id: of.id,
    details,
    ...overrides,
  }
}

/** Claude as the actor of an audit event. */
export const CLAUDE_ACTOR: Schemas['AuditActorOut'] = { kind: 'agent', id: CLAUDE_AGENT.id, name: CLAUDE_AGENT.name }
