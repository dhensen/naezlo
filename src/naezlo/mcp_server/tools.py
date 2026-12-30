"""The MCP tools. They call the same service functions as the HTTP API, with the agent's
`Principal`; every permission check goes through `naezlo.permissions`."""

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from mcp.server.mcpserver import MCPServer
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from naezlo.errors import AppError, ConflictError, ForbiddenError, NotFoundError
from naezlo.mailer import try_send
from naezlo.mcp_scope import McpScopeKind
from naezlo.mcp_server.context import AgentContext, AgentContextFactory, project_reachable
from naezlo.models import (
    FeedbackScope,
    Item,
    ItemComment,
    ItemStatus,
    ListMode,
    NewItemsAt,
    Organization,
    PrincipalKind,
    Project,
    ProjectRole,
    TodoList,
)
from naezlo.permissions import (
    ListAccess,
    ListAction,
    accessible_lists,
    assignable_principals,
    effective_project_role,
    effective_project_roles,
    list_access,
    role_at_least,
)
from naezlo.principals import Principal
from naezlo.services.actors import actor_name, actor_names
from naezlo.services.comments import CommentText, add_comment, count_comments, list_comments
from naezlo.services.feedback import FeedbackText, add_feedback, feedback_mail
from naezlo.services.items import (
    ISO_DATE,
    ITEM_ASSIGNED_TO_OTHER,
    ITEM_NOT_ASSIGNED,
    OPEN_SUBTASKS,
    ItemAgentSession,
    ItemCounts,
    ItemNotes,
    ItemTitle,
    assign_item,
    count_items,
    create_item,
    delete_item,
    item_assignees,
    list_items,
    list_subtasks,
    move_item,
    move_item_to_list,
    set_item_parent,
    shorten,
    unassign_item,
    update_item,
)
from naezlo.services.lists import (
    ListDescription,
    ListName,
    create_list,
    list_accessible_lists,
)
from naezlo.services.projects import list_reachable_projects


class OrganizationInfo(BaseModel):
    id: uuid.UUID
    name: str
    slug: str


class ScopeInfo(BaseModel):
    kind: McpScopeKind
    id: uuid.UUID
    name: str


class WhoAmI(BaseModel):
    agent_id: uuid.UUID
    name: str = Field(description="The agent you act as")
    organization: OrganizationInfo
    accessible_list_count: int = Field(description="How many lists you can read")
    limited_to: ScopeInfo | None = Field(
        default=None,
        description="Set when the address of this connection limits it to one project or one "
        "list: the tools then only see that project's lists, or that list",
    )


