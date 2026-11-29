"""Read the milestones published on the Ministry's academic-calendar page.

The Ministry has not documented these pages as an integration API. Reject
redirects, malformed dates and conflicting events; retain each original title.
"""

import hashlib
import json
import re
import unicodedata
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

SOURCE_PAGE = "https://www.moe.gov.sa/ar/education/academic-calendar"
SEMESTER_POLICY_SOURCE = "https://sites.moe.gov.sa/Riyadh/news/news-165/"
# User-specified operational rule. This is not a date published by the Ministry.
DERIVATION_RULE = "MIDYEAR_PLUS_9_DAYS_V1"
PARSER_VERSION = 4
MAX_DOCUMENT_BYTES = 2 * 1024 * 1024
REQUIRED_DATES = (
    "year_start",
    "year_end",
    "semester_1_start",
    "semester_1_end",
    "semester_2_start",
    "semester_2_end",
)
# The Ministry page currently gives only the start of these vacations. The
# national school calendar's published end dates apply only to these exact events.
HOLIDAY_END_SOURCE = "https://www.alhayah.edu.sa/academic-calendar"
PUBLISHED_HOLIDAY_ENDS = {
    ("2026-09-23", "اجازة اليوم الوطني"): "2026-09-26",
    ("2026-11-20", "اجازة الخريف"): "2026-11-28",
    ("2027-02-19", "اجازة يوم التاسيس"): "2027-02-22",
    ("2027-02-26", "اجازة عيد الفطر"): "2027-03-13",
    ("2027-05-07", "اجازة عيد الاضحي"): "2027-05-22",
}


class MinistrySourceError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise MinistrySourceError("MINISTRY_REDIRECT_REJECTED")


