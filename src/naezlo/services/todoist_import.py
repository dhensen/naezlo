"""Importing a Todoist export: write a `TodoistPlan` (`services/todoist_csv.py`) into a
project.

Everything goes through the ordinary service functions (`create_project`, `create_list`,
`create_item`, `add_comment`), so the audit log, the positions and the live updates are the
same as when a person adds it all by hand. It is one transaction: a file fails as a whole.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import Project, TodoList
from naezlo.principals import Principal
from naezlo.services.comments import add_comment
from naezlo.services.items import create_item
from naezlo.services.lists import create_list
from naezlo.services.todoist_csv import TodoistPlan


async def import_plan(
    session: AsyncSession, principal: Principal, project: Project, plan: TodoistPlan
) -> list[TodoList]:
    """Add the plan's lists at the end of the project, each with its items in the file's order
    and their comments, all by `principal`. The caller has checked that `principal` may add
    lists to the project (an editor). New lists get the project's default mode and add new
    items at the bottom, so they allow the principal what it needs here."""
    created: list[TodoList] = []
    for planned in plan.lists:
        todo_list = await create_list(
            session, principal, project, planned.name, planned.description
        )
        for planned_item in planned.items:
            item = await create_item(
                session,
                principal,
                todo_list,
                planned_item.title,
                planned_item.notes,
                due_on=planned_item.due_on,
            )
            for text in planned_item.comments:
                await add_comment(session, principal, item, text)
        created.append(todo_list)
    return created
