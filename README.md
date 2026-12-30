<h1 align="center">
  <img src="assets/naezlo-logo.png" alt="Naezlo" width="420">
</h1>

This is a todolist app. Will be built in public.

# v1 Features

- Organizations
- Multiple users per Organization
- Multiple projects per organization
- Per project, multiple lists
- ACL Per project
- ACL Per list
- Share a project or a list with someone who is not in the organization yet: type their email
  address in the share dialog; they are invited and get that access when they first sign in
- New user gets a default organization, does not have to be a business per se, it's just there in case user wants to expand
- Allow AI agents to use lists
- Mark a list as AI-only, human only or mixed (default if AI is onboarded)
- Assign an item to a person or an agent; a list can require assignment, so that only the
  assignee completes an item and a person and an agent never do the same work
- Choose per list whether new items go at the bottom or at the top (also those agents add)
- A background per project and per list: a colour or gradient of a palette, or an uploaded image;
  where its editors allow it, each person may choose their own
- Done items are listed with the last one completed first
- Delete a list after seeing what goes with it (items, comments, who loses access) and typing
  "delete list"
- Put items in order by dragging them (mouse, finger or keyboard), or move one to the top or the
  bottom in one press
- Comments on items: progress, questions and decisions by people and agents, next to the
  notes that describe the task; every item shows who added it (and who completed it) and when
- Subtasks: an item can have steps of its own, each with its own assignee, due date and comments;
  the item is done when all of them are; an existing item can become a subtask, and the other way round
- Move an item to another list, also of another project, with its subtasks, comments and link
- Due dates on items: the row says "Today", "Tomorrow", "Mon" or "15 Dec", red when overdue
- Agents record the session they work in on an item and on their comments (such as
  `claude --resume <id>` and the working directory), so people can find and resume it later
- Press an item to work on it: beside the list on a wide screen, over the whole screen on a phone;
  its "⋯" menu has everything else
- Link to an item (`/i/<id>`, "Copy link" in its menu), and "Copy for agent": a prompt to
  paste into an agent such as Claude Code that has it claim, work on and complete the item
- Import a project from Todoist (its CSV export): sections become lists, subtasks, comments, due
  dates (also relative ones such as "in 3 days"), labels and priorities come along
- Easy MCP setup with instructions for claude, codex
- An MCP connection can be limited to one project or one list by its address
- Auditlog per project, per list
- Live updates: what someone else or an agent changes shows in every open tab without a reload
- User interface, Oauth login (at least Google)
- Installable on a phone's home screen (Android: Chrome menu, "Add to Home screen")
- Dark mode and an accent colour (blue, violet, teal, green, orange or rose), each person's own
  choice under "Appearance" in the user menu; it follows them to every device, and "System" follows
  the device's own light or dark setting

# Out of scope for v1

- Billing

# Technical requirements

- Use FastAPI
- Use uv
- Use recent python

# Local setup

