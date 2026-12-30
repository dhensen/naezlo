# todolist

A multi-tenant todolist app that humans and AI agents share. Features: `README.md`.
Stack, domain model and rules: `DECISIONS.md` (it wins over personal preference).

## Public repository

This repository is public. Everything specific to running the hosted service (servers,
accounts, deploy details, and anything taken from using the app, including our own lists)
lives in a separate private repository; here a change gets only its generic outcome (a
decision in `DECISIONS.md`, a convention below). When unsure whether something is specific
to the hosted service, ask before committing.

## Layout

- `src/naezlo/`: backend package (`app.py` has the `create_app()` factory, `mailer.py` the Mailgun client, `live.py` the live updates (PostgreSQL NOTIFY to the open browser tabs), `config.py` the
  `Settings`, `db.py` the SQLAlchemy `Base`, mixins, engine and `get_session`, `models/` the ORM models,
  `services/` the domain logic, `permissions.py` the permission service, `principals.py` the `Principal` actor type, `api/` the routers under `/api`, `auth.py` the session helpers and
  `current_user`, `google.py` the Google OpenID Connect client, `errors.py` the API errors,
  `mcp_server/` the MCP server at `/mcp`)
- `migrations/`: Alembic environment and `versions/`
- `docker-compose.yml`: PostgreSQL 18 on host port 5435 with the databases `todolist`, `todolist_test`
  and `todolist_e2e`
- `tests/`: pytest tests
- `frontend/`: the React single-page app (Vite, TypeScript strict, React Router, Tailwind CSS 4, npm);
  `frontend/e2e/` holds the Playwright specs

## Run

```sh
uv sync
cp .env.example .env   # once
docker compose up -d   # PostgreSQL; wait until `docker compose ps` shows "healthy"
uv run alembic upgrade head
uv run uvicorn naezlo.app:create_app --factory --reload
```

Health check: `GET http://localhost:8000/healthz`.

To sign in locally without Google, set `DEV_LOGIN=true` in `.env` and
`POST /api/auth/dev-login {"email": ..., "name": ...}`. It is off by default and must stay off
in production (the app refuses to start with it there).

## Database and migrations

```sh
docker compose up -d                                   # start PostgreSQL (dev + test databases)
uv run alembic upgrade head                            # migrate the dev database
uv run alembic revision --autogenerate -m "add users"  # new migration from model changes
uv run alembic downgrade -1                            # undo the last migration
uv run alembic check                                   # fails when models and migrations differ
```

Alembic reads `DATABASE_URL` through `Settings`. The test suite needs no manual migration:
it empties `todolist_test` and migrates it to head at the start of every run.

## Quality checks

All of these must pass before a commit (pytest needs `docker compose up -d`):

```sh
uv run ruff check
uv run ruff format --check
uv run pyright
uv run pytest
```

`uv run ruff format` and `uv run ruff check --fix` fix most style problems.

## Frontend

```sh
npm --prefix frontend install        # once, and after package.json changes
npm --prefix frontend run dev        # Vite on http://localhost:5173, proxies the backend paths to :8000
npm --prefix frontend run build      # type-checks and writes frontend/dist (git-ignored)
npm --prefix frontend run lint       # eslint
npm --prefix frontend run typecheck  # tsc -b --noEmit
npm --prefix frontend run test       # vitest run
npm --prefix frontend run gen:api    # after an API change: frontend/openapi.json + src/api/schema.d.ts
npm --prefix frontend run e2e        # Playwright (Chromium, headless) against the real backend
npx --prefix frontend playwright install chromium   # once per machine, and after a Playwright upgrade
```

`lint`, `typecheck`, `test` and `e2e` must pass before a commit, like the backend checks. With the
dev server, set `PUBLIC_BASE_URL=http://localhost:5173` in `.env`. FastAPI serves `frontend/dist`
itself when it exists at startup (`FRONTEND_DIST`), so `build` + uvicorn is the production setup.

## Conventions

- Configuration comes from environment variables through `naezlo.config.Settings`
  (pydantic-settings). Every new setting gets a placeholder line in `.env.example`.
  Never commit secret values; `.env` is git-ignored.
- Build the app with `create_app(settings)`; don't create a module-level `app`.
  Tests pass their own `Settings(_env_file=None, ...)` so a local `.env` can't affect them.
- pyright runs in strict mode on `src/` and standard mode on `tests/`.
- Tests are async (`asyncio_mode = "auto"`): write `async def test_...` and use the
  `client` fixture (httpx `AsyncClient` on the ASGI app) from `tests/conftest.py`.
- The product name lives in `Settings.app_name` only.
- Models subclass `naezlo.db.Base` (plus `UUIDPrimaryKeyMixin` / `TimestampMixin`) and their
  module is imported in `src/naezlo/models/__init__.py`, otherwise autogenerate misses them.
- Schema changes go through a new Alembic migration; never edit a committed one. Review the
  autogenerated file before committing.
- Routes take the database session as `session: SessionDep` (from `naezlo.db`). It is one
  transaction per request: committed when the handler returns, rolled back when it raises.
  Service code calls `session.flush()`, not `session.commit()`.
- Tests that touch the database use the `db_session` fixture. It is the same session the app
  gets through `client`, and everything is rolled back after each test.
- Enum columns use `value_enum(MyStrEnum, "type_name")` from `naezlo.db`. Autogenerate does not
  drop the PostgreSQL enum type on downgrade: add `sa.Enum(name="type_name").drop(op.get_bind())`
  to `downgrade()` by hand, and check with `alembic upgrade head && alembic downgrade base`.
- Relationships are `lazy="raise"`; load them with `selectinload(...)` or query explicitly.
- Emails are stored lowercased; look users up with `naezlo.models.normalize_email(email)`.
- A new object's `id` is `None` until the first flush. Link new objects through relationships
  (`Membership(organization=org, ...)`) or flush before using the id.
- Routers live in `src/naezlo/api/<area>.py` and are included in `api/__init__.py` (prefix `/api`).
  Logic that the MCP tools will share goes in `src/naezlo/services/`; routes stay thin.
- Routes that need a signed-in user take `user: CurrentUser` (from `naezlo.auth`); settings come
  from `settings: SettingsDep` (from `naezlo.config`), never from `get_settings()` in a route.
- A change that people should see without a reload needs nothing extra when it records an audit
  event with a `project_id`: `record_event` announces it (`naezlo.live.publish`, in the same
  transaction). The browser then fetches the queries under `['projects', <id>]` or
  `['lists', <id>]` again (`frontend/src/live/hooks.ts`), so keep a new query of a project or a
  list under one of those keys. Details: "Live updates" in `DECISIONS.md`.
- Errors: raise `naezlo.errors.AppError(status, code, detail)` or a subclass (`NotFoundError`,
  `NotAuthenticatedError`). The body is `{"detail": ..., "code": ...}`. Don't raise `HTTPException`.
- Google login goes through `naezlo.google.GoogleClient` (`app.state.google`, `None` when not
  configured). Tests never reach Google: they put a `GoogleClient(..., transport=httpx2.MockTransport(...))`
  on `app.state.google` (see `FakeGoogle` in `tests/test_auth_google.py`).
- Absolute URLs of this app are built from `Settings.public_base_url`, not from the request.
- Tests sign in with `await sign_in(client, email, name)` from `tests/helpers.py`. The test
  settings have `dev_login=True`; a second user in one test needs a second `AsyncClient` on `app`.
- Org-scoped routes (`/api/orgs/{org_id}/...`) take `org: OrgContextDep` (from `naezlo.api.deps`):
  it gives `org.organization`, `org.membership`, `org.role` and `org.user`, and answers 404 to
  non-members. Use `org: OrgAdminContextDep` when the action needs an owner or admin (403 for a
  member). Don't compare roles in a route; add a rule function to the service and a dependency.
- 404 means "you can't see it", 403 (`ForbiddenError`) means "you can see it but may not do this".
- A rule that depends on the target (who may remove whom) lives in the service function, which
  raises `ForbiddenError` / `NotFoundError` / `ConflictError(code, detail)` itself (see
  `change_member_role` and `remove_member` in `services/organizations.py`). 409s get a specific code.
