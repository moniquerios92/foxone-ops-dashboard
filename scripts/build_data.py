#!/usr/bin/env python3
"""Parse the FoxOne operator skills workbook export into portal data.

Input : data/sheet-export.md  -- markdown export of every tab of the source
                                 Google Sheet, tabs separated by blank lines.
Output: data/operators.json   -- one record per person, plus skill/shift indexes.
        index.html            -- portal page, built from scripts/portal_template.html
                                 with the JSON inlined so it works as a single file.

Re-run after refreshing the export:  python3 scripts/build_data.py
"""

import difflib
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPORT = ROOT / "data" / "sheet-export.md"
OUT_JSON = ROOT / "data" / "operators.json"
TEMPLATE = ROOT / "scripts" / "portal_template.html"
OUT_HTML = ROOT / "index.html"
OUT_GS_HTML = ROOT / "apps-script" / "Index.html"

SHEET_URL = (
    "https://docs.google.com/spreadsheets/d/"
    "1hUlLPUQIUezd34DTgI0W1kiXNavQSyRdKX0H-rdoHwg/edit?usp=sharing"
)

# ---------------------------------------------------------------- table model

STATUS_MAP = {
    "signed-off-updated skills": "signed-off-updated",
    "signed-off": "signed-off",
    "training in progress-shadow": "shadowing",
    "training in progress- driving": "driving",
    "check with op": "check-with-op",
    "n/a": "not-applicable",
    "": "not-started",
}


def norm_status(raw):
    return STATUS_MAP.get(raw.strip().lower(), "signed-off" if "signed" in raw.lower() else "not-started")


def read_tables(path):
    """Split the export into tables; a table is a run of pipe rows."""
    tables, current = [], []
    for line in path.read_text().split("\n"):
        stripped = line.strip()
        cells = [c.strip() for c in stripped.strip("|").split("|")] if stripped.startswith("|") else None
        if cells is None or all(c in ("", ":-:", ":-", "-:") for c in cells):
            if cells is None and current:
                tables.append(current)
                current = []
            continue
        current.append([re.sub(r"\\(.)", r"\1", c) for c in cells])
    if current:
        tables.append(current)
    return tables


def find_table(tables, probe):
    for t in tables:
        for row in t[:4]:
            if probe(row):
                return t
    return None


# --------------------------------------------------------------- name merging

def normalize(name):
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    name = re.sub(r"[^a-z ]", "", name.lower())
    return re.sub(r"\s+", " ", name).strip()


