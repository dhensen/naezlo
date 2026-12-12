import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router'

import type { Organization, Project } from '../orgs/hooks'
import { useProjects } from '../orgs/hooks'
import { listPath, orgPath, projectPath } from '../orgs/paths'
import { useProjectLists } from '../projects/hooks'
import { ErrorMessage } from './ErrorMessage'
import { NewProjectDialog } from './NewProjectDialog'

const NAV_LINK = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 md:py-1.5 md:text-sm'
const NAV_LINK_ACTIVE = 'bg-brand-50 font-semibold text-brand-700'
const NAV_LINK_IDLE = 'font-medium text-ink-700 hover:bg-ink-100 hover:text-ink-900'

const AGENTS_ICON = (
  <>
    <rect x="3" y="6" width="10" height="7" rx="1.5" />
    <path d="M8 6V3.5" />
    <circle cx="8" cy="2.75" r="0.75" />
    <path d="M6.25 9.25v1M9.75 9.25v1" />
  </>
)

const SETTINGS_ICON = (
  <>
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </>
)

// Whether the projects are folded away; kept in the browser, like the last organization.
const PROJECTS_FOLDED_KEY = 'projectsFolded'

function initiallyFolded(): boolean {
  try {
    return window.localStorage.getItem(PROJECTS_FOLDED_KEY) === 'true'
  } catch {
    // Storage can be switched off: open then.
    return false
  }
}

function rememberFolded(folded: boolean): void {
  try {
    if (folded) {
      window.localStorage.setItem(PROJECTS_FOLDED_KEY, 'true')
    } else {
      window.localStorage.removeItem(PROJECTS_FOLDED_KEY)
    }
  } catch {
    // Not remembered, nothing else.
  }
}

// The projects whose lists are folded away (all others show their lists), kept the same way.
const FOLDED_PROJECTS_KEY = 'foldedProjects'

function initiallyFoldedProjects(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(FOLDED_PROJECTS_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function rememberFoldedProjects(ids: string[]): void {
  try {
    if (ids.length > 0) {
      window.localStorage.setItem(FOLDED_PROJECTS_KEY, JSON.stringify(ids))
    } else {
      window.localStorage.removeItem(FOLDED_PROJECTS_KEY)
    }
  } catch {
    // Not remembered, nothing else.
  }
}

// A small square button in the heading row: 36px for a thumb in the drawer, smaller next to a mouse.
const HEADING_BUTTON =
  'flex size-9 shrink-0 items-center justify-center rounded-md text-ink-500 transition-opacity hover:bg-ink-200 hover:text-ink-900 md:size-7'

const CHEVRON = <path d="M4 6l4 4 4-4" />

/**
 * The number of open items at the right of a row. Hidden from screen readers there: the link
 * points to `OpenCountDescription` instead, so its name stays the name of the project or list.
 */
function OpenCount({ count }: { count: number }) {
  if (count === 0) {
    return null
  }
  return (
    <span aria-hidden="true" className="shrink-0 text-xs font-normal tabular-nums text-ink-400">
      {count}
    </span>
  )
}

/** Outside the link: what `aria-describedby` of the link points to. */
function OpenCountDescription({ id, count }: { id: string; count: number }) {
  if (count === 0) {
    return null
  }
  return (
    <span id={id} className="sr-only">
      {count === 1 ? '1 open item' : `${count} open items`}
    </span>
  )
}

/** A 16px line icon in front of a link of the sidebar. */
function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-4 shrink-0 opacity-80"
    >
      {children}
    </svg>
  )
}

interface SidebarProps {
  organization: Organization
  /** Whether it is shown at phone width, where it is a drawer; wider screens always show it. */
  open: boolean
  onNavigate: () => void
}

/**
 * The projects of the current organization that the user can see, each with its number of open
 * items, and the links to its agents and its settings. The heading row has "New project" (+) and
 * folds the projects away; with a mouse both show when the pointer is on the row (`reveal`), on a
 * touch screen they are always there.
 */
