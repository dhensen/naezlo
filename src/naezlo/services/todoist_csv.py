"""A Todoist CSV export, read into a plan of lists, items and comments.

Todoist exports one project as a CSV file (UTF-8 with a byte order mark, CRLF line ends,
RFC 4180 quoting, line breaks inside quoted fields). The first line names the columns; then come
a `meta` row (`view_style=list` or `board`), blank rows between blocks, and the project's rows in
its own order, depth first: `task` rows (INDENT 1 is a task, 2 a subtask, 3 a sub-subtask),
`note` rows (a comment on the task above it, before that task's subtasks) and `section` rows
(the tasks after one belong to it). Completed tasks, attachments, ids and the project's name
are not in the file.

`read_export` turns the file into a `TodoistPlan` without touching the database, so a dry run
and the import itself see the same thing (`services/todoist_import.py` writes the plan). Every
column ends up somewhere: in a field (title, notes, due date, a comment, a list), or as a line
in a "From Todoist:" block after the item's own notes. Only ICON, IS_COLLAPSED, the *_LANG
columns (dates are read in every supported language at once), the meta row and the numeric
Todoist user ids leave no visible trace; TIMEZONE is shown with a time of day.
"""

import csv
import io
import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from naezlo.errors import AppError
from naezlo.services.items import shorten
from naezlo.services.todoist_dates import TodoistDue, read_due

# The most rows (not counting blank ones) a file may have.
MAX_ROWS = 5000
# The columns a file must have to be taken for a Todoist export.
REQUIRED_COLUMNS = ("TYPE", "CONTENT", "DESCRIPTION", "PRIORITY", "INDENT", "AUTHOR", "DATE")
# Columns that are read into a field or a line of their own; any other column with a value is
# written into the notes as "<COLUMN>: <value>".
KNOWN_COLUMNS = frozenset(
    [
        "TYPE",
        "CONTENT",
        "DESCRIPTION",
        "ICON",
        "IS_COLLAPSED",
        "PRIORITY",
        "INDENT",
        "AUTHOR",
        "RESPONSIBLE",
        "DATE",
        "DATE_LANG",
        "TIMEZONE",
        "DURATION",
        "DURATION_UNIT",
        "DEADLINE",
        "DEADLINE_LANG",
        "REMINDER_TYPE",
        "REMINDER_OFFSET",
        "REMINDER_DATE",
        "REMINDER_DATE_LANG",
    ]
)
# Columns that need no trace: how Todoist draws the row, or the language of a date text.
UNSHOWN_COLUMNS = frozenset(
    ["ICON", "IS_COLLAPSED", "TIMEZONE", "DATE_LANG", "DEADLINE_LANG", "REMINDER_DATE_LANG"]
)

NOT_TODOIST = "not_a_todoist_export"
TOO_MANY_ROWS = "too_many_rows"

# items.title and todo_lists.name hold this many characters; list descriptions are 2000 in
# the API.
TITLE_LENGTH = 500
LIST_NAME_LENGTH = 200
LIST_DESCRIPTION_LENGTH = 2000

# Labels are words that start with @ at the end of a task's CONTENT: "Buy milk @errand @home".
TRAILING_LABEL = re.compile(r"\s+@(\S+)$")
# AUTHOR and RESPONSIBLE are "Name (Todoist user id)".
PERSON = re.compile(r"^(?P<name>.*?)\s*\((?P<id>\d+)\)$")
MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


@dataclass
class PlannedItem:
    title: str
    notes: str | None
    due_on: date | None
    comments: list[str] = field(default_factory=lambda: [])


@dataclass
class PlannedList:
    name: str
    description: str | None
    items: list[PlannedItem] = field(default_factory=lambda: [])


@dataclass(frozen=True)
class UnreadableDate:
    """A due date that could not be read: the item's title and the text, which is in its
    notes."""

    title: str
    text: str