class _Rows(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = None
        self.capture = None
        self.parts = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "li" and "data-calendar-milestone" in attrs:
            if self.row is not None:
                raise MinistrySourceError("MINISTRY_INVALID_DOCUMENT")
            self.row = attrs
            self.parts = {"title": [], "eventdate": []}
        elif self.row is not None:
            if tag == "span" and "data-calendar-title" in attrs:
                self.capture = (tag, "title")
            elif tag == "time" and "data-calendar-hijri" in attrs:
                self.capture = (tag, "eventdate")
                if attrs.get("datetime") != self.row.get("data-date"):
                    raise MinistrySourceError("MINISTRY_INVALID_EVENT")

    def handle_data(self, data):
        if self.capture is not None:
            self.parts[self.capture[1]].append(data)

    def handle_endtag(self, tag):
        if self.capture is not None and self.capture[0] == tag:
            self.capture = None
        if tag != "li" or self.row is None:
            return
        raw_date = self.row.get("data-date") or ""
        title = " ".join("".join(self.parts["title"]).split())
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", raw_date) or not title:
            raise MinistrySourceError("MINISTRY_INVALID_EVENT")
        try:
            published = date.fromisoformat(raw_date)
        except ValueError as exc:
            raise MinistrySourceError("MINISTRY_INVALID_EVENT") from exc
        key = hashlib.sha256(f"{raw_date}\0{_normal(title)}".encode()).hexdigest()
        self.rows.append({
            "id": str(int(key, 16)),
            "title": title,
            "dategregorian": published.strftime("%d/%m/%Y"),
            "eventdate": " ".join("".join(self.parts["eventdate"]).split()),
        })
        self.row = None
        self.capture = None


def read_document(url):
    if url != SOURCE_PAGE:
        raise MinistrySourceError("MINISTRY_URL_REJECTED")
    try:
        request = Request(  # noqa: S310 - fixed HTTPS Ministry prefix checked above
            url, headers={"User-Agent": "Xmansx-Calendar/1.0"}
        )
        with build_opener(_NoRedirect()).open(request, timeout=15) as response:
            if response.status != 200 or response.headers.get_content_type() != "text/html":
                raise MinistrySourceError("MINISTRY_INVALID_DOCUMENT")
            body = response.read(MAX_DOCUMENT_BYTES + 1)
    except (HTTPError, URLError, TimeoutError, OSError) as exc:
        raise MinistrySourceError("MINISTRY_UNAVAILABLE") from exc
    return parse_calendar_page(body)


def parse_calendar_page(body):
    if len(body) > MAX_DOCUMENT_BYTES:
        raise MinistrySourceError("MINISTRY_DOCUMENT_TOO_LARGE")
    try:
        parser = _Rows()
        parser.feed(body.decode("utf-8-sig"))
        parser.close()
    except (UnicodeError, ValueError) as exc:
        raise MinistrySourceError("MINISTRY_INVALID_DOCUMENT") from exc
    if not parser.rows or parser.row is not None:
        raise MinistrySourceError("MINISTRY_EMPTY_DOCUMENT")
    return {"url": SOURCE_PAGE, "sha256": hashlib.sha256(body).hexdigest(), "rows": parser.rows}


def _normal(text):
    text = unicodedata.normalize("NFKC", text).replace("ـ", "")
    text = re.sub(r"[\u064b-\u065f\u0670\u200b-\u200f\u202a-\u202e\u2066-\u2069]", "", text)
    return " ".join(text.translate(str.maketrans("أإآى", "اااي")).split())


def _kind(title):
    title = _normal(title)
    if "بداية" in title and (
        "بداية العام الدراسي" in title or "بداية الدراسة للعام الدراسي" in title
    ):
        return "year_start"
    if "نهاية العام الدراسي" in title and "نهاية دوام" in title:
        return "year_end"
    if title in ("اجازة منتصف العام الدراسي", "بداية اجازة منتصف العام الدراسي"):
        return "midyear_break_start"
    for sequence, word in ((1, "الاول"), (2, "الثاني"), (3, "الثالث")):
        if not re.search(rf"(?:ال|لل)فصل الدراسي {word}", title):
            continue
        if (
            "بداية الدراسة" in title or title.startswith(f"بداية الفصل الدراسي {word}")
        ) and "بعد" not in title:
            return f"semester_{sequence}_start"
        if title.startswith(f"نهاية الفصل الدراسي {word}"):
            return f"semester_{sequence}_end"
    return None


def holiday_periods(events, dates):
    """Use published days and explicit returns, plus the established term boundaries."""
    holidays = []
    ordered = sorted(events, key=lambda event: event["date"])
    for index, event in enumerate(ordered):
        title = _normal(event["title"]).removeprefix("بداية ")
        if not title.startswith("اجازة ") or _kind(event["title"]) in (
            "year_end", "midyear_break_start",
        ):
            continue
        start, end = event["date"], None
        if dates.get("year_end") and start > dates["year_end"]:
            continue
        for following in ordered[index + 1:]:
            next_title = _normal(following["title"])
            if next_title.removeprefix("بداية ") == title:
                break
            if next_title == f"نهاية {title}":
                end = following["date"]
                break
            if next_title in (
                f"بداية الدراسة بعد {title}", f"عودة الدراسة بعد {title}",
                f"استئناف الدراسة بعد {title}",
            ) and following["date"] > start:
                end = (date.fromisoformat(following["date"]) - timedelta(days=1)).isoformat()
                break
        end_source = event["url"]
        if end is None:
            end = PUBLISHED_HOLIDAY_ENDS.get((start, title))
            if end is not None:
                end_source = HOLIDAY_END_SOURCE
        end = end or start
        if dates.get("year_end"):
            end = min(end, dates["year_end"])
        holidays.append({
            "title": event["title"],
            "start": start,
            "end": end,
            "url": event["url"],
            "end_url": end_source,
        })

    term_end = dates.get("semester_1_end")
    next_term = dates.get("semester_2_start")
    if term_end and next_term:
        start = date.fromisoformat(term_end) + timedelta(days=1)
        end = date.fromisoformat(next_term) - timedelta(days=1)
        if start <= end:
            holidays.append({
                "title": "إجازة بين الفصلين",
                "start": start.isoformat(),
                "end": end.isoformat(),
                "url": SOURCE_PAGE,
            })
    return sorted(holidays, key=lambda holiday: (holiday["start"], holiday["end"]))


def normalize_documents(documents):
    events = {}
    for document in documents:
        if document["url"].endswith("/Years.aspx"):
            continue  # The archived source included a metadata-only Hijri year index.
        for row in document["rows"]:
            try:
                event_id, title, raw_date = row["id"], row["title"], row["dategregorian"]
                if not re.fullmatch(r"\d+", event_id) or not title.strip():
                    raise ValueError
                if not re.fullmatch(r"[0-9]{2}/[0-9]{2}/[0-9]{4}", raw_date):
                    raise ValueError
                event_date = datetime.strptime(raw_date, "%d/%m/%Y").date().isoformat()
            except (KeyError, ValueError) as exc:
                raise MinistrySourceError("MINISTRY_INVALID_EVENT") from exc
            event = {
                "id": event_id,
                "title": title,
                "date": event_date,
                "basis": "PUBLISHED",
                "hijri_date": row.get("eventdate", ""),
                "url": document["url"],
            }
            if event_id in events and events[event_id] != event:
                raise MinistrySourceError("MINISTRY_CONFLICTING_EVENT")
            events[event_id] = event
    starts = sorted({e["date"] for e in events.values() if _kind(e["title"]) == "year_start"})
    calendars = []
    for index, start in enumerate(starts):
        next_start = starts[index + 1] if index + 1 < len(starts) else "9999-12-31"
        selected = [e for e in events.values() if start <= e["date"] < next_start]
        evidence = {}
        problems = []
        for event in selected:
            key = _kind(event["title"])
            if key is None:
                continue
            if key in evidence and evidence[key]["date"] != event["date"]:
                problems.append(f"CONFLICT:{key}")
            evidence[key] = event
        # Explicit Ministry semester dates take precedence over any operational rule.
        # Two semesters apply to the current four-year framework (2025–2028 openings).
        two_semesters = 2025 <= int(start[:4]) <= 2028
        if any(key.startswith("semester_3_") for key in evidence):
            problems.append("UNSUPPORTED_SEMESTER_SYSTEM")
        # An annual student opening is sufficient evidence for the first opening;
        # never use teacher return dates, holiday starts or Gregorian-year shifts.
        if "semester_1_start" not in evidence:
            evidence["semester_1_start"] = {**evidence["year_start"], "basis": "YEAR_BOUNDARY"}
        if two_semesters and not any(key.startswith("semester_3_") for key in evidence):
            midyear = evidence.get("midyear_break_start")
            if midyear:
                for key, offset, rule in (
                    ("semester_1_end", -1, "DAY_BEFORE_MIDYEAR_BREAK"),
                    ("semester_2_start", 9, DERIVATION_RULE),
                ):
                    if key not in evidence:
                        calculated = date.fromisoformat(midyear["date"]) + timedelta(days=offset)
                        evidence[key] = {
                            **midyear,
                            "date": calculated.isoformat(),
                            "source_date": midyear["date"],
                            "basis": "CALCULATED",
                            "rule": rule,
                            "offset_days": offset,
                        }
                        if key == "semester_2_start" and calculated.weekday() != 6:
                            problems.append("CALCULATED_RETURN_NOT_SUNDAY")
            if "semester_2_end" not in evidence and "year_end" in evidence:
                evidence["semester_2_end"] = {
                    **evidence["year_end"],
                    "basis": "YEAR_BOUNDARY",
                    "policy_url": SEMESTER_POLICY_SOURCE,
                }
        elif not two_semesters:
            problems.append("SEMESTER_POLICY_NOT_VERIFIED")
        dates = {key: evidence[key]["date"] if key in evidence else None for key in REQUIRED_DATES}
        missing = [key for key in REQUIRED_DATES if dates[key] is None]
        if dates["year_end"]:
            duration = (
                datetime.fromisoformat(dates["year_end"]) - datetime.fromisoformat(start)
            ).days
            if not 180 <= duration <= 370:
                problems.append("INVALID_YEAR_RANGE")
        if not missing:
            ys, ye, s1, e1, s2, e2 = (dates[key] for key in REQUIRED_DATES)
            if not ys <= s1 <= e1 < s2 <= e2 <= ye:
                problems.append("INVALID_SEMESTER_ORDER")
        calendars.append(
            {
                "name": f"{start[:4]}/{int(start[:4]) + 1}",
                "dates": dates,
                "evidence": evidence,
                "missing": missing,
                "problems": sorted(set(problems)),
                "events": selected,
                "holidays": holiday_periods(selected, dates),
                "status": "INVALID" if problems else "INCOMPLETE" if missing else "READY",
            }
        )
    if not calendars:
        raise MinistrySourceError("MINISTRY_NO_ACADEMIC_YEAR")
    return calendars


def fetch_ministry_calendar():
    documents = [read_document(SOURCE_PAGE)]
    calendars = [
        row for row in normalize_documents(documents)
        if row["dates"]["year_start"] >= "2025-01-01"
    ]
    if not calendars:
        raise MinistrySourceError("MINISTRY_NO_ACADEMIC_YEAR")
    # Deduplicate by milestones and rules, ignoring page chrome and dynamic counters.
    semantic_documents = [
        {
            "url": document["url"],
            "rows": sorted(
                document["rows"],
                key=lambda row: json.dumps(row, ensure_ascii=False, sort_keys=True),
            ),
        }
        for document in documents
    ]
    fingerprint = hashlib.sha256(
        json.dumps(
            {
                "documents": semantic_documents,
                "rule": DERIVATION_RULE,
                "parser_version": PARSER_VERSION,
            },
            ensure_ascii=False,
            sort_keys=True,
        ).encode("utf-8")
    ).hexdigest()
    return fingerprint, documents, calendars