export function Sidebar({ organization, open, onNavigate }: SidebarProps) {
  const projects = useProjects(organization.id)
  const [creating, setCreating] = useState(false)
  const [folded, setFolded] = useState(initiallyFolded)
  const [foldedProjects, setFoldedProjects] = useState(initiallyFoldedProjects)
  const projectListId = useId()
  const noProjects = projects.data?.length === 0

  function fold(value: boolean) {
    setFolded(value)
    rememberFolded(value)
  }

  function foldProject(projectId: string, value: boolean) {
    const ids = foldedProjects.filter((id) => id !== projectId)
    const next = value ? [...ids, projectId] : ids
    setFoldedProjects(next)
    rememberFoldedProjects(next)
  }

  return (
    <>
      <aside
        id="sidebar"
        className={`${
          open ? 'fixed top-14 bottom-0 left-0 z-20 flex shadow-float' : 'hidden'
        } w-72 max-w-[85vw] shrink-0 flex-col border-r border-ink-200 bg-surface md:sticky md:top-14 md:z-auto md:flex md:h-[calc(100dvh-3.5rem)] md:w-64 md:self-start md:shadow-none`}
      >
        {/* Only the tree of projects and lists scrolls; its heading and the organization's
            links below it stay in sight. */}
        <nav aria-label="Projects" className="flex min-h-0 flex-1 flex-col gap-0.5 pt-3">
          <div className="reveal-group mx-3 flex shrink-0 items-center gap-0.5 rounded-lg py-0.5 pr-1 pl-2.5 hover:bg-ink-100">
            <h2 className="min-w-0 flex-1 truncate py-1 text-sm font-semibold text-ink-900">Projects</h2>
            {/* Every member of the organization may create a project. With none yet, the
                button is always shown: it is the next thing to do. */}
            <button
              type="button"
              aria-label="New project"
              title="New project"
              className={`${HEADING_BUTTON} ${noProjects ? '' : 'reveal'}`}
              onClick={() => setCreating(true)}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                aria-hidden="true"
                className="size-4"
              >
                <path d="M8 3.5v9M3.5 8h9" />
              </svg>
            </button>
            {/* Folded, the arrow stays in sight: it says there is more. */}
            <button
              type="button"
              aria-label={folded ? 'Show projects' : 'Hide projects'}
              title={folded ? 'Show projects' : 'Hide projects'}
              aria-expanded={!folded}
              aria-controls={projectListId}
              className={`${HEADING_BUTTON} ${folded ? '' : 'reveal'}`}
              onClick={() => fold(!folded)}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`size-4 transition-transform ${folded ? '-rotate-90' : ''}`}
              >
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
          </div>
          <div
            id={projectListId}
            hidden={folded}
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-3 pb-3"
          >
            {projects.isPending && (
              <p role="status" className="px-2 py-1 text-sm text-ink-500">
                Loading…
              </p>
            )}
            <ErrorMessage error={projects.error} />
            {noProjects && <p className="px-2.5 py-1 text-sm text-ink-500">No projects yet.</p>}
            {projects.data && projects.data.length > 0 && (
              <ul className="flex flex-col gap-0.5">
                {projects.data.map((project) => (
                  <SidebarProject
                    key={project.id}
                    organization={organization}
                    project={project}
                    // Folded with all projects, a project does not fetch its lists either.
                    shown={!folded}
                    open={!foldedProjects.includes(project.id)}
                    onOpen={(value) => foldProject(project.id, !value)}
                    onNavigate={onNavigate}
                  />
                ))}
              </ul>
            )}
          </div>
        </nav>
        <nav aria-label="Organization" className="mt-auto flex shrink-0 flex-col gap-0.5 border-t border-ink-200 p-3">
          {[
            { to: '/agents', label: 'Agents', icon: AGENTS_ICON },
            { to: '/settings', label: 'Settings', icon: SETTINGS_ICON },
          ].map((link) => (
            <NavLink
              key={link.to}
              to={orgPath(organization.slug, link.to)}
              className={({ isActive }) =>
                `${NAV_LINK} ${isActive ? NAV_LINK_ACTIVE : NAV_LINK_IDLE}`
              }
              onClick={onNavigate}
            >
              <NavIcon>{link.icon}</NavIcon>
              {link.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      {/* Next to the sidebar, not in it: the drawer has its own stacking order. */}
      {creating && (
        <NewProjectDialog
          organization={organization}
          onClose={() => {
            setCreating(false)
            onNavigate()
          }}
        />
      )}
    </>
  )
}

interface SidebarProjectProps {
  organization: Organization
  project: Project
  /** Whether the projects are on the screen at all (not folded away under their heading). */
  shown: boolean
  /** Whether the project's lists are shown under it. */
  open: boolean
  onOpen: (open: boolean) => void
  onNavigate: () => void
}

/**
 * A project in the sidebar, with an arrow in front that shows or hides its lists under it. The
 * lists come from the project page's own query (`useProjectLists`), so they follow every change
 * to a list or its items, also live ones, and are only fetched while they are shown.
 */
function SidebarProject({ organization, project, shown, open, onOpen, onNavigate }: SidebarProjectProps) {
  const lists = useProjectLists(project.id, shown && open)
  const listsId = useId()
  const countId = `project-count-${project.id}`
  const label = open ? `Hide lists of ${project.name}` : `Show lists of ${project.name}`

  return (
    <li className="relative">
      <NavLink
        to={projectPath(organization.slug, project.id)}
        aria-describedby={project.open_item_count > 0 ? countId : undefined}
        // Room at the left for the arrow, which lies on top of the link.
        className={({ isActive }) => `${NAV_LINK} pl-11 md:pl-9 ${isActive ? NAV_LINK_ACTIVE : NAV_LINK_IDLE}`}
        onClick={onNavigate}
      >
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        <OpenCount count={project.open_item_count} />
      </NavLink>
      <OpenCountDescription id={countId} count={project.open_item_count} />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={listsId}
        className="absolute top-0.5 left-0.5 flex size-9 items-center justify-center rounded-md text-ink-400 hover:bg-ink-200 hover:text-ink-900 md:top-1 md:left-1 md:size-6"
        onClick={() => onOpen(!open)}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`size-4 transition-transform ${open ? '' : '-rotate-90'}`}
        >
          {CHEVRON}
        </svg>
      </button>
      <div id={listsId} hidden={!open}>
        {open && lists.data?.length === 0 && (
          <p className="py-1.5 pr-2.5 pl-11 text-sm text-ink-400 md:py-1 md:pl-9">No lists yet.</p>
        )}
        {open && lists.data && lists.data.length > 0 && (
          <ul aria-label={project.name} className="flex flex-col gap-0.5 pt-0.5">
            {lists.data.map((list) => {
              const listCountId = `list-count-${list.id}`
              return (
                <li key={list.id}>
                  <NavLink
                    to={listPath(organization.slug, list.id)}
                    aria-describedby={list.open_item_count > 0 ? listCountId : undefined}
                    className={({ isActive }) =>
                      `${NAV_LINK} pl-11 md:pl-9 ${isActive ? NAV_LINK_ACTIVE : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900'}`
                    }
                    onClick={onNavigate}
                  >
                    <span className="min-w-0 flex-1 truncate">{list.name}</span>
                    <OpenCount count={list.open_item_count} />
                  </NavLink>
                  <OpenCountDescription id={listCountId} count={list.open_item_count} />
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </li>
  )
}
