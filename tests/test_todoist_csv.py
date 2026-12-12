"""Reading a Todoist CSV export into a plan (`naezlo.services.todoist_csv`).

The fixtures in `tests/fixtures/todoist/` have the byte format of real exports (UTF-8 with a
byte order mark, CRLF, quoted fields with line breaks, blank rows between blocks, a meta row,
no line end after the last row) with invented content: `relative.csv` as exported with "use
relative dates", `absolute.csv` without it (Dutch).
"""

import csv
import io
from datetime import date
from pathlib import Path

import pytest

from naezlo.errors import AppError
from naezlo.services.todoist_csv import (
    MAX_ROWS,
    TodoistPlan,
    comment_text,
    format_moment,
    is_same_person,
    person_name,
    read_export,
    split_labels,
)

FIXTURES = Path(__file__).parent / "fixtures" / "todoist"
REFERENCE = date(2026, 12, 12)
COLUMNS = [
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


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def export(*rows: dict[str, str], header: list[str] | None = None) -> bytes:
    """A Todoist export with these rows (column name: value), as Todoist writes it."""
    columns = header or COLUMNS
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(columns)
    writer.writerow(["meta", "view_style=list", *[""] * (len(columns) - 2)])
    writer.writerow([""] * len(columns))
    for row in rows:
        writer.writerow([row.get(column, "") for column in columns])
    return b"\xef\xbb\xbf" + out.getvalue().removesuffix("\r\n").encode()


def task(content: str, **columns: str) -> dict[str, str]:
    return {
        "TYPE": "task",
        "CONTENT": content,
        "PRIORITY": "4",
        "INDENT": "1",
        "AUTHOR": "Ada (1000001)",
        "TIMEZONE": "Europe/Amsterdam",
        **columns,
    }


def note(content: str, **columns: str) -> dict[str, str]:
    return {
        "TYPE": "note",
        "CONTENT": content,
        "AUTHOR": "Ada (1000001)",
        "DATE": "2026-12-12T18:04:29.498000Z",
        **columns,
    }


def section(name: str, **columns: str) -> dict[str, str]:
    return {"TYPE": "section", "CONTENT": name, "IS_COLLAPSED": "False", **columns}


def read(data: bytes, reference: date = REFERENCE, importer: str = "Ada Lovelace") -> TodoistPlan:
    return read_export(data, list_name="Home", reference=reference, importer_name=importer)


def only_item_notes(data: bytes) -> str | None:
    plan = read(data)
    return plan.lists[0].items[0].notes


def test_the_relative_export() -> None:
    plan = read(fixture("relative.csv"))

    assert [(planned.name, planned.description) for planned in plan.lists] == [
        ("Home", None),
        ("Garden", "Spring jobs, outside"),
    ]
    home, garden = plan.lists
    assert [(item.title, item.due_on) for item in home.items] == [
        ("Buy paint, white and grey", date(2026, 12, 13)),
        ("Call the plumber", date(2026, 12, 25)),
        ("Water the plants", date(2026, 12, 14)),
        ("Fix the fence", None),
        ("Plan the party 🎉, with \"cake\" and 'tea' \u2013 ünïcødé ✓", None),
        ("Paint the kitchen", date(2026, 12, 14)),
        ("Sand the walls", date(2026, 12, 13)),
        ("Fill the cracks", None),
        ("Tape the edges", date(2027, 2, 6)),
        ("Clean the gutters", None),
        ("Take out the bins", date(2026, 12, 13)),
        ("Read the meter", None),
    ]
    assert [(item.title, item.due_on) for item in garden.items] == [
        ("Mow the lawn", date(2026, 12, 31)),
        ("Prune the roses", None),
        ("Buy gloves", date(2026, 12, 12)),
    ]
    notes = {item.title: item.notes for item in home.items + garden.items}
    assert notes["Buy paint, white and grey"] == "From Todoist:\n- Priority: p1"
    assert notes["Call the plumber"] == (
        "From Todoist:\n- Priority: p2\n- Due time: 14:30 (Europe/Amsterdam)"
    )
    assert notes["Water the plants"] == (
        "From Todoist:\n- Priority: p3\n- Repeats (Todoist): elke maandag"
    )
    assert notes["Fix the fence"] == (
        "From Todoist:\n- Labels: @garden @weekend\n- Created in Todoist by: Grace"
    )
    assert notes["Plan the party 🎉, with \"cake\" and 'tea' \u2013 ünïcødé ✓"] == (
        "Line one with **bold**, *italic* and a [link](https://example.com/path?a=1&b=2)\n"
        'Line two, with "quotes", commas; and a bare URL'
        " [Example | A page about paint & walls](https://example.org)\n"
        "Line three 🌴 with `code` & <angle> chars\n"
        "\n"
        "From Todoist:\n- Assigned in Todoist to: Grace"
    )
    assert notes["Paint the kitchen"] is None
    assert notes["Sand the walls"] == (
        "From Todoist:\n- Priority: p2\n- Subtask of “Paint the kitchen”"
    )
    assert notes["Fill the cracks"] == (
        "From Todoist:\n- Labels: @diy\n- Subtask of “Sand the walls”, under “Paint the kitchen”"
    )
    assert notes["Tape the edges"] == "From Todoist:\n- Subtask of “Paint the kitchen”"
    assert notes["Clean the gutters"] == (
        "From Todoist:\n- Repeats (Todoist): elke 2 weken om 9:00"
    )
    assert notes["Take out the bins"] == "From Todoist:\n- Due time: 08:00 (Europe/Amsterdam)"
    assert notes["Read the meter"] == "From Todoist:\n- Due (from Todoist): some day soon"
    assert notes["Mow the lawn"] == "From Todoist:\n- Labels: @garden\n- Priority: p1"
    assert notes["Buy gloves"] == ("From Todoist:\n- Priority: p3\n- Subtask of “Prune the roses”")

    comments = {item.title: item.comments for item in home.items + garden.items}
    assert comments["Paint the kitchen"] == [
        "Grace in Todoist, 12 Dec 2026 19:04:\n"
        'Bought the brushes, with "soft" bristles https://example.org'
    ]
    assert comments["Prune the roses"] == [
        "Ada in Todoist, 12 Dec 2026 19:11:\nWait for the frost to pass\nthen prune"
    ]
    assert sum(len(found) for found in comments.values()) == 2

    assert [(found.title, found.text) for found in plan.unreadable_dates] == [
        ("Read the meter", "some day soon")
    ]
    assert plan.warnings == []
    assert (plan.item_count, plan.comment_count, plan.due_date_count) == (15, 2, 9)


def test_the_absolute_export_gives_the_same_dates() -> None:
    relative = read(fixture("relative.csv"))
    absolute = read(fixture("absolute.csv"))

    def dates(plan: TodoistPlan) -> list[date | None]:
        return [item.due_on for planned in plan.lists for item in planned.items]

    assert dates(absolute) == dates(relative)
    assert [found.text for found in absolute.unreadable_dates] == ["ooit eens"]
    assert absolute.lists[0].items[1].notes == relative.lists[0].items[1].notes


def test_relative_dates_count_from_the_reference_date() -> None:
    plan = read(fixture("relative.csv"), reference=date(2027, 1, 4))
    first = plan.lists[0].items[0]
    assert (first.title, first.due_on) == ("Buy paint, white and grey", date(2027, 1, 5))
    # Absolute dates without a year stay in the year they were exported in.
    absolute = read(fixture("absolute.csv"), reference=date(2027, 1, 4))
    assert absolute.lists[0].items[0].due_on == date(2026, 12, 13)


def test_an_empty_project() -> None:
    plan = read(export())
    assert (plan.lists, plan.item_count, plan.warnings) == ([], 0, [])


def test_without_a_byte_order_mark_or_crlf() -> None:
    data = export(task("Buy milk")).removeprefix(b"\xef\xbb\xbf").replace(b"\r\n", b"\n")
    assert [item.title for item in read(data).lists[0].items] == ["Buy milk"]


def test_a_board_export_reads_the_same() -> None:
    data = export(section("To do"), task("Buy milk")).replace(
        b"view_style=list", b"view_style=board"
    )
    plan = read(data)
    assert [(planned.name, len(planned.items)) for planned in plan.lists] == [("To do", 1)]


def test_sections_become_lists_in_the_files_order_and_an_empty_one_stays() -> None:
    plan = read(
        export(
            task("Loose"),
            section("Later", DESCRIPTION="Some day"),
            section("Now"),
            task("First"),
            task("Second"),
        )
    )
    assert [
        (planned.name, planned.description, [item.title for item in planned.items])
        for planned in plan.lists
    ] == [
        ("Home", None, ["Loose"]),
        ("Later", "Some day", []),
        ("Now", None, ["First", "Second"]),
    ]


def test_without_tasks_outside_a_section_there_is_no_list_for_them() -> None:
    plan = read(export(section("Now"), task("First")))
    assert [planned.name for planned in plan.lists] == ["Now"]


@pytest.mark.parametrize(
    ("content", "title", "labels"),
    [
        ("Buy milk", "Buy milk", []),
        ("Buy milk @errand", "Buy milk", ["errand"]),
        ("Buy milk @errand @home", "Buy milk", ["errand", "home"]),
        ("Email @grace about it", "Email @grace about it", []),
        ("Email @grace about it @work", "Email @grace about it", ["work"]),
        ("ada@example.com", "ada@example.com", []),
        ("Mail ada@example.com", "Mail ada@example.com", []),
        ("@errand", "@errand", []),
        ("  Spaces  @a  ", "Spaces", ["a"]),
    ],
)
def test_labels_are_the_trailing_at_words(content: str, title: str, labels: list[str]) -> None:
    assert split_labels(content) == (title, labels)


@pytest.mark.parametrize(
    ("priority", "line"),
    [
        ("1", "- Priority: p1"),
        ("2", "- Priority: p2"),
        ("3", "- Priority: p3"),
        ("4", None),
        ("", None),
        ("9", "- Priority (Todoist): 9"),
    ],
)
def test_priorities(priority: str, line: str | None) -> None:
    notes = only_item_notes(export(task("Buy milk", PRIORITY=priority)))
    assert notes == (None if line is None else f"From Todoist:\n{line}")


def test_subtasks_follow_their_parent_with_their_path() -> None:
    plan = read(
        export(
            task("A"),
            task("A1", INDENT="2"),
            task("A1a", INDENT="3"),
            task("A1a-i", INDENT="4"),
            task("A2", INDENT="2"),
            task("B"),
            # A jump of two levels hangs under the nearest task above it.
            task("B-deep", INDENT="3"),
        )
    )
    lines = [
        (item.title, (item.notes or "").removeprefix("From Todoist:\n- "))
        for item in plan.lists[0].items
    ]
    assert lines == [
        ("A", ""),
        ("A1", "Subtask of “A”"),
        ("A1a", "Subtask of “A1”, under “A”"),
        ("A1a-i", "Subtask of “A1a”, under “A1”, under “A”"),
        ("A2", "Subtask of “A”"),
        ("B", ""),
        ("B-deep", "Subtask of “B”"),
    ]


def test_the_indent_starts_again_in_every_section() -> None:
    plan = read(export(task("A"), section("S"), task("Orphan", INDENT="2")))
    assert plan.lists[1].items[0].notes is None


def test_comments_belong_to_the_task_above_them() -> None:
    plan = read(
        export(
            task("A"),
            note("On A"),
            note("Also on A", AUTHOR="Grace (1000002)", DATE="2026-07-01T09:30:00Z"),
            task("A1", INDENT="2"),
            note("On A1"),
        )
    )
    a, a1 = plan.lists[0].items
    assert a.comments == [
        "Ada in Todoist, 12 Dec 2026 19:04:\nOn A",
        # Summer time in Amsterdam.
        "Grace in Todoist, 1 Jul 2026 11:30:\nAlso on A",
    ]
    assert a1.comments == ["Ada in Todoist, 12 Dec 2026 19:04:\nOn A1"]


def test_a_comment_without_a_task_is_reported() -> None:
    plan = read(export(note("Lonely"), section("S"), note("Also lonely"), task("A")))
    assert plan.comment_count == 0
    assert plan.warnings == [
        "Line 4: a comment without a task above it was skipped.",
        "Line 6: a comment without a task above it was skipped.",
    ]


def test_a_comment_without_text_says_why() -> None:
    plan = read(export(task("A"), note("")))
    assert plan.lists[0].items[0].comments == [
        "Ada in Todoist, 12 Dec 2026 19:04:\n"
        "(No text: an attachment, which the export does not contain.)"
    ]


def test_unknown_rows_are_reported() -> None:
    plan = read(export(task("A"), {"TYPE": "label", "CONTENT": "x"}))
    assert plan.warnings == ["Line 5: a row of type “label” was skipped."]


def test_the_authors_of_tasks_other_than_the_importer() -> None:
    plan = read(
        export(
            task("Mine", AUTHOR="Ada (1000001)"),
            task("Also mine", AUTHOR="ada lovelace (1000001)"),
            task("Theirs", AUTHOR="Grace (1000002)"),
        ),
        importer="Ada Lovelace",
    )
    assert [item.notes for item in plan.lists[0].items] == [
        None,
        None,
        "From Todoist:\n- Created in Todoist by: Grace",
    ]


def test_every_other_column_goes_into_the_notes() -> None:
    notes = only_item_notes(
        export(
            task(
                "Pay the rent @home",
                DESCRIPTION="Bank transfer",
                PRIORITY="1",
                DATE="every month",
                RESPONSIBLE="Grace (1000002)",
                AUTHOR="Grace (1000002)",
                DEADLINE="24 dec",
                DEADLINE_LANG="en",
                DURATION="30",
                DURATION_UNIT="minute",
                REMINDER_TYPE="relative",
                REMINDER_OFFSET="30",
                REMINDER_DATE="tomorrow at 9:00",
                REMINDER_DATE_LANG="en",
                ICON="house",
                IS_COLLAPSED="True",
            )
        )
    )
    assert notes == (
        "Bank transfer\n"
        "\n"
        "From Todoist:\n"
        "- Labels: @home\n"
        "- Priority: p1\n"
        "- Repeats (Todoist): every month\n"
        "- Assigned in Todoist to: Grace\n"
        "- Created in Todoist by: Grace\n"
        "- Deadline: 24 Dec 2026\n"
        "- Duration: 30 minutes\n"
        "- Reminder (Todoist): type relative; offset 30; date tomorrow at 9:00"
    )


def test_an_unreadable_deadline_and_columns_that_todoist_may_add() -> None:
    header = [*COLUMNS, "COLOR"]
    notes = only_item_notes(
        export(task("Plan", DEADLINE="soon-ish", COLOR="red", INDENT="x"), header=header)
    )
    assert notes == (
        "From Todoist:\n- Indent (Todoist): x\n- Deadline (from Todoist): soon-ish\n- COLOR: red"
    )


def test_a_title_longer_than_an_item_holds() -> None:
    long_title = "word " * 150
    item = read(export(task(long_title))).lists[0].items[0]
    assert len(item.title) <= 500
    assert item.title.endswith("…")
    assert item.notes == f"From Todoist:\n- Full title: {long_title.strip()}"


def test_a_task_without_a_title() -> None:
    plan = read(export(task("")))
    assert plan.lists[0].items[0].title == "Untitled task"
    assert plan.warnings == ["Line 4: a task without a title is called “Untitled task”."]


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"\xef\xbb\xbfname,email\r\nAda,ada@example.com\r\n",
        b"\xff\xfeT\x00Y\x00P\x00E\x00",
        b"TYPE;CONTENT;DESCRIPTION\r\n",
        b"\x89PNG\r\n\x1a\n\x00\x00",
    ],
)
def test_a_file_that_is_not_a_todoist_export(data: bytes) -> None:
    with pytest.raises(AppError) as raised:
        read(data)
    assert (raised.value.status_code, raised.value.code) == (422, "not_a_todoist_export")


