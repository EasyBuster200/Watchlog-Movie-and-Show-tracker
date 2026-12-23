# TV Tracker

The design system for TV Tracker, a mobile app for following movies and TV shows: what's trending, what you've watched, what's next, and how much time you've spent watching. It's built from screenshots of the current app (home, show detail, episodes and stats screens) and keeps that look: a near-black, poster-first interface with one burgundy accent, rgb(102, 0, 51).

## Content fundamentals

- **Voice:** short, plain and a little warm. Say what happened or what's next: "4/9 watched", "Next: Chapter Five", "Up to date".
- **Case:** Title Case for section headers ("Trending Shows", "Top Genres"); sentence case for everything else.
- **Numbers do the talking.** Counts read as `watched/total` ("29/42 episodes watched"), dates as `27 May 2022`, runtimes as `79m`, total time as `5D 14h`, ratings as `8.0/10`. Separate meta items with ` • `.
- **No emoji.** Icons carry meaning; words carry the rest.

## Visual foundations

- **Dark first.** Screens sit on `bg-page`. Grouped content sits on `bg-card` with a 1px `border-subtle` outline; `bg-surface` is for the bottom navigation bar only. Depth comes from these three steps, not from shadows (only posters get `shadow-poster`).
- **One accent.** Burgundy marks what's active or done. Solid fills (primary buttons, selected chips) use `accent`, the exact brand burgundy with white text. Thin marks drawn straight on the dark page (the active nav icon, progress bars, chart bars) use `accent-mark`, a brighter raspberry from the same family, because `#660033` alone reads faintly on near-black; in the light theme `accent-mark` is the brand burgundy itself. Toggles on artwork (watched, bookmark, favourite) never fill their circle: they keep the `scrim` backing and fill the icon in `accent-text`, the same for watched, bookmark and favourite. When the accent is text (stat values, "Show more", links) use `accent-text`, which is readable at small sizes. Never introduce a second brand hue; `rating` (gold) is only for stars.
- **Poster-first.** Artwork is the colour in the app. Posters are 2:3, `radius-md`, edge to edge with no frame. Icons over artwork sit on a round `scrim` backing so they read on any image.
- **Type:** Poppins throughout (Google Fonts, weights 400/500/600). One `screen-title` per screen, `section-title` for each section, `card-title` + `meta` inside cards.
- **Layout:** 16px (`space-4`) side padding, 24px (`space-6`) between sections, 8px (`space-2`) between rows and tiles, 12px (`space-3`) inside cards. Carousels scroll horizontally and bleed off the right edge.
- **Corners:** `radius-md` (10px) on almost everything, `radius-lg` on episode cards, `radius-pill` for round icon buttons and bars.
- **Motion:** 150ms ease-out on hover/press colour changes; nothing bounces.

## Themes and accent palettes

Two themes, **Dark** (the default) and **Light**, set with `data-theme="dark"` / `data-theme="light"` on the root. Light swaps the neutrals (page, cards, borders, text, scrim), deepens the status colours and the rating gold, and uses each palette's deeper `-text` tone so it stays readable on white.

Seven accent palettes are available, each with six tokens and a value per theme: `burgundy` (active), `indigo`, `ocean`, `teal`, `coral`, `magenta`, `amber`.

| Token | Role |
| --- | --- |
| `<palette>` | Fills: primary buttons, selected chips, active nav, chart bars |
| `<palette>-hover` | Hover state of fills |
| `<palette>-text` | Accent as text or filled icon: links, stat values, card toggles |
| `<palette>-subtle` | Tinted grounds: selected rows, icon tiles |
| `<palette>-on` | Text and icons on the fill (white, or dark for teal/coral/amber on dark and amber on light) |
| `<palette>-mark` | Thin marks drawn straight on the page: active nav icon, progress, chart bars. Same as the fill except burgundy on dark (`#de4a6f`) |

Components never use a palette directly: they read `accent`, `accent-hover`, `accent-text`, `accent-subtle`, `on-accent` and `accent-mark`, which point at the active palette (burgundy). To switch the whole app to another accent, repoint those six tokens (e.g. `accent` → `{teal}`, `accent-mark` → `{teal-mark}`). Avoid `amber` if star ratings matter on a screen: it sits close to `rating`.

## Browser layout

On laptops and desktops the app is a normal website, not a stretched phone screen:

- **Header and footer.** `TopNav` across the top (wordmark, text links with an `accent-mark` underline on the current page, a 300px search with a "/" hint, the avatar for Profile; the links are Home, Watchlist, Lists, Movies, Shows and Friends) and `SiteFooter` at the bottom (Browse, Account and About columns, About holding About Watchlog, What's new, Send feedback and Licences, and the TMDB credit). `BottomNav` and the back button aren't used in the browser; breadcrumbs replace the back button. `SideNav` stays in the system as an alternative.
- **Content width.** Content sits in a centred 1280px column with 40px side padding, the same as the header and footer.
- **Heroes.** Home and detail pages open with a full-width backdrop hero (image faded into `bg-page` from the left and bottom) holding the title, meta line, overview, progress and actions.
- **Grids.** Poster rows are 7 columns at 1280px (164px posters, 20px gaps), with "See all" and prev/next arrows on the right of the section title. Continue Watching uses `LandscapeCard`s, 4 across. Airing Soon becomes a 7-day week strip.
- **Detail pages.** A main column plus a 320px sidebar (next episode, details). Episodes are an `EpisodeRow` list under season tabs, and the cast is a full-width row.
- **Browse pages.** A 240px filter sidebar (genre checklist with counts, release year, hide watched) next to a 6-column grid, a sort dropdown in the page header, collection tabs, and numbered pagination.

## Settings and admin pages

Settings-style pages are labelled sections (`tt-filter-label` on the phone, an 18px heading in the browser), each a `bg-card` with `SettingsRow`s: a chevron for navigation (with the current value, e.g. "English"), a `Switch` for on/off, a small pill button for an action ("Sync now", "Change", "Export"), and `kind="danger"` for destructive rows (Delete, Reset), which always confirm first. A `tt-badge` count sits before the control when something is waiting ("2 waiting to join"). The theme is a `SegmentedControl`; accent colours are 36–40px swatches with a `text-primary` ring on the chosen one. In the browser, Settings adds a sticky list of the sections on the left and keeps the content at most 800px wide.

The admin page leads with a strip of numbers (one `bg-card` split by hairlines; TMDB use against the daily cap gets a `ProgressBar`). Join requests are rows with Decline (secondary) and Approve (primary). Accounts and activity are grid "tables" (header row in uppercase `text-muted`, hairlines between rows) with `StatusPill`s: success = Active, warning = Recovering, danger = Suspended. Manage opens that account's actions in a row underneath, with Delete account last and red. The sign-up mode is a radio group of `OptionCard`s, each with the description of what it does. On the phone it's all one column of sections; in the browser the requests, accounts and activity take the main column and sign-up mode, invites, TMDB and this device sit in a 360px sidebar.

## Timeline

Profile shows the timeline as one **week summary** card between Stats and the rows below (on laptops, under the Watch time and Top genres cards, full width): "This week" with the totals on the right ("9 episodes · 4 movies · 14h 20m"), one row of the posters of everything watched this week (each title once, newest first; 8 on phones at 36px, up to 14 on laptops at 56px), and "Last watched today: Harbour Lights S2 · E6" in `text-muted`. The whole card and the section's See all open the full timeline. No per-day detail on Profile: it stays one glance.

The full **Timeline** page lists everything watched, newest first, under month headings (12px uppercase `text-muted`). Each day has a heading ("Today · Mon 21 Dec", "Yesterday · Sun 20 Dec", "Sat 19 Dec") with a short count on the right ("2 episodes · 1 movie"), then a `bg-card` with one row per title: 40px poster (48px on laptops), the title, and "S2 · E5–E6 · 2 episodes" or "Movie · 2h 52m". A show's episodes on the same day are one row. Rewatches get a pill on the right in `accent-subtle` / `accent-text`: "Rewatch · 2×" for a movie, "Rewatching · 2×" for a show. "Show older" loads more. On laptops the day labels sit in a 150px column beside the cards and stay in view while scrolling.

## Rewatches

A movie or an episode can be watched more than once. Tapping the eye on something already watched asks "Watched it again?" (Watched it again / Mark unwatched, or "Remove the latest watch (3× → 2×)" from two watches on). From two watches a count shows: "2×" beside the eye on posters (`PosterCard`'s `watchCount`), "Watched 2×" on episode rows, and "Watched 3 times · last on 2 Nov · See all" under a movie's buttons. A show being watched again gets a **Rewatching** `StatusPill`.

## Airing schedule

The phone's Airing Soon page opens with the next day that has episodes: one large 16:9 card per show (the still or backdrop, a day badge on `accent`, Premiere / Finale on `scrim`, the eye top-right when it's out), swiped sideways when there are several. Under it, cards of rows as on the Timeline: To catch up (aired since Monday, not watched), This week, Next week, Later. A row is a 40px poster, the title, "S2 · E7 · Low tide" and the day; Premiere and Finale take the name's place in `accent-text`. A season released in one day is one item: "S2 · E1–E8 · 8 episodes".

Home's "Airing this week" shows only days that have episodes: a day label over a 2px line (`accent-mark` for today), then `AiringCard`s, 200px wide. A day with more than three episodes shows two cards and a dashed "+N more" tile, exactly as tall as the stills, that opens that day in the calendar. Aired episodes stay on the strip until watched, with the eye toggle in the still's top-right corner (as on poster cards) and an `accent-mark` line under the still. Badges: "Today" and Premiere/Finale on `accent`, "Aired Tue" muted, otherwise nothing (TMDB has no air times).

The browser calendar is a Monday-first month grid on `bg-card` with hairline cells. Each day holds up to three show chips (two plus "+N more" when busy): aired-unwatched chips get an `accent-mark` left bar, premieres and finales `accent-subtle`, watched ones are struck through in `text-muted`. Today's date sits in an `accent` circle, and the selected day gets a 2px `accent-mark` inset ring. A 340px sidebar lists the selected day's episodes (poster, episode, time, Mark watched) and the next five coming up. The header has an All episodes / Not watched `SegmentedControl`, Today, and month arrows.

## Filters

Filtering and sorting never take a row of their own. Every browsable list starts with `BrowseHeader`: a title and a one-line summary of what is applied, with a sort icon (opens a small menu) and a filter icon (opens a sheet with segmented choices and a genre checklist; a `accent-mark` dot marks active filters). In the app the sheet slides up from the bottom; on design frames taller than a phone use `placement="anchored"` so it drops below the header. `Chip` stays for in-place choices that are not filters (Settings theme).

## Sign-in and forms

The app opens on **Who's watching?**: a card list of the device's profiles (avatar, name, and a meta line with a `cloud` icon for synced accounts or a `lock` icon for offline ones, plus Edit and a `danger` Delete), then **Create an account** as the full-width primary button, Offline profile and Import backup side by side, and "Already have an account? Sign in" as a line at the bottom.

Online accounts have no passwords and no keys: they **sign in with a 6-digit code emailed to them**. Sign in asks for the email ("Send code"), then **Check your inbox** takes the code, with a countdown and then "send it again". "Signed in on another device? Use a code from it" opens **Use a code** for a pairing code (Settings → Add a device shows it as a QR code too). Create your account asks for a name and email (in approval mode also a note for the owner and an optional invite code), then the emailed code, then **Waiting for approval** until the owner lets them in. An account the owner put on its own TMDB token gets **Add your TMDB token**. An offline profile needs only a display name and a TMDB API Read Access Token (a password-type `TextField` with show/hide); it stays on the device and never syncs. Import backup takes the .json from Settings → Export data or Auto-backup, shows what's in it, then restores it as an offline profile or into a signed-in account.

Auth screens are a single centred column, max 400px: the Watchlog mark, a title and one line of context, `TextField`s, then one full-width 48px primary `Button`. Secondary routes are text links in `accent-text`. Every auth screen ends with the TMDB credit: "This app uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB." plus TMDB's official logo (use the file from TMDB; never redraw it). In the browser the form sits on the right of a split layout with a tilted, staggered poster mosaic on the left.

## Iconography

Line icons, 24px grid, 1.8px stroke, round caps and joins, no fills. Inactive icons use `text-muted`; the active one uses `accent-mark`. The set (exported as `Icon`): home, bookmark, folder, film, tv, user, eye, heart, search, back, check, star, chevron, play, more, cloud, close, plus, sort, sliders, down, eyeoff, mail, lock. The current app's icon source wasn't available, so these are drawn to match its look; swap in the real files when you have them.

## Components

`Icon`, `Button`, `BackButton`, `SearchField`, `SectionHeader`, `PosterArt`, `PosterCard`, `MediaRow`, `AiringRow`, `CastCard`, `Chip`, `Switch`, `TextField`, `BrowseHeader`, `ProgressBar`, `SeasonRow`, `EpisodeCard`, `StatTile`, `BottomNav`, `SideNav`, `TopNav`, `SiteFooter`, `LandscapeCard`, `EpisodeRow`, `SettingsRow`, `SegmentedControl`, `StatusPill`, `OptionCard`, `AiringCard`. Each reads only tokens, so restyling the tokens restyles the app. Every show or movie artwork, at any size, is `PosterArt` (inside `PosterCard`, `MediaRow` and the show header), so posters look the same everywhere. Every screen below the top level uses `BackButton` at its top-left. Pass real poster/still URLs through `image`; without one, cards show a `bg-raised` placeholder with the title's initials.

## What's not here yet

Charts (the watch-time bar chart and genre bars are drawn in screens with `accent` bars on `bg-card`), sheets/dialogs and toasts. Exact hex values were sampled from screenshots, so compare them with the app's code and correct any that drifted.

---

## Consuming this system (generated — do not edit)

Every path named below is under `project/` in this design system: read `project/api/tokens.md`, not `api/tokens.md`.

`components/bundle.js` defines `window.TVTracker` (16 components); `components/bundle.css` is its stylesheet; `tokens.css` is every token as a CSS variable plus `@font-face` for the fonts. `components/bundle.css` reads its variables from `tokens.css`. The bundle needs react 18 (not packed in this system: bring your own copy) (`window.React`), react-dom 18 (not packed in this system: bring your own copy) (`window.ReactDOM`), loaded before it. Build any UI by mounting these components; never hand-build a control or draw an icon the system provides.

- **Standalone page:** inline `tokens.css` and `components/bundle.css` in a `<style>`, then the library files and `components/bundle.js` as classic scripts (a file containing `</style`, `</script` or `<!--` breaks an inline element: write the sequence `<\/style`, `<\/script` or `\x3C!--` in your copy, or load that file by URL).
- **Design canvas:** bring `tokens.css`, `components/bundle.css`, `components/bundle.js` and `components/index.d.ts` (for the editor’s props panel) onto the canvas in full, as the canvas type’s design-system components reference says (a server-side copy first where it offers one); in each artboard that uses this system, right after the `support.js` line, load `tokens.css` first, then the stylesheet, then the script; skip the library files (the artboard supplies React); mount with `<x-import component-from-global-scope="TVTracker.<Comp>" …>`.
- **Slides deck, or any surface that cannot run the bundle:** tokens only — the values are on `api/tokens.md`; the deck takes `tokens.json` by file path for its colour pickers.

**Read, per thing:** a component’s props, parts and examples: `api/components/<Comp>.md`; icon names: `api/icons.md`; token values: `api/tokens.md`. After this README, fetch the cards and fonts you need in ONE message as parallel calls — none depends on another.

**Two rules.** Before you use a thing — a component, a token group, an icon, an asset — read its card from the index below; a value you did not read from a card is a guess. `tokens.json`, `manifest.json`, `components/index.d.ts` and `design-system.json` are sources for tools: hand them over. `components/<Comp>/README.md` is the long-form second read a card links to; `SKILL.md` and `artifact-type/` beside them are authoring guidance, not needed to consume the system.

## Index (generated — do not edit)

**Tokens**

- `api/tokens.md` — Every token: text, fill, border, palette, type, spacing, radius, shadow. (13.4k)

**Icons and assets**

- `api/icons.md` — 18 icon names for `Icon` and every `icon=` prop. (0.5k)

**Components** (`api/components/<Comp>.md`, 16)

- **Foundations**: `Icon` — Line icons on a 24px grid with a 1.8px round stroke, coloured by currentColor
- **Actions**: `Button` — Buttons for actions: primary (accent fill) for the one main action on a screen, secondary (card with outline) for the rest, ghost for back/toolbar actions
- **Inputs**: `SearchField` — The search input at the top of Home and the browse screens · `Chip` — A pill-shaped filter toggle, used in rows to narrow a list (All / Shows / Movies on search results)
- **Layout**: `SectionHeader` — A section title with an optional trailing link, used above every carousel and list
- **Navigation**: `BackButton` — The round back control at the top-left of every screen below the top level (show detail, season episodes, settings) · `BottomNav` — The six-tab bar at the bottom of every screen: Home, Watchlist, Lists, Movies, Shows, Friends (Profile is an avatar at the top right of each tab's page)
- **Media**: `PosterArt` — The 2:3 artwork for a show or movie, used at every size so posters look identical across the app · `PosterCard` — A 2:3 poster with watched, favourite and watchlist toggles, then a meta line and title; the main unit of every carousel · `MediaRow` — A horizontal card for one show or movie: small poster, title, a meta line and optional watched progress, used for Continue Watching and list views · `AiringRow` — One upcoming episode of a tracked show: a date tile, the show and episode, and when it airs; used in Home's Airing Soon list · `CastCard` — One actor: a 4:5 headshot, their name and the character they play; shown in a sideways-scrolling Cast row on show and movie pages · `EpisodeCard` — An episode with its still, number, title, air date, runtime, a two-line synopsis and a watched toggle
- **Feedback**: `ProgressBar` — A 6px rounded bar for watched progress (episodes in a show, a season)
- **Lists**: `SeasonRow` — A tappable row for one season with its watched count; opens that season's episodes
- **Data**: `StatTile` — One number with a caption, laid out two per row on the Stats screen
