import { useCallback, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'

import { useMe } from '../auth/hooks'
import { useMembers } from '../orgs/hooks'
import type { Project } from '../orgs/hooks'
import type { ProjectRole, TodoList } from '../projects/hooks'
import {
  useAgents,
  useInheritedGrants,
  useInvitees,
  useListGrants,
  useProjectGrants,
  useRevokeListGrant,
  useRevokeProjectGrant,
  useSetListGrant,
  useSetProjectGrant,
  useShareListByEmail,
  useShareProjectByEmail,
} from '../sharing/hooks'
import type { GranteeKind, GrantRef, ListRole, PrincipalRef, ProjectGrant } from '../sharing/hooks'
import { ROLE_LABELS } from '../sharing/roles'
import { Avatar } from './Avatar'
import { Dialog, DIALOG_CANCEL, DIALOG_SUBMIT } from './Dialog'
import { ErrorMessage } from './ErrorMessage'
import { useDismiss } from './useDismiss'

const PROJECT_ROLES: readonly ProjectRole[] = ['viewer', 'editor', 'admin']
const LIST_ROLES: readonly ListRole[] = ['viewer', 'editor', 'admin', 'none']

const SELECT =
  'select rounded-lg border border-ink-300 bg-surface px-2 py-1.5 text-sm text-ink-900 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none'
const ROW_BUTTON = 'rounded-lg px-2 py-1 text-sm font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900'
const ROW_DANGER_BUTTON = 'rounded-lg px-2 py-1 text-sm font-medium text-ink-600 hover:bg-red-50 hover:text-red-700'
const NOTE = 'rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-700'
const ROWS = 'divide-y divide-ink-200 rounded-xl border border-ink-200'
const SECTION_HEADING = 'text-sm font-semibold text-ink-900'

const KIND_MARKERS: Record<GranteeKind, { label: string; className: string }> = {
  user: { label: 'Person', className: 'bg-ink-100 text-ink-700 ring-ink-200' },
  agent: { label: 'Agent', className: 'bg-agent-50 text-agent-800 ring-agent-200' },
  // Someone invited to the organization who has not signed in yet: the role waits for them.
  invitation: { label: 'Invited', className: 'bg-surface text-ink-600 ring-ink-300' },
}

/** Says whether a grantee is a person, an AI agent or someone who is invited. */
function KindMarker({ kind }: { kind: GranteeKind }) {
  const { label, className } = KIND_MARKERS[kind]
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${className}`}>
      {label}
    </span>
  )
}

/** The shape the project and the list grants share. */
interface Grant<Role extends ListRole> extends GrantRef {
  name: string
  email: string | null
  role: Role
}

function Principal({ grant }: { grant: Grant<ListRole> }) {
  return (
    // Wide enough to push the controls to a line of their own in a narrow dialog.
    <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
      <Avatar name={grant.name} kind={grant.principal_kind === 'agent' ? 'agent' : 'user'} className="size-8 text-xs" />
      <div className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-semibold wrap-anywhere text-ink-900">{grant.name}</span>
          <KindMarker kind={grant.principal_kind} />
        </span>
        {/* An invitation's name is its email address already. */}
        {grant.email !== null && grant.email !== grant.name && (
          <span className="text-xs break-all text-ink-600">{grant.email}</span>
        )}
      </div>
    </div>
  )
}

interface Mutation<Variables> {
  mutate: (variables: Variables, options?: { onSuccess?: () => void; onSettled?: () => void }) => void
  reset: () => void
  isPending: boolean
  error: unknown
}

/** Sharing with an email address (`POST .../grants/invite`); its answer says what happened. */
interface ShareByEmailMutation<Role> {
  mutate: (
    variables: { email: string; role: Role },
    options?: { onSuccess?: (result: { message: string }) => void },
  ) => void
  reset: () => void
  isPending: boolean
  error: unknown
}

interface GrantsProps<Role extends ListRole> {
  /** The name of the list of grants, also its heading. */
  heading: string
  /** What to say when there is no grant. */
  empty: string
  organizationId: string
  roles: readonly Role[]
  grants: { data: Grant<Role>[] | undefined; isPending: boolean; error: unknown }
  setGrant: Mutation<PrincipalRef & { role: Role }>
  shareByEmail: ShareByEmailMutation<Role>
  revoke: Mutation<GrantRef>
}

/** The grants with a role to change and a way to revoke, and the picker that adds one. */
function Grants<Role extends ListRole>({
  heading,
  empty,
  organizationId,
  roles,
  grants,
  setGrant,
  shareByEmail,
  revoke,
}: GrantsProps<Role>) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const busy = setGrant.isPending || revoke.isPending || shareByEmail.isPending

  function changeRole(grant: Grant<Role>, role: Role) {
    revoke.reset()
    shareByEmail.reset()
    setGrant.mutate({ principal_kind: grant.principal_kind, principal_id: grant.principal_id, role })
  }

  function revokeGrant(grant: Grant<Role>) {
    setGrant.reset()
    shareByEmail.reset()
    revoke.mutate(grant, { onSettled: () => setConfirming(null) })
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className={SECTION_HEADING}>{heading}</h3>
      {grants.isPending && (
        <p role="status" className="text-sm text-ink-500">
          Loading…
        </p>
      )}
      <ErrorMessage error={grants.error} />
      <ErrorMessage error={setGrant.error ?? revoke.error ?? shareByEmail.error} />
      {grants.data?.length === 0 && <p className="text-sm text-ink-600">{empty}</p>}
      {grants.data && grants.data.length > 0 && (
        <ul aria-label={heading} className={ROWS}>
          {grants.data.map((grant) => (
            <li key={grant.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <Principal grant={grant} />
              {confirming === grant.id ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    className={ROW_DANGER_BUTTON}
                    onClick={() => revokeGrant(grant)}
                  >
                    Yes, remove
                  </button>
                  <button type="button" className={ROW_BUTTON} onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-1">
                  <select
                    aria-label={`Role of ${grant.name}`}
                    value={grant.role}
                    disabled={busy}
                    onChange={(event) => changeRole(grant, event.target.value as Role)}
                    className={SELECT}
                  >
                    {roles.map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABELS[role]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove ${grant.name}`}
                    className={ROW_DANGER_BUTTON}
                    onClick={() => setConfirming(grant.id)}
                  >
                    Remove
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {grants.data && (
        <AddGrant
          organizationId={organizationId}
          roles={roles}
          taken={grants.data}
          busy={busy}
          setGrant={setGrant}
          shareByEmail={shareByEmail}
        />
      )}
    </section>
  )
}

