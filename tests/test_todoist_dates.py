"""Reading Todoist's due dates (`naezlo.services.todoist_dates`), against fixed reference dates."""

from datetime import date

import pytest

from naezlo.services.todoist_dates import add_months, is_recurring, read_due

# A Saturday.
REFERENCE = date(2026, 12, 12)


@pytest.mark.parametrize(
    ("text", "on", "time"),
    [
        # Relative dates, as Todoist writes them with "use relative dates" (English).
        ("today", date(2026, 12, 12), None),
        ("Today", date(2026, 12, 12), None),
        ("tomorrow", date(2026, 12, 13), None),
        ("yesterday", date(2026, 12, 11), None),
        ("in 2 days", date(2026, 12, 14), None),
        ("in 1 day", date(2026, 12, 13), None),
        ("in 56 days", date(2027, 2, 6), None),
        ("in 3 weeks", date(2027, 1, 2), None),
        ("in a week", date(2026, 12, 19), None),
        ("in 2 months", date(2027, 2, 12), None),
        ("in 1 year", date(2027, 12, 12), None),
        ("2 days ago", date(2026, 12, 10), None),
        ("today at 10:00", date(2026, 12, 12), "10:00"),
        ("tomorrow at 08:00", date(2026, 12, 13), "08:00"),
        ("in 13 days at 14:30", date(2026, 12, 25), "14:30"),
        ("tomorrow at 2pm", date(2026, 12, 13), "14:00"),
        ("tomorrow at 12am", date(2026, 12, 13), "00:00"),
        ("tomorrow 9:05am", date(2026, 12, 13), "09:05"),
        ("monday", date(2026, 12, 14), None),
        ("saturday", date(2026, 12, 19), None),
        ("next friday", date(2026, 12, 18), None),
        # The same in the other languages.
        ("morgen", date(2026, 12, 13), None),
        ("vandaag om 9:00", date(2026, 12, 12), "09:00"),
        ("overmorgen", date(2026, 12, 14), None),
        ("over 3 dagen", date(2026, 12, 15), None),
        ("2 dagen geleden", date(2026, 12, 10), None),
        ("maandag", date(2026, 12, 14), None),
        ("übermorgen", date(2026, 12, 14), None),
        ("in 3 Tagen um 9.15", date(2026, 12, 15), "09:15"),
        ("vor 2 Tagen", date(2026, 12, 10), None),
        ("demain à 9h30", date(2026, 12, 13), "09:30"),
        ("dans 2 jours", date(2026, 12, 14), None),
        ("il y a 2 jours", date(2026, 12, 10), None),
        ("mañana", date(2026, 12, 13), None),
        ("en 2 días", date(2026, 12, 14), None),
        ("hace 2 días", date(2026, 12, 10), None),
        # A time on its own is today.
        ("14:30", date(2026, 12, 12), "14:30"),
        # Absolute dates in the user's language, without the current year.
        ("13 dec", date(2026, 12, 13), None),
        ("12 dec", date(2026, 12, 12), None),
        ("31 dec", date(2026, 12, 31), None),
        ("25 dec 14:30", date(2026, 12, 25), "14:30"),
        ("13 dec 08:00", date(2026, 12, 13), "08:00"),
        ("6 feb 2027", date(2027, 2, 6), None),
        ("1 mrt", date(2027, 3, 1), None),
        ("1 maart", date(2027, 3, 1), None),
        ("17 mei", date(2027, 5, 17), None),
        ("3 okt 2027", date(2027, 10, 3), None),
        ("ma 14 dec", date(2026, 12, 14), None),
        ("Dec 13", date(2026, 12, 13), None),
        ("Dec 13th, 2027", date(2027, 12, 13), None),
        ("December 24", date(2026, 12, 24), None),
        ("13. Dez.", date(2026, 12, 13), None),
        ("1. März", date(2027, 3, 1), None),
        ("Mo 14. Dez 9:00", date(2026, 12, 14), "09:00"),
        ("le 13 décembre", date(2026, 12, 13), None),
        ("1er févr.", date(2027, 2, 1), None),
        ("13 août 2027", date(2027, 8, 13), None),
        ("13 de diciembre de 2027", date(2027, 12, 13), None),
        ("5 ene", date(2027, 1, 5), None),
        ("2026-12-24", date(2026, 12, 24), None),
        # A leap day without a year: the next one.
        ("29 feb", date(2028, 2, 29), None),
    ],
)
def test_one_off_dates(text: str, on: date, time: str | None) -> None:
    due = read_due(text, REFERENCE)
    assert (due.on, due.time, due.recurring, due.readable) == (on, time, False, True)
    assert due.text == text