You need [uv](https://docs.astral.sh/uv/) (it installs Python 3.14 itself), Docker with Compose,
and Node.js with npm for the frontend.

```sh
uv sync                              # Python dependencies in .venv
cp .env.example .env                 # configuration; the defaults work for local development
docker compose up -d                 # PostgreSQL 18 on localhost:5435
docker compose ps                    # wait until it says "healthy"
uv run alembic upgrade head          # create the tables
npm --prefix frontend install        # frontend dependencies
```

`docker compose up -d` creates three databases: `todolist` (development), `todolist_test` (pytest)
and `todolist_e2e` (the browser tests). Only the first one is migrated by hand; the tests migrate
their own. After pulling changes, run `uv sync`, `uv run alembic upgrade head` and
`npm --prefix frontend install` again.

To sign in without a Google account, set `DEV_LOGIN=true` in `.env`: the login page then has a form
that signs you in as any email address. It is for local development only, and the app refuses to
start with it when `ENVIRONMENT=production`.

# Running the app

For development, run the backend and the Vite dev server next to each other:

```sh
uv run uvicorn naezlo.app:create_app --factory --reload   # API on http://localhost:8000
npm --prefix frontend run dev                               # UI on http://localhost:5173
```

Set `PUBLIC_BASE_URL=http://localhost:5173` in `.env` and open http://localhost:5173. The dev
server passes the backend's paths (`/api`, `/mcp`, the OAuth endpoints) on to port 8000.

Without the dev server, build the frontend once and let the backend serve it:

```sh
npm --prefix frontend run build      # writes frontend/dist
uv run uvicorn naezlo.app:create_app --factory
```

Leave `PUBLIC_BASE_URL=http://localhost:8000` and open http://localhost:8000. This is also the
production setup, with `ENVIRONMENT=production`, a real `SESSION_SECRET` (`openssl rand -hex 32`),
`DEV_LOGIN=false` and `PUBLIC_BASE_URL` set to the address people use. `GET /healthz` is the health
check.

# Running all checks

PostgreSQL must be running (`docker compose up -d`). The browser tests need Chromium once per
machine: `npx --prefix frontend playwright install chromium`.

```sh
uv run ruff check                    # lint
uv run ruff format --check           # formatting
uv run pyright                       # types
uv run pytest                        # backend tests, on the database todolist_test
npm --prefix frontend run lint       # eslint
npm --prefix frontend run typecheck  # tsc
npm --prefix frontend run test       # vitest
npm --prefix frontend run e2e        # Playwright: builds the frontend and starts its own backend
```

The browser tests start a backend on port 8765 with the database `todolist_e2e`, which is emptied
at every run. After a change to an API route or model, run `npm --prefix frontend run gen:api` to
update the frontend's generated types.

# Configuring Google login

1. In the [Google Cloud console](https://console.cloud.google.com/), choose or create a project
   and fill in the OAuth consent screen when the console asks for it.
2. Under Credentials, create an OAuth client ID of the type "Web application". (Google moves
   these menus now and then; look for "OAuth client ID".)
3. Add the authorized redirect URI `<PUBLIC_BASE_URL>/api/auth/google/callback`, for example
   `http://localhost:5173/api/auth/google/callback` with the dev server or
   `http://localhost:8000/api/auth/google/callback` without it. It must match `PUBLIC_BASE_URL`
   exactly.
4. Put the client ID and the client secret in `.env` as `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`, and restart the backend.

The login page shows "Sign in with Google" as soon as both values are set; while either is empty,
Google login is off. Never commit the secret: `.env` is git-ignored.

# Connecting an agent over MCP

AI agents use the lists through the MCP server at `<PUBLIC_BASE_URL>/mcp` (streamable HTTP). An
agent signs in with OAuth: a person approves the connection in the browser and picks which agent
of the organization the tool acts as. There are no API keys to copy.

1. In the app, open "Agents" in the sidebar and create an agent (owners and admins of the
   organization). The "Connect" panel shows the URL and the steps below with your address filled in.
   To read them again later, press "How to connect" at the top of the page, or "Connect" next to
   an agent.
2. Add the server to your tool (the examples use `http://localhost:8000/mcp`; take the URL the
   panel shows):
   - Claude Code: `claude mcp add --scope user --transport http naezlo http://localhost:8000/mcp`
     adds the server for all your projects. Without `--scope user` Claude Code adds it only for the
     folder you run the command in (its default scope, `local`). Then start Claude Code, type `/mcp`,
     choose the server and sign in in the browser.
   - Codex: `codex mcp add naezlo --url http://localhost:8000/mcp` (or a `[mcp_servers.naezlo]`
     table with `url = "http://localhost:8000/mcp"` in `~/.codex/config.toml`). Codex opens the
     browser to sign in; if it does not, run `codex mcp login naezlo`.
   - Claude desktop and claude.ai: Customize > Connectors > "+ Add" > "Add custom connector", with
     the URL. Claude connects from Anthropic's servers, so this needs an address that is reachable
     from the internet over HTTPS, not localhost.
3. On the consent page, choose the agent and press "Allow".
4. Share a project or a list with the agent ("Share" on the project or the list page). An agent
   sees nothing until something is shared with it, and never sees a human-only list.

The agent then has tools to read projects, lists and items, to create lists (with the editor role
on the project) and to add, change, complete, move and delete items. Everything it does is in the
"Activity" tab of the list and of the project, which their admins can open.

A connection can be limited to one project or one list by its address, with the same sign-in:
`<PUBLIC_BASE_URL>/mcp/p/<project id>` only sees that project's lists, `<PUBLIC_BASE_URL>/mcp/l/<list
id>` only that list (the ids are in the page addresses, `/o/<org>/p/<project id>` and
`/o/<org>/l/<list id>`). The "Connect" panel offers the project address under "Limit to". A limit
only narrows what the agent sees in that tool; what it may do is still what is shared with it.
The agent then has tools to read projects, lists and items (`get_item` gives one item with its full
notes and its comments), to add, change, complete, move and delete items, to assign them to people and
agents (never an item that someone else already has), and to comment on them. Everything it does is in the "Activity" tab of the list and of the project, which
their admins can open.

Agents can also report problems with the tools themselves (`send_feedback`), such as a tool that is
missing. That goes to whoever runs the server, not to the organization, and is not in the
"Activity" tab. Stored are the text, the agent's name and id, its organization, the name of the tool it runs
in (such as "Claude Code"), whether the connection was limited to a project or a list, and the time.
Agents are told to leave out item contents, names of people and secrets. An agent can send 20 per
24 hours. Set `FEEDBACK_EMAIL` in `.env` to get each one by email (this needs Mailgun, see below);
otherwise they are only in the database table `feedback`. Nothing is sent to anyone else.

# Configuring invitation emails

Without this, inviting someone works but sends nothing: they join the next time they sign in.

1. In [Mailgun](https://app.mailgun.com/), add a sending domain (for example `mg.example.com`)
   and set the DNS records it asks for.
2. Create a sending API key for that domain.
3. Put these in `.env` and restart the backend:

   ```sh
   MAILGUN_API_KEY=...
   # api.eu.mailgun.net for a domain in the EU region, api.mailgun.net for the US region
   MAILGUN_API_URL=https://api.eu.mailgun.net/v3/mg.example.com/messages
   MAIL_FROM=Naezlo <no-reply@mg.example.com>
   ```

The organization settings then say that an invitation was emailed, and a pending invitation
gets a "Resend" button.