interface AddGrantProps<Role extends ListRole> {
  organizationId: string
  roles: readonly Role[]
  /** The grantees that have a grant already: they are not offered again. */
  taken: PrincipalRef[]
  busy: boolean
  setGrant: Mutation<PrincipalRef & { role: Role }>
  shareByEmail: ShareByEmailMutation<Role>
}

/** Something the picker offers: a grantee of the organization, or an address to invite. */
type Choice =
  { kind: GranteeKind; id: string; label: string; search: string } | { kind: 'email'; email: string; label: string }

const GROUPS: { kind: GranteeKind | 'email'; label: string }[] = [
  { kind: 'user', label: 'People' },
  { kind: 'invitation', label: 'Invited' },
  { kind: 'agent', label: 'Agents' },
  { kind: 'email', label: 'Not in the organization' },
]

// Good enough to offer an invitation; the backend checks the address properly.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Owners and admins of the organization may invite someone new while sharing. */
function useCanInvite(organizationId: string): boolean {
  const role = useMe().data?.organizations.find((organization) => organization.id === organizationId)?.role
  return role === 'owner' || role === 'admin'
}

/**
 * The picker: type to find a member, an invited address or an agent of the organization, and
 * the role they get. An owner or admin of the organization can also type the email address of
 * someone new: "Invite <address>" invites them and gives them the role when they sign in.
 */