- Tests with more users: the `other_client` and `third_client` fixtures (`tests/conftest.py`) and
  `add_member(db_session, org_id, user_id, role)` from `tests/helpers.py`.
- Invitations live in `services/invitations.py`; `get_or_create_user` accepts the pending ones on
  every sign-in. An enum that is a subset of another (`InvitationRole`) gets its own PostgreSQL type.
- Email goes through `naezlo.mailer.Mailer` (Mailgun's HTTP API; `app.state.mailer`, `None` while
  `MAILGUN_API_KEY`, `MAILGUN_API_URL` or `MAIL_FROM` is missing) and a route takes it as
  `mailer: MailerDep`. What a mail says is a function that returns a `Mail` (`services/invitation_mails.py`:
  text and HTML from the same paragraphs, names escaped, the product name from `Settings.app_name`, links
  from `Settings.public_base_url`). Send with `try_send(mailer, mail)` (`naezlo.mailer`), after the change is flushed: a mail
  that fails never undoes what it is about, and the answer says whether it went out (`email_sent`).
  Tests put a `Mailer(..., transport=httpx2.MockTransport(...))` on `app.state.mailer` (the `mailgun`
  fixture in `tests/test_invitation_mails.py`); the e2e backend has one that accepts everything.
- Testing a constraint: `begin_nested()` flushes pending objects before the savepoint starts, so add
  the bad row inside it (use `add_in_savepoint` from `tests/helpers.py`).
- The actor type is `naezlo.principals.Principal` (kind `user | agent`, id, organization_id, name).
  Permission checks and audit events take a `Principal`; `org.principal` gives the caller's in an
  org-scoped route, `Principal.for_agent(agent)` an agent's.
- A 409 that comes from a unique constraint: make the change and flush inside
  `async with session.begin_nested()` and turn `IntegrityError` into a `ConflictError` (see
  `services/agents.py`). Assign the attributes inside the block: `begin_nested()` flushes first.
- After an UPDATE, `updated_at` is expired; `await session.refresh(obj)` before returning it.
- Project-scoped routes (`/api/projects/{project_id}...`) take `ctx: ProjectContextDep` (viewer or
  higher), `ProjectEditorContextDep` or `ProjectAdminContextDep` (from `naezlo.api.deps`, all built
  with `require_project_role(ProjectRole.X)`): 404 `Project not found` without a role, 403 when the
  role is too low. They give `ctx.project`, `ctx.role`, `ctx.user` and `ctx.principal`. A router file
  can export two routers (`org_router` and `router` in `api/projects.py`); include both in
  `api/__init__.py`.
- Permission rules live in `src/naezlo/permissions.py` and take a `Principal`:
  `effective_project_role(session, principal, project)`, `role_at_least(role, minimum)` and
  `visible_projects(principal)` (a `select` to filter lists). Add new rules there, not in routes.
- `PrincipalKind` is defined in `models/project_grant.py` (PostgreSQL type `principal_kind`) and
  re-exported by `naezlo.principals`. A table that reuses an existing enum type needs
  `postgresql.ENUM(..., create_type=False)` in its migration and must not drop the type on downgrade.
- Tests give a user a project role with `grant_project_role(db_session, project_id, user_id, role)`
  (`tests/helpers.py`); an organization member without a grant sees no project.
- Project grants: `services/project_grants.py` (`list_project_grants`, `set_project_grant`,
  `revoke_project_grant`), routes in `api/project_grants.py`. A principal that may not get a grant
  is a 422 raised as `AppError(422, "invalid_principal", ...)`. List grants (US-014) follow this shape.
- Unpack multi-entity rows directly (`for grant, user, agent in await session.execute(...)`);
  `Result.tuples()` is deprecated in this SQLAlchemy version.
- Lists: model `TodoList` / enum `ListMode` (`models/todo_list.py`), `services/lists.py`
  (`list_lists`, `create_list(session, principal, project, ...)`, `update_list`, `delete_list`,
  `default_list_mode`), routes in `api/lists.py` (`project_router` and `router`).
- List-scoped routes (`/api/lists/{list_id}...`) take `ctx: ListContextDep` (read),
  `ListItemEditorContextDep` (add items), `ListEditorContextDep` (change the list) or
  `ListAdminContextDep` (grants, delete), built with `require_list_action(ListAction.X)`:
  404 `List not found` when the list does not exist for the caller, 403 when the role is too low
  (`forbidden`) or the list mode forbids it (`list_ai_only`). They give `ctx.todo_list`,
  `ctx.project`, `ctx.access`, `ctx.role`, `ctx.user` and `ctx.principal`.
- The one permission check for a list or its items is `list_access(session, principal, todo_list,
  project)` in `permissions.py`: None (404) or a `ListAccess` with `allows(action)` /
  `require(action)` for a `ListAction` (`READ`, `CHANGE_ITEMS`, `EDIT_LIST`, `ADMINISTER`). It
  combines `effective_list_role` with the list mode and the principal kind; don't use
  `effective_list_role` alone to decide access. New list or item operations (also MCP tools) pick
  a `ListAction`; a new kind of operation gets a new member with its rule in `ListAccess.denial`.
- A list created in a test without a mode is `human_only` (the organization has no agent yet), so
  it is invisible to agents: create it with `"mode": "mixed"` or `"ai_only"` for agent tests.
- List grants: model `ListGrant` / enum `ListRole` (`none | viewer | editor | admin`,
  `models/list_grant.py`), `services/list_grants.py` (`list_list_grants`, `set_list_grant`,
  `revoke_list_grant`), routes in `api/list_grants.py`. A list grant replaces the project role on
  that list; organization owners and admins stay admin. `ListRole.project_role` maps to a
  `ProjectRole` (None for `none`).
- Anything that returns several lists filters with `visible_lists(principal, project)` from
  `permissions.py` (`list_lists(session, principal, project)` does). The list index route takes
  `ctx: ProjectListsContextDep`, which also admits a caller with only a list grant.
- Columns that come from an outer join are typed non-optional in a `Row`; `cast` them before an
  `is None` check or pyright (strict) reports an unnecessary comparison.
- Tests give a user a list role with `grant_list_role(db_session, list_id, user_id, ListRole.X)`.
- Items: model `Item` / enum `ItemStatus` (`models/item.py`), `services/items.py` (`list_items`,
  `create_item(session, principal, todo_list, title, notes)`, `update_item(session, principal, item, ...)`,
  `delete_item`), routes in `api/items.py` (`list_router` and `router`). Item-scoped routes
  (`/api/items/{item_id}...`) take `ctx: ItemContextDep` (read) or `ItemEditorContextDep` (change,
  built with `require_item_action`): 404 `Item not found`, 403 as for a list; they give `ctx.item`,
  `ctx.todo_list`, `ctx.project`, `ctx.access`, `ctx.role`, `ctx.user` and `ctx.principal`.
- "Who did it" columns are a `<verb>_by_kind` + `<verb>_by_id` pair without a foreign key (see
  `Item.created_by_*`), filled from a `Principal`.
- Item positions are 1 to n per list (unique constraint `uq_items_list_id_position`, deferred to the
  commit). Anything that changes them takes `_lock_list` first and shifts neighbours with
  `_shift_positions` (`services/items.py`: `create_item`, `move_item`, `delete_item`); never set
  `Item.position` elsewhere. Tests never commit: check a deferred constraint with
  `add_in_savepoint(db_session, obj, check_deferred=True)`.
- Subtasks: an item with a `parent_id` (one level deep), right after its parent in the positions. Any change of
  positions keeps that block together (`_block_size`, `list_subtasks` in `services/items.py`), and a done item has no
  open subtasks (`update_item`; 409 `open_subtasks`). Tests: `tests/test_subtasks.py`. In the frontend the cache is
  the flat list: take the rows with `parent_id === null` and `subtasksOf(items, item)`, never `items` as the rows;
  a subtask's row is `ItemRow` without `subtasks`, in the list named "Subtasks of <title>"
  (`src/pages/Subtasks.test.tsx`, `frontend/e2e/subtasks.spec.ts`).