def test_at_most_5000_rows_but_blank_rows_do_not_count() -> None:
    rows = [task(f"Task {number}") for number in range(MAX_ROWS)]
    blank = {"TYPE": ""}
    assert read(export(*rows, blank, blank)).item_count == MAX_ROWS
    with pytest.raises(AppError) as raised:
        read(export(*rows, task("One too many")))
    assert (raised.value.status_code, raised.value.code) == (422, "too_many_rows")


def test_people_and_moments() -> None:
    assert person_name("Ada Lovelace (1000001)") == "Ada Lovelace"
    assert person_name("Ada") == "Ada"
    assert person_name(" (1000001)") == "(1000001)"
    assert is_same_person("Ada", "Ada Lovelace")
    assert is_same_person("ADA LOVELACE", "Ada Lovelace")
    assert not is_same_person("Grace", "Ada Lovelace")
    assert not is_same_person("", "Ada Lovelace")
    assert format_moment("2026-12-12T18:04:29.498000Z", "Europe/Amsterdam") == "12 Dec 2026 19:04"
    assert format_moment("2026-12-12T18:04:29Z", "") == "12 Dec 2026 18:04 UTC"
    assert format_moment("2026-12-12T18:04:29Z", "Not/AZone") == "12 Dec 2026 18:04 UTC"
    assert format_moment("yesterday", "Europe/Amsterdam") == "yesterday"
    assert comment_text("", "", "Hi", "") == "In Todoist:\nHi"