@dataclass
class TodoistPlan:
    lists: list[PlannedList]
    unreadable_dates: list[UnreadableDate]
    # Rows that could not be placed (a comment without a task, a row of an unknown type).
    warnings: list[str]

    @property
    def item_count(self) -> int:
        return sum(len(planned.items) for planned in self.lists)

    @property
    def comment_count(self) -> int:
        return sum(len(item.comments) for planned in self.lists for item in planned.items)

    @property
    def due_date_count(self) -> int:
        return sum(1 for planned in self.lists for item in planned.items if item.due_on is not None)


def split_labels(content: str) -> tuple[str, list[str]]:
    """The title of a task's CONTENT and its labels: only trailing `@label` words count, an @
    inside the title stays. A CONTENT of nothing but labels stays the title."""
    title, labels = content.strip(), list[str]()
    while (match := TRAILING_LABEL.search(title)) is not None:
        labels.insert(0, match[1])
        title = title[: match.start()].rstrip()
    if title == "" or (title.startswith("@") and " " not in title):
        return content.strip(), []
    return title, labels


def person_name(value: str) -> str:
    """The name of "Name (12345)", without the Todoist user id."""
    value = value.strip()
    match = PERSON.match(value)
    return match["name"] if match is not None and match["name"] else value


def is_same_person(todoist_name: str, name: str) -> bool:
    """Whether a Todoist name is the importing user's: the same name, or their first name
    (Todoist often has "Ada" where the app has "Ada Lovelace"); case does not matter."""
    todoist_name, name = todoist_name.strip().casefold(), name.strip().casefold()
    return todoist_name != "" and (todoist_name == name or todoist_name == name.split(" ")[0])


def _zone(name: str) -> ZoneInfo | None:
    try:
        return ZoneInfo(name) if name else None
    except ZoneInfoNotFoundError, ValueError:
        return None


def format_moment(value: str, zone_name: str) -> str:
    """A Todoist time stamp (ISO 8601 in UTC) as "12 Dec 2026 19:04" in the account's time
    zone, or "… UTC" without a known zone. Anything else stays as it is."""
    try:
        moment = datetime.fromisoformat(value.strip())
    except ValueError:
        return value.strip()
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    zone = _zone(zone_name)
    local = moment.astimezone(zone or UTC)
    text = f"{local.day} {MONTH_NAMES[local.month - 1]} {local.year} {local:%H:%M}"
    return text if zone is not None else f"{text} UTC"


def format_day(day: date) -> str:
    return f"{day.day} {MONTH_NAMES[day.month - 1]} {day.year}"


def _plural(count: str, unit: str) -> str:
    if unit and count.strip() != "1" and not unit.endswith("s"):
        return f"{count} {unit}s"
    return f"{count} {unit}".strip()


def comment_text(author: str, posted: str, text: str, zone_name: str) -> str:
    """A Todoist comment as the text of a comment here: who wrote it and when, then the text
    ("Ada in Todoist, 12 Dec 2026 19:04:\\n…")."""
    who = person_name(author)
    heading = f"{who} in Todoist" if who else "In Todoist"
    if posted.strip():
        heading += f", {format_moment(posted, zone_name)}"
    body = text.strip() or "(No text: an attachment, which the export does not contain.)"
    return f"{heading}:\n{body}"