def ratio(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio()


NICKNAMES = {"nick": "nicholas", "matt": "matthew", "mike": "michael", "zach": "zachary",
             "chris": "christopher", "alex": "alexander", "kathy": "kathleen", "greg": "gregory"}


def canonical_first(token):
    return NICKNAMES.get(token, token)


class Roster:
    """Collects people across tabs, tolerating the spelling drift between tabs."""

    def __init__(self):
        self.people = {}   # key -> record
        self.aliases = {}  # normalized spelling -> key
        self.unmatched = []

    @staticmethod
    def _parts(norm):
        toks = norm.split()
        return (toks[0], toks[-1]) if len(toks) > 1 else (norm, norm)

    def _similar(self, norm):
        first, last = self._parts(norm)
        cfirst = canonical_first(first)
        for other, key in self.aliases.items():
            ofirst, olast = self._parts(other)
            cofirst = canonical_first(ofirst)
            first_ok = (cofirst == cfirst or cofirst.startswith(cfirst) or cfirst.startswith(cofirst)
                        or ratio(cofirst, cfirst) >= 0.85)
            last_ok = olast == last or olast.startswith(last) or last.startswith(olast) or ratio(olast, last) >= 0.8
            # Never merge on a fuzzy first name alone -- the last name must agree exactly.
            if first_ok and last_ok and (cofirst == cfirst or olast == last):
                return key
            # "Kaitlin 'Elina' Swiney" / "Elina Swiney": same surname, one name is a
            # subset of the other's tokens.
            a, b = set(other.split()), set(norm.split())
            if olast == last and (a <= b or b <= a):
                return key
            if ofirst == first and ratio(other, norm) >= 0.9:
                return key
        return None

    def resolve(self, raw, create=True, source=""):
        raw = raw.strip()
        norm = normalize(raw)
        if not norm:
            return None
        if norm in self.aliases:
            return self.aliases[norm]
        key = self._similar(norm)
        if key is None:
            if not create:
                self.unmatched.append({"name": raw, "source": source})
                return None
            key = norm
            self.people[key] = {
                "id": re.sub(r"\s+", "-", norm),
                "name": raw,
                "spellings": [],
                "role": "Operator",
                "skills": [],
                "softSkills": [],
                "softAssessed": False,
                "clearedShifts": [],
                "eligibleRoles": [],
                "trainingModules": [],
                "shiftPreference": [],
                "schedule": {},
                "notes": [],
                "meetingDate": "",
                "trainingDay": "",
                "pto": {},
            }
        self.aliases[norm] = key
        rec = self.people[key]
        if raw != rec["name"] and raw not in rec["spellings"]:
            rec["spellings"].append(raw)
        return key

    def get(self, raw, create=True, source=""):
        key = self.resolve(raw, create=create, source=source)
        return self.people[key] if key else None


# ------------------------------------------------------------------- parsing

def parse_skill_matrix(table, roster, role, category):
    """Tabs shaped: header row of names, a CURRENT SKILLS band, skill rows, NOTES."""
    header = next(r for r in table if r[0] == "" and any(r[1:]))
    names = [c for c in header[1:]]
    label_row = table[table.index(header) + 1]
    skills, notes_row = [], None
    for row in table[table.index(label_row) + 1:]:
        label = row[0]
        if notes_row is not None:
            notes_row = row
            break
        if any(c.upper() == "NOTES" for c in row[1:]) and not label:
            notes_row = row
            continue
        if label:
            skills.append(row)

    for col, name in enumerate(names, start=1):
        if not name:
            continue
        person = roster.get(name)
        person["role"] = role
        for row in skills:
            raw = row[col] if col < len(row) else ""
            person["skills"].append(
                {"skill": row[0], "category": category, "status": norm_status(raw), "raw": raw or "—"}
            )
        note = notes_row[col] if notes_row and col < len(notes_row) else ""
        if note and note.upper() != "NOTES":
            person["notes"].append(note)
    return [r[0] for r in skills]


def parse_soft_skills(table, roster):
    header = next(r for r in table if r[0] == "" and any(r[1:]))
    names = header[1:]
    rows = [r for r in table[table.index(header) + 2:] if r[0]]
    for col, name in enumerate(names, start=1):
        if not name:
            continue
        person = roster.get(name)
        person["softAssessed"] = True
        for row in rows:
            if col < len(row) and row[col].upper() == "X":
                person["softSkills"].append(row[0])
    return [r[0] for r in rows]


def parse_two_column_roster(table, roster):
    """Name | Level | Meeting Date, twice across the row (supervisors, operators)."""
    header = table[0]
    starts = [i for i, c in enumerate(header) if c == "Name"]
    for row in table[1:]:
        for s in starts:
            name = row[s] if s < len(row) else ""
            if not name:
                continue
            level = row[s + 1] if s + 1 < len(row) else ""
            meeting = row[s + 2] if s + 2 < len(row) else ""
            person = roster.get(name)
            if level:
                person["role"] = level
            if meeting:
                person["meetingDate"] = meeting


def parse_pto(table, roster):
    for row in table[1:]:
        if not row[0]:
            continue
        person = roster.get(row[0])
        cols = row + [""] * 5
        if cols[1]:
            person["trainingDay"] = cols[1]
        if cols[2] or cols[3] or cols[4]:
            person["pto"] = {"start": cols[2], "end": cols[3], "notes": cols[4]}


def parse_eligibility(table, roster):
    header = table[0]
    roles = header[1:]
    for row in table[1:]:
        if not row[0]:
            continue
        person = roster.get(row[0])
        for i, role_name in enumerate(roles, start=1):
            if role_name and i < len(row) and row[i].upper() == "YES":
                person["eligibleRoles"].append(role_name)
    return [r for r in roles if r]


def parse_shift_preference(table, roster):
    header = table[0]
    for row in table[1:]:
        if not row[0]:
            continue
        person = roster.get(row[0])
        for i, label in enumerate(header[1:], start=1):
            if label and i < len(row) and row[i].upper() == "X":
                person["shiftPreference"].append(label)


def parse_schedule(table, roster):
    header = next(r for r in table if r[0] == "Name")
    days = header[1:]
    for row in table[table.index(header) + 1:]:
        if not row[0]:
            continue
        person = roster.get(row[0])
        for i, day in enumerate(days, start=1):
            if day and i < len(row) and row[i]:
                person["schedule"][day] = row[i].upper()


def parse_training(table, roster):
    header = table[0]
    modules = header[1:]
    for row in table[1:]:
        if not row[0]:
            continue
        person = roster.get(row[0])
        for i, module in enumerate(modules, start=1):
            if not module or i >= len(row) or not row[i]:
                continue
            if module.upper() == "NOTES":
                person["notes"].append(row[i])
            else:
                person["trainingModules"].append({"module": module, "status": row[i]})


def parse_shift_clearances(tables, roster):
    """Rows of `Shift/Network | person | person | ...` -- who may be scheduled."""
    shifts = {}
    for table in tables:
        if not any(r[0] == "Shift/Network" for r in table[:2]):
            continue
        for row in table:
            label = row[0]
            if not label or label == "Shift/Network" or "merged" in label.lower():
                continue
            members = [c for c in row[1:] if c and "merged" not in c.lower()]
            if not members:
                continue
            shifts.setdefault(label, [])
            for member in members:
                person = roster.get(member, create=False, source=f"Shift clearances -> {label}")
                if person:
                    person["clearedShifts"].append(label)
                    shifts[label].append(person["id"])
                else:
                    shifts[label].append(None)
            shifts[label] = [m for m in shifts[label] if m]
    return shifts


def parse_positions(table):
    header = table[0]
    return [dict(zip(header, row + [""] * len(header))) for row in table[1:] if row[0]]


def parse_milestones(table):
    header = table[0]
    tracks = {}
    for i, name in enumerate(header):
        if not name:
            continue
        items = [row[i] for row in table[1:]
                 if i < len(row) and row[i] and "[merged]" not in row[i]]
        if items:
            tracks[name] = items
    return tracks


# ---------------------------------------------------------------------- main

def main():
    tables = read_tables(EXPORT)
    roster = Roster()

    op_matrix = tables[0]
    sup_matrix = find_table(tables, lambda r: r[0] == "SERVICES" and r is not op_matrix[1])
    sup_matrix = next(
        t for t in tables
        if t is not op_matrix and any(r[0] == "SERVICES" for r in t[:3])
    )
    soft_matrix = next(t for t in tables if any(r[0] == "SOFT SKILLS" for r in t[:3]))

    op_skills = parse_skill_matrix(op_matrix, roster, "Operator", "Operator services")
    sup_skills = parse_skill_matrix(sup_matrix, roster, "Supervisor", "Supervisor services")
    soft_list = parse_soft_skills(soft_matrix, roster)

    parse_two_column_roster(next(t for t in tables if t[0][0] == "Name" and "Level" in t[0]), roster)
    parse_pto(next(t for t in tables if t[0][0] == "Operator"), roster)
    eligible_roles = parse_eligibility(
        next(t for t in tables if "Distribution Sup" in t[0]), roster
    )
    parse_shift_preference(next(t for t in tables if t[0][:4] == ["Name", "Mornings", "Swings", "Overnights"]), roster)
    parse_schedule(next(t for t in tables if any(r[0] == "Name" and "Sunday" in r for r in t[:3])), roster)
    for t in tables:
        if t[0][0] == "" and "Ingest" in t[0][:3] and t is not op_matrix:
            parse_training(t, roster)
        elif t[0][0] == "" and "Cable" in t[0][:3] and "FBC Sports" in t[0]:
            parse_training(t, roster)
        elif t[0][:3] == ["", "Teamwork", "Leadership"]:
            parse_training(t, roster)

    shifts = parse_shift_clearances(tables, roster)
    positions = parse_positions(next(t for t in tables if t[0][:3] == ["Network", "Title/Network", "Position"]))
    milestones = parse_milestones(next(t for t in tables if t[0][0].startswith("Milestones")))

    people = []
    for rec in roster.people.values():
        applicable = [s for s in rec["skills"] if s["status"] != "not-applicable"]
        signed = [s for s in applicable if s["status"].startswith("signed-off")]
        training = [s for s in applicable if s["status"] in ("shadowing", "driving")]
        rec["stats"] = {
            "applicable": len(applicable),
            "signedOff": len(signed),
            "inTraining": len(training),
            "notStarted": len(applicable) - len(signed) - len(training),
            "readiness": round(100 * len(signed) / len(applicable)) if applicable else 0,
        }
        rec["clearedShifts"] = sorted(set(rec["clearedShifts"]))
        rec["softSkills"] = sorted(set(rec["softSkills"]))
        rec["eligibleRoles"] = sorted(set(rec["eligibleRoles"]))
        rec["notes"] = [n for n in dict.fromkeys(rec["notes"]) if n]
        people.append(rec)

    people.sort(key=lambda r: r["name"].split()[-1] + r["name"])

    data = {
        "sourceUrl": SHEET_URL,
        "skillCatalog": {"Operator services": op_skills, "Supervisor services": sup_skills},
        "softSkillCatalog": soft_list,
        "statusLegend": [
            {"key": "signed-off-updated", "label": "Signed off · current", "raw": "Signed-Off-Updated Skills"},
            {"key": "signed-off", "label": "Signed off", "raw": "Signed-Off"},
            {"key": "driving", "label": "Training · driving", "raw": "Training in Progress- Driving"},
            {"key": "shadowing", "label": "Training · shadowing", "raw": "Training In Progress-Shadow"},
            {"key": "check-with-op", "label": "Check with op", "raw": "Check With Op"},
            {"key": "not-started", "label": "Not started", "raw": "(blank)"},
            {"key": "not-applicable", "label": "N/A", "raw": "N/A"},
        ],
        "eligibleRoleCatalog": eligible_roles,
        "shifts": shifts,
        "positions": positions,
        "milestones": milestones,
        "people": people,
        "unmatched": roster.unmatched,
    }

    OUT_JSON.write_text(json.dumps(data, indent=1))
    payload = json.dumps(data, separators=(",", ":")).replace("</", "<\\/")
    template = TEMPLATE.read_text()
    OUT_HTML.write_text(template.replace("/*__DATA__*/null", payload))
    # The Apps Script web app injects the data itself, so it ships the template as-is.
    if OUT_GS_HTML.parent.exists():
        OUT_GS_HTML.write_text(template)

    print(f"people: {len(people)}  operators: {sum(1 for p in people if p['role'] == 'Operator')}"
          f"  supervisors: {sum(1 for p in people if p['role'] == 'Supervisor')}")
    print(f"skills: {len(op_skills)} operator / {len(sup_skills)} supervisor   shifts: {len(shifts)}")
    print(f"unmatched name spellings: {len(roster.unmatched)}")
    for u in roster.unmatched:
        print("   ", u["name"], "<-", u["source"])


if __name__ == "__main__":
    main()
