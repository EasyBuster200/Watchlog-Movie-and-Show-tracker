# Design handoff: airing calendar and Profile timeline

Two designs from the TV Tracker canvas, ready to build. The design system in `docs/design/` was refreshed at the same time (README, `components/bundle.css`, `components/bundle.js`, `components/index.d.ts`, `bundle.css`), so read its README's **Airing schedule** and **Timeline** sections first.

## How to read the files

Each `*.dc.html` file is a canvas artboard, not app code:

- `<x-import component-from-global-scope="TVTracker.X" prop="…">` is the design system's component `X` (see `docs/design/components/index.d.ts`). In the app, use the matching `media.js` builder (e.g. `TVTracker.AiringCard` → `buildAiringCard`, `PosterArt` → `buildPosterArt`, `SegmentedControl` → the segmented control).
- `{{value}}` is filled from the `renderVals()` script at the bottom; `<sc-for>` repeats, `<sc-if>` shows conditionally.
- Inline styles use the design tokens (`var(--bg-card)` …). Turn them into `style.css` rules with the app's usual class names; don't copy inline styles.
- All data in them is sample data (shows, dates, counts). Use the app's real data and routes.
- The PNGs are screenshots of each design.

## 1. Airing calendar (laptop only)

Files: `airing-calendar/WebCalendar.dc.html`, `airing-calendar/airing-calendar-laptop.png`.

- Where: a laptop layout for the Airing Soon page (`airing-soon.html`), built the same way as the other laptop pages (`isLaptopLayout()`, `.web-only` / `.phone-only`). The phone keeps today's Airing Soon page unchanged. Home's "Full calendar" link and the "+N more" tile go here (CLAUDE.md says they go to `airing-soon.html` "until the calendar page exists").
- Layout: breadcrumbs "Home / Airing calendar", the 36px title, a one-line lead ("2 aired episodes to catch up · 10 shows airing"). Header controls on the right: All episodes / Not watched (`SegmentedControl`), Today, previous / next month arrows, and the month name.
- Month grid: Monday first, six weeks at most, on `bg-card` with hairline cells about 124px tall. Each day shows its date (today in an `--accent` circle; days outside the month dimmed) and up to three show chips. A busy day shows two chips and "+N more". Chips show just the show name, with no air times, since TMDB has none. Chip styles:
  - aired and not watched: an `--accent-mark` left bar
  - premiere or finale: `--accent-subtle`
  - watched: struck through, `text-muted`
  - A legend sits under the grid.
- Clicking a day selects it (2px `--accent-mark` inset ring) and fills the 340px sidebar:
  - The day's title ("Today · Thursday 19 November") and a count.
  - One row per episode: 52px poster, the show, "S2 · E3 · Name", Premiere / Finale / Aired / Today, and for aired episodes the round eye toggle (the same watched toggle as everywhere, with the catch-up prompt).
  - Below it, "Coming up next": the next five episodes after the selected day.
- Not watched hides watched episodes in the grid and the sidebar.
- Data: `GET /api/watched/shows/schedule` with a `from` date (it already returns `watched`, `episodeType` and dates). The calendar needs the whole visible month, including the past part, so the route may need a `to` date. Ask before changing the route.

## 2. Timeline: Profile week summary + full page (phone and laptop)

Files: `timeline/ProfileTimeline.dc.html` (the Profile section, phone and laptop side by side), `timeline/Timeline.dc.html` (phone page), `timeline/WebTimeline.dc.html` (laptop page), and the three PNGs.

The timeline already exists (`watchTimeline.js`, `timeline.html`, `GET /api/timeline`). This is a redesign of how it looks, not new data.

### Profile section: week summary (replaces the list of the newest 10 items)

- One card under the "Timeline" heading (See all → `timeline.html`). The whole card links there too.
- First line: "This week" on the left, and the week's totals on the right ("9 episodes · 4 movies · 14h 20m", episodes and movies watched since Monday, rewatches included, and their watch time).
- Then one row of posters: each title watched this week once, newest first. On phones up to 8 at 36px; on laptops up to 14 at 56px, in a full-width card under the Watch time and Top genres cards.
- Last line, in `text-muted`: "Last watched today: Harbour Lights S2 · E6" (or "yesterday" / the weekday).
- If nothing was watched this week: "Nothing watched this week" in the card, and the posters from the last day something was watched, with that day named in the last line.
- No per-day rows on Profile.

### Full timeline page (`timeline.html`)

- Phone: sticky header with the back button, "Timeline" and the line "Everything you watched, newest first". Laptop: breadcrumbs "Profile / Timeline", 36px title and the same line, in a 900px column.
- Month headings ("December 2026"): 12–13px uppercase `text-muted`.
- Each day: a heading ("Today · Mon 21 Dec", "Yesterday · Sun 20 Dec", "Sat 19 Dec"; Today in `--accent-text`) with a short count on the right ("2 episodes · 1 movie"), then one `bg-card` with a row per title:
  - The poster: 40px on phones, 48px on laptops.
  - The title.
  - A meta line: "S2 · E5–E6 · 2 episodes" for a show, "Movie · 2h 52m" for a movie.
- A show's episodes on one day are one row (`groupWatchTimeline` already does this).
- Rewatches: a pill on the right in `--accent-subtle` / `--accent-text`, "Rewatch · 2×" for a movie and "Rewatching · 2×" for a show.
- On laptops each day is a two-column row: a 150px label column (day name, date, count) that sticks while scrolling, beside the card.
- "Show older" at the bottom keeps today's paging (`TIMELINE_PAGE`).
- A friend's timeline (`?friend=`) uses the same page.

## Also

- Keep CLAUDE.md up to date with what was built, as usual.
- `public/styles/style.css` currently shows as an unresolved merge conflict in git. Resolve that before starting.