@pytest.mark.parametrize(
    ("reference", "text", "on"),
    [
        # Within half a year before the reference date: that year (an overdue item).
        (date(2026, 12, 12), "15 jun", date(2026, 6, 15)),
        (date(2026, 12, 12), "1 jul", date(2026, 7, 1)),
        # More than half a year before: the next year.
        (date(2026, 12, 12), "10 jun", date(2027, 6, 10)),
        (date(2026, 12, 12), "3 jan", date(2027, 1, 3)),
        # More than half a year after: the year before (exported in December, read in January).
        (date(2027, 1, 4), "28 dec", date(2026, 12, 28)),
        (date(2027, 1, 4), "3 jan", date(2027, 1, 3)),
        (date(2027, 1, 4), "20 jul", date(2026, 7, 20)),
        # A year in the text always wins.
        (date(2026, 12, 12), "3 jan 2026", date(2026, 1, 3)),
    ],
)
def test_a_date_without_a_year_is_the_closest_one(reference: date, text: str, on: date) -> None:
    assert read_due(text, reference).on == on


@pytest.mark.parametrize(
    ("text", "first"),
    [
        ("every monday", date(2026, 12, 14)),
        ("every saturday", date(2026, 12, 12)),
        ("Every day", date(2026, 12, 12)),
        ("every day at 9am", date(2026, 12, 12)),
        ("daily", date(2026, 12, 12)),
        ("elke maandag", date(2026, 12, 14)),
        ("elke dag om 8:00", date(2026, 12, 12)),
        ("iedere vrijdag", date(2026, 12, 18)),
        ("dagelijks", date(2026, 12, 12)),
        ("jeden Montag", date(2026, 12, 14)),
        ("täglich", date(2026, 12, 12)),
        ("chaque lundi", date(2026, 12, 14)),
        ("tous les lundis", date(2026, 12, 14)),
        ("tous les jours", date(2026, 12, 12)),
        ("cada lunes", date(2026, 12, 14)),
        ("todos los días", date(2026, 12, 12)),
        ("every! monday", date(2026, 12, 14)),
        # Not obvious: no due date, only the rule.
        ("elke 2 weken om 9:00", None),
        ("every 3 days", None),
        ("every other week", None),
        ("every 1st of the month", None),
        ("every weekday", None),
        ("every monday, friday", None),
        ("weekly", None),
        ("alle 2 Wochen", None),
        ("cada mes", None),
    ],
)
def test_recurring_dates(text: str, first: date | None) -> None:
    due = read_due(text, REFERENCE)
    assert due.recurring
    assert due.readable
    assert (due.on, due.time, due.text) == (first, None, text)


@pytest.mark.parametrize(
    "text",
    [
        "someday",
        "ooit eens",
        "31 feb",
        "13/12",
        "32 dec",
        "13 foo",
        "after the holidays",
        "in 3 fortnights",
        "tomorrow at 25:00",
        "2026-13-01",
    ],
)
def test_unreadable_dates(text: str) -> None:
    due = read_due(text, REFERENCE)
    assert (due.on, due.recurring, due.readable) == (None, False, False)
    assert due.text == text


def test_surrounding_space_is_not_part_of_the_text() -> None:
    assert read_due("  tomorrow ", REFERENCE).text == "tomorrow"


def test_recurring_words() -> None:
    assert is_recurring("Elke week")
    assert not is_recurring("13 dec")
    assert not is_recurring("tomorrow")


def test_add_months_keeps_the_day_or_takes_the_last_one() -> None:
    assert add_months(date(2026, 1, 31), 1) == date(2026, 2, 28)
    assert add_months(date(2026, 12, 12), 1) == date(2027, 1, 12)
    assert add_months(date(2026, 3, 31), -1) == date(2026, 2, 28)
    assert add_months(date(2028, 2, 29), 12) == date(2029, 2, 28)
