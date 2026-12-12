"""The due dates of a Todoist CSV export, read into a calendar date.

Todoist writes a due date as text. With "use relative dates" (its default) a one-off date is
English and counts from the moment of the export: `today`, `tomorrow`, `in 13 days at 14:30`.
Without it, a one-off date is in the user's language and has a year only when it is not the
current one: `13 dec`, `25 dec 14:30`, `6 feb 2027`. A recurring date is always the text the
user typed, in any language: `every monday`, `elke 2 weken om 9:00`.

`read_due` reads all of these against a reference date (the day relative dates count from) and
says what it found: the day, the time of day, whether the date repeats. Month and weekday
names are known in English, Dutch, German, French and Spanish, all at once: no name means two
different months in these languages, so the export's DATE_LANG is not needed. Everything here
is pure, so it is tested without a database (`tests/test_todoist_dates.py`).
"""

import calendar
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, timedelta

# A date without a year is the one closest to the reference date: in the reference date's
# year, unless that is more than about half a year away, then in the year before or after.
HALF_YEAR = timedelta(days=183)

MONTHS: dict[str, int] = {}
for _month, _names in enumerate(
    [
        "jan january januari januar janner janvier janv enero ene",
        "feb february februari februar fevrier fevr fev febrero",
        "mar march maart mrt marz maerz mrz mars marzo",
        "apr april avril avr abril abr",
        "may mei mai mayo",
        "jun june juni juin junio",
        "jul july juli juillet juil julio",
        "aug august augustus aout agosto ago",
        "sep sept september septembre septiembre setiembre",
        "oct october okt oktober octobre octubre",
        "nov november novembre noviembre",
        "dec december dez dezember decembre dic diciembre",
    ],
    start=1,
):
    for _name in _names.split():
        MONTHS[_name] = _month

# Full weekday names (and the English short ones), Monday first as in `date.weekday()`.
WEEKDAYS: dict[str, int] = {}
for _weekday, _names in enumerate(
    [
        "monday mon maandag montag lundi lunes",
        "tuesday tue tues dinsdag dienstag mardi martes",
        "wednesday wed woensdag mittwoch mercredi miercoles",
        "thursday thu thur thurs donderdag donnerstag jeudi jueves",
        "friday fri vrijdag freitag vendredi viernes",
        "saturday sat zaterdag samstag samedi sabado",
        "sunday sun zondag sonntag dimanche domingo",
    ]
):
    for _name in _names.split():
        WEEKDAYS[_name] = _weekday

# Short weekday names that may stand in front of an absolute date ("ma 13 dec", "Mo 13. Dez").
# Too short to be read as a date on their own.
WEEKDAY_PREFIXES = {
    **WEEKDAYS,
    **dict.fromkeys(["ma", "mo", "lun"], 0),
    **dict.fromkeys(["di"], 1),
    **dict.fromkeys(["wo", "mi", "mer", "mie"], 2),
    **dict.fromkeys(["do", "jeu", "jue"], 3),
    **dict.fromkeys(["vr", "fr", "ven", "vie"], 4),
    **dict.fromkeys(["za", "sa", "sam", "sab"], 5),
    **dict.fromkeys(["zo", "so", "dim", "dom"], 6),
}

# Words that make a date recurring, in the five languages.
RECURRING_WORDS = frozenset(
    [
        "every",
        "each",
        "daily",
        "weekly",
        "monthly",
        "yearly",
        "annually",
        "weekdays",
        "elke",
        "iedere",
        "ieder",
        "dagelijks",
        "wekelijks",
        "maandelijks",
        "jaarlijks",
        "werkdagen",
        "jeden",
        "jede",
        "jedes",
        "alle",
        "taglich",
        "wochentlich",
        "monatlich",
        "jahrlich",
        "chaque",
        "tous",
        "toutes",
        "quotidien",
        "quotidienne",
        "hebdomadaire",
        "mensuel",
        "annuel",
        "cada",
        "todos",
        "todas",
        "diario",
        "diariamente",
        "semanal",
        "mensual",
        "anual",
    ]
)
# "every" in the five languages, and the word for a day after it ("every day", "elke dag").
EVERY_WORDS = frozenset(
    ["every", "each", "elke", "iedere", "ieder", "jeden", "jede", "jedes", "chaque", "cada"]
)
DAY_WORDS = frozenset(["day", "dag", "tag", "jour", "dia"])
DAILY_WORDS = frozenset(
    ["daily", "dagelijks", "taglich", "quotidien", "quotidienne", "diario", "diariamente"]
)