- Another parent for an item: `set_item_parent` (`services/items.py`), `PUT /api/items/{id}/parent`, MCP `set_item_parent`;
  in the frontend the `parent` `ItemChange` and `possibleParents` (`src/items/hooks.ts`), `components/ParentDialog.tsx`.
  A dialog to pick one thing out of many is a `ChoiceDialog` (`components/ChoiceDialog.tsx`: a `combobox` with its
  `option`s below it, then a button to confirm). Tests: `tests/test_item_parent.py`, `src/pages/Subtasks.test.tsx`,
  `frontend/e2e/item-parent.spec.ts` (with `SCREENSHOT_DIR` also pictures, light and dark).
- An item can go to another list (`move_item_to_list` in `services/items.py`, `POST /api/items/{id}/move-to-list`,
  MCP `move_item_to_list`), so `item.list_id` read before a lock can be old: a service function that changes a given
  item, or something on it, takes its lock and then calls `reread_item(session, item)` (`lock=True` when it has no
  list lock), never a bare `session.refresh(item)`: 409 `item_moved`. Several lists are locked with `_lock_lists`. An
  event about two lists carries ids, not names. Frontend: the `toList` `ItemChange`, `components/MoveToListDialog.tsx`,
  `components/ItemElsewhere.tsx`; all lists the user can see: `useOrganizationLists` (`src/orgs/hooks.ts`). Tests:
  `tests/test_move_to_list.py` (a new function that takes an item gets a row in `CHANGES`),
  `src/pages/MoveToList.test.tsx`, `frontend/e2e/move-to-list.spec.ts`.
- A bulk `update(Model)` that must not bump `updated_at` sets `updated_at=Model.updated_at`, and
  uses `.execution_options(synchronize_session="fetch")` so loaded objects get the new values.