class _Reader:
    def __init__(self, list_name: str, reference: date, importer_name: str) -> None:
        self.list_name = list_name
        self.reference = reference
        self.importer_name = importer_name
        self.lists: list[PlannedList] = []
        self.unreadable: list[UnreadableDate] = []
        self.warnings: list[str] = []
        self.current: PlannedList | None = None
        # The open tasks above the current row, by depth: (indent, title, item).
        self.parents: list[tuple[int, str, PlannedItem]] = []
        # The last task and its time zone: what a note row belongs to.
        self.last_task: tuple[PlannedItem, str] | None = None

    def _extra_lines(self, row: dict[str, str], used: set[str]) -> list[str]:
        """ "<COLUMN>: <value>" for every column with a value that is not read otherwise."""
        return [
            f"{column}: {value.strip()}"
            for column, value in row.items()
            if value.strip() and column not in used and column not in UNSHOWN_COLUMNS
        ]

    def section(self, row: dict[str, str], line: int) -> None:
        name = row.get("CONTENT", "").strip()
        if not name:
            name = "Untitled section"
            self.warnings.append(f"Line {line}: a section without a name is called “{name}”.")
        description = row.get("DESCRIPTION", "").strip()
        extras = self._extra_lines(row, {"TYPE", "CONTENT", "DESCRIPTION"})
        if extras:
            description = "\n".join([description, *extras] if description else extras)
        self.current = PlannedList(
            name=shorten(name, LIST_NAME_LENGTH),
            description=shorten(description, LIST_DESCRIPTION_LENGTH) or None,
        )
        self.lists.append(self.current)
        self.parents = []
        self.last_task = None

    def _due_lines(self, title: str, due: TodoistDue, zone: str) -> list[str]:
        if due.recurring:
            return [f"Repeats (Todoist): {due.text}"]
        if due.on is None:
            self.unreadable.append(UnreadableDate(title, due.text))
            return [f"Due (from Todoist): {due.text}"]
        if due.time is not None:
            return [f"Due time: {due.time} ({zone})" if zone else f"Due time: {due.time}"]
        return []

    def _other_date_line(self, label: str, text: str) -> str:
        due = read_due(text, self.reference)
        if due.on is not None and not due.recurring:
            when = format_day(due.on) + (f" {due.time}" if due.time else "")
            return f"{label}: {when}"
        return f"{label} (from Todoist): {text.strip()}"

    def task(self, row: dict[str, str], line: int) -> None:
        if self.current is None:
            self.current = PlannedList(name=self.list_name, description=None)
            self.lists.insert(0, self.current)
        content = row.get("CONTENT", "")
        title, labels = split_labels(content)
        lines: list[str] = []
        if not title:
            title = "Untitled task"
            self.warnings.append(f"Line {line}: a task without a title is called “{title}”.")
        if len(title) > TITLE_LENGTH:
            lines.append(f"Full title: {title}")
            title = shorten(title, TITLE_LENGTH)
        if labels:
            lines.append("Labels: " + " ".join(f"@{label}" for label in labels))

        priority = row.get("PRIORITY", "").strip()
        if priority in ("1", "2", "3"):
            lines.append(f"Priority: p{priority}")
        elif priority not in ("", "4"):
            lines.append(f"Priority (Todoist): {priority}")

        zone = row.get("TIMEZONE", "").strip()
        due_on: date | None = None
        due_text = row.get("DATE", "")
        if due_text.strip():
            due = read_due(due_text, self.reference)
            # A recurring date's first day, when it is obvious, is its due date too.
            due_on = due.on
            lines += self._due_lines(title, due, zone)

        indent_text = row.get("INDENT", "").strip()
        indent = int(indent_text) if indent_text.isdigit() and int(indent_text) > 0 else 1
        if indent_text and not (indent_text.isdigit() and int(indent_text) > 0):
            lines.append(f"Indent (Todoist): {indent_text}")
        while self.parents and self.parents[-1][0] >= indent:
            self.parents.pop()
        if self.parents and indent > 1:
            # The direct parent first; deeper down each level adds the one above it.
            path = ", under ".join(f"“{parent}”" for _, parent, _ in reversed(self.parents))
            lines.append(f"Subtask of {path}")

        responsible = person_name(row.get("RESPONSIBLE", ""))
        if responsible:
            lines.append(f"Assigned in Todoist to: {responsible}")
        author = person_name(row.get("AUTHOR", ""))
        if author and not is_same_person(author, self.importer_name):
            lines.append(f"Created in Todoist by: {author}")

        deadline = row.get("DEADLINE", "")
        if deadline.strip():
            lines.append(self._other_date_line("Deadline", deadline))
        duration = row.get("DURATION", "").strip()
        unit = row.get("DURATION_UNIT", "").strip()
        if duration or unit:
            lines.append(f"Duration: {_plural(duration, unit)}")
        reminder = [
            f"{name} {row.get(column, '').strip()}"
            for name, column in (
                ("type", "REMINDER_TYPE"),
                ("offset", "REMINDER_OFFSET"),
                ("date", "REMINDER_DATE"),
            )
            if row.get(column, "").strip()
        ]
        if reminder:
            lines.append("Reminder (Todoist): " + "; ".join(reminder))
        lines += self._extra_lines(row, set(KNOWN_COLUMNS))

        notes = row.get("DESCRIPTION", "").strip()
        if lines:
            block = "From Todoist:\n" + "\n".join(f"- {entry}" for entry in lines)
            notes = f"{notes}\n\n{block}" if notes else block
        item = PlannedItem(title=title, notes=notes or None, due_on=due_on)
        self.current.items.append(item)
        self.parents.append((indent, title, item))
        self.last_task = (item, zone)

    def note(self, row: dict[str, str], line: int) -> None:
        if self.last_task is None:
            self.warnings.append(f"Line {line}: a comment without a task above it was skipped.")
            return
        item, zone = self.last_task
        text = comment_text(
            row.get("AUTHOR", ""), row.get("DATE", ""), row.get("CONTENT", ""), zone
        )
        extras = self._extra_lines(row, {"TYPE", "CONTENT", "AUTHOR", "DATE"})
        if extras:
            text += "\n\n" + "\n".join(extras)
        item.comments.append(text)


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise AppError(
            422, NOT_TODOIST, "This is not a Todoist export: the file is not UTF-8 text"
        ) from None


