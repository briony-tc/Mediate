# "The Disc" facelift - notes

Look-and-layout only. No database, API or rip script changes, and on Android only the bar colours;
scanning and lookups work exactly as before (the Scan page's and CameraScanner's `<script>` blocks are untouched).

## Where things live

- **Colours**: every colour is a CSS custom property in `src/routes/layout.css` (`:root` for light,
  `:root.dark` for the deep-slate dark theme), exposed to Tailwind as `bg-canvas`, `text-muted`,
  `bg-primary`, `bg-st-rip-bg` and so on. The browser's status bar colour (`theme-color`) is set in
  `src/app.html` and `src/lib/theme.ts` and matches `--canvas`. The installed Android app ignores
  `theme-color`: its status bar (`--canvas`) and nav bar (`--surface`, under the bottom tabs) are
  set in `android/app/src/main/java/com/mediate/app/MainActivity.kt`, following the phone's own
  light/dark setting, and only change after the app is rebuilt.
- **Buttons/fields**: `.btn` + `.btn-primary` (one per area), `.btn-secondary`, `.btn-quiet`
  (Reset/Cancel/Close), `.btn-danger` (Remove/Delete) and `.btn-danger-solid` (their final Confirm);
  `.field` for inputs and selects; `.card`; `.chip`. All in `layout.css`.
- **Shared pieces**: `DiscArt` (the icon's disc with a ring of one segment per title),
  `StatusBadge` (icon + label per status, so statuses never rely on colour), `Poster` (lazy, with a
  titled placeholder), `Sheet` (pop-up panel on a native modal `<dialog>`: focus stays inside,
  Escape and the backdrop close it, focus returns to what opened it).
- **Ring logic**: `src/lib/ripRing.ts` - segments come only from the rip script's
  "N of M titles"; no update yet means an empty ring, never a guessed percentage.

## Every old control, checked

### Navigation (all pages)

- [x] Web links Rip Queue / Collection / Scan - now pill tabs, the current page in slate
- [x] "Mediate" label in the installed app
- [x] Light/dark toggle, with its "Switch to light/dark mode" label - website only since 2026-12-28:
      the installed app follows the phone, so the bar under the bottom tabs always matches
- [x] Installed-app bottom tabs Queue / Collection / Scan with icons and current-page marking
- [x] Status bar colour follows the theme (light `#f4fafd`, dark `#0f1a23`); in the installed app
      after a rebuild, with the nav bar matching the bottom tabs

### Rip Queue

- [x] "Rip Queue" title and Enable notifications
- [x] Armed message "Armed for next rip: … — waiting for the disc in the drive." and Cancel - now
      the hero (empty disc) when nothing is ripping, a smaller card under the rip otherwise
- [x] Ripping disc: progress messages, "⚠ No update in …" warning (with its tooltip), Reset and its
      four explanations / error / Confirm reset / Cancel, Remove and "Remove?" Confirm / Cancel -
      all moved into the ripping card at the top; several ripping discs each get a card
- [x] Progress messages of a rip that finished while the page was open - still shown in its row
- [x] Recent issues (n): label, message, date, Dismiss
- [x] Needs attention (n): path, tree, best guess %, "Pick a disc…", Link (disabled until picked),
      Ignore - Ignore now on the same line as Link
- [x] Discs (x of y), search, status / Movies & TV / sort pickers, "No discs match these filters."
- [x] "No discs scanned yet. Scan one."
- [x] Each row: title, season, year, disc number, type, status, ownership (if not owned) - plus a
      small poster
- [x] Armed chip, Start ripping, "⚠ Disc N+ not complete yet" (with tooltip), Reset for
      staged/complete, Remove with its confirm step

### Collection

- [x] "Collection" title
- [x] Stats: all five numbers, Migration progress, Movies vs TV, Physical collection, Top genres,
      Discs added per week, tooltips, and "Stats will appear once you've scanned a few discs." -
      unchanged, inside a fold that starts closed and shows "N of M complete"
- [x] Ignored files (n): intro text, path, tree, best guess, picker, Link, Restore, Delete and
      "Delete permanently?" Confirm / Cancel, Close
- [x] Unlink a title (n): intro text, search, "No matching titles.", title / season / disc / year /
      status, Unlink, Close (clears the search, now also on Escape)
- [x] Titles (x of y), search, status / Movies & TV / ownership / sort pickers (sticky; on a phone
      under "Filters"), "No discs match these filters.", "No discs scanned yet. Scan one."
- [x] Each title: poster (dead or missing poster → plain cover with the title), title, year,
      season, disc number, type, status, ownership - as a grid tile
- [x] Ownership picker ("Ownership for …") and Remove with "Remove?" Confirm / Cancel - in the
      title's panel

### Scan

- [x] Hidden USB-scanner input and its refocusing - unchanged
- [x] "Scan a disc" title and "Point the scanner at the barcode — this page is listening."
- [x] Scan with camera (primary) and the camera screen: Close, preview, framing guide, every
      starting / scanning / slow / problem message, Try again
- [x] "Log this session for CSV export…", "n discs logged", Download CSV, Clear
- [x] Search by title… and Search (disabled while busy or empty)
- [x] Status message, Try again, Reset
- [x] Season prompt: season, number of discs, disc # (with tooltip), ownership, Add, Cancel
- [x] Another-disc prompt: disc number, Add, Dismiss
- [x] Results: cover / loading cover / "No cover available", name, year, type, View on IMDb,
      "Added: season(s) …", "Added ✓", ownership, number of discs, Add

## Small additions (display only)

- The title panel also shows genres, barcode and the date added (already stored per disc).
- The ripping card says "No title progress yet" before the first update, and the ring has a
  screen-reader label ("2 of 4 titles ripped").
- A themed 404/error page showing the same status and message as SvelteKit's default one.
