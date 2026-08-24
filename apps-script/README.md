# Deploying the portal as a Google Apps Script web app

This version serves the portal directly from the skills workbook. There is no export
and no build step — when someone updates a sign-off in the sheet, the portal shows it
(within the 10-minute cache window). Access is Google sign-in, inherited from your
Workspace, so the data never leaves Fox.

## Deploy

1. Open the [skills workbook](https://docs.google.com/spreadsheets/d/1hUlLPUQIUezd34DTgI0W1kiXNavQSyRdKX0H-rdoHwg/edit)
   → **Extensions → Apps Script**. This creates a script bound to the sheet.
2. Delete the placeholder `Code.gs` contents, paste in this folder's **`Code.gs`**, and save.
3. **Files → +  → HTML**, name it exactly `Index` (Apps Script appends `.html` itself),
   then paste in this folder's **`Index.html`** and save.
4. **Deploy → New deployment → Web app**.
   - *Description*: `Operator Skills Portal`
   - *Execute as*: **Me**
   - *Who has access*: **Anyone in <your Workspace domain>**
5. Authorize when prompted — the script only reads the spreadsheet it is attached to.
6. Copy the web app URL. That's the portal. Share it with the team.

*Execute as: Me* is what lets viewers see the portal without needing edit access to the
workbook itself. If you'd rather each viewer read the sheet under their own permissions,
set *Execute as: User accessing the web app* — then only people with access to the sheet
can load the portal.

## After you change the code

Editing the script does not update the live URL on its own. **Deploy → Manage deployments
→ (pencil) → Version: New version → Deploy.**

## Checking it read the workbook correctly

Add `?debug=1` to the web app URL. It returns JSON listing which parser claimed each tab,
any tab it could not classify, per-tab errors, the merges it made across name spellings,
and names it could not match:

```json
{
  "spreadsheet": "Skills Matrix",
  "tabs": [{ "tab": "Operator Skills", "readAs": "operatorSkills" }],
  "unread": [],
  "errors": [],
  "people": 101,
  "unmatched": [{ "name": "Noah Udave", "source": "Shift clearances → Fox Sports 2 Operator" }]
}
```

Tabs are identified by their **contents**, not their names, so renaming or reordering tabs
is safe. A tab in `unread` is one no parser recognized — usually because its header row
changed. Adding a new operator column or a new service row needs no code change at all.

## Caching

Data is cached for 10 minutes so the portal loads fast under normal traffic. To see an edit
immediately, use the **Skills Portal → Clear cached data** menu that appears in the workbook,
or set `CACHE_MINUTES = 0` at the top of `Code.gs`.

## Standalone instead of bound

If you'd rather the script not live inside the workbook, create it at
[script.new](https://script.new) and set `SHEET_ID` at the top of `Code.gs` to the
spreadsheet id. Everything else is the same. The account running the script needs read
access to the sheet.

## Tests

`Code.gs` is a port of `scripts/build_data.py`, and the two are held to producing the same
output. To verify after changing either one:

```
node apps-script/parser-test.js
```

It stubs the Apps Script services, feeds `Code.gs` the real workbook contents with merged
banner rows collapsed the way a live sheet returns them, and diffs every field of all 101
records against `data/operators.json`. It should print `identical to the Python build`.