def read_export(data: bytes, *, list_name: str, reference: date, importer_name: str) -> TodoistPlan:
    """Read a Todoist CSV export. Tasks outside a section go to a list named `list_name`;
    relative due dates count from `reference`; an author with the `importer_name` is not
    written into the notes.

    422 `not_a_todoist_export` when the first line is not Todoist's header (or the file is not
    UTF-8 CSV), 422 `too_many_rows` above `MAX_ROWS` rows.
    """
    rows = csv.reader(io.StringIO(_decode(data), newline=""))
    try:
        header = [column.strip().upper() for column in next(rows, list[str]())]
        if any(column not in header for column in REQUIRED_COLUMNS):
            raise AppError(
                422,
                NOT_TODOIST,
                "This is not a Todoist export: its first line must be TYPE,CONTENT,DESCRIPTION,…"
                " (in Todoist: the project's menu, Export as a template, Export as file)",
            )
        reader = _Reader(list_name, reference, importer_name)
        count = 0
        for values in rows:
            row = dict(zip(header, values, strict=False))
            # Values beyond the header have no column name.
            for index, value in enumerate(values[len(header) :], start=len(header) + 1):
                row[f"Column {index}"] = value
            kind = row.get("TYPE", "").strip().lower()
            # Blank rows between blocks and the meta row do not count.
            if kind == "meta" or not any(value.strip() for value in values):
                continue
            count += 1
            if count > MAX_ROWS:
                raise AppError(
                    422,
                    TOO_MANY_ROWS,
                    f"The file has more than {MAX_ROWS} rows; split the project in Todoist first",
                )
            # The line of the row in the file, for a person who opens it.
            line = rows.line_num
            if kind == "task":
                reader.task(row, line)
            elif kind == "note":
                reader.note(row, line)
            elif kind == "section":
                reader.section(row, line)
            else:
                reader.warnings.append(f"Line {line}: a row of type “{kind}” was skipped.")
    except csv.Error as error:
        raise AppError(
            422, NOT_TODOIST, f"This is not a Todoist export: the CSV could not be read ({error})"
        ) from None
    return TodoistPlan(reader.lists, reader.unreadable, reader.warnings)