class ProjectInfo(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    role: ProjectRole | None = Field(
        description="Your role on the project: a viewer reads its lists, an editor also "
        "changes items and creates lists (create_list needs editor or admin), an admin also "
        "manages it. null when you have no role on the project and only see some of its "
        "lists, which were shared with you one by one"
    )


class ProjectList(BaseModel):
    projects: list[ProjectInfo] = Field(
        description="The projects with a list you can access or a role of yours, oldest first"
    )


class ProjectRef(BaseModel):
    id: uuid.UUID
    name: str


class ListInfo(BaseModel):
    id: uuid.UUID = Field(description="Pass this as list_id to get_list")
    name: str
    description: str | None
    mode: ListMode = Field(
        description="mixed: people and agents work on the list; ai_only: only agents change it"
    )
    assignment_required: bool = Field(
        description="When true, only the assignee of an item can complete it: call "
        "claim_item before you start working on an item, and leave items alone that are "
        "assigned to someone else"
    )
    new_items_at: NewItemsAt = Field(
        description="Where add_item puts a new item: bottom (after the last one) or top "
        "(before the first one)"
    )
    project: ProjectRef
    role: ProjectRole = Field(
        description="Your role on the list: a viewer reads, an editor also changes items, "
        "an admin also manages the list"
    )
    open_item_count: int
    done_item_count: int


class ListList(BaseModel):
    lists: list[ListInfo] = Field(
        description="The lists you can access, by project and then in the project's order"
    )


class AssigneeInfo(BaseModel):
    kind: PrincipalKind = Field(description="user: a person; agent: an AI agent")
    id: uuid.UUID
    name: str


class AssigneeList(BaseModel):
    assignees: list[AssigneeInfo] = Field(
        description="Who an item of the list can be assigned to: people first, each kind by "
        "name. Pass an id as assignee_id to assign_item or add_item"
    )


class ItemInfo(BaseModel):
    id: uuid.UUID
    title: str
    url: str = Field(
        description="A link to the item in the app, for people, or for a comment that refers "
        "to this item"
    )
    notes: str | None
    status: ItemStatus
    assignee: AssigneeInfo | None = Field(
        description="Who the item is assigned to; null when it is free"
    )
    assigned_to_you: bool = Field(description="Whether you are the assignee")
    position: int = Field(description="Place in the list, starting at 1")
    parent_item_id: uuid.UUID | None = Field(
        description="The item this one is a subtask of; null when it is not a subtask. "
        "Subtasks come right after their parent in the list"
    )
    agent_session: str | None = Field(
        description="Where the agent session that works or worked on the item can be found "
        "and resumed; null when nobody said"
    )
    due_on: date | None = Field(
        description="The day the item is due (YYYY-MM-DD); null when it has none"
    )
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


# How much of an item's notes get_list shows; get_item has all of them.
NOTES_PREVIEW_LENGTH = 200


class ListItemInfo(ItemInfo):
    notes: str | None = Field(
        description="The start of the notes (the task's description), at most "
        f"{NOTES_PREVIEW_LENGTH} characters; call get_item for all of it"
    )
    notes_truncated: bool = Field(description="Whether notes is only the start of the notes")
    comment_count: int = Field(description="How many comments the item has (see get_item)")


class ListWithItems(ListInfo):
    items: list[ListItemInfo] = Field(
        description="The open items in position order, then (with include_done) the done "
        "items, the last completed first. Without include_done only the open items; "
        "done_item_count says how many were left out"
    )


class ChangedItem(ItemInfo):
    list_id: uuid.UUID = Field(description="The list the item is in")


class ActorInfo(BaseModel):
    kind: PrincipalKind = Field(description="user: a person; agent: an AI agent")
    name: str


class CommentInfo(BaseModel):
    id: uuid.UUID
    author: ActorInfo
    text: str
    agent_session: str | None = Field(description="The agent session that wrote the comment")
    created_at: datetime


class AddedComment(CommentInfo):
    item_id: uuid.UUID = Field(description="The item the comment is on")


class ItemRef(BaseModel):
    id: uuid.UUID
    title: str


class SubtaskInfo(ItemRef):
    status: ItemStatus


class ItemDetail(ChangedItem):
    parent: ItemRef | None = Field(
        description="The item this one is a subtask of; null when it is not a subtask"
    )
    subtasks: list[SubtaskInfo] = Field(
        description="The subtasks of the item in their order. Each is an item of its own: pass "
        "its id to get_item, claim_item or complete_item"
    )
    created_by: ActorInfo = Field(description="Who added the item (created_at says when)")
    completed_by: ActorInfo | None = Field(description="Who completed the item; null when open")
    comments: list[CommentInfo] = Field(
        description="Progress, findings, questions and decisions about the item, oldest first"
    )


class DeletedItem(BaseModel):
    id: uuid.UUID
    list_id: uuid.UUID = Field(description="The list the item was in")
    title: str = Field(description="The title of the item that no longer exists")


class FeedbackReceipt(BaseModel):
    id: uuid.UUID
    created_at: datetime


ItemId = Annotated[uuid.UUID, Field(description="The id of an item from get_list or add_item")]

ASSIGNEE_HINT = "The id of a person or an agent from list_assignees"

DueOnParameter = Annotated[
    str | None,
    Field(
        description="The day the item is due, as YYYY-MM-DD (such as 2026-12-24); leave out to "
        "keep it, pass an empty string to remove it"
    ),
]


def _due_on(value: str) -> date | None:
    """The due date a tool was given: a date, or None for an empty string (no due date)."""
    value = value.strip()
    if value == "":
        return None
    try:
        if ISO_DATE.fullmatch(value):
            return date.fromisoformat(value)
    except ValueError:
        pass
    raise AppError(
        422,
        "invalid_due_on",
        f"due_on {value!r} is not a date: pass it as YYYY-MM-DD (such as 2026-12-24), "
        "or an empty string to remove the due date.",
    )


# What the `session` parameters ask for: something a person can use to find the agent session
# again (DECISIONS.md, "Agent session on items and comments").
SESSION_HINT = (
    "Where a person can find and resume your session, up to 500 characters: for Claude Code "
    "`claude --resume <session id>` with the machine and the working directory (such as "
    '"claude --resume 8a5a44fc-0c1e-4b7a-9f3e-2d6c1a0b5e7f in ~/work/app on laptop"), for a '
    "cloud session its URL. Never put secrets in it."
)


def _list_info(
    todo_list: TodoList, project: Project, access: ListAccess, counts: ItemCounts
) -> ListInfo:
    return ListInfo(
        id=todo_list.id,
        name=todo_list.name,
        description=todo_list.description,
        mode=todo_list.mode,
        assignment_required=todo_list.assignment_required,
        new_items_at=todo_list.new_items_at,
        project=ProjectRef(id=project.id, name=project.name),
        role=access.role,
        open_item_count=counts.open,
        done_item_count=counts.done,
    )


def _item_info(ctx: AgentContext, item: Item, assignee: Principal | None) -> ItemInfo:
    you = ctx.principal
    return ItemInfo(
        id=item.id,
        title=item.title,
        url=ctx.settings.item_url(item.id),
        notes=item.notes,
        status=item.status,
        assignee=None if assignee is None else _assignee_info(assignee),
        assigned_to_you=assignee is not None and (assignee.kind, assignee.id) == (you.kind, you.id),
        position=item.position,
        parent_item_id=item.parent_id,
        agent_session=item.agent_session,
        due_on=item.due_on,
        created_at=item.created_at,
        updated_at=item.updated_at,
        completed_at=item.completed_at,
    )


async def _changed_item(ctx: AgentContext, item: Item) -> ChangedItem:
    """The item as a tool returns it after a change, with its assignee looked up."""
    todo_list, project = await _list_of(ctx, item)
    assignees = await item_assignees(ctx.session, todo_list, project, [item])
    info = _item_info(ctx, item, assignees.get(item.id))
    return ChangedItem(**info.model_dump(), list_id=item.list_id)


def _assignee_info(assignee: Principal) -> AssigneeInfo:
    return AssigneeInfo(kind=assignee.kind, id=assignee.id, name=assignee.name)


async def _list_of(ctx: AgentContext, item: Item) -> tuple[TodoList, Project]:
    """The list the item is in, and its project."""
    todo_list = await ctx.session.get_one(TodoList, item.list_id)
    return todo_list, await ctx.session.get_one(Project, todo_list.project_id)


async def _assignable(
    ctx: AgentContext, todo_list: TodoList, project: Project, assignee_id: uuid.UUID
) -> Principal:
    """The person or agent with this id, when an item of the list can be assigned to them."""
    for principal in await assignable_principals(ctx.session, todo_list, project):
        if principal.id == assignee_id:
            return principal
    raise AppError(
        422,
        "invalid_assignee",
        f"An item of this list cannot be assigned to {assignee_id}: call list_assignees for "
        "who can be assigned.",
    )


def _list_item_info(
    ctx: AgentContext, item: Item, assignee: Principal | None, comment_count: int
) -> ListItemInfo:
    info = _item_info(ctx, item, assignee)
    preview = None if item.notes is None else shorten(item.notes, NOTES_PREVIEW_LENGTH)
    return ListItemInfo(
        **info.model_dump(exclude={"notes"}),
        notes=preview,
        notes_truncated=preview != item.notes,
        comment_count=comment_count,
    )


async def _comment_infos(ctx: AgentContext, comments: list[ItemComment]) -> list[CommentInfo]:
    names = await actor_names(
        ctx.session, [(comment.created_by_kind, comment.created_by_id) for comment in comments]
    )
    return [
        CommentInfo(
            id=comment.id,
            author=ActorInfo(
                kind=comment.created_by_kind,
                name=actor_name(
                    names, comment.created_by_kind, comment.created_by_id, comment.author_name
                ),
            ),
            text=comment.text,
            agent_session=comment.agent_session,
            created_at=comment.created_at,
        )
        for comment in comments
    ]


async def _item_detail(ctx: AgentContext, item: Item) -> ItemDetail:
    """The item with its full notes, who added and completed it, and its comments."""
    changed = await _changed_item(ctx, item)
    names = await actor_names(
        ctx.session,
        [(item.created_by_kind, item.created_by_id)]
        + (
            []
            if item.completed_by_kind is None or item.completed_by_id is None
            else [(item.completed_by_kind, item.completed_by_id)]
        ),
    )
    completed_by = (
        None
        if item.completed_by_kind is None or item.completed_by_id is None
        else ActorInfo(
            kind=item.completed_by_kind,
            name=actor_name(names, item.completed_by_kind, item.completed_by_id),
        )
    )
    parent = None if item.parent_id is None else await ctx.session.get_one(Item, item.parent_id)
    return ItemDetail(
        **changed.model_dump(),
        parent=None if parent is None else ItemRef(id=parent.id, title=parent.title),
        subtasks=[
            SubtaskInfo(id=subtask.id, title=subtask.title, status=subtask.status)
            for subtask in await list_subtasks(ctx.session, item)
        ],
        created_by=ActorInfo(
            kind=item.created_by_kind,
            name=actor_name(names, item.created_by_kind, item.created_by_id),
        ),
        completed_by=completed_by,
        comments=await _comment_infos(ctx, await list_comments(ctx.session, item)),
    )


async def _project_with_lists(ctx: AgentContext, project_id: uuid.UUID) -> Project:
    """The project, when it exists for the agent: it has a role on it or sees a list in it
    (the rule of the HTTP list index). Otherwise the error the agent reads."""
    project = await ctx.session.get(Project, project_id)
    if project is not None and await project_reachable(ctx.session, ctx.principal, project):
        return project
    raise NotFoundError(
        f"Project {project_id} not found: it does not exist or you have no access to it. "
        "Call list_projects for the projects you can use."
    )


async def _accessible_list(
    ctx: AgentContext, list_id: uuid.UUID, action: ListAction
) -> tuple[TodoList, Project, ListAccess]:
    """The list with its project and the agent's access, checked for `action`. An unknown
    list and one the agent cannot see give the same error."""
    todo_list = await ctx.session.get(TodoList, list_id)
    if todo_list is not None and ctx.reaches(todo_list):
        project = await ctx.session.get_one(Project, todo_list.project_id)
        access = await list_access(ctx.session, ctx.principal, todo_list, project)
        if access is not None:
            access.require(action)
            return todo_list, project, access
    raise NotFoundError(
        f"List {list_id} not found: it does not exist or you have no access to it. "
        + ctx.lists_hint
    )


async def _accessible_item(ctx: AgentContext, item_id: uuid.UUID, action: ListAction) -> Item:
    """The item, when the agent may do `action` on its list. An unknown item and one in a
    list the agent cannot see give the same error."""
    item = await ctx.session.get(Item, item_id)
    todo_list = None if item is None else await ctx.session.get(TodoList, item.list_id)
    if item is not None and todo_list is not None and ctx.reaches(todo_list):
        project = await ctx.session.get_one(Project, todo_list.project_id)
        access = await list_access(ctx.session, ctx.principal, todo_list, project)
        if access is not None:
            access.require(action)
            return item
    raise NotFoundError(
        f"Item {item_id} not found: it does not exist or you have no access to its list. "
        "Call get_list for the items of a list."
        + ("" if ctx.scope is None else f" {ctx.lists_hint}")
    )


def register_tools(server: MCPServer, agent_context: AgentContextFactory) -> None:
    @server.tool()
    async def whoami() -> WhoAmI:  # pyright: ignore[reportUnusedFunction]
        """Who you are: the agent you act as, its organization, how many lists you can
        access and whether this connection is limited to one project or list."""
        async with agent_context() as ctx:
            principal = ctx.principal
            organization = (
                await ctx.session.execute(
                    select(Organization).where(Organization.id == principal.organization_id)
                )
            ).scalar_one()
            count = await ctx.session.scalar(
                select(func.count()).select_from(ctx.narrow(accessible_lists(principal)).subquery())
            )
            limited_to = None
            if ctx.scope is not None:
                target = Project if ctx.scope.kind is McpScopeKind.PROJECT else TodoList
                scope_name = (await ctx.session.get_one(target, ctx.scope.id)).name
                limited_to = ScopeInfo(kind=ctx.scope.kind, id=ctx.scope.id, name=scope_name)
            return WhoAmI(
                agent_id=principal.id,
                name=principal.name,
                organization=OrganizationInfo(
                    id=organization.id, name=organization.name, slug=organization.slug
                ),
                accessible_list_count=count or 0,
                limited_to=limited_to,
            )

    @server.tool()
    async def list_projects() -> ProjectList:  # pyright: ignore[reportUnusedFunction]
        """The projects you can use: those with a list you can access, and those you have a
        role on; create_list works where your role is editor or admin. A project groups lists;
        pass a project's id to list_lists to see only its lists."""
        async with agent_context() as ctx:
            projects = await list_reachable_projects(ctx.session, ctx.principal)
            roles = await effective_project_roles(ctx.session, ctx.principal, projects)
            return ProjectList(
                projects=[
                    ProjectInfo(
                        id=project.id,
                        name=project.name,
                        description=project.description,
                        role=roles.get(project.id),
                    )
                    for project in projects
                ]
            )

    @server.tool()
    async def list_lists(  # pyright: ignore[reportUnusedFunction]
        project_id: Annotated[
            uuid.UUID | None,
            Field(description="Only the lists of this project (an id from list_projects)"),
        ] = None,
    ) -> ListList:
        """The todo lists you can access, in all projects or in one, each with its project,
        your role on it and how many of its items are open and done. Use get_list to read
        a list's items."""
        async with agent_context() as ctx:
            project = None
            if project_id is not None:
                project = await _project_with_lists(ctx, project_id)
            found = await list_accessible_lists(ctx.session, ctx.principal, project)
            counts = await count_items(ctx.session, [todo_list.id for todo_list, _ in found])
            lists: list[ListInfo] = []
            for todo_list, its_project in found:
                access = await list_access(ctx.session, ctx.principal, todo_list, its_project)
                if access is not None and ctx.reaches(todo_list):
                    lists.append(_list_info(todo_list, its_project, access, counts[todo_list.id]))
            return ListList(lists=lists)

    @server.tool(name="create_list")
    async def create_list_tool(  # pyright: ignore[reportUnusedFunction]
        project_id: Annotated[
            uuid.UUID,
            Field(description="The project to add the list to (an id from list_projects)"),
        ],
        name: Annotated[ListName, Field(description="The list's name, 1 to 200 characters")],
        description: Annotated[
            ListDescription | None, Field(description="Optional, up to 2000 characters")
        ] = None,
        mode: Annotated[
            Literal["mixed", "ai_only"],
            Field(description="mixed: people and agents work on it; ai_only: only agents do"),
        ] = "mixed",
        assignment_required: Annotated[
            bool, Field(description="Only the assignee of an item can complete it")
        ] = False,
    ) -> ListInfo:
        """Create a todo list at the end of a project. For work with many steps, create a list
        for it instead of putting the steps in one item's notes; for a few steps, add subtasks
        to the item (add_item with parent_item_id). Needs the editor role on the project
        itself; a role on some of its lists is not enough."""
        async with agent_context() as ctx:
            project = await _project_with_lists(ctx, project_id)
            role = await effective_project_role(ctx.session, ctx.principal, project)
            if not role_at_least(role, ProjectRole.EDITOR):
                has = (
                    "no role on it, only on some of its lists"
                    if role is None
                    else f"the {role.value} role"
                )
                raise ForbiddenError(
                    f"Creating a list needs the editor role on project {project.name}; you have "
                    f"{has}. A person who administers the project can give you the editor role."
                )
            todo_list = await create_list(
                ctx.session,
                ctx.principal,
                project,
                name,
                description,
                ListMode(mode),
                assignment_required,
            )
            access = await list_access(ctx.session, ctx.principal, todo_list, project)
            if access is None:  # an editor of the project sees the lists it creates
                raise NotFoundError(f"List {todo_list.id} not found")
            return _list_info(todo_list, project, access, ItemCounts())

    @server.tool()
    async def get_list(  # pyright: ignore[reportUnusedFunction]
        list_id: Annotated[uuid.UUID, Field(description="The id of a list from list_lists")],
        include_done: Annotated[
            bool, Field(description="Also return the items that are done, not only the open ones")
        ] = False,
    ) -> ListWithItems:
        """One todo list with its open items in position order (the order to work through
        them). By default only the open items; set include_done to also get the completed
        ones, after the open ones and the last completed first. A subtask is an item with a
        parent_item_id, right after its parent. Each item has only the start of its notes and
        the number of its comments: call get_item before you work on an item, for its full
        notes and its comments."""
        async with agent_context() as ctx:
            todo_list, project, access = await _accessible_list(ctx, list_id, ListAction.READ)
            counts = await count_items(ctx.session, [todo_list.id])
            items = await list_items(
                ctx.session, todo_list, include_done=include_done, done_newest_first=True
            )
            info = _list_info(todo_list, project, access, counts[todo_list.id])
            assignees = await item_assignees(ctx.session, todo_list, project, items)
            comment_counts = await count_comments(ctx.session, [item.id for item in items])
            return ListWithItems(
                **info.model_dump(),
                items=[
                    _list_item_info(ctx, item, assignees.get(item.id), comment_counts[item.id])
                    for item in items
                ],
            )

    @server.tool()
    async def get_item(item_id: ItemId) -> ItemDetail:  # pyright: ignore[reportUnusedFunction]
        """One item with everything about it: its full notes (the description of the task),
        its assignee, who added and completed it, its subtasks, and its comments (progress,
        findings, questions and decisions), oldest first. Call this before you start working
        on an item."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.READ)
            return await _item_detail(ctx, item)

    @server.tool(name="add_comment")
    async def add_comment_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        text: Annotated[CommentText, Field(description="The comment, 1 to 10000 characters")],
        session: Annotated[
            ItemAgentSession | None,
            Field(description=f"Optional, stored with the comment. {SESSION_HINT}"),
        ] = None,
    ) -> AddedComment:
        """Add a comment to an item. Record progress, findings, questions and decisions with
        add_comment; use update_item for the task description only. To refer to another
        item, put its url (from get_list or get_item) in the text. Comments cannot be
        edited. Needs the editor role on the item's list."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.COMMENT)
            comment = await add_comment(
                ctx.session, ctx.principal, item, text, agent_session=session
            )
            (info,) = await _comment_infos(ctx, [comment])
            return AddedComment(**info.model_dump(), item_id=item.id)

    @server.tool()
    async def add_item(  # pyright: ignore[reportUnusedFunction]
        list_id: Annotated[uuid.UUID, Field(description="The id of a list from list_lists")],
        title: Annotated[ItemTitle, Field(description="What has to be done, 1 to 500 characters")],
        notes: Annotated[
            ItemNotes | None, Field(description="Optional details, up to 10000 characters")
        ] = None,
        session: Annotated[
            ItemAgentSession | None,
            Field(
                description="Optional: the session that will work on the item, its "
                f"agent_session. {SESSION_HINT}"
            ),
        ] = None,
        due_on: DueOnParameter = None,
        parent_item_id: Annotated[
            uuid.UUID | None,
            Field(
                description="Add it as a subtask of this open item of the same list, after its "
                "other subtasks. A subtask cannot have subtasks"
            ),
        ] = None,
        assignee_id: Annotated[
            uuid.UUID | None,
            Field(
                description=f"Optional: who the item is for. {ASSIGNEE_HINT}; leave out to "
                "leave the item free"
            ),
        ] = None,
    ) -> ChangedItem:
        """Add an open item to a list, at the top or the end as the list is set (new_items_at
        in list_lists), optionally with the day it is due (due_on). With parent_item_id it
        becomes a subtask: a step of that item, which can only be completed when all its
        subtasks are. With assignee_id it is assigned in the same step, such as a task for a
        person; when that fails, no item is added. Needs the editor role on the list (see role
        in list_lists). Use move_item to put it somewhere else in the list, and
        set_item_parent to make an item that exists already a subtask."""
        async with agent_context() as ctx:
            todo_list, project, _ = await _accessible_list(ctx, list_id, ListAction.CHANGE_ITEMS)
            due = None if due_on is None else _due_on(due_on)
            # Checked first, so an id that cannot be assigned has added nothing.
            assignee = (
                None
                if assignee_id is None
                else await _assignable(ctx, todo_list, project, assignee_id)
            )
            item = await create_item(
                ctx.session,
                ctx.principal,
                todo_list,
                title,
                notes,
                agent_session=session,
                due_on=due,
                parent_id=parent_item_id,
            )
            if assignee is not None:
                item = await assign_item(
                    ctx.session,
                    ctx.principal,
                    item,
                    todo_list,
                    project,
                    assignee.kind,
                    assignee.id,
                )
            return await _changed_item(ctx, item)

    @server.tool(name="update_item")
    async def update_item_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        title: Annotated[
            ItemTitle | None, Field(description="The new title; leave out to keep the title")
        ] = None,
        notes: Annotated[
            ItemNotes | None,
            Field(
                description="The new notes; leave out to keep the notes, "
                "pass an empty string to remove them"
            ),
        ] = None,
        session: Annotated[
            ItemAgentSession | None,
            Field(
                description="The item's agent_session: the session that works on it. Leave out "
                f"to keep it, pass an empty string to remove it. {SESSION_HINT}"
            ),
        ] = None,
        due_on: DueOnParameter = None,
    ) -> ChangedItem:
        """Change the title, the notes, the agent session or the due date (due_on) of an
        item. The notes are the description of the task: record progress, findings,
        questions and decisions with add_comment instead. Needs the editor role on the item's
        list. Use complete_item and reopen_item for the status, move_item for the place."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            if title is None and notes is None and session is None and due_on is None:
                raise AppError(
                    422,
                    "nothing_to_update",
                    "Nothing to change: pass title, notes, session or due_on.",
                )
            due = None if due_on is None else _due_on(due_on)
            item = await update_item(
                ctx.session,
                ctx.principal,
                item,
                title=title,
                notes=notes,
                set_notes=notes is not None,
                agent_session=session,
                set_agent_session=session is not None,
                due_on=due,
                set_due_on=due_on is not None,
            )
            return await _changed_item(ctx, item)

    @server.tool()
    async def complete_item(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        comment: Annotated[
            CommentText | None,
            Field(
                description="Optional: why the item is done, added as a comment in the same "
                'step (such as "done, deploy verified" or "superseded by <other item>")'
            ),
        ] = None,
        session: Annotated[
            ItemAgentSession | None,
            Field(
                description="Optional: stored with the comment, and the item's agent_session "
                f"when it has none yet. {SESSION_HINT}"
            ),
        ] = None,
    ) -> ChangedItem:
        """Mark an item as done, with an optional comment that says how or why. Needs the
        editor role on the item's list. An item that is already done stays as it is. In a
        list with assignment_required you must be the item's assignee: call claim_item
        first. An item with open subtasks cannot be completed: complete those first (get_item
        lists them). When this fails, the comment is not added either."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            if comment is not None:
                await _accessible_item(ctx, item_id, ListAction.COMMENT)
            # Completed first, so a refused completion has added nothing. One transaction:
            # the comment is added with the completion or not at all.
            try:
                item = await update_item(ctx.session, ctx.principal, item, status=ItemStatus.DONE)
            except ConflictError as error:
                if error.code == ITEM_NOT_ASSIGNED:
                    raise ConflictError(
                        error.code,
                        f"{error.detail} Call claim_item with this item_id, do the work, "
                        "then call complete_item again.",
                    ) from error
                if error.code == ITEM_ASSIGNED_TO_OTHER:
                    raise ConflictError(
                        error.code,
                        f"{error.detail} Leave this item to them and pick another one.",
                    ) from error
                if error.code == OPEN_SUBTASKS:
                    raise ConflictError(
                        error.code, f"{error.detail} get_item lists the subtasks."
                    ) from error
                raise
            if comment is not None:
                await add_comment(ctx.session, ctx.principal, item, comment, agent_session=session)
            if session and item.agent_session is None:
                item = await update_item(
                    ctx.session,
                    ctx.principal,
                    item,
                    agent_session=session,
                    set_agent_session=True,
                )
            return await _changed_item(ctx, item)

    @server.tool()
    async def reopen_item(item_id: ItemId) -> ChangedItem:  # pyright: ignore[reportUnusedFunction]
        """Make a done item open again. Needs the editor role on the item's list. An item
        that is already open stays as it is. Reopening a subtask of a done item reopens that
        item too."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            item = await update_item(ctx.session, ctx.principal, item, status=ItemStatus.OPEN)
            return await _changed_item(ctx, item)

    @server.tool()
    async def claim_item(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        session: Annotated[
            ItemAgentSession | None,
            Field(
                description="Your session: it becomes the item's agent_session, so people "
                "can see later which session did the work. Pass it whenever you know it. "
                + SESSION_HINT
            ),
        ] = None,
    ) -> ChangedItem:
        """Pick an item up: make yourself its assignee, so people and other agents see that
        you work on it and leave it alone. Call this before you start working on an item
        (and get_item for its full notes and comments), with session set when you know it.
        Needs the editor role on the item's list. Fails when someone else is the assignee;
        an item that is already yours stays yours (a session you pass is still saved)."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            todo_list, project = await _list_of(ctx, item)
            try:
                item = await assign_item(
                    ctx.session,
                    ctx.principal,
                    item,
                    todo_list,
                    project,
                    ctx.principal.kind,
                    ctx.principal.id,
                    agent_session=session,
                )
            except ConflictError as error:
                raise ConflictError(
                    error.code,
                    f"{error.detail}. Leave it to them and pick an item without an assignee "
                    "(see assignee in get_list).",
                ) from error
            return await _changed_item(ctx, item)

    @server.tool()
    async def list_assignees(  # pyright: ignore[reportUnusedFunction]
        list_id: Annotated[uuid.UUID, Field(description="The id of a list from list_lists")],
    ) -> AssigneeList:
        """The people and agents an item of a list can be assigned to: everyone who can change
        its items. Use it to find the assignee_id for assign_item and add_item."""
        async with agent_context() as ctx:
            todo_list, project, _ = await _accessible_list(ctx, list_id, ListAction.READ)
            principals = await assignable_principals(ctx.session, todo_list, project)
            return AssigneeList(assignees=[_assignee_info(principal) for principal in principals])

    @server.tool(name="assign_item")
    async def assign_item_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        assignee_id: Annotated[uuid.UUID, Field(description=ASSIGNEE_HINT)],
    ) -> ChangedItem:
        """Assign an item to a person or another agent: one that has no assignee, or one of your
        own that you hand over. Fails when someone else holds the item: leave it to them. To
        pick an item up yourself, use claim_item, which also saves your session. Needs the
        editor role on the item's list. In a list with assignment_required only the new
        assignee can complete the item."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            todo_list, project = await _list_of(ctx, item)
            assignee = await _assignable(ctx, todo_list, project, assignee_id)
            try:
                item = await assign_item(
                    ctx.session,
                    ctx.principal,
                    item,
                    todo_list,
                    project,
                    assignee.kind,
                    assignee.id,
                )
            except ConflictError as error:
                raise ConflictError(
                    error.code,
                    f"{error.detail}. You can only assign an item that is free or your own: "
                    "leave it to them, and use add_comment to suggest a change.",
                ) from error
            return await _changed_item(ctx, item)

    @server.tool()
    async def release_item(item_id: ItemId) -> ChangedItem:  # pyright: ignore[reportUnusedFunction]
        """Give an item back that you picked up with claim_item but will not finish, so
        someone else can take it. Needs the editor role on the item's list. Fails when the
        item is assigned to someone else; an item without an assignee stays as it is."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            todo_list, project = await _list_of(ctx, item)
            try:
                item = await unassign_item(ctx.session, ctx.principal, item, todo_list, project)
            except ConflictError as error:
                raise ConflictError(
                    error.code,
                    f"{error.detail}, not to you: you can only release your own items.",
                ) from error
            return await _changed_item(ctx, item)

    @server.tool(name="move_item")
    async def move_item_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        before_item_id: Annotated[
            uuid.UUID | None,
            Field(
                description="Put the item just before this item of the same list; "
                "leave out to move it to the end of the list. For a subtask: before another "
                "subtask of the same item, or after the last one"
            ),
        ] = None,
    ) -> ChangedItem:
        """Move an item to another place in its list: before another item, or to the end (for
        another list, see move_item_to_list where you have it).
        Needs the editor role on the list. Its subtasks move with it; a subtask moves among the
        subtasks of its parent (set_item_parent moves it to another item). The result has the
        item's new position; the items in between shift."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            item = await move_item(ctx.session, ctx.principal, item, before_item_id)
            return await _changed_item(ctx, item)

    @server.tool(name="move_item_to_list")
    async def move_item_to_list_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        list_id: Annotated[
            uuid.UUID, Field(description="The id of the list it goes to, from list_lists")
        ],
    ) -> ChangedItem:
        """Move an item with its subtasks to another list, also one of another project, at the
        top or the end as that list is set (new_items_at). Use this instead of adding it there
        and deleting it here: it stays the same item, with its id, link, status and comments. A
        subtask becomes an item of its own there. Needs the editor role on both lists. An
        assignee who cannot change the items of that list is taken off, so this fails when that
        is someone else than you."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            todo_list, project, _ = await _accessible_list(ctx, list_id, ListAction.CHANGE_ITEMS)
            try:
                item = await move_item_to_list(ctx.session, ctx.principal, item, todo_list, project)
            except ConflictError as error:
                if error.code == ITEM_ASSIGNED_TO_OTHER:
                    raise ConflictError(
                        error.code,
                        f"{error.detail}, who cannot change the items of that list, so moving "
                        "it (or the item it belongs to) would take it off them. Leave it where "
                        "it is, and use add_comment to suggest the move.",
                    ) from error
                raise
            return await _changed_item(ctx, item)

    @server.tool(name="set_item_parent")
    async def set_item_parent_tool(  # pyright: ignore[reportUnusedFunction]
        item_id: ItemId,
        parent_item_id: Annotated[
            uuid.UUID | None,
            Field(
                description="The item of the same list to make it a subtask of, after its other "
                "subtasks; leave out to make it an item of its own"
            ),
        ] = None,
    ) -> ChangedItem:
        """Make an item a subtask of another item of its list, move a subtask to another item,
        or (without parent_item_id) make a subtask an item of its own, right after the item it
        belonged to. Its status, notes, assignee and comments stay. Needs the editor role on
        the list. One level deep: an item with subtasks cannot become a subtask, and a subtask
        cannot have subtasks. An open item cannot go under a done one."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            item = await set_item_parent(ctx.session, ctx.principal, item, parent_item_id)
            return await _changed_item(ctx, item)

    @server.tool(name="delete_item")
    async def delete_item_tool(item_id: ItemId) -> DeletedItem:  # pyright: ignore[reportUnusedFunction]
        """Remove an item, with its subtasks, from its list for good; this cannot be undone.
        Needs the editor role on the item's list. Use complete_item for work that is finished."""
        async with agent_context() as ctx:
            item = await _accessible_item(ctx, item_id, ListAction.CHANGE_ITEMS)
            deleted = DeletedItem(id=item.id, list_id=item.list_id, title=item.title)
            await delete_item(ctx.session, ctx.principal, item)
            return deleted

    @server.tool()
    async def send_feedback(  # pyright: ignore[reportUnusedFunction]
        text: Annotated[
            FeedbackText,
            Field(
                description="What you tried to do, what happened and what would have helped, "
                "1 to 4000 characters"
            ),
        ],
    ) -> FeedbackReceipt:
        """Report a problem with these tools themselves: one you needed is missing, a
        description or an error misled you, or you had to work around something. One problem
        per call, at the moment it happens, not a wish list at the end. It goes to the people
        who run this server, not to the people of your organization, so still tell the person
        you work for what you could not do. Never put the contents of items, names of people
        or secrets in it. Not for progress or questions about an item: that is add_comment.
        Needs no access to any list or project."""
        async with agent_context(scope_must_exist=False) as ctx:
            scope = FeedbackScope.NONE if ctx.scope is None else FeedbackScope(ctx.scope.kind.value)
            feedback = await add_feedback(
                ctx.session, ctx.principal, text, client_name=ctx.client_name, scope=scope
            )
            mail = None
            if ctx.settings.feedback_email:
                organization = await ctx.session.get_one(Organization, feedback.organization_id)
                mail = feedback_mail(
                    ctx.settings, ctx.settings.feedback_email, organization, feedback
                )
            receipt = FeedbackReceipt(id=feedback.id, created_at=feedback.created_at)
        # Stored by now: a slow or failing mail holds no transaction and undoes nothing.
        if mail is not None:
            await try_send(ctx.mailer, mail)
        return receipt