function AddGrant<Role extends ListRole>({
  organizationId,
  roles,
  taken,
  busy,
  setGrant,
  shareByEmail,
}: AddGrantProps<Role>) {
  const members = useMembers(organizationId)
  const agents = useAgents(organizationId)
  const invitees = useInvitees(organizationId)
  const canInvite = useCanInvite(organizationId)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Choice | null>(null)
  const [role, setRole] = useState<Role>(roles[0])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [notice, setNotice] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const listId = useId()
  const close = useCallback(() => {
    setOpen(false)
    setActive(-1)
  }, [])
  useDismiss(box, open, close)

  const free = (kind: GranteeKind, id: string) =>
    !taken.some((grant) => grant.principal_kind === kind && grant.principal_id === id)
  const everyone: Choice[] = [
    ...(members.data ?? []).map((member) => ({
      kind: 'user' as const,
      id: member.user_id,
      label: `${member.name} (${member.email})`,
      search: `${member.name} ${member.email}`,
    })),
    ...(invitees.data ?? []).map((invitee) => ({
      kind: 'invitation' as const,
      id: invitee.id,
      label: `${invitee.email} · invited`,
      search: invitee.email,
    })),
    ...(agents.data ?? []).map((agent) => ({
      kind: 'agent' as const,
      id: agent.id,
      label: agent.name,
      search: agent.name,
    })),
  ]
  const available = everyone.filter((choice) => choice.kind !== 'email' && free(choice.kind, choice.id))
  const loaded = members.data !== undefined && agents.data !== undefined && invitees.data !== undefined

  // While a choice is shown in the field, everything is offered again.
  const typed = picked === null ? query.trim().toLowerCase() : ''
  const matching = available.filter((choice) => choice.kind !== 'email' && choice.search.toLowerCase().includes(typed))
  const known =
    (members.data ?? []).some((member) => member.email.toLowerCase() === typed) ||
    (invitees.data ?? []).some((invitee) => invitee.email === typed)
  const newAddress = EMAIL.test(typed) && !known ? typed : null
  const options: Choice[] =
    newAddress !== null && canInvite
      ? [...matching, { kind: 'email', email: newAddress, label: `Invite ${newAddress}` }]
      : matching
  const ordered = GROUPS.flatMap((group) => options.filter((choice) => choice.kind === group.kind))

  function choose(choice: Choice) {
    setPicked(choice)
    setQuery(choice.label)
    close()
  }

  function type(value: string) {
    setQuery(value)
    setPicked(null)
    setNotice(null)
    setOpen(true)
    setActive(-1)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
      }
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (ordered.length === 0 ? -1 : (current + step + ordered.length) % ordered.length))
    } else if (event.key === 'Enter' && open && active >= 0 && active < ordered.length) {
      // Picks the option; the form is sent with the Add button.
      event.preventDefault()
      choose(ordered[active])
    } else if (event.key === 'Escape' && open) {
      // Closes the list, not the dialog around it.
      event.stopPropagation()
      close()
    }
  }

  function reset() {
    setPicked(null)
    setQuery('')
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (picked === null) {
      return
    }
    setNotice(null)
    if (picked.kind === 'email') {
      shareByEmail.mutate(
        { email: picked.email, role },
        {
          onSuccess: (result) => {
            reset()
            setNotice(result.message)
          },
        },
      )
    } else {
      setGrant.mutate({ principal_kind: picked.kind, principal_id: picked.id, role }, { onSuccess: reset })
    }
  }

  const optionId = (index: number) => `${listId}-${index}`
  const nothingLeft = loaded && available.length === 0

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <ErrorMessage error={members.error ?? agents.error ?? invitees.error} />
      {nothingLeft && (
        <p className="text-sm text-ink-600">
          Every member, invited person and agent of the organization is listed here.
        </p>
      )}
      {(!nothingLeft || canInvite) && (
        <div className="flex flex-wrap items-center gap-2">
          <div ref={box} className="relative w-full min-w-0 sm:w-auto sm:flex-1">
            <input
              role="combobox"
              aria-label="Person or agent"
              aria-expanded={open && ordered.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
              autoComplete="off"
              value={query}
              placeholder={
                !loaded
                  ? 'Loading…'
                  : canInvite
                    ? 'Name, or an email address to invite'
                    : 'Name of a person or an agent'
              }
              onChange={(event) => type(event.target.value)}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onKeyDown={onKeyDown}
              className={`${SELECT} w-full px-3`}
            />
            {open && ordered.length > 0 && (
              <ul
                id={listId}
                role="listbox"
                aria-label="People, invited people and agents"
                className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-ink-200 bg-surface py-1 shadow-float"
              >
                {GROUPS.map((group) => {
                  const inGroup = ordered.filter((choice) => choice.kind === group.kind)
                  if (inGroup.length === 0) {
                    return null
                  }
                  return [
                    <li
                      key={group.kind}
                      role="presentation"
                      className="px-3 pt-2 pb-1 text-xs font-medium text-ink-500"
                    >
                      {group.label}
                    </li>,
                    ...inGroup.map((choice) => {
                      const index = ordered.indexOf(choice)
                      return (
                        <li
                          key={choice.kind === 'email' ? 'email' : `${choice.kind}:${choice.id}`}
                          id={optionId(index)}
                          role="option"
                          aria-selected={index === active}
                          // Keeps the focus in the field: the press must not dismiss the list first.
                          onPointerDown={(event) => event.preventDefault()}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => choose(choice)}
                          className={`flex min-h-9 cursor-pointer items-center px-3 py-1.5 text-sm wrap-anywhere text-ink-900 ${
                            index === active ? 'bg-brand-50' : 'hover:bg-ink-50'
                          } ${choice.kind === 'email' ? 'font-medium text-brand-700' : ''}`}
                        >
                          {choice.label}
                        </li>
                      )
                    }),
                  ]
                })}
              </ul>
            )}
          </div>
          <select
            aria-label="Role"
            value={role}
            onChange={(event) => setRole(event.target.value as Role)}
            className={SELECT}
          >
            {roles.map((candidate) => (
              <option key={candidate} value={candidate}>
                {ROLE_LABELS[candidate]}
              </option>
            ))}
          </select>
          <button type="submit" disabled={busy || picked === null} className={DIALOG_SUBMIT}>
            {picked?.kind === 'email' ? 'Invite' : 'Add'}
          </button>
        </div>
      )}
      {newAddress !== null && !canInvite && (
        <p className="text-sm text-ink-600">
          {newAddress} is not in the organization. Only its owners and admins can invite someone new.
        </p>
      )}
      {notice !== null && (
        <p role="note" className={NOTE}>
          {notice}
        </p>
      )}
    </form>
  )
}