- Audit log: model `AuditEvent` / enum `AuditAction` (`models/audit_event.py`), `record_event(session,
  principal, action, *, target_kind, target_id, project_id, list_id, details)` and `changes(old, new)`
  in `services/audit.py`. Every service function that changes a project, list, item or grant takes
  the acting `Principal` and records its event itself, after the change (routes and MCP tools don't).
  A new kind of change gets an `AuditAction` member, an event with the target's name in `details`
  (`changes: {field: {old, new}}` for updates) and a test in `tests/test_audit.py`. No event when
  nothing changed.
- In tests all rows share one `created_at` (one transaction): order events by `AuditEvent.id` (UUIDv7).
- Reading the audit log: `project_events` / `list_events` in `services/audit.py` (an `EventPage` with
  `events` and `next_cursor`, filters in an `EventFilter`), routes in `api/audit.py`
  (`GET /api/projects/{id}/audit`, `GET /api/lists/{id}/audit`, admins only). Another paged list
  follows this shape: keyset on `(created_at, id)`, opaque cursor, `limit` 1 to 200 (default 50).
- Several query parameters: a pydantic model taken as `query: Annotated[MyQuery, Query()]`
  (see `AuditQuery` in `api/audit.py`).
- OAuth server for MCP clients (hand-written, not the SDK's provider; see DECISIONS.md): models in
  `models/oauth.py` (`OAuthClient`, `OAuthAuthorizationRequest`, `OAuthAuthorizationCode`, `OAuthAccessToken`,
  `OAuthRefreshToken`),
  logic in `services/oauth.py`, routes in `api/oauth.py`. Its `root_router` holds the spec-defined
  paths at the app root (`/.well-known/...`, `/register`, `/authorize`, later `/token`, `/revoke`) and
  is included in `app.py`; routes under `/api/oauth/...` go in a normal `router` in the same file.
- Authorization flow: `GET /authorize` validates (`validate_authorization_request`), stores an
  `OAuthAuthorizationRequest` (10 minutes, deleted when answered) and redirects to the SPA page
  `/oauth/consent?request=<id>`, or to `/login?next=/authorize?...` without a session. The consent
  page uses `GET /api/oauth/requests/{id}` and `POST .../approve {agent_id}` / `.../deny`, which
  return `{redirect_url}` (`AppError`s, not `OAuthError`s). Build every authorization response with
  `authorization_response_url(settings, redirect_uri, state, **params)`: it adds `state` and `iss`.
- Who may authorize which agent: `can_authorize_agent` / `authorizable_agents` in `permissions.py`.
- A route that works with and without a session takes `user: OptionalCurrentUser` (`naezlo.auth`).
- OAuth endpoints raise `naezlo.errors.OAuthError(error, description, status_code=400)` (body
  `{"error", "error_description"}`), not `AppError`. They parse the body themselves so a bad request
  is an OAuth error, not FastAPI's 422.
- OAuth URLs are built from `Settings.oauth_issuer` (no trailing slash) and `Settings.mcp_resource_url`.
  Build the SDK's metadata models with `Model.model_validate({... strings ...})`: `AnyHttpUrl("http://host")`
  adds a trailing slash, and clients compare the issuer as a string.
- Codes and tokens: `new_token()` gives the plain value, `hash_token()` what is stored and looked up
  (`services/oauth.py`). Never store or log the plain value. The only scope is `MCP_SCOPE` (`mcp`).
- Tokens: `services/oauth_tokens.py` (`token_request`, `revoke_token`, `resolve_access_token(session, token)`,
  which gives the agent `Principal` or None), routes `POST /token` and `POST /revoke`. They take a
  form body (`parse_form`); clients are public and identified by the `client_id` field. Every token
  check goes through `_authorized_agent`: a token is dead when the approving user may no longer
  authorize the agent.
- A request's transaction is rolled back when the handler raises. An error that must keep its
  changes (revoking tokens after a replayed code: `ReplayedGrantError`) is caught in the route and
  returned with `oauth_error_response(error)` from `naezlo.errors`.
- Look a client up with `find_client(session, client_id)` (`services/oauth.py`), not `session.get`:
  the id comes from the request and PostgreSQL rejects a NUL byte in a text parameter.
- In a test, change a loaded row by setting the attribute and flushing (`row.expires_at = ...`);
  a bulk `update()` leaves the objects already in the shared session stale.
- For anything about MCP or its OAuth flow, read the installed SDK (`.venv/lib/python3.14/site-packages/mcp/`,
  version 2.x: `MCPServer`, `mcp.server.auth`, `mcp.client.auth`) and the spec revision 2026-07-28
  (`https://modelcontextprotocol.io/specification/latest/basic/authorization`) instead of memory.
- MCP server: `src/naezlo/mcp_server/` (`server.py` builds the SDK `MCPServer` per app, stateless
  streamable HTTP with JSON responses; `context.py` the bearer check and `agent_context`; `tools.py`
  the tools). `create_app` routes `/mcp` to it and runs its session manager in the lifespan.
- A new MCP tool goes in `register_tools(server, agent_context)` (`mcp_server/tools.py`):
  `@server.tool()` on an `async def` with a docstring (the description agents see) that returns a
  pydantic model, and inside it `async with agent_context() as ctx:` for `ctx.principal` (the agent)
  and `ctx.session` (one transaction per call, committed at the end of the block). Call the service
  functions with `ctx.principal`; permission checks go through `permissions.py` as in the routes.
- Code outside a route opens a session with `app.state.session_scope()` (`naezlo.db.transaction`);
  the `app` fixture replaces it with the test's `db_session`.
- Lists across all projects of a principal's organization: `accessible_lists(principal)` in
  `permissions.py` (`visible_lists(principal, project)` is that, narrowed to one project).
- MCP tests (`tests/test_mcp.py`): `agent_token(client)` gives `(Authorized, token)`, and
  `async with mcp_client(app, token) as mcp:` the SDK client on the ASGI app (`await mcp.call_tool(...)`,
  `result.structured_content`). It runs the app lifespan (`running(app)`); enter it in the test body,
  never in a fixture (the task group must start and stop in the same task). Raw requests:
  `mcp_http(app, token)`, an `httpx2` client on `http://localhost:8000` (the only allowed `Host`).
  Give the agent a list with `grant_agent(db_session, list_id, agent_id, ListRole.X)` on a `mixed` list.
- MCP tool errors: raise an `AppError` (`NotFoundError`, `ForbiddenError`, `access.require(action)`)
  inside `agent_context()`; it becomes the SDK's `ToolError` with the error's `detail`, which the
  agent reads as `Error executing tool <name>: <detail>`. Write the detail for a model (say what to
  call instead). Load a list in a tool with `_accessible_list(ctx, list_id, ListAction.X)`
  (`mcp_server/tools.py`): the list, its project and the `ListAccess`, or the not-found error.
- MCP tools return a pydantic model with a named array (`ListList(lists=[...])`), never a bare list;
  parameters are `Annotated[uuid.UUID, Field(description=...)]`.
- Read helpers for the tools: `list_accessible_lists(session, principal, project=None)`
  (`services/lists.py`, lists with their project), `count_items(session, list_ids)` and
  `list_items(session, todo_list, include_done=...)` (`services/items.py`),
  `list_reachable_projects` (`services/projects.py`, on `reachable_projects`: a role on the project or a
  visible list in it).
- MCP tool tests: `call(mcp, tool, **arguments)` and `error_of(mcp, tool, **arguments)` in
  `tests/test_mcp_read_tools.py`, with `grant_agent_project`, `add_list`, `add_item`, `project_of`.
- MCP write tools (`add_item`, `update_item`, `complete_item`, `reopen_item`, `move_item`,
  `delete_item` in `mcp_server/tools.py`): load the item with `_accessible_item(ctx, item_id,
  ListAction.CHANGE_ITEMS)` and call the item service. A tool whose name is also an imported service
  function is defined as `<name>_tool` with `@server.tool(name="<name>")`. Return `_changed_item(item)`.
- `ItemTitle` / `ItemNotes` (the accepted title and notes) live in `services/items.py`; the API
  models and the MCP tool parameters both use them. In a tool, an optional text that can be removed
  is removed with an empty string (a left-out argument and null look the same).
- MCP path constraints: `/mcp/p/<project_id>` and `/mcp/l/<list_id>` (`naezlo.mcp_scope`,
  `mcp_server/scoped.py`). A tool loads lists and items through `_accessible_list` /
  `_accessible_item` (they apply `ctx.scope` with `ctx.reaches`), and a query of several lists
  goes through `ctx.narrow`. A new tool that only leads outside a constraint goes in `HIDDEN_TOOLS`;
  a `project_id` parameter is dropped and filled in under a project by itself. Tests:
  `tests/test_mcp_scopes.py` (`connected(app, token, path)` inside `running(app)`), or
  `mcp_client(app, token, path=...)`.
- MCP `create_list` needs the editor role on the project (tests: `tests/test_mcp_create_list.py`).
  `ListName` / `ListDescription` live in `services/lists.py`.
- MCP write-tool tests: `tests/test_mcp_write_tools.py` (`shared_list(client, db_session, role, mode)`
  gives `(authorized, token, list_id)`, `events_since`, `assert_by_agent`).

- The end-to-end onboarding test is `tests/test_mcp_oauth_e2e.py`: the SDK's `OAuthClientProvider`
  as `auth` on the `mcp_http` client, with a `Browser` (the user's `client`) as its redirect and
  callback handlers. A change to the OAuth endpoints, the consent API or the /mcp challenge must
  keep it passing; extend it rather than adding a second full-flow test (the one beside it runs the
  flow from a constrained `/mcp/p/<id>` address).
- Frontend layout: `frontend/src/main.tsx` (the `BrowserRouter`), `App.tsx` (the `<Routes>`; tests
  render it in a `MemoryRouter`), `pages/<Name>Page.tsx`, `config.ts` (`APP_NAME`, the only place
  with the product name in the frontend), tests next to the code as `*.test.tsx`. Import from
  `react-router` (v8; there is no `react-router-dom`). Tailwind 4 has no config file: it is the
  `@tailwindcss/vite` plugin plus `@import 'tailwindcss'` in `src/index.css`.
- Frontend tests: vitest without globals (`import { expect, test } from 'vitest'`), jsdom, Testing
  Library with the jest-dom matchers (`src/test/setup.ts`). The vitest config is in `vite.config.ts`.
- TypeScript stays on 6.0 until typescript-eslint supports 7 (its peer range ends below 6.1).
- Paths the backend owns are listed twice and must stay equal: `BACKEND_PATHS` in
  `frontend/src/backendPaths.ts` (the dev proxy in `vite.config.ts`, and `isBackendPath`) and
  `BACKEND_PREFIXES` in `src/naezlo/frontend.py` (what the SPA fallback never answers). A new
  backend path outside `/api` goes in both.
- `install_frontend(app, settings.frontend_dist)` (`src/naezlo/frontend.py`) is the last route of
  `create_app`: GET/HEAD outside the backend paths get a file of the build or `index.html`. The test
  settings have `frontend_dist=None`; a test that wants a build overrides the `settings` fixture
  (see `tests/test_frontend.py`).
- API types: `npm --prefix frontend run gen:api` writes `frontend/openapi.json` (from
  `python -m naezlo.openapi`) and `frontend/src/api/schema.d.ts` (openapi-typescript); both are
  committed, never edited by hand. Run it after every change to a route or an API model:
  `tests/test_openapi.py` fails when the saved schema is behind.
- Frontend API calls: `unwrap(api.GET('/api/...', { params, body }))` from `src/api/client.ts`
  (openapi-fetch on the generated `paths`): the body, or a thrown `ApiError` (`status`, `code`,
  `message` = the backend's `detail`). Body types: `Schemas['MeOut']`. Use it inside TanStack Query
  hooks (`useQuery` / `useMutation`); the client comes from `createQueryClient()`
  (`src/api/queryClient.ts`), which also signs the user out of the UI on any 401.
- Frontend auth: `src/auth/hooks.ts` (`useMe` (data null = signed out), `useAppConfig`,
  `useDevLogin`, `useSignOut`), `src/auth/RequireAuth.tsx` (the guard: every route except `/login`
  goes inside it in `App.tsx`, within `AppLayout`), `src/auth/next.ts` (`safeNextPath`, `loginPath`,
  `leaveTo` for a full page load to a backend path such as `/authorize`).
- Show every error with `<ErrorMessage error={...} />` (`src/components/ErrorMessage.tsx`,
  `role="alert"`); it takes an `ApiError`, any `Error`, a string, or null (renders nothing).
- Frontend tests with the API: `mockApi({'GET /api/me': json(ADA), ...})` (`src/test/api.ts`, also
  `apiError`, `NOT_SIGNED_IN`, `config`) and then `renderApp('/path')` (`src/test/render.tsx`: the
  whole app, fresh query client, current location in `screen.getByTestId('location')`). The routes
  object may be changed during the test (after a sign-in, `routes['GET /api/me'] = json(ADA)`).
- End-to-end tests: `npm --prefix frontend run e2e` builds the frontend and runs the Playwright
  specs in `frontend/e2e/*.spec.ts` (config: `frontend/playwright.config.ts`, Chromium only). Playwright
  starts the backend itself with `uv run python -m naezlo.e2e --port 8765` (`src/naezlo/e2e.py`):
  the database `todolist_e2e` (`E2E_DATABASE_URL`; created when missing, emptied and migrated at
  every start), dev-login on, the built frontend served by FastAPI. It needs `docker compose up -d`.
  Another port: `E2E_PORT=8766 npm --prefix frontend run e2e`. A failure leaves a trace and a
  screenshot in `frontend/test-results/` (git-ignored, like `frontend/playwright-report/`).
- A spec signs in with `const user = await signIn(page)` from `frontend/e2e/helpers.ts` (import it
  as `./helpers.ts`): the dev-login form with a new unique email (`uniqueUser()`), so every test has
  its own user and default organization (`user.organizationName`). `signIn(page, { user, path })`
  signs an existing user in again or starts on another page; `signOut(page, user)` uses the menu.
  Tests run in parallel on one database that is only emptied before the run: never assert on
  global state (counts over all rows), only on what the test's own user made.
- Vitest only picks up `src/**/*.test.{ts,tsx}`; Playwright only `e2e/*.spec.ts`. Every UI story
  gets a spec; find elements by role and label (`getByRole`, `getByLabel`), not by CSS class.
- Organization pages are routes under `/o/:orgSlug` in `App.tsx` (inside `AppLayout`, which adds
  the sidebar there). In a page, `useCurrentOrganization()` (`src/orgs/hooks.ts`) gives
  `{ slug, organization }` from the route and `/api/me`; build links with `orgPath(slug, '/rest')`
  (`src/orgs/paths.ts`). `/` redirects to the last used organization (`localStorage`).
- Frontend data hooks per area live in `src/<area>/hooks.ts` (`src/orgs/hooks.ts`: `useProjects`,
  `projectsKey(orgId)`, `useCreateOrganization`). A mutation that changes a list updates or
  invalidates that list's query key, so the sidebar follows.
- A dropdown menu closes through `useDismiss(ref, open, onDismiss)` (`src/components/useDismiss.ts`;
  pass a stable `onDismiss`), not an `onBlur` handler. A dialog follows `NewOrganizationDialog`
  (`role="dialog"`, `aria-modal`, labelled by its heading, Escape and Cancel close it).
- Frontend test fixtures: `ADA` has no organization (`/` shows the empty start); `ADA_IN_ORGS` is in
  `ACME` and `BETA`, and a test that renders `/o/acme` must mock `GET /api/orgs/${ACME.id}/projects`
  (`json([])` or `project(ACME, id, name)` rows). `localStorage` is cleared after every test.
- E2E: after `signIn(page)` the URL is `/o/<slug>`; the slug of a test user is not predictable
  (`ada-lovelace-7`), so read it from `GET /api/me` with `page.request` (see `organizations(page)` in
  `frontend/e2e/shell.spec.ts`). `page.request.post(...)` is fine to set data up that the story under
  test does not create itself. The specs are type-checked without the DOM library.
- `unique_slug` (`services/organizations.py`) holds an advisory lock until the transaction ends;
  anything else that must pick a free value and insert it under concurrency does the same.
- Organization settings: `frontend/src/pages/OrganizationSettingsPage.tsx` (sections for the name, the
  members and the invitations), hooks in `src/orgs/hooks.ts` (`useMembers`, `useChangeMemberRole`,
  `useRemoveMember`, `useInvitations`, `useInvite`, `useRevokeInvitation`, `useRenameOrganization`,
  `useForgetOrganization`). What a role may do in the UI is derived from `organization.role` (from
  `/api/me`); a mutation that changes the user's own role or membership must update `ME_KEY` too.
- A `select` gets its name from `aria-label` or a `<label htmlFor>` next to it. Wrapped inside a
  `<label>`, its options become part of the name and `getByLabel('Role', { exact: true })` finds nothing.
- A destructive row action asks in the row ("Yes, remove" / "Cancel", see `MembersSection`), not with
  `window.confirm`. Sidebar links that are not projects go in the `nav` named "Organization".
- `mutate(..., { onSuccess })` callbacks of a component do not run once it is unmounted: when a
  success removes the page (leaving an organization), navigate and update the cache together in that
  callback, not in the hook's own `onSuccess` first.
- E2E with a second person: `const context = await browser.newContext()`, a page from it, and
  `signIn(thatPage, { user: uniqueUser('Grace Hopper') })`; close the context at the end
  (`frontend/e2e/organization-settings.spec.ts`).
- Projects in the UI: the page is `/o/:orgSlug/p/:projectId` (`projectPath(slug, id)` in
  `src/orgs/paths.ts`, `src/pages/ProjectPage.tsx`), hooks in `src/projects/hooks.ts` (`useProject`,
  `useProjectLists`, `projectKey`, `projectListsKey`, `useCreateProject`, `useUpdateProject`,
  `useDeleteProject`, `roleAtLeast(role, 'editor')`). `ProjectOut.role` is the caller's effective
  role (`effective_project_roles` in `permissions.py` for several projects); `ListOut.open_item_count`
  the items that are not done. Hide a control the role does not allow; never disable it.
- A new dialog is built on `<Dialog title onClose>` (`src/components/Dialog.tsx`, with the
  `DIALOG_*` class names for its inputs and buttons); it is rendered outside the sidebar's `<aside>`.
  Test fixtures: `project(ACME, id, name, { role })` and `todoList(project, id, name, { mode })`;
  a test that renders a project page mocks `GET /api/projects/<id>` and `.../lists`.
- A new field on an API model: add it to the exact-key assertions in the backend tests
  (`set(body) == {...}`), run `gen:api`, and add it to the fixtures in `frontend/src/test/api.ts`.
- Lists in the UI: `frontend/src/lists/` (`modes.ts`: `MODES`, `modeInfo`; `hooks.ts`: `useCreateList`,
  `useUpdateList`, `useDeleteList`, `listAllows(list, 'edit_list')`), `components/ModeBadge.tsx`
  (`ModeBadge`, `ModeIcon`) and `components/ListDialogs.tsx`. `ListOut.actions` says what the caller
  may do with a list (role and mode together, from `ListAccess.actions`); show a list control with
  `listAllows`, never by comparing roles or modes in the frontend. `ProjectOut.default_list_mode` is
  the mode a new list gets by default. Several lists of one project: `list_accesses` in `permissions.py`.
- A mutation that changes cached data uses `applyToCache(queryClient, key, update)`
  (`src/api/queryClient.ts`), not a bare `setQueryData`: it cancels a fetch that started before the
  change. Before `invalidateQueries` after a mutation, `await queryClient.cancelQueries({ queryKey })`.
- The router runs with `useTransitions={false}` (`main.tsx`, `src/test/render.tsx`), so `navigate(...)`
  and a cache change in the same callback render together. `useSignOut` hands `forget` to the
  caller's `onSuccess`, to call right after `navigate('/login')`.
- A row button has the visible text "Edit" and `aria-label="Edit <name>"`; in Playwright the page's
  own "Edit" button then needs `{ name: 'Edit', exact: true }`.
- Items in the UI: the list page is `/o/:orgSlug/l/:listId` (`listPath(slug, id)`, `src/pages/ListPage.tsx`),
  hooks in `src/items/hooks.ts` (`useItems`, `itemsKey`, `useChangeItems(list, user, onError)` with `user` `{id, name}`) and
  `useList` / `listKey` in `src/lists/hooks.ts`. Every item change is an `ItemChange` (`add | update |
  move | delete`, `addItem(listId, title)`) and goes through `useChangeItems`: optimistic with
  `applyItemChange` (pure and idempotent; extend it for a new kind of change), rolled back on an
  error, one request at a time per list (`scope`). Don't write a second mutation for items.
- Callbacks passed to `mutate(...)` only run for the last call when several are under way: an
  error handler for a mutation that is fired repeatedly goes in the hook (`onError` of `useChangeItems`).
- A key handler that moves the focus to a button (Enter in the inline title field) calls
  `event.preventDefault()`, or the same key press also activates that button in the tests.
- Optimistic changes show a tick later (`onMutate` is async): in Playwright use `.click()` on such a
  checkbox, not `.check()` / `.uncheck()` (they fail when the box leaves the list), and wrap an action in
  `saved(page, method, action)` (`frontend/e2e/items.spec.ts`) before a reload, so the request is done.
- Reordering items: drag and drop with @dnd-kit (`SortableItems` in `frontend/src/components/SortableItems.tsx`,
  `useSortableRow` / `useDroppedOrder` in `components/sortable.ts`), plus "Move to top" / "Move to bottom" in the item's
  "⋯" menu. Both end in one `move` `ItemChange` from `moveAmongOpen(items, item, index)` (`src/items/hooks.ts`),
  which keeps done items in place. The handle is named "Move <title>". A drag only starts on the handle (`touch-none`). Browser drags (mouse, keyboard,
  touch through CDP `Input.dispatchTouchEvent`) are in `frontend/e2e/reorder.spec.ts`; jsdom cannot drag.
- The row is for scanning and ticking off, the opened item for working on it (DECISIONS.md, "The item's row and the
  opened item"). `ItemRow` (`components/ItemRow.tsx`) shows only what is filled in, in the quiet line under the title;
  an action goes in `ItemMenu`, a field in `ItemPanel` (`components/ItemPanel.tsx`, parts in `ItemParts.tsx` and
  `ItemDetails.tsx`), never a new control on the row. All of them take one `ItemsContext` (`src/items/rows.ts`).
  What is opened is in the address (`useOpenedItem`, `src/items/useOpenedItem.ts`). A field there has no "Save": it
  saves on blur and with `useFlushOnUnmount`, and an Escape that it uses itself calls `preventDefault()`, or the item
  closes. The panel is `role="dialog"` "Details of <title>", opened by the button of that name in the row. With it open
  on a wide screen the item's tick box and its subtasks are on the page twice: look `within` the panel or the list.
  Helpers: `openItem`, `openMenu`, `chooseAction` (`src/test/items.ts`) and `openItem`, `closeItem`, `chooseAction`
  (`frontend/e2e/helpers.ts`). Browser spec: `frontend/e2e/opened-item.spec.ts` (with `SCREENSHOT_DIR` also pictures).
- Vitest fixture `item(list, id, title, overrides)` (`src/test/api.ts`); a test that renders a list
  page mocks `GET /api/lists/<id>` and `GET /api/lists/<id>/items`. `recorded(answer)` in
  `src/pages/ListPage.test.tsx` gives a route that keeps the request bodies.
- Sharing in the UI: `frontend/src/components/ShareDialogs.tsx` (`ShareProjectDialog`, `ShareListDialog`,
  both on the generic `Grants` section with its picker), hooks in `src/sharing/hooks.ts` (`useAgents`,
  `useProjectGrants`, `useListGrants`, `useInheritedGrants`, `useSet*Grant`, `useRevoke*Grant`). The
  project grants of a list for its admins: `GET /api/lists/{id}/grants/inherited`. A grant mutation
  reloads the page's queries only when the grant is the user's own (`isMe`).
- `<Dialog wide>` is for a dialog with rows of data. Vitest fixtures for sharing: `GRACE`, `ADA_MEMBER`,
  `CLAUDE_AGENT`, `userGrant(id, member, role)`, `agentGrant(id, agent, role)` (`src/test/api.ts`); a test
  that opens a share dialog mocks `GET /api/orgs/<id>/members` and `.../agents` for the picker.
- Pending grants (a project or list role for an invitation): models `PendingProjectGrant` /
  `PendingListGrant` (`models/pending_grant.py`), `services/pending_grants.py` (`GranteeKind`, set /
  revoke per target, `accept_pending_grants` on sign-in, `drop_pending_grants` on revoke). The grant
  routes take `principal_kind: "invitation"` and list them with the others; `POST .../grants/invite
  {email, role}` shares with an address (`grantee_for_email` in `services/sharing.py`; only org
  owners and admins invite someone new). Permission rules never read the pending tables.
- The share dialog's picker is a combobox ("Person or agent"): in tests type in it and click the
  `option` (`pick` in `ShareDialogs.test.tsx` and `frontend/e2e/sharing.spec.ts`), never `selectOption`.
  A test that opens a share dialog also mocks `GET /api/orgs/<id>/invitees`; fixtures `ALAN_INVITED`,
  `invitationGrant(id, invitee, role)`.
- E2E: a second person joins the first one's organization with `page.request.post('/api/orgs/<id>/invitations',
  { data: { email } })` after they signed in once in their own context (`frontend/e2e/sharing.spec.ts`).
- Agents in the UI: the page is `/o/:orgSlug/agents` (`src/pages/AgentsPage.tsx`), dialogs in
  `components/AgentDialogs.tsx` and `components/ConnectAgentDialog.tsx`, hooks in `src/agents/hooks.ts`
  (`useCreateAgent`, `useUpdateAgent`, `useDeleteAgent`; `useAgents` stays in `src/sharing/hooks.ts`).
  `AgentOut.project_count` / `list_count` come from `agent_reach` (`services/agents.py`). The MCP
  setup texts per tool are data in `src/agents/connect.ts` (`clientGuides(mcpUrl)`, `serverName()`); the
  panel (`ConnectAgentDialog`) takes an optional `agent`: "How to connect" on the page opens it without one;
  its "Limit to" picks a project (`scopedMcpUrl`, `limitedServerName` in `connect.ts`);
  when a tool's syntax changes, change it there and the sources in DECISIONS.md (US-036).
- `GET /api/config` also gives `mcp_url`; the vitest `config()` fixture answers `MCP_URL`.
- `renderApp` puts the location in an `<output>`, which has the role `status`: a test cannot ask
  for "the" status. An informative notice on a page is `role="note"`.
- A copyable text is `<CopyButton text label />` (`src/components/CopyButton.tsx`, named "Copy <label>").
  In Playwright a labelled code block needs `getByLabel('Command', { exact: true })`, or the copy
  button matches too.
- Consent page: `/oauth/consent?request=<id>` (`frontend/src/pages/ConsentPage.tsx`, hooks in
  `src/oauth/hooks.ts`: `useAuthorizationRequest`, `useAnswerAuthorizationRequest`). It is the one
  guarded route outside `AppLayout`. It leaves the app with `leaveTo(redirect_url)` (`src/auth/next.ts`);
  a vitest test mocks that module (`vi.mock(import('../auth/next'), ...)`, see `ConsentPage.test.tsx`).
- A radio (or checkbox) inside a `<label>` that also holds a description gets `aria-labelledby` for
  the name and `aria-describedby` for the description, so `getByRole('radio', { name })` finds it.
- E2E of the OAuth flow: `startFlow(page, clientName)` in `frontend/e2e/consent.spec.ts` registers a
  client, builds the `/authorize` URL with PKCE and answers the callback URL (nothing listens there)
  with `page.route`; `flow.callback` resolves with the URL the browser was sent to.
- Audit log in the UI: `frontend/src/components/ActivityLog.tsx` (`<ActivityLog scope={{ kind, id }} listNames />`),
  hooks in `src/audit/hooks.ts` (`useActivity`, an infinite query on the API cursor), wording in
  `src/audit/describe.ts` (`describeEvent`, `eventChanges`). A new `AuditAction` gets a sentence there
  (and a row in `describe.test.ts`) and must start with a prefix of an `ActionGroup`
  (`services/audit.py`; the `group` query parameter of the audit routes).
- Page tabs: `<Tabs label tabs selected onSelect />` and `<TabPanel tab>` (`src/components/Tabs.tsx`);
  the selected tab lives in the address as `?tab=<id>` (`useSearchParams`, `{ replace: true }`). The
  "Activity" tab of the project and the list page is for admins; others get no tab list.
- Role labels for the UI: `ROLE_LABELS` in `src/sharing/roles.ts`. Vitest fixtures for the log:
  `auditEvent(list, action, details, overrides)` and `CLAUDE_ACTOR` (`src/test/api.ts`).
- A list of rows that tests count with `getByRole('listitem')` must not nest another list: details
  inside a row are a `<dl>` (see `EventRow`).
- Assignees: `Item.assignee_kind` / `assignee_id`, `assign_item(session, principal, item, todo_list,
  project, kind, id)`, `unassign_item(session, principal, item, todo_list, project)` and `item_assignees(session, todo_list,
  project, items)` (item id -> `Principal`) in `services/items.py`; who can be assigned is
  `assignable_principals(session, todo_list, project)` in `permissions.py`. Routes: `PUT` / `DELETE
  /api/items/{id}/assignee`, `GET /api/lists/{id}/assignees`. An item goes out through
  `_one_out(session, ctx, item)` (`api/items.py`) or `_changed_item(ctx, item)` (MCP tools), which
  look the assignee up; never show `assignee_id` without `item_assignees`.
- `TodoList.assignment_required`: only the assignee completes an item (`_require_assignee` in
  `update_item`; 409 `item_not_assigned` / `item_assigned_to_other`). A new rule about who may
  complete an item goes there, not in a route or a tool. MCP: `claim_item`, `release_item`.
- Agents assign free items and their own, never an item someone else holds: `_require_may_reassign`
  (`services/items.py`, by the principal's kind, for assign and unassign), not a check in a tool. MCP: `list_assignees`,
  `assign_item`, `assignee_id` on `add_item` (`_assignable` finds the principal of an id). Tests: `tests/test_mcp_assign.py`.
- Assignment in the UI: an `assign` `ItemChange` (`src/items/hooks.ts`, with `useAssignees`,
  `sameAssignee`), `AssigneeControl` / `AssigneeMark` in `components/ItemParts.tsx`, the toggle in `ListFields`
  (`components/ListDialogs.tsx`). Tests: `tests/test_assignment.py`, `frontend/e2e/assignment.spec.ts`.
- Links to an item: `/i/<id>` (`pages/ItemLinkPage.tsx`, on `GET /api/items/{id}/location`) goes on to
  the list page with `?item=<id>` (`LINKED_ITEM_PARAM`), which opens that item (`ItemPanel`). Build them with
  `frontend/src/items/links.ts` (`itemUrl(publicBaseUrl, id)`, `linkedItemPath`, `agentPrompt`) and on the
  backend with `Settings.item_url(id)`; MCP items carry it as `url` (`ctx.settings` in a tool). They
  are copied from the item's "⋯" menu; tests in `src/pages/ItemLink.test.tsx` and
  `frontend/e2e/item-links.spec.ts` (a context with clipboard permissions).
- Phone width (below `sm`, 640px) is a first-class layout; `frontend/e2e/mobile.spec.ts` checks it at
  375px with touch. Rules: a page never scrolls sideways (free text gets `wrap-anywhere`, not
  `break-words`); anything pressed is at least 36px in both directions below `sm` (`min-h-9 min-w-9`,
  measured by `expectThumbSized` in `frontend/e2e/opened-item.spec.ts`); fields are 16px there (the rule in `src/index.css`, so
  Safari does not zoom); page padding is `p-4 sm:p-6`; full height is `min-h-dvh`, not `min-h-screen`.
- One DOM for both widths: no second, phone-only copy of a control (jsdom has no CSS, so vitest would
  find both). Rearrange with `sm:` / `xl:` classes (`sm:contents`, grid placement; the "⋯" menu is a
  sheet at the bottom of a phone, `ItemPanel` a column beside the list from `xl`). What CSS cannot say
  (folded at first, `aria-modal`) asks `useMediaQuery`; without `matchMedia` (vitest) that is a wide screen. A table that gets too wide becomes stacked rows below `sm` (`MEMBER_ROW`).
- The top bar is `h-14`; the sidebar drawer and its backdrop are `fixed top-14` below `md` and lock
  the page scroll while open, as `<Dialog>` does. A dialog sits at the top of a phone screen so the
  on-screen keyboard does not cover its fields.
- The organization start page (`OrganizationPage.tsx`) lists the projects in `<main>` as well as the
  sidebar: in a test of a page under `/o/:orgSlug`, find a project link `within` the navigation
  "Projects". Its button is "Create a project", so "New project" stays the sidebar's.
- The sidebar's "Projects" heading row has "New project" (+) and "Hide projects" / "Show projects"; with a
  mouse they show on hover (`reveal-group` / `reveal` in `src/index.css`), on touch always. A secondary
  control that should only show on hover uses these classes, never a bare `opacity-0 group-hover:...`.
  `ProjectOut.open_item_count` is shown next to a project as the link's description, not its name; anything
  that changes open items fetches `projectsKey(orgId)` again. Each project has its lists under it
  (`SidebarProject`, on `useProjectLists`), so a list's name is on the page twice: find a list link `within`
  `main` or the navigation "Projects", in vitest and in Playwright.
- Look and feel: the tokens are in `frontend/src/index.css` (`@theme`, the light values with the blue accent):
  `ink-*` (text, lines, quiet panels; there is no `slate`), `brand-*` (the user's accent: the selected tab or link,
  focus, tints), `agent-*` (always the logo's blue: anything of an agent), `mint-*` (the green tick: done, and what
  is the user's own), `shadow-card` (a list or card on the page) and `shadow-float` (a menu, a dialog). The
  typeface is Instrument Sans (`@fontsource-variable/instrument-sans`). Controls are `rounded-lg`, cards
  `rounded-xl`, dialogs `rounded-2xl`. No upper-case labels.
- Dark mode and the accent (`frontend/src/appearance.css`, generated values: `.dark` and `data-accent` on `<html>`)
  only work when code names tokens. Never a literal colour (`white`, `black`, a hex in a TSX file, `slate-*`):
  the page is `bg-canvas`, a card, dialog, menu or field `bg-surface`, a filled button `bg-primary
  hover:bg-primary-hover text-on-fill` (`bg-danger` / `bg-done` for delete / the focus "Done"), an avatar
  `bg-agent` / `bg-person` with `text-on-fill`, a command block `bg-code text-on-code`, behind a dialog
  `bg-backdrop`, a ring that cuts out of a card `ring-surface`. Every scale (`ink`, `brand`, `agent`, `mint`, `red`,
  `amber`) flips in dark mode, so `bg-X-50 text-X-700`, `text-ink-500` and `border-ink-200` are right in both; but
  never put `text-on-fill` on a scale step (`bg-brand-600 text-on-fill` turns light-on-light in dark mode). A new
  token gets a light value in `@theme` and a dark one through `frontend/scripts/appearance_palette.py`, which
  writes `appearance.css` (never edit it by hand; `uv run python frontend/scripts/appearance_palette.py`);
  `dark:` exists for what a token cannot say. Check a visible change in dark mode too
  (`SCREENSHOT_DIR=<dir>` with `frontend/e2e/appearance.spec.ts`); new text colour pairs go in its contrast check.
- Appearance: `users.theme` / `users.accent` (`Theme`, `Accent` in `models/user.py`), `MeOut.appearance`,
  `PATCH /api/me/appearance` (`api/me.py`). Frontend: `src/appearance/appearance.ts` (`THEMES`, `ACCENTS`,
  `applyAppearance`, `storedAppearance`; the inline script in `frontend/index.html` repeats its storage key and
  colours), `src/appearance/hooks.ts` (`useAppearance`, `useApplyAppearance` in `App`, `useChangeAppearance`,
  `useDarkPage` for an image that must switch), the dialog `components/AppearanceDialog.tsx` from the user menu.
  vitest resets the class and `data-accent` on `<html>` after every test (`src/test/setup.ts`).
- A person is shown as a round `<Avatar kind="user">`, an agent as a blue square `<Avatar kind="agent">` (blue in every accent)
  (`src/components/Avatar.tsx`, decoration: the initial is drawn by CSS and is not in the text). An item's tick box
  is a native checkbox with the class `tick`; a `<select>` gets the class `select` (our arrow instead of the
  browser's). A row's secondary actions are quiet (`text-ink-500`) and only turn red on hover when they delete.
- The marketing site (the private deploy repository, `marketing/public/`) copies these tokens and shows copies
  of the list page, the project page, the "Connect" dialog and the activity log. After a visible change to one
  of those, or to a token, change `styles.css` / `index.html` there too.
- The logo is `<Logo className="h-7" />` (`frontend/src/components/Logo.tsx`; `markOnPhone` for the top
  bar, `decorative` next to a text that says the name). Its images in `frontend/src/assets/` (`logo.png`,
  `logo-mark.png`, `favicon.png`) are cut from `assets/naezlo-logo.png`, the original; `logo-dark.png` and
  `logo-mark-dark.png` are the dark mode's (light word, lighter N). Its name is its `alt`, from `APP_NAME`.
- Installing on a phone: the web app manifest is `webManifest()` in `frontend/src/manifest.ts` (written to the
  build and answered on the dev server by the plugin in `vite.config.ts`), its icons are files in
  `frontend/public/`. A new icon goes in both. There is no service worker, on purpose (DECISIONS.md,
  "Installable app"); `frontend/e2e/install.spec.ts` asks Chromium whether the app can be installed.
- List displays are each user's own: enum `ListDisplay` (`standard | dyslexia | focus`) and model
  `ListDisplayChoice` (`models/list_display.py`, one row per user and list, none for standard),
  `services/list_displays.py` (`list_displays`, `list_display`, `set_list_display`; no audit event, nothing
  live). `ListOut.display` is the caller's choice; `PUT /api/lists/{id}/display` sets it (reading the list is
  enough). UI: `ListMenu` (the "⋯" button "List options") in the list page's header, `useSetListDisplay` (`src/lists/hooks.ts`), labels in
  `frontend/src/lists/displays.ts`. Dyslexia-friendly is the class `easy-read` on the list page (rules in
  `src/index.css`, outside a layer, aimed only at the reading text marked `data-title` / `data-notes`, never
  at a `text-*` class, which would also beat its `sm:` variant); focus is `FocusItem`
  (`src/components/FocusItem.tsx`) in `ItemsSection` on a bare page (`useBarePage` from
  `src/components/barePage.ts` drops the top bar and sidebar), with the whole page behind "Show all items". A display
  never changes items or their order. Browser spec: `frontend/e2e/display.spec.ts`; with
  `SCREENSHOT_DIR=<dir>` it also saves a picture of every display at desktop and phone width.
- Deleting a list: `components/DeleteListDialog.tsx` (opened from the project page's row and the list page's `ListMenu`)
  shows `GET /api/lists/{id}/deletion` (`list_deletion` in `services/lists.py`, `useListDeletion`) and needs "delete list"
  typed. Something new that goes with a list is added to that summary. `useDeleteList(list, onDeleted)` calls `onDeleted`
  (close or navigate) before the list leaves the cache. Everyone who can see a list, with their access:
  `list_principals(session, todo_list, project)` in `permissions.py`. Tests: `tests/test_list_deletion.py`,
  `src/pages/DeleteList.test.tsx`, `frontend/e2e/delete-list.spec.ts`.
- Where new items go: `TodoList.new_items_at` (`NewItemsAt`: `bottom | top`), applied in `create_item` only
  (at the top it shifts every item with `_shift_positions`); the UI passes `list.new_items_at` to
  `addItem(listId, title, at)` so the optimistic item lands in the same place. Labels: `src/lists/newItems.ts`.
  Tests: `tests/test_new_items_at.py`, `frontend/src/pages/ListOrder.test.tsx`, `frontend/e2e/list-order.spec.ts`.
- Done items are shown newest completed first (`doneItemsNewestFirst`, `src/items/hooks.ts`); the items API
  and the cache stay in position order. MCP `get_list` asks `list_items(..., done_newest_first=True)`.
- The sidebar (`Sidebar.tsx`) is a column as high as the window below the top bar from `md` up; only the
  projects tree scrolls (the `div` under the "Projects" heading row), the "Organization" nav stays at the bottom.
  Something new in the sidebar goes either in that tree or in a `shrink-0` part around it.
- Comments: model `ItemComment` (`models/item_comment.py`, append-only), `services/comments.py`
  (`CommentText`, `list_comments`, `count_comments`, `add_comment`, `may_delete_comment`,
  `delete_comment`, which also takes the excerpt out of the comment's `item.commented` event), routes in
  `api/comments.py` (`item_router` under `/items/{id}/comments`, `router` for `DELETE /comments/{id}`
  with `ctx: CommentContextDep`). Adding needs `ListAction.COMMENT` (`ItemCommenterContextDep`); its rule
  is in `ListAccess.denial` next to `CHANGE_ITEMS`. Tests: `tests/test_comments.py`.
- Names of actors (who created, completed, wrote): `actor_names(session, [(kind, id), ...])` and
  `actor_name(names, kind, id, fallback)` (`services/actors.py`, "Removed user" / "Removed agent" when
  gone). Items go out through `items_out(session, todo_list, project, items)` (`api/items.py`), which
  adds the names, the assignee and `comment_count` for a whole list at once.
- `shorten(text, limit)` (`services/items.py`) cuts a text at a word with "…": the audit excerpt of a
  comment (140) and the notes preview of `get_list` (200). MCP: `get_item`, `add_comment`,
  `complete_item(item_id, comment?)` (completes first, then comments); tests in
  `tests/test_mcp_read_tools.py` / `tests/test_mcp_write_tools.py`.
- Agent session (where an agent session can be resumed, free text): `Item.agent_session` /
  `ItemComment.agent_session`, `ItemAgentSession` and `clean_agent_session` (`services/items.py`); MCP `session`
  on `claim_item` (via `assign_item(..., agent_session=)`), `add_item`, `update_item`, `add_comment`,
  `complete_item` (fills an empty item field only). What to put there is `SESSION_HINT` (`mcp_server/tools.py`) and the
  server instructions. UI: `ItemAgentSession` in `components/ItemDetails.tsx`,
  behind the opened item's "Added by …" line (`ItemRecord`). Tests: `tests/test_agent_session.py`,
  `src/pages/ItemAgentSession.test.tsx`, `frontend/e2e/item-fields.spec.ts`.
- Due dates: `Item.due_on` (a date), `ItemDueOn` (`services/items.py`, ISO `YYYY-MM-DD` only, `ISO_DATE`); MCP
  `due_on` text on `add_item` / `update_item` (`_due_on` in `mcp_server/tools.py`, 422 `invalid_due_on`). UI: the row
  label `DueDate` (`components/ItemParts.tsx`) on `dueLabel` / `formatDueDate` (`src/items/due.ts`), the field `ItemDueDate`
  (`components/ItemDetails.tsx`, saves on blur or Enter). In vitest fake only the clock:
  `vi.useFakeTimers({ toFake: ['Date'] })` (`src/pages/DueDates.test.tsx`). Playwright: `getByLabel('Due date',
  { exact: true })` ("Clear due date" matches too).
- Comments in the UI: `ItemComments` and `ItemCommentForm` (`components/ItemDetails.tsx`) in the opened item, hooks in `src/comments/hooks.ts` (`useComments`, `commentsKey(item)` under
  `['lists', <id>, ...]`, `useAddComment`, `useDeleteComment`, which also update the item's
  `comment_count`). Comments are `<article>`s named "Comment by <name>"; the row's count is
  `role="img"` named "3 comments". Vitest fixture `comment(item, id, text, overrides)`; a test that opens
  an item's details mocks `GET /api/items/<id>/comments`. Browser spec: `frontend/e2e/comments.spec.ts`.
- Backgrounds: `BackgroundPreset` / `BackgroundImage` / `ProjectBackgroundChoice` / `ListBackgroundChoice`
  (`models/background.py`; a table with a background mixes in `BackgroundColumns` and adds `one_background()`),
  `services/backgrounds.py` (`Background` = `PresetBackground | ImageBackground`, `background_of`,
  `put_background`, `require_usable`, `project_background_views` / `list_background_views` for
  `effective_background`, `choose_*_background` / `forget_*_background`), routes in `api/backgrounds.py`
  (upload, read) and `PUT|DELETE .../my-background` in `api/projects.py` / `api/lists.py`. A new preset gets a
  member of `BackgroundPreset` and an entry in `frontend/src/backgrounds/presets.ts` plus its light and `.dark`
  `backdrop-<id>` rule in `src/index.css`. UI: `components/Backdrop.tsx` (wraps a page's `<main>`, which becomes a
  translucent panel on a background), `components/BackgroundPicker.tsx`, `components/MyBackgroundDialog.tsx`,
  hooks in `src/backgrounds/hooks.ts`. Never put `backdrop-filter`, `filter` or `transform` on `<main>`: the
  dialogs inside it would then cover only the page, not the window.
- Todoist import: `services/todoist_csv.py` (`read_export` → a `TodoistPlan` in memory, every column
  mapped or written into the "From Todoist:" block of the notes), `services/todoist_dates.py` (`read_due`,
  pure, all languages at once), `services/todoist_import.py` (`import_plan` writes a plan with the ordinary
  services), routes in `api/imports.py` (multipart, `dry_run` computes the plan only). A new column or date
  form gets a test in `tests/test_todoist_csv.py` / `tests/test_todoist_dates.py`. Test fixtures are invented
  exports in the real byte format (`tests/fixtures/todoist/`, `frontend/e2e/fixtures/Home.csv`); never commit
  a real export. UI: `components/TodoistImportDialog.tsx`, `src/imports/hooks.ts`, opened from a "⋯" `OptionsMenu` (`components/OptionsMenu.tsx`), never a visible button: no competitor name in plain sight. In vitest a jsdom `File`
  does not survive `Request`: read the form fields with a spy on `FormData.prototype.append`.
- Feedback of agents about the MCP tools: `send_feedback` (`mcp_server/tools.py`), model `Feedback` / enum
  `FeedbackScope`, `services/feedback.py` (`add_feedback` with the limit per sender, `feedback_mail` to
  `Settings.feedback_email`); no audit event. A tool gets the mailer as `ctx.mailer` and the OAuth client's name as
  `ctx.client_name`; it mails after the `agent_context()` block, when the change is committed. Only a tool that
  reads no project or list opens it with `scope_must_exist=False`. Tests: `tests/test_mcp_feedback.py`.