# Fixed days around the reference date.
NAMED_DAYS: dict[str, int] = {
    **dict.fromkeys(["today", "tod", "vandaag", "heute", "aujourd'hui", "aujourdhui", "hoy"], 0),
    **dict.fromkeys(["tomorrow", "tom", "morgen", "demain", "manana"], 1),
    **dict.fromkeys(["yesterday", "gisteren", "gestern", "hier", "ayer"], -1),
    **dict.fromkeys(["overmorgen", "ubermorgen", "apres-demain", "pasado manana"], 2),
    **dict.fromkeys(["eergisteren", "vorgestern", "avant-hier", "anteayer"], -2),
}

# Units of a relative date, as a number of days or months.
DAY_UNITS = {
    **dict.fromkeys(
        ["day", "days", "dag", "dagen", "tag", "tage", "tagen", "jour", "jours", "dia", "dias"], 1
    ),
    **dict.fromkeys(
        ["week", "weeks", "weken", "woche", "wochen", "semaine", "semaines", "semana", "semanas"], 7
    ),
}
MONTH_UNITS = {
    **dict.fromkeys(
        [
            "month",
            "months",
            "maand",
            "maanden",
            "monat",
            "monate",
            "monaten",
            "mois",
            "mes",
            "meses",
        ],
        1,
    ),
    **dict.fromkeys(
        [
            "year",
            "years",
            "jaar",
            "jaren",
            "jahr",
            "jahre",
            "jahren",
            "an",
            "ans",
            "annee",
            "annees",
            "ano",
            "anos",
        ],
        12,
    ),
}
_UNIT = r"(?P<unit>[a-z]+)"
# "in 3 days", "over 3 dagen", "dans 3 jours", "en 3 dias"; "3 days ago", "3 dagen geleden",
# "vor 3 Tagen", "il y a 3 jours", "hace 3 dias". "a"/"an"/"een"/"un"/"una" mean 1.
_COUNT = r"(?P<count>\d+|an?|een|ein|eine|einem|einer|un|une|una|uno)"
RELATIVE = [
    (re.compile(rf"(?:in|over|dans|en) {_COUNT} {_UNIT}"), 1),
    (re.compile(rf"{_COUNT} {_UNIT} (?:ago|geleden)"), -1),
    (re.compile(rf"(?:vor|il y a|hace) {_COUNT} {_UNIT}"), -1),
]

# A time of day at the end of the text: "at 14:30", "om 9:00", "um 9.15", "à 9h30", "2pm",
# "a las 9:00", "14:30" on its own. A bare number is a time only after one of these words.
_AT = r"(?:at|om|um|a|a las|a la|@)"
TIMES = [
    re.compile(rf"(?: {_AT})? (?P<h>\d{{1,2}})[:.h](?P<m>\d{{2}})(?: ?(?P<ampm>am|pm|u|uur|h))?$"),
    re.compile(rf"(?: {_AT})? (?P<h>\d{{1,2}}) ?(?P<ampm>am|pm|u|uur)$"),
    re.compile(rf" {_AT} (?P<h>\d{{1,2}})(?P<ampm>)$"),
]
ISO = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")
ORDINAL = re.compile(r"^(\d{1,2})(?:st|nd|rd|th|er|e|eme|o|a)?$")


@dataclass(frozen=True)
class TodoistDue:
    """What a Todoist due date says.

    `on` is the day (None when it could not be read, or for a recurring date whose first day is
    not obvious), `time` the time of day as `HH:MM` (one-off dates only; a recurring date keeps
    its time in its text), `recurring` whether it repeats (then `text` is the rule).
    """

    text: str
    on: date | None
    time: str | None = None
    recurring: bool = False

    @property
    def readable(self) -> bool:
        return self.on is not None or self.recurring


def _plain(text: str) -> str:
    """Lowercase, without accents (`déc` → `dec`, `März` → `marz`), commas or doubled spaces."""
    decomposed = unicodedata.normalize("NFKD", text.lower())
    without_accents = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(without_accents.replace(",", " ").split())


def _count(text: str) -> int:
    return int(text) if text.isdigit() else 1


def add_months(day: date, months: int) -> date:
    """The same day `months` later, or the last day of that month when it is shorter."""
    index = day.month - 1 + months
    year, month = day.year + index // 12, index % 12 + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def _split_time(text: str) -> tuple[str, str | None]:
    """The text without a time of day at its end, and that time as `HH:MM` (None without one,
    or when the numbers are not a time)."""
    padded = f" {text}"
    for pattern in TIMES:
        match = pattern.search(padded)
        if match is None:
            continue
        hour = int(match["h"])
        minute = int(match["m"]) if "m" in match.groupdict() and match["m"] else 0
        ampm = match["ampm"]
        if ampm in ("am", "pm"):
            if not 1 <= hour <= 12:
                return text, None
            hour = hour % 12 + (12 if ampm == "pm" else 0)
        if hour > 23 or minute > 59:
            return text, None
        return padded[: match.start()].strip(), f"{hour:02d}:{minute:02d}"
    return text, None