const OWNERS_NOTE = 'Owners and admins of the organization always have full access.'

function Done({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex justify-end">
      <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
        Done
      </button>
    </div>
  )
}

/** Who a project is shared with: the grants, their roles, and a picker to add one. */
export function ShareProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const grants = useProjectGrants(project.id)
  const setGrant = useSetProjectGrant(project)
  const shareByEmail = useShareProjectByEmail(project)
  const revoke = useRevokeProjectGrant(project)

  return (
    <Dialog title={`Share ${project.name}`} wide onClose={onClose}>
      <div className="mt-4 flex flex-col gap-4">
        <p className="text-sm text-ink-600">
          A role on the project counts for all its lists, unless a list gives someone a role of their own.{' '}
          {OWNERS_NOTE}
        </p>
        <Grants
          heading="People and agents with access"
          empty="Nobody has a role on this project yet."
          organizationId={project.organization_id}
          roles={PROJECT_ROLES}
          grants={grants}
          setGrant={setGrant}
          shareByEmail={shareByEmail}
          revoke={revoke}
        />
        <Done onClose={onClose} />
      </div>
    </Dialog>
  )
}

/**
 * Who a list is shared with: the grants on the list itself (which replace the role on the
 * project, `No access` hides the list) and, apart from them, what comes from the project.
 */
export function ShareListDialog({ list, onClose }: { list: TodoList; onClose: () => void }) {
  const grants = useListGrants(list.id)
  const inherited = useInheritedGrants(list.id)
  const setGrant = useSetListGrant(list)
  const shareByEmail = useShareListByEmail(list)
  const revoke = useRevokeListGrant(list)

  const replaced = (grant: ProjectGrant) =>
    grants.data?.some(
      (own) => own.principal_kind === grant.principal_kind && own.principal_id === grant.principal_id,
    ) ?? false

  return (
    <Dialog title={`Share ${list.name}`} wide onClose={onClose}>
      <div className="mt-4 flex flex-col gap-4">
        {list.mode === 'human_only' && (
          <p role="note" className={NOTE}>
            This list is human only: AI agents cannot access it, whatever role they are given here or on the
            project.
          </p>
        )}
        <Grants
          heading="Access to this list only"
          empty="Nobody has a role of their own on this list."
          organizationId={list.organization_id}
          roles={LIST_ROLES}
          grants={grants}
          setGrant={setGrant}
          shareByEmail={shareByEmail}
          revoke={revoke}
        />
        <p className="text-sm text-ink-600">
          A role given here replaces the role from the project on this list. “No access” hides the list from
          someone.
        </p>
        <section className="flex flex-col gap-2">
          <h3 className={SECTION_HEADING}>Access from the project {list.project_name}</h3>
          {inherited.isPending && (
            <p role="status" className="text-sm text-ink-500">
              Loading…
            </p>
          )}
          <ErrorMessage error={inherited.error} />
          {inherited.data?.length === 0 && (
            <p className="text-sm text-ink-600">Nobody has a role on the project.</p>
          )}
          {inherited.data && inherited.data.length > 0 && (
            <ul aria-label="Access from the project" className={ROWS}>
              {inherited.data.map((grant) => (
                <li key={grant.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <Principal grant={grant} />
                  {replaced(grant) ? (
                    <span className="text-sm text-ink-500">
                      <s>{ROLE_LABELS[grant.role]}</s> (replaced on this list)
                    </span>
                  ) : (
                    <span className="text-sm text-ink-700">{ROLE_LABELS[grant.role]}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-ink-600">{OWNERS_NOTE}</p>
        </section>
        <Done onClose={onClose} />
      </div>
    </Dialog>
  )
}
