# Operator Skills Portal

A static web portal over the shared broadcast-operations skills workbook. It lists every
operator and supervisor on the distribution floor and gives each one a profile showing the
services they are trained on and the current sign-off status of each.

**Source of record:** [Skills Matrix workbook on Google Sheets](https://docs.google.com/spreadsheets/d/1hUlLPUQIUezd34DTgI0W1kiXNavQSyRdKX0H-rdoHwg/edit?usp=sharing)
— the portal mirrors the sheet, it does not replace it.

## What the portal shows

- **Roster** — 101 people, searchable by name, skill, or shift, filterable by role, service,
  and status, sortable by readiness. Each card carries a sign-off meter.
- **Profile** (click any card, or open `#/op/<name>` directly) — every service with its status,
  the exact wording from the sheet, cleared shifts, positions signed off for, soft skills,
  completed training modules, weekly schedule, shift preference, PTO, and sheet notes.
- **Skill coverage** — per-service breakdown of who is signed off, in training, or not started.
- **Shift clearances** — who currently holds the sign-offs required for each shift, plus the
  full position board (network, coverage, days, shift window).
- **Reference** — training milestone tracks, the status vocabulary used in the sheet, and the
  name-matching notes described below.

Status values are carried through from the sheet: `Signed-Off-Updated Skills`, `Signed-Off`,
`Training in Progress- Driving`, `Training In Progress-Shadow`, `Check With Op`, `N/A`, blank.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | The portal. Single self-contained file with the data inlined — open it directly or serve it from any static host. |
| `data/sheet-export.md` | Snapshot of every tab of the workbook, as exported. The input to the build. |
| `data/operators.json` | Parsed data: one record per person plus skill, shift, and position indexes. |
| `scripts/build_data.py` | Parser. Reads the export, writes the JSON, and injects it into the template. |
| `scripts/portal_template.html` | The portal's markup, styles, and script, with a `/*__DATA__*/` slot for the JSON. |
| `apps-script/` | Same portal as a Google Apps Script web app that reads the sheet live — no export step. See `apps-script/README.md`. |
| `index.html.html` | Pre-existing FoxOne Ops Command dashboard, untouched. |

## Two ways to run it

**Static** (`index.html`) — a snapshot, rebuilt with the steps below. Host it anywhere, or
just open the file.

**Live** (`apps-script/`) — the same portal served by Apps Script from inside the workbook,
so it always reflects the current sheet and sits behind Google sign-in. Deployment steps are
in `apps-script/README.md`. `Code.gs` is a port of `scripts/build_data.py`; `node
apps-script/parser-test.js` checks the two still produce identical output.

## Refreshing after the sheet changes

1. Re-export the workbook over `data/sheet-export.md` (every tab, markdown tables).
2. Run `python3 scripts/build_data.py` — no dependencies beyond the standard library.
3. Commit `data/` and `index.html`.

The build prints a summary and flags any name it could not match.

## A note on names

Tabs spell the same person differently — `Matt Getto` / `Matthew Getto`, `Kathleen Almsted` /
`Kathleen Almstedt`, `Alejandro Valdes` / `Alejandro Gonzalez Valdes`. The parser merges those
onto one profile and lists every merge under **Reference → Names merged across tabs**, so the
matching is auditable rather than invisible.

Two names in the shift-clearance tab match nobody on the roster closely enough to merge
automatically — `Noah Udave` and `Aaron Smith`. They are listed under **Reference → Names
needing a decision**. Fixing the spelling in the sheet (or adding the person to the roster)
resolves them on the next build.