def _relative(text: str, reference: date) -> date | None:
    if text in NAMED_DAYS:
        return reference + timedelta(days=NAMED_DAYS[text])
    for pattern, sign in RELATIVE:
        match = pattern.fullmatch(text)
        if match is None:
            continue
        count, unit = _count(match["count"]) * sign, match["unit"]
        if unit in DAY_UNITS:
            return reference + timedelta(days=count * DAY_UNITS[unit])
        if unit in MONTH_UNITS:
            return add_months(reference, count * MONTH_UNITS[unit])
        return None
    # A weekday on its own is the next one after the reference date ("today" would be said).
    words = text.split()
    if len(words) == 2 and words[0] in ("next", "volgende", "nachsten", "prochain", "proximo"):
        words = words[1:]
    if len(words) == 1 and words[0] in WEEKDAYS:
        ahead = (WEEKDAYS[words[0]] - reference.weekday() - 1) % 7 + 1
        return reference + timedelta(days=ahead)
    return None


def _closest_year(month: int, day: int, reference: date) -> date | None:
    """The date in the reference date's year, or the year before or after it when that is
    more than half a year away from the reference date."""
    try:
        candidate = date(reference.year, month, day)
    except ValueError:
        # 29 February: the next leap year it can be.
        for year in (
            reference.year + 1,
            reference.year - 1,
            reference.year + 2,
            reference.year + 3,
        ):
            try:
                return date(year, month, day)
            except ValueError:
                continue
        return None
    if candidate < reference - HALF_YEAR:
        return date(reference.year + 1, month, day)
    if candidate > reference + HALF_YEAR:
        return date(reference.year - 1, month, day)
    return candidate


def _absolute(text: str, reference: date) -> date | None:
    iso = ISO.fullmatch(text)
    if iso is not None:
        try:
            return date(int(iso[1]), int(iso[2]), int(iso[3]))
        except ValueError:
            return None
    # "13 dec", "13. Dez.", "le 13 décembre", "13 de diciembre de 2027", "Dec 13th, 2027",
    # "ma 13 dec": dots and fill words go, a weekday in front is ignored.
    words = [word.strip(".") for word in text.split()]
    words = [word for word in words if word and word not in ("de", "del", "le", "the", "of")]
    if len(words) > 2 and words[0] in WEEKDAY_PREFIXES and words[0] not in MONTHS:
        words = words[1:]
    if len(words) not in (2, 3):
        return None
    year: int | None = None
    if len(words) == 3:
        if not (words[2].isdigit() and len(words[2]) == 4):
            return None
        year = int(words[2])
    first, second = words[0], words[1]
    day_match = ORDINAL.match(first)
    if day_match is not None and second in MONTHS:
        day, month = int(day_match[1]), MONTHS[second]
    else:
        day_match = ORDINAL.match(second)
        if day_match is None or first not in MONTHS:
            return None
        day, month = int(day_match[1]), MONTHS[first]
    if year is None:
        return _closest_year(month, day, reference)
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _first_occurrence(text: str, reference: date) -> date | None:
    """The first day of a recurring date when it is obvious: every day (the reference date) or
    every one weekday (the first such day on or after it). None for anything else."""
    words = [word.strip("!") for word in _split_time(text)[0].split()]
    if words[:2] in (["tous", "les"], ["todos", "los"], ["todas", "las"]):
        words = ["every", *words[2:]]
    if len(words) == 1 and words[0] in DAILY_WORDS:
        return reference
    if len(words) != 2 or words[0] not in EVERY_WORDS:
        return None
    unit = words[1]
    if unit in DAY_WORDS or unit in ("jours", "dias"):
        return reference
    # "tous les lundis": the plural of the French name.
    weekday = WEEKDAYS.get(unit, WEEKDAYS.get(unit.removesuffix("s")))
    if weekday is None:
        return None
    return reference + timedelta(days=(weekday - reference.weekday()) % 7)


def is_recurring(text: str) -> bool:
    words = {word.strip("!") for word in _plain(text).split()}
    return not RECURRING_WORDS.isdisjoint(words)


def read_due(text: str, reference: date) -> TodoistDue:
    """Read a due date of a Todoist export against `reference`, the day relative dates count
    from. An empty text is no date (`on` None, `readable` False is then meaningless)."""
    original = text.strip()
    plain = _plain(original)
    if is_recurring(plain):
        return TodoistDue(original, _first_occurrence(plain, reference), recurring=True)
    rest, time = _split_time(plain)
    if rest == "":
        # A time on its own is today at that time.
        return TodoistDue(original, reference, time)
    on = _relative(rest, reference) or _absolute(rest, reference)
    if on is None:
        return TodoistDue(original, None)
    return TodoistDue(original, on, time)
