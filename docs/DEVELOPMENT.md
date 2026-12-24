# Watchlog — development guide

Everything technical: how the app works, building it, testing it, and publishing a release.
For using the app, see the [README](../README.md). For a deeper, file-by-file architecture
reference (data flow, storage shape, the conventions shared between pages), see
[CLAUDE.md](../CLAUDE.md).

## How it works

Watchlog is a plain HTML/CSS/JavaScript app (`public/`) wrapped in an Android app with
[Capacitor](https://capacitorjs.com/) 6, and also published as an installable web app (see
[The web app](#the-web-app-iphone-and-browsers)). There's no server, no bundler and no build step for the
web code: pages load their scripts with ordinary `<script>` tags.

- **No backend.** `public/scripts/localApi.js` patches `window.fetch` and answers the app's own
  `/api/...` requests locally, so the pages are written as if there were a server.
  - `/api/tmdb/*` requests go straight to [TMDB](https://developer.themoviedb.org/docs), using
    the active profile's own API Read Access Token as a bearer token.
  - Everything else (lists, watched, favorites, stats, recommendations, schedule) reads
    and writes the active profile's own IndexedDB database (`localDb.js`), one database per
    profile.
  - TMDB calls are rate-limited, retried, de-duplicated and, for movie/show details and credits,
    cached for 7 days.
- **Profiles** are a small registry in `localStorage` (`profiles.js`). Each holds a display name
  and a TMDB token; the token is checked against TMDB before it's saved.
- **Backups** (`backup.js`) are a JSON export of a profile's database, without the TMDB token.
  `autoBackup.js` writes one per profile per week to the phone's public `Documents/Watchlog`
  folder.
- **Settings** (`settings.js`) are kept per profile on its registry entry (`profiles.js`):
  theme and accent (applied before paint by `theme.js`), region and TMDB language, the three
  notification switches and auto-backup.
- **Notifications** (`notifications.js`) use `@capacitor/local-notifications` to schedule
  new-episode notifications, release reminders for Watchlist movies and a weekly recap when the
  app opens. A native daily job keeps them coming without
  opening the app: `android/.../WatchlogBackgroundPlugin.java` + `EpisodeCheckWorker.java`,
  which use WorkManager.

## Prerequisites

- [Node.js](https://nodejs.org/) 18 or newer.
- **JDK 17** for the Android build. The Gradle/AGP versions that Capacitor 6 uses predate JDK 21
  support, so don't build with 21+.
- The [Android SDK](https://developer.android.com/studio#command-line-tools-only) (platform 34,
  build-tools 34, platform-tools), or Android Studio, which includes it.
- A TMDB API Read Access Token to use the app (see the README).

## Build

```bash
npm install
npm run sync   # copies public/ into the Android project (npx cap sync android)
```

Then build an APK (bash/Git Bash shown; set the paths for your machine):

```bash
cd android
JAVA_HOME="C:/Program Files/Java/jdk-17" ANDROID_HOME="$LOCALAPPDATA/Android/Sdk" ./gradlew assembleRelease
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. Install it on a phone
connected with USB debugging:

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

`npm run open:android` opens the project in Android Studio instead.

**Versioning:** `versionCode` is the number of commits on the current branch
(`git rev-list --count HEAD`), and `versionName` is `3.<that number>` (3.x is the app under its own id, `com.watchlogtracker.app`, from 3.0 on; 2.x was the redesign under the old id `com.tvtimeclone.app`; 1.x was the original design, up to 1.61). `tools/write-web-version.js` uses the same first number (`tests/server-config.test.js` checks). Every build from a newer
commit is a higher version, so it installs as an update and keeps the app's data.

### Signing

Release builds are signed with a key kept **outside the repository**. Gradle reads its details
from `~/.android/watchlog-release.properties`, or from the file named by the
`WATCHLOG_SIGNING_PROPERTIES` environment variable:

```properties
storeFile=C:/Users/you/.android/watchlog-release.jks
storePassword=...
keyAlias=watchlog
keyPassword=...
```

Create the keystore once (`keytool` comes with the JDK):

```bash
keytool -genkeypair -v -keystore watchlog-release.jks -alias watchlog -keyalg RSA -keysize 2048 -validity 10000
```

Without the properties file, release builds come out unsigned and can't be installed.

> **Never lose the key, and never sign a build with a different one.** Android only installs an
> update signed with the same key as the installed app. A differently-signed build can only be
> installed by uninstalling first, which deletes the user's data. Keep the keystore and its
> passwords backed up. For the same reason, don't install a debug build (signed with your
> machine's debug key) over a release build.

## Running it without Android

The app is a static site until Capacitor wraps it, so most of it can be developed in a browser:
serve `public/` with any static file server (`.claude/launch.json` has an `npx serve public`
configuration) and open `login.html` to create a profile. Turn off "clean URLs" if your
server has them (`serve.json` does this for `npx serve`): pages pass their parameters in the query
string, and `npx serve`'s redirect from `page.html?id=1` to `/page` drops it. Native-only
features (the weekly backup file, notifications, the hardware back button) need the real Android
build.

## The web app (iPhone and browsers)

The same `public/` folder is also published as a website that installs like an app (a PWA), which
is how Watchlog runs on an iPhone without the App Store: open the site in Safari, then Share →
**Add to Home Screen**. The pieces:

- **`manifest.webmanifest`** names the app and its icons (`images/icon-*.png`, plus
  `images/apple-touch-icon.png` for iPhone and `images/icon.svg` as the browser tab icon). Every
  page links it and carries the iPhone meta tags. The PNGs are rendered from
  `docs/icons/watchlog-launcher.svg`: the "any" icons with its rounded corners, the maskable and
  iPhone ones as a full square (the phone rounds them itself).
- **`sw.js`**, the service worker, makes the app open offline. It's network first: online, every
  file comes fresh from the server, so a deploy shows up on the next load; offline (or after 4 s
  with no answer) it uses the cached copy. Its `PRECACHE` list must name every file in `public/`;
  `tests/pwa.test.js` fails when it doesn't, so add new pages and scripts there.
- **`scripts/pwa.js`** registers the service worker and asks the browser to keep the site's
  storage (`navigator.storage.persist()`). It does nothing in the Android app.
- **`theme.js`** sets the `theme-color` tag from the theme, which colours the browser bar and the
  installed app's status bar. Layout CSS pads with `env(safe-area-inset-*)` for the notch and the
  home indicator.
- **Backups:** the web app has no automatic backup. Settings > Export data opens the share sheet
  on phones ("Save to Files" on iPhone) or downloads the file on a computer, and `backup.js`
  records when each profile last exported. The Profile page shows a reminder when there's never
  been an export or the last one is 7+ days old.
- **Version:** `tools/write-web-version.js` writes `public/version.json` (`3.<commit count>`, the
  same numbering as the APK, plus the commit id from git) during the deploy, and Settings shows
  it. It's not committed; without it Settings says "web preview".
- **Notifications** on the web come from the server, for online accounts ("Server notifications"
  below). Offline profiles in the web app have none.

### The domain

The app's address is **watchlogtracker.com**: a Custom Domain of the `watchlog` Worker
(dashboard: Workers & Pages → watchlog → Settings → Domains & Routes). `www.watchlogtracker.com`
is a second Custom Domain, sent on to the bare domain by a Redirect Rule on the zone ("Redirect
from WWW to root": `https://www.*` → `https://${1}`, 308, query string kept), so everyone uses
one address (a web app's data belongs to its exact address). The Android app's server is the
domain too (`serverApi.js`'s `PRODUCTION_SERVER_URL`).

The first address, `watchlog.duartecruzcoelho.workers.dev`, is being switched off (decided
with the user): the **Production** workers.dev toggle on that page. Keep the **Preview** toggle on:
pull request previews still live on workers.dev.

### Hosting on Cloudflare

The site is hosted for free as a [Cloudflare Worker](https://developers.cloudflare.com/workers/static-assets/),
deployed from GitHub. `wrangler.jsonc` (repository root) names the Worker `watchlog`, points it at
`public/` for the app's files, and at `server/src/index.js` for the server (see
[The server](#the-server)).

One-time setup in the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**,
pick this repository, then:

| Setting | Value |
|---|---|
| Project name | `watchlog` (must match `name` in `wrangler.jsonc`) |
| Build command | `npm run cf:build` (on **both** tabs, see below) |
| Deploy command | `npm run cf:deploy` |
| Preview command | `npx wrangler preview` |
| Preview builds | On |

Afterwards these live in the Worker's **Settings → Builds**, which has two tabs with separate
settings: **Production** (build and deploy command, used for `main`) and **Previews Base**
(build and preview command, used for every other branch). A change on one tab doesn't reach the
other, so the build command has to be `npm run cf:build` on both.

Two more traps in that page:

- **Each preview copies Previews Base when it's created and keeps that copy.** Changing Previews
  Base only affects branches pushed for the first time afterwards. An existing preview has its
  own **Build configuration** on its own Settings page (switch from Production to the branch at
  the top of the dashboard); change it there, or delete the preview and push again.
- Every section saves separately (the **Save** in the "Unsaved changes" bar), and the
  Production / Previews Base switch has been seen showing the other tab's values. After a change,
  reload the page and check both tabs.

Every push to `main` then deploys the site, live at **https://watchlogtracker.com** ("The domain" below),
and every other branch gets its own preview address, `https://<branch>-watchlog.<subdomain>.workers.dev`
(the pull request's "Workers Builds" check links to the build, whose **Visit** button opens it),
which can be opened on a phone to try a change before merging. `wrangler preview` refuses to run
without the `previews` block in `wrangler.jsonc`, so keep it. A preview's version number counts
the branch's own commits, so it can be higher than what `main` gets after a squash merge.

The build command runs for every build, previews and `main` alike: `cf:build` (`package.json`)
writes `version.json` and applies the database migrations to the **preview** database. Only
`main` then runs the deploy command, `cf:deploy`, which applies them to the **production**
database before deploying. Previews run the preview command, `npx wrangler preview`, which never
touches the production database. Keeping
the commands in `package.json` means changing them doesn't need the dashboard. Wrangler isn't a dependency of
this repository: Cloudflare's build runs it with `npx` (it needs a newer Node than the Node 18 the
app's tooling supports).

Cloudflare serves `page.html` at `/page` and redirects to it. The service worker caches pages
without the `.html`, so both addresses work offline.

### The server

The same Worker runs a small server for the features in the [roadmap](ROADMAP.md) (accounts, sync,
friends). It's plain JavaScript with no dependencies, in `server/`:

- **`server/src/index.js`** is the entry point. Cloudflare serves a file from `public/` when one
  matches the address; only when none does, this runs: `/v1/...` goes to the API (`api.js`),
  anything else back to the static files (which answer 404).
- **`server/src/api.js`**: the API lives under **`/v1/`**, not `/api/`, because the app's own
  `localApi.js` answers every `/api/...` request on the device. Responses are JSON; errors are
  `{ error, message }` and never include internals (those go to the Worker's logs, in the
  dashboard under the Worker's **Observability** tab). Routes live in `server/src/routes/` and
  register with `router.js`'s `route()`; a handler can throw an `ApiError` for an expected
  failure. `GET /v1/health` says whether the database answers and which migration it's on, e.g.
  https://watchlogtracker.com/v1/health.
- **CORS:** pages on the site's own address (including previews) can call the API; other origins
  only if listed in `ALLOWED_ORIGINS` (`wrangler.jsonc`), currently the Android app's
  `https://localhost`. CORS isn't authentication: signed-in requests carry a session token.
- The web app's service worker never caches `/v1/` responses.

#### Accounts API

Online accounts (roadmap Phase 3) sign in with a **code emailed to the account's address**
(decided with the user, replacing account keys; migration `0014_email_sign_in.sql` retired every
key and dropped recovery). There are no passwords or keys (`server/src/auth.js`,
`routes/accounts.js`, `email.js`):

- **Signing in:** `POST /v1/sign-in/code` emails a 6-digit `signin` code (an address with no
  account gets a note instead, and the answer is the same), then `POST /v1/sessions` with it.
- **Send again** (decided with the user): after a code (sign-in or sign-up) goes to an address,
  the next can go after 30 seconds, then 1 minute, then every 5 minutes (`RESEND_WAITS`; table
  `email_sends`, the count starting over after a quiet 15 minutes). Too soon is `429 code_wait`
  with `Retry-After`; replies carry `nextSendAt`, which the picker's countdown uses.
- **Session token:** returned when a device signs in, sent as `Authorization: Bearer <token>`,
  stored hashed. Expires after 180 days unused; use renews it (written at most hourly).
- **QR sign-in** (decided with the user, like Discord; `routes/qrLogin.js`, migration
  `0016_qr_sign_in.sql`, which also dropped the old pairing codes): the new device's Sign in
  screen asks for a request (`POST /v1/qr-logins`) and shows it as a QR
  (`watchlog-signin:<id>:<code>` until v2.113; now a link, `<origin>/approve#l=<id>&c=<code>`), a
  new one every 2 minutes (`QR_LOGIN_SECONDS`). A signed-in phone scans it (Settings → Scan a
  sign-in QR code, or its camera app, which opens the link), is shown the device's name and
  approves; the new device, asking every 2 seconds with a secret the QR doesn't contain, then
  collects its session. Used once; only active accounts approve.
- **The link** (decided with the user): the codes are in the `#fragment`, so no server log sees
  them. `public/approve.html` handles it: with no signed-in online account it only explains (scan
  from a signed-in phone, or use email); with several it asks which account; then scan, confirm,
  approve. On Android, **App Links** open it in the app: `AndroidManifest.xml` has an
  `autoVerify` intent filter for `https://watchlogtracker.com/approve(.html)`, and
  `MainActivity.onNewIntent` (also called for the launch intent) loads
  `https://localhost/approve.html#<fragment>`, because Capacitor doesn't follow links itself.
  Android trusts the filter only when `https://watchlogtracker.com/.well-known/assetlinks.json`
  lists the app's package and signing certificate: `server/src/appLinks.js`, served by `index.js`
  (not a static file). It names the **release key's** SHA-256 only, so a debug build, or a phone
  whose check failed, opens the browser instead. Check on a phone with
  `adb shell pm get-app-links com.watchlogtracker.app` (`verified`); a changed signing key means
  updating `ANDROID_CERT_SHA256`.

| Request | Signed in | Does |
|---|---|---|
| `GET /v1/signup` | no | `{ mode, firstAccount }`: what the sign-up screen asks for (below) |
| `POST /v1/email-codes` `{ email, turnstileToken? }` | no | Sign-up step 1: emails a 6-digit code (an address that already has an account gets a note instead; same answer) → `{ sent, nextSendAt }` |
| `POST /v1/accounts` `{ displayName, deviceName, email, emailCode, inviteCode?, note? }` | no | Creates an account (or a request to join), signed in: `{ account, session, token }`. `account.status` is `active` or `pending`, `account.email` the verified address |
| `POST /v1/sign-in/code` `{ email, turnstileToken? }` | no | Sign-in step 1: emails a code to the account (an address without one gets a note; same answer) → `{ sent, nextSendAt }` |
| `POST /v1/sessions` `{ email, code, deviceName }` | no | Sign-in step 2: signs a device in with the code (a pending account too, to wait; `403 account_suspended`) |
| `POST /v1/qr-logins` `{ deviceName }` | no | A QR sign-in request: `{ id, secret, code, expiresAt, qrText }` (40 an hour per address) |
| `POST /v1/qr-logins/:id/poll` `{ secret }` | no | `{ status: 'waiting', scanned }`, then once approved `201 { status: 'approved', account, session, token }` (once); `410 qr_expired` |
| `POST /v1/qr-logins/:id/scan` `{ code }` | yes | The phone: `{ deviceName, createdAt }` to confirm (marks it scanned) |
| `POST /v1/qr-logins/:id/approve` `{ code }` | yes | The phone signs that device in (one phone only) |
| `GET /v1/account` | yes, pending too | `{ account, session, isAdmin }`; how a waiting device sees it was approved |
| `POST /v1/account/email-confirm-code` | yes, pending too | A code to the **current** address (`confirm`), to prove it's the owner before changing the email |
| `POST /v1/account/email-code` `{ email, currentEmailCode }`, `PUT /v1/account/email` `{ email, code }` | yes, pending too | Changes the email: proof it's the owner (the `confirm` code; `403 proof_required` without), a code to the new address, then the change. The old address gets a link (`/email-undo#<token>`, `EMAIL_UNDO_DAYS` 7; table `email_changes`, migration 0012; while one is open a later change keeps it) |
| `POST /v1/email-undo` `{ token }` | no | The old address's link (`email-undo.html`): the email goes back, and every session, QR sign-in and email code of the account is deleted, so the owner signs in again with a code to that address; `404 undo_expired`, `409 email_taken` |
| `PATCH /v1/account` `{ displayName }` | yes | Renames the account |
| `DELETE /v1/account` | yes, pending too | Deletes the account and all its sessions and codes (withdraws a request, and tells the owner) |
| `GET /v1/sessions` | yes | The account's devices, `current` marking this one |
| `DELETE /v1/sessions/:id` | yes | Signs one of the account's devices out |
| `DELETE /v1/session` | yes | Signs this device out |
| `GET /v1/tmdb/<TMDB path>` | yes | TMDB, asked with the owner's token (below); `403 own_token_required` for an account that has to use its own |
| `GET /v1/account/tmdb-token` | yes | `{ mode, token, setAt }`: the account's own TMDB token, decrypted (null when none is saved or the mode is `shared`) |
| `PUT /v1/account/tmdb-token` `{ token }` | yes | Saves it, encrypted (`403 own_token_not_needed` on the owner's token, `400 invalid_token`, `503 token_storage_unavailable` without the secret); 20 an hour |
| `GET /v1/posters` | no | `{ posters }`: poster paths of this week's trending movies, for the sign-in screens' mosaic on laptops. Edge-cached 12 h; on a cache miss it counts in the daily TMDB total and is limited to 30 an hour per address; empty when the TMDB switch is off |
| `POST /v1/sync` | yes | Sends this device's changes and returns everyone else's (below) |
| `GET /v1/push/key`, `PUT`/`DELETE /v1/push/subscription` | yes (key: no) | Web Push for this device: `PUT` takes `{ endpoint, keys, kinds: { requests, episodes, releases, recap }, timeZone, region }` ("Server notifications" below) |
| `/v1/admin/...` | the admin | The admin page's API ("Admin and sign-ups" below) |

Errors a client should expect: `400` (`name_required`, `invalid_key_format`,
`invalid_code_format`, `invalid_json`, `wrong_invite`, `invalid_email`, `wrong_email_code`),
`409 email_taken`, `503` (`email_unavailable`, `email_busy` once the day's emails are used up), `401` (`signed_out`, `wrong_key`,
`wrong_code`), `403` (`account_pending` for a request still waiting, `account_suspended`,
`signup_closed`, `invite_required`), `404`, and `429 too_many_requests` with a `Retry-After`
header. Creating accounts is limited per address (5 an hour) and overall (100 a day), whatever
the sign-up mode; signing in with a key or code
is limited per address (10 per 15 minutes), and making keys and codes per account
(`LIMITS` in `routes/accounts.js`). Rate-limit counters store a hash of the address, never the
address. The weekly job (`cleanup.js`) deletes expired sessions and codes and old counters
before the backup.

#### Friends

Roadmap Phase 7, step 1 (`server/src/routes/friends.js`, migration `0007_friends.sql`). Its route
list is at the top of that file.

- **Part 3: usernames, search, public/private, switches** (migration `0011_usernames_privacy.sql`,
  decided with the user). Friend codes are gone (`friend_code` emptied). Each account picks an
  `@username` (`accounts.username`, 3-20 of a-z 0-9 _ ., lower case, unique, a few reserved;
  rules in `server/src/usernames.js`). **Required since Phase 4** (decided with the user):
  `POST /v1/accounts` needs a free `username` (`400 username_required` / `invalid_username`,
  `409 username_taken`, checked before the email code is used up); `GET /v1/usernames/:name`
  (no sign-in, 300 an hour per address; signed in, your own counts as free) answers
  `{ username, available, reason: null | 'invalid' | 'reserved' | 'taken' }` for checking as you
  type; the account data (`accountJson`, sign-in replies, `GET /v1/account`) and every sync reply
  carry `username` (null = none yet). `PUT /v1/friends/username` changes it **once a day**
  (`429 username_change_wait`); the first pick, the same name and a refused one don't count.
  Accounts from before have to pick one: the app's `needsUsername` sends every page to the
  picker's `?screen=username`, which has nothing else on it. `GET /v1/friends/search?q=` finds **every**
  active account (public or private) by username prefix or display name anywhere, 20 at most,
  exact username first, never yourself or blocked accounts either way, 60 searches a minute; each
  result carries `relation` (none / requested / incoming / friends). The **share link** is
  `/u/<username>`: `index.js` redirects it to `/friends?add=<username>`, and the page asks
  `GET /v1/friends/people/:username`. `accounts.profile_public` (0 = private, the default): a
  request to a **public** profile makes you friends at once (they get a push); a private one
  waits for an answer; going public accepts everyone waiting. What friends see is one switch
  each (`share_watched`, `share_watchlist`, `share_lists`, `share_favorites`,
  `share_activity` = shows up in friends' feed, `share_titles` = shows up on title pages),
  set with `PUT /v1/friends/settings { profilePublic?, share? }`; `share_level` was carried
  over into them and is no longer read.
- **Requests** (`friend_requests`): sending to someone who already asked you makes you friends
  at once. Accept, decline, cancel. Up to 30 requests a day per account and 200 friends.
  **Friendships** are one row with the smaller account id first (`friendships`).
- **Blocking** (`blocks`) ends the friendship and any requests; the blocked account is told
  the account doesn't exist, either way, and blocked accounts don't find each other in search.
- **What friends see** (the switches above). `GET /v1/friends/:id/library` checks the
  friendship and the switches on every request (its reply's `shares` says which), reads `sync_records` with `json_extract` so D1
  does the work (watched episodes come back as one row per show with a count), and never
  includes preferences. `friend.about` is the about-me text (sync kind `about`), which every friend
  sees whatever the switches say (decided with the user); search results and share links don't have it.
- **A friend's timeline** (decided with the user): `GET /v1/friends/:id/timeline?offset=&limit=`
  (`TIMELINE_LIMIT` 200 a page; `next` is the next offset or null) lists their first watches and
  rewatches (`watched_movie`, `watched_episode`, `rewatch`) newest first, only when they have both
  `share_activity` and `share_watched` on (else `403 not_shared`, and the friend page hides the
  section). A rewatch carries `watch`, which watch of that movie or episode it is (2 for the first
  rewatch, counted from their other rewatch records), for the "Rewatch · 2×" pill. The app groups
  it per day like your own (`watchTimeline.js`) and shows their week card on the friend page.
- **Hearing about requests:** sync replies carry `friends: { incoming }` (banner on every device,
  `sync.js`'s `noteFriendRequests`), and the recipient's devices get a push of kind `friends`
  (`push_subscriptions.notify_friends`, Settings → Notifications → Friend requests, web only).
- **App:** `friends.html` (a share link's person, requests, choose a username, Find people
  (search as you type), Share your profile (a QR code of the link, drawn with the vendored
  `qrcode-generator` 1.4.4, the link, Copy, Share), friends, Blocked, a link to
  Settings → Privacy; on laptops it's the TopNav's **Friends** tab: the activity feed in the main
  column and all of that in a 380px side column) and `friend.html?id=` (numbers, then poster
  rows: watched shows, watched movies, favourites, Watchlist, lists, as shared; Remove friend
  and Block). **Settings → Privacy** (online accounts): Friends, Username, Private profile, and
  the six switches (`serverApi.js`'s `SHARE_SWITCHES`). Offline profiles are offered "Make this
  an online account".
- **Step 2** (no new setting: it all follows the share level, decided with the user;
  `everything` shares watching, favourites, the Watchlist and lists, `lists` only favourites and
  list additions):
  - `GET /v1/friends/title/:type/:id`: which friends watched (for a show: episodes watched and
    the furthest one, specials left out), favourited or saved a title. One correlated subquery
    per fact on `sync_records`' primary key; a show's episodes by key range
    (`"<show>:"` to `"<show>;"`). Shown on the detail page (`detail.js`'s
    `renderTitleFriends`: "Ana is on S3 · E4", tap for the list).
  - `GET /v1/friends/activity`: the last 30 days (`ACTIVITY_DAYS`), at most 100 items, by the
    records' own times (`watchedAt`/`favoritedAt`/`addedAt`, so an imported history isn't
    news), episodes grouped per friend, show and day. Migration `0008_friend_activity.sql` adds an
    index on `sync_records(account_id, updated_at)` for it. Shown on Home (Friends, the newest
    3) and `activity.html`, both through `friendActivity.js`.
  - **Taste match**, in the library reply (`tasteMatch`): watched titles (movies, and shows with
    any watched episode) in common ÷ √(mine × theirs), as a percentage; null until both have 3
    (`TASTE_MIN_TITLES`); plus up to 20 titles in common. On `friend.html`.
  - Sync replies' `friends` also carry `count`, kept as `account.friendCount`; pages ask about
    friends only when `serverApi.js`'s `canAskAboutFriends` says so (signed in, not pending, and
    a count that isn't 0).

#### The Stremio addon

What's played in Stremio is marked watched in Watchlog, for online accounts
(`server/src/routes/stremio.js`, migration `0017_stremio.sql`; the design and the spike's results are
in the "Watchlog Stremio addon: design" doc). Settings' **Stremio** section makes a personal addon
link and installs it in the Stremio app (`stremio://`) or Stremio Web; Stremio then calls the addon
with player events, which need no session (the secret in the address stands for the account).

| Route | Who | Does |
| --- | --- | --- |
| `GET /v1/account/stremio` | Settings | Connected?, the link (when `TOKEN_ENCRYPTION_KEY` keeps a copy), last heard from, the last 5 marked |
| `POST /v1/account/stremio` | Settings | Makes the link; a new one replaces the old |
| `PUT /v1/account/stremio { mode }` | Settings | How finished plays and ticks are marked: `auto`, `check` or `ask` |
| `DELETE /v1/account/stremio` | Settings | Disconnects |
| `GET /v1/account/stremio/items` | Home | The "From Stremio" items of the last 7 days |
| `POST /v1/account/stremio/items/:id { action }` | Home | `mark` (Always ask), `undo` (Check only) or `dismiss` |
| `GET /v1/stremio/<secret>/manifest.json` | Stremio | The addon: `catalog`, `player` and `library`, movies and series, `tt` ids, and the account's rows |
| `GET /v1/stremio/<secret>/player/...` | Stremio | A start, pause or stop |
| `GET /v1/stremio/<secret>/library/...` | Stremio | A tick (watched) or a library add; unticks and removals change nothing |
| `GET /v1/stremio/<secret>/catalog/<type>/<id>[/skip=N].json` | Stremio | A Watchlog row: Watchlist, Keep watching or a list |

`/v1/stremio/` answers any origin (`api.js`'s `OPEN_PREFIXES`). The rules: a stop at 90% or more
marks it watched (the same `watched_movie` / `watched_episode` records a device writes, through
`syncStore.js`, and the title leaves the Watchlist); less stays "in progress" with nothing written;
a play with no stop is judged on its last position after 6 quiet hours by the hourly cron
(`runStremioJobs`); something already watched gets a `rewatch` only if the play started in the
first 10%. IMDb ids become TMDB ids with TMDB's `/find`, once per title (`imdb_tmdb`), counted in
the proxy's daily total and paused by its switch; a finished play waits for the next hourly run when
TMDB can't be asked, for up to 3 days. Limits: 3,000 events a day per account, a play's row written
at most every 30 seconds (seeking sends bursts). Plays are deleted 14 days after they end.
Library events (migration `0018_stremio_library.sql`): ticked episodes are marked watched (never
a rewatch); a whole show ticked marks every aired episode (from `/tv/{id}`, no season requests); a
`libraryAdd` puts the title on the "Stremio" list, made the first time or reused by name. Events TMDB
can't be asked about wait in `stremio_library_events` for the hourly job, for up to 3 days.

Rows (`stremioCatalogs.js`): the manifest is built per account, with Watchlist movies and shows,
Keep watching, and a row per list and type, from `sync_records`. Each title needs an IMDb id, a name
and a poster: `stremioTitles.js`'s `titleDetails` asks TMDB once per title (shows again after a
day), at most 15 per request; titles not looked up yet appear on a later load. Stremio keeps the
manifest it got at install (its engine only upgrades official addons), so a new list needs the link
installed again, which replaces the addon in place.

How it's marked (migration `0019_stremio_modes.sql`): links made before the setting stay `auto`;
new connections start on `check`, which writes as before and also lists each play or tick in
`stremio_items` for Home's "From Stremio" section; `ask` lists plays and ticks without writing them
until Mark watched. Mark unwatched removes only the watches the item wrote (its `written` keys),
dated just after them so newest-wins keeps the removal. Library adds are written in every mode.
Items show for 7 days; the weekly cleanup deletes answered and older ones.

Stremio's old 4.4 Windows app never sends player events; Stremio Web and the current apps do.
Tests: `server/test/stremio.test.js`.

#### Email: signing in, and the day's allowance

Every online account has a **verified email** (roadmap Phase 3c), and it's how the account signs
in (decided with the user: codes replaced account keys, and with them "Lost your key?" recovery
and the admin page's "Email them a new key"). `server/src/email.js` sends through **Resend**
(decided with the user: Cloudflare's own sending is free only to addresses verified in the
Cloudflare account): plain-text emails, 6-digit codes (hashed in `email_codes`, 15 minutes,
5 tries). The address is stored with a hash for looking it up (`accounts.email_hash`, unique).

- **Sign-up:** the picker asks for the email with the name, `POST /v1/email-codes` sends a code,
  and `POST /v1/accounts` needs it.
- **Sign-in:** the picker's Sign in asks for the email (`POST /v1/sign-in/code`), then the code
  (`POST /v1/sessions`), with Send again counting down (see "Accounts API"). Losing every device
  is no longer a problem: signing in is the recovery. Devices that still held a key or a waiting
  recovery forget them (`serverApi.js`'s `forgetAccountKeys`).
- **The day's allowance** (decided with the user): Resend's free plan sends 100 a day
  (`EMAIL_LIMITS.perDay`). Every `sendEmail` names its kind (`EMAIL_KINDS`): `codes` (sign-up and
  sign-in codes and the notes sent instead of one) may use all 100; `requester` (answers to join
  requests, TMDB token emails), `owner` (the owner's alerts) and `account` (email-change codes and
  notices) stop at `othersPerDay` 70, so the last 30 are kept for people getting in. The count is
  `rate_limits` key `email:all` for the UTC day; a refused email isn't counted. When it reaches
  `warnAt` (70) the owner's devices with "Notify me" on get a push (`/admin.html#emails`). The
  admin page's **Emails** section shows the count, **Lift** (`PATCH /v1/admin/settings
  { emailOverride: true }`: the others may use all 100 until the next midnight UTC, setting
  `emailOverrideUntil`; Undo) and three switches (`emailCodes`, `emailRequester`, `emailOwner`,
  'on' | 'off'; `account` emails have none, so the "change it back" link always goes). Codes
  switched off answer `503 email_paused` (QR sign-in still works); the others are skipped
  quietly (`sendNotice`).
- **The owner's alert:** each request to join is emailed to the admins' own account emails, with
  the person's name, email and note and a link to the admin page (on top of the push).
- Migration `0006_recovery_email.sql` **deleted every account made before it**, the owner's
  included (decided with the user: they were all tests).

**Setup (once):**

1. Make a free account at resend.com. **Domains → Add domain**: `watchlogtracker.com`. Resend
   lists DNS records (DKIM, SPF, MX for bounces); add them in Cloudflare (domain → DNS), or use
   Resend's Cloudflare button. Wait until Resend shows the domain as verified.
2. **API Keys → Create**: permission **Sending access**, domain `watchlogtracker.com`.
3. In Cloudflare: Workers & Pages → watchlog → Settings → Variables and Secrets, **Production**
   tab, type **Secret**: `RESEND_API_KEY` = that key. Optionally a `EMAIL_FROM` var (default
   `Watchlog <no-reply@watchlogtracker.com>`). Previews have no key, so sign-up there answers
   "Emails can't be sent right now" unless the key is added on the Previews tab too.
4. Make your own account on the live site (the first account gets in whatever the sign-up mode),
   then put its id in `ADMIN_ACCOUNT_IDS` again: the old one was deleted.

Locally, `EMAIL_DEV_LOG=on` in `.dev.vars` logs every email (codes included) instead of sending.

#### Admin and sign-ups

The owner's **admin page** (`public/admin.html`, `admin.js`; roadmap Phase 8 part 1) runs on the
`/v1/admin/...` API (`server/src/routes/admin.js`). Its own route list is at the top of that file.

- **Who's the admin:** accounts whose id is in the `ADMIN_ACCOUNT_IDS` Worker secret
  (comma-separated). There's no admin password: being signed in to that account on a device is
  what opens the page there. The page shows a signed-in account its id if it isn't the admin,
  for copying into the secret. If the owner's account started out waiting for approval, opening
  the admin page activates it.
- **Cloudflare Access** guards the page and its API as a second lock (set up in the dashboard,
  nothing in the code): Zero Trust (free plan, team `watchlog`) → Access → Applications →
  **Watchlog admin**, a self-hosted application on `watchlogtracker.com` with paths `admin*`
  and `v1/admin*`, session 24 hours, policy **Owner only** (Allow, Include → Emails → the owner's
  address), login method One-time PIN (an emailed code). So opening the admin page asks for that
  code first; the API checks the admin account as before. Side effects: the admin page doesn't
  work inside the Android app (its requests come from `https://localhost` and can't carry the
  Access cookie), so use a browser; the join banner, push and email still reach every device.
  Another admin needs their email added to the policy as well as their id to `ADMIN_ACCOUNT_IDS`.
  Anything else (the app, `/v1/push/...`, sync) is outside Access. The service worker copes:
  a page Access blocks isn't cached.
- **Sign-up modes** (`server/src/settings.js`, changed on the admin page): `closed`,
  `invite` (an invite code is required), `approval` (the default: anyone can ask, and waits as
  `pending` until approved; an invite code skips the wait) and `open`. While there's no account
  at all, the first sign-up gets in whatever the mode, so the owner can make theirs.
- **Pending accounts** have a key and a session, but every route except `GET`/`DELETE
  /v1/account` and `DELETE /v1/session` answers `403 account_pending`. The app shows them a
  "Waiting for approval" screen. Declining deletes the account.
- **Invites** (decided with the user; migration `0015_invite_emails.sql`): made for a person,
  `POST /v1/admin/invites { name, email, days }`. The `XXXX-XXXX` code is emailed to them
  (`inviteEmail`, kind `requester`) with a link that opens Create account with their name, email
  and code filled in (in the `#fragment`, so it never reaches a server log; the picker drops it
  from the address bar), and is never in the reply. It works once, only with that address
  (`400 invite_other_email`), for 1 to 30 days (7 from the page). An email that already has an
  account gets nothing (`409 email_registered`), nor one with an unused invite
  (`409 invite_exists`). If the email can't be sent, the invite isn't kept. The code is stored
  hashed (to check it) and encrypted with `TOKEN_ENCRYPTION_KEY` (`tokenVault.js`, the invite
  id as additional data) so the owner can see it again while it's unused:
  `GET /v1/admin/invites/:id/code` (the page's Show) and `POST /v1/admin/invites/:id/send`
  (Send again, the same code, 5 a day per invite). Invites made before 0015 have no email or
  stored code: they work for anyone and can only be cancelled.
- **Users:** approve, decline, sign out every device, suspend (signed out everywhere, can't sign
  in), unsuspend, delete. Admin accounts can't be changed from the page. The page shows counts,
  never anyone's library. Approving or declining a request emails the person the answer
  (`requestApprovedEmail`/`requestDeclinedEmail`, sent in the background after the change, so a
  failed email doesn't undo it); deleting an account that was already in sends nothing.
- **Withdrawn requests** (decided with the user): someone waiting who withdraws (`DELETE
  /v1/account`) is deleted, and the owner gets a push and an email (`requestWithdrawnEmail`, kind
  `owner`). Asking to join lists them as "Withdrawn" for 7 days (`withdrawn` in `GET
  /v1/admin/users`), and Activity has it too, both from the audit log, which keeps only the name.
- **TMDB proxy:** an on/off switch and the daily cap (settings `tmdb_proxy`, `tmdb_daily_cap`),
  on top of the `TMDB_PROXY` var.
- **Audit log:** every admin action, shown under Activity.
- **Quick-access list** (`admin.js`'s `drawAdminNav`, decided with the user): every section
  in the page's order, a sticky column on laptops (below 1360px the side column moves under the
  main one, so the main column keeps room) and a sticky sideways row on phones, the section in
  view marked. `adminAlerts` puts a count on Asking to join, Feedback (new) and Server errors,
  and a mark on Usage (anything at 80%+), Emails (70+ today, or not set up), TMDB (paused or 80%
  of the cap) and Backups (none, or none in 8 days).
- **Usage** (`server/src/usage.js`, `GET /v1/admin/usage`, cached 10 minutes, `?fresh=1` for the
  page's Refresh): a meter per free-plan limit (`FREE_LIMITS`, days in UTC). Cloudflare's own
  numbers come from its GraphQL Analytics API in one request, with the `USAGE_API_TOKEN`
  secret: the Worker's requests, errors and CPU time (p50/p99) today
  (`workersInvocationsAdaptive`, script `WORKER_NAME` or `watchlog`), D1's rows read and written
  today (`d1AnalyticsAdaptiveGroups`, `BACKUP_DATABASE_ID`), and R2's Class A / Class B
  operations this month (`r2OperationsAdaptiveGroups`, sorted by `classifyR2Operations` from R2's
  pricing list). The account is `USAGE_ACCOUNT_ID`, else `BACKUP_ACCOUNT_ID`, else the token's
  only account. These are Cloudflare's analytics, a few minutes behind and partly sampled, not
  the bill. Without a token the section says what to add and still shows the database's size
  (D1 reports it with every query, `meta.size_after`), the backups' size (listing the bucket),
  and the app's own counters (TMDB proxy requests, emails) from `rate_limits`.
- **Server errors** (`server/src/errors.js`, table `error_log`, migration `0009_error_log.sql`):
  unexpected API errors (`api.js`), failed notifications, cleanups and backups (`index.js`) and
  notice emails that couldn't be sent (`sendNotice`), the newest 100 (`ERROR_LOG_KEEP`), shown
  under Usage with Clear (`DELETE /v1/admin/errors`). Recording never throws.
- **Feedback** (`server/src/routes/feedback.js`, table `feedback`, migration
  `0010_feedback.sql`): the Send feedback page (`feedback.html`) posts `POST /v1/feedback`
  `{ kind: 'bug' | 'idea', title, message, expected, email, details, turnstileToken }`. Anyone can
  send, offline profiles included; a signed-in sender's account is linked. Turnstile when it's on,
  the burst limit, 5 a day per address and 100 a day overall (`FEEDBACK_LIMITS`); `details` keeps
  only version, platform, browser, page and profile. Reports go only to the owner (decided with
  the user): the admin page's Feedback section (`GET /v1/admin/feedback`, `PATCH .../:id
  { status: new|planned|fixed|closed, note }`, `DELETE .../:id`; `#feedback` scrolls to it), and
  every **bug report** is emailed to the admins' account emails (`bugReportEmail`); ideas aren't.
- **Part 2: burst limits** (`auth.js`'s `BURST_LIMITS`), per minute on top of each route's own
  hourly/daily limits: 20 requests per address shared by every route anyone can call without
  signing in (`POST /v1/email-codes`, `/accounts`, `/sign-in/code`, `/sessions`, `/qr-logins`;
  `burstLimit`), 10 new accounts and 20 emails a minute in
  all, and 5 friend requests a minute per account.
- **Part 2: Turnstile** (`server/src/turnstile.js`): Cloudflare's bot check before the server
  emails a code (`POST /v1/email-codes` and `/v1/sign-in/code` take `turnstileToken`;
  `bot_check_needed` 400, `bot_check_failed` 403, `bot_check_unavailable` 503). Creating the
  account needs that emailed code, so it isn't checked again. On only when both
  `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set (`GET /v1/turnstile` → `{ siteKey }`, null
  when off), so tests, `wrangler dev` and previews without them skip it. The widget runs on
  `public/turnstile.html` (`scripts/turnstile-frame.js`), which the sign-in screens frame from the
  server (`serverApi.js`'s `passBotCheck`, only when a code is about to be sent): Turnstile needs a
  real domain name, and the Android app's pages come from `https://localhost`. The frame posts the
  token only to its own origin and `https://localhost`; the screen checks the message's origin and
  source. The Android app allows third-party cookies in its WebView for it (`MainActivity`, as
  Cloudflare asks). Locally, Cloudflare's test keys (site `1x00000000000000000000AA`, secret
  `1x0000000000000000000000000000000AA`; `2x00000000000000000000AB` always fails) work in
  `.dev.vars`.
- **The owner hears about requests:** each sync reply for the admin carries
  `admin: { pendingRequests }`, which the app shows as a "N people want to join" banner on any
  device. On top of that a Web Push notification goes to every device where the owner switched
  notifications on (the admin page's "Notify me on this device"; iPhone needs the app added to
  the Home Screen, iOS 16.4+; the Android app can't get Web Push).
- **Web Push** (`server/src/push.js`, `webpush.js`, roadmap Phase 6's foundation): VAPID
  (RFC 8292) and aes128gcm encryption (RFC 8291) with Web Crypto only; `push_subscriptions`
  rows belong to a session, so signing out removes them, and subscriptions push services report
  gone (404/410) are deleted. The service worker shows the notification and opens its `url`.

**Setup (once, Cloudflare dashboard → Workers & Pages → watchlog → Settings → Variables and
Secrets, Production tab, type Secret):**

1. Create your own online account on the live site first (the first account gets in without
   approval). Open `/admin.html`: it shows your account id. Add it as `ADMIN_ACCOUNT_IDS`.
2. For the bot check: Cloudflare dashboard → Turnstile → Add widget: name "Watchlog", hostname
   `watchlogtracker.com`, mode Managed. Add its site key as `TURNSTILE_SITE_KEY` and its secret
   key as `TURNSTILE_SECRET_KEY` (both as secrets, Production tab only, so deploys keep them and
   previews skip the check). Without both, nothing is checked.
3. For push notifications: run `node tools/make-vapid-keys.mjs` and add the two keys it prints
   as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. Keep them in a password manager: new keys
   break every existing subscription. Optionally `VAPID_SUBJECT` (an `https://` or `mailto:`
   contact address for push services; the repository's address by default).
4. For the Usage section's Cloudflare numbers: Cloudflare dashboard → My Profile → API Tokens →
   Create Token → Custom token, permission **Account · Account Analytics · Read**, your account
   only. Add it as `USAGE_API_TOKEN` (Production tab). It can only read analytics; keep it apart
   from `BACKUP_API_TOKEN`, which can change the database. Without it the section still shows
   sizes and the app's own counters.

To try it on this machine: `npx wrangler d1 migrations apply DB --local`, put
`ADMIN_ACCOUNT_IDS=...` (and VAPID keys) in a `.dev.vars` file (gitignored), and start the
`watchlog-worker` launch configuration.

#### Server notifications

The web app's notifications (roadmap Phase 6) are sent by the server: `server/src/notifications.js`,
run by an hourly Cron Trigger (`0 * * * *` in `wrangler.jsonc`, next to the Sunday backup).
The Android app keeps its own local notifications and never subscribes, so nothing arrives twice.

- **Who gets what:** each device's push subscription says which kinds it wants (Settings →
  Notifications in the web app; the admin page's switch is the sign-up requests kind), its
  time zone and the profile's region. The switches are per device, as in the Android app.
- **New episodes:** shows with any watched episode on the account, whose next episode airs
  today in the device's time zone, from 18:00. **Release reminders:** Watchlist movies released
  today in the device's region (cinemas first, else streaming), from 18:00. **Weekly recap:**
  Sundays from 19:00: the week's watched episodes and movies with their watch time, and how many
  tracked shows have an episode in the next 7 days.
- **Limits per run** (the free plan: 50 outside requests, 10 ms CPU): at most 15 titles are
  refreshed from TMDB (`tmdb_titles`, oldest first, with the owner's `TMDB_TOKEN`, counted in
  the TMDB daily cap and paused by the admin page's TMDB switch) and at most 30 notifications
  sent; anything left goes out an hour later. `push_log` stops repeats.
- **Setup:** nothing new beyond the VAPID keys (above) and `TMDB_TOKEN`.
- **Try it locally:** with VAPID keys in `.dev.vars`, the `watchlog-worker` launch configuration
  (it passes `--test-scheduled`), then open `http://localhost:8787/__scheduled?cron=0+*+*+*+*`;
  the result is logged as `Notifications {...}`.

#### Sync API

`POST /v1/sync` (`server/src/routes/sync.js`, signed in) both sends a device's changes and returns
everything changed since that device last asked:

```
request:  { since: <cursor, 0 the first time>, changes: [{ kind, key, data, deleted, updatedAt }] }
response: { cursor, changes: [...same shape...], more, accepted, serverTime }
```

- Every record of every account is one row of `sync_records` (migration `0003_sync.sql`), keyed by
  account, `kind` (`watched_movie`, `watched_episode`, `rewatch`, `favorite`, `list`, `list_item`, `prefs`,
  `about`) and
  `key`. A deletion stays as a tombstone (`deleted: true`, `data: null`) so devices that were offline
  still hear about it.
- **Newest wins** per record: a change is stored only if its `updatedAt` is later than the stored
  one. `updatedAt` comes from the device's clock, capped at the server's clock plus 5 minutes, so
  a device whose clock runs ahead can't win every argument.
- **Order:** each stored change gets the account's next `seq` (`accounts.sync_seq`, reserved
  atomically per request). A device keeps the highest `seq` it has seen as its cursor and asks for
  everything after it. Its own changes come back too; applying them again changes nothing.
- **Pieces:** at most 200 changes per request (128 KB) and 500 per reply; `more: true` means ask
  again with the new cursor. That keeps each request well inside the 10 ms CPU limit.
- Limited to 600 requests per account per hour. Deleting an account deletes its records.

#### The TMDB proxy

Online accounts don't need a TMDB token of their own: the app sends their TMDB requests to
`GET /v1/tmdb/<path>?<query>` (`server/src/routes/tmdb.js`), and the Worker asks TMDB with the
owner's token. Offline profiles still call TMDB directly with their own token.

- The token is the Worker secret **`TMDB_TOKEN`** (TMDB's long API Read Access Token). It's never
  in the repository or the app. Set it in the dashboard: the Worker → **Settings → Variables and
  secrets**, on the **Production** tab and the **Previews Base** tab (type *Secret*). Previews
  copy Previews Base when they're created, so a preview that already exists needs it on its own
  Settings page. Or: `npx wrangler secret put TMDB_TOKEN` and
  `npx wrangler preview base-config secret put TMDB_TOKEN`. Without it the proxy answers
  `503 tmdb_unavailable`.
- **An account can be made to use its own token** (decided with the user): the admin page's
  "Approve, own token needed", or Manage → "Require their own TMDB token" (`accounts.tmdb_mode`
  `own`, migration 0013). The proxy refuses it (`403 own_token_required`), the app asks for
  the token once (the picker's tmdb-token screen) and calls TMDB directly with it, and the token
  is saved to the account encrypted (`server/src/tokenVault.js`: AES-GCM, the account id as
  additional data) so the account's other devices fetch it. The key is the Worker secret
  **`TOKEN_ENCRYPTION_KEY`**: 32 random bytes in base64
  (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), a different
  value on the **Production** and **Previews Base** tabs, kept in the owner's password manager
  and never changed (losing it only means those people type their token again). Without it,
  saving a token answers `503 token_storage_unavailable`. Locally, put a throwaway one in
  `.dev.vars`.
- Signed-in accounts only, `GET` only, and only read-only TMDB paths (`authentication`,
  `account`, `list`, `session`, `guest_session` are refused).
- Limits per day (`TMDB_LIMITS`): 5,000 requests per account and 40,000 overall. The overall cap
  also keeps TMDB traffic from using up the Worker's free 100,000 requests a day. They're D1
  counters: two small writes per request.
- `TMDB_PROXY` (a `wrangler.jsonc` var, `"on"`) set to `"off"` pauses it (`503 tmdb_paused`).
- Answers go into Cloudflare's edge cache for a while (a day for configuration and genres, 6 hours
  for a title's details, 10 minutes for searches, 30 minutes otherwise). Cloudflare's docs don't
  promise the Cache API on `workers.dev`, but it works there (checked: a repeated request comes
  back with `X-Watchlog-Cache: hit`). The cache is per data centre.
- Sign-up is open for now, so anyone who finds the API could make an account and use the proxy
  within those limits. Decided with the user: switch to invite-only before online accounts are
  shown to everyone.

#### Accounts in the app

`public/scripts/serverApi.js` makes the app's requests to the API above, and the profile picker
and Settings use it: create an account, sign in with an email code or a QR code scanned by a
signed-in phone, scan another device's QR, see and sign out devices, sign out, delete the account. An online profile
is an ordinary profile with an `account` on it; its library is in its own IndexedDB like any profile's,
and `sync.js` keeps it the same on every signed-in device (below). Online profiles get movie and show information through the TMDB proxy
above, so creating an account, or signing in on a new device, asks for no token. Signing out (or
deleting the account) asks whether to keep a copy on the device, which then needs its own TMDB
token to work offline, or remove it. A kept copy is a separate offline profile from then on:
signing in again makes a new profile that starts from what's on the account, and nothing done in
the copy reaches it.

Online accounts are shown to everyone; who can make one is the admin page's sign-up mode (above).
The create screen asks for what that mode needs (an invite code, or a note for the owner), and a
request waits on a "Waiting for approval" screen (`login.html?screen=waiting`) that
every page sends a waiting profile to (`auth.js`). The web app calls the
server on its own address; the Android app calls production; setting
`localStorage.watchlog_server_url` points either at another server (it must allow the page's
origin, see CORS above).

#### Sync in the app

`public/scripts/sync.js` (loaded after `serverApi.js` on every page with `localApi.js`) uses the
Sync API above. Only profiles with an account sync; offline profiles record nothing.

- **Recording:** every `localApi.js` route that writes calls `recordSyncChanges(db, records)`,
  which puts the change in the profile's `sync_outbox` store (database v5), one row per record
  (`<kind>|<key>`), so a record changed twice is sent once. Settings records the synced
  preferences (theme, accent, region, language) with `recordPrefsChange`.
- **Lists** have a `syncId` (v5 gives existing lists one; the Watchlist is `watchlist` on every
  device). Pages keep using the local list numbers; list items travel as
  `<list sync id>:<movie|tv>:<id>`.
- **Syncing** (`syncNow`): sends up to 200 waiting changes (and at most 100 KB), applies what
  comes back, removes what was sent from the outbox, and repeats until both sides are through.
  An incoming change is skipped when this device has a newer one waiting (newest wins, as on the
  server). The cursor, the last sync time and the last error are in the `sync_state` store.
- **First sync** of a profile on an account (after "Make this an online account", or signing in
  on a new device, where the library starts empty): the whole library is queued, each record with
  its own time (when it was watched, added, favourited), so newer changes on the account still win.
  Preferences go with the oldest possible time, so an account that has some keeps them.
- **Clock:** changes are stamped with the server's time, not the device's. Each reply carries
  `serverTime`, and the device keeps the difference from its own clock (`sync_state`), so a phone
  whose clock is behind still has its latest change win.
- **Same-named lists** from two devices: the newer one (by `createdAt`, then sync id) is renamed
  "Name (2)" and the rename synced, so every device ends up with the same names.
- **Reset all data** on an online profile records a deletion for every record; Settings syncs
  before (to know everything the account has) and after.
- **When:** shortly after each page load (skipped if a sync finished in the last 10 seconds and
  nothing is waiting), 2 seconds after a change, when the connection comes back, when the app
  comes back to the screen, and Settings' "Sync now" (the Sync row shows the status). One sync at
  a time per page, and per profile across tabs (`navigator.locks`). When changes arrive after the
  page was drawn, the page reloads itself if the person hasn't touched it yet (at most once every
  15 seconds); otherwise a notice offers to refresh, so nothing moves under their finger.
- **Backups:** online profiles don't auto-back up on Android any more; the account has their
  library. Offline profiles keep the weekly file. Export data works for both.

To try two devices in one browser: two profiles signed in to the same account are two devices,
each with its own database. `npx wrangler d1 migrations apply DB --local` and the
`watchlog-worker` launch configuration (`wrangler dev --local`) run the whole thing on this
machine, with a local database (TMDB requests fail there: no token).

#### Server database

A [D1](https://developers.cloudflare.com/d1/) database (SQLite), bound as `DB`. Production uses
`watchlog`; previews use `watchlog-preview`, so trying a pull request never touches real data.
Both are named in `wrangler.jsonc`, and the preview one also in `wrangler.preview-db.jsonc`
(used to apply migrations to it); `tests/server-config.test.js` checks they match.

- **Changing the database structure:** add a numbered file to `server/migrations/`
  (`0002_accounts.sql`, ...). Every deploy applies the new ones before the code goes live, and D1
  records what's applied in its `d1_migrations` table. Never edit a migration that has already
  been applied: add another one.
- **Backups:** D1's [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) can
  restore the database to any minute of the last 7 days. On top of that, every Sunday at 03:00 UTC
  the Worker's Cron Trigger copies the whole database to the R2 bucket `BACKUPS`
  (`server/src/backup.js`), keeping the newest 5. The new copy is written before old ones are
  deleted. Crons don't run in previews.
  - **How:** the Worker asks D1 to export the database (the same export `wrangler d1 export`
    uses), waits for it, and streams the finished file into R2 as `d1/watchlog-<time>.sql`.
    Cloudflare builds the file, so the run uses almost none of the free plan's 10 ms of CPU per
    Cron run, however big the database gets. While it exports, D1 holds other requests (seconds
    at this size): the app saves everything on the device first and syncs it afterwards, so
    nothing is lost.
  - **Setup (once):** in the Cloudflare dashboard, My Profile → API Tokens → Create Token →
    Custom token, with the permission **Account · D1 · Edit**, for your account only. Add it to
    the `watchlog` Worker as a secret named `BACKUP_API_TOKEN` (Settings → Variables and
    Secrets, **Production** only; previews don't back up). `BACKUP_DATABASE_ID` is already in
    `wrangler.jsonc` (a test keeps it equal to the production database). Also add your account
    id (the long id in the dashboard's address) as a second **secret**, `BACKUP_ACCOUNT_ID`.
    It's needed: a token with only the D1 permission can't list accounts, so without it the
    backup can't find the database's account (the first real Sunday failed exactly so). Make it a
    secret, not a plain variable: every deploy replaces the plain variables with the ones in
    `wrangler.jsonc`, and the account id stays out of this public repository.
  - **Checking it:** the admin page's **Backups → Back up now** (`POST /v1/admin/backup`, at most 6
    an hour) runs the same backup straight away and says how it went.
  - **Without the token, or when the export fails,** it still backs up, the old way: the Worker
    builds a JSON copy itself (`d1/watchlog-<time>.json`), which a big database will make it run
    out of CPU on. The log (and Back up now) then says why the export didn't work.
- **Restoring a weekly copy:** download it from the R2 bucket in the dashboard. A `.sql` copy
  loads as it is: `npx wrangler d1 execute watchlog --remote --file <file>.sql`. A `.json` copy
  (made without the token) first needs `node tools/backup-to-sql.js <file>.json > restore.sql`.
  Either goes into an empty database (a new one, or after dropping the tables). For anything within the last week, Time Travel is simpler:
  `npx wrangler d1 time-travel restore watchlog --timestamp <time>`.

#### Server tests

`npm run test:server` runs `server/test/`. The database there is real SQLite (`node:sqlite`,
which needs **Node 22.5+**, so these tests are separate from `npm test`) with the migrations
applied the way Wrangler does; R2 and the static files are small in-memory stand-ins. CI runs
both suites in the one `test` check.

### Testing on iPhone without a Mac

Safari's developer tools on an iPhone need a Mac. Instead: Playwright's WebKit browser (the same
engine as Safari) runs on Windows, and most layout and storage problems show up there; anything
else, try on the phone with a branch's preview deploy.

## Tests

```bash
npm test
```

This runs the Node test suite in `tests/` with Node's built-in test runner. `tests/harness.js`
loads the app's real data-layer scripts into a sandbox that stands in for one page: an in-memory
IndexedDB (`fake-indexeddb`), `localStorage`, a fake TMDB server, and fakes of the Capacitor
plugins. The tests then call the same `/api/...` routes the pages use. They cover watch
tracking, show statuses, the schedule, stats, recommendations, caching and retries, backups and
auto-backups, notification scheduling and the background-check sync, TMDB key validation, online
accounts and sync (`tests/sync.test.js`: two devices against an in-memory stand-in for the
server), and the web app's offline file list, manifest and backup reminder.
Page and UI code isn't covered by tests; check it in a browser.

GitHub Actions (`.github/workflows/tests.yml`) runs the same `npm test` on Node 18 for every pull
request and every push to `main`.

## Working on the repository

- **`main` is always releasable.** Android releases are built from it, and once the web version is
  hosted (see [ROADMAP.md](ROADMAP.md)), every push to `main` deploys the website. Make changes on a
  short-lived branch and merge them with a pull request, after the tests pass.
- **Never force-push or rebase `main`.** `versionCode` is the commit count, so rewriting history
  can lower it, and Android then refuses to install the next APK as an update. Squash-merging pull
  requests is fine: each one adds a commit, so the count still only goes up.
- **Large features land in small pieces**, each leaving the app working. Hide an unfinished
  feature behind a switch rather than keeping a branch open for weeks.
- **Secrets never go in the repository.** The release signing file lives outside it (see
  [Signing](#signing)); the planned Cloudflare Worker's local secrets go in `.dev.vars`, which is
  ignored.
- What's planned next, and the decisions behind it, is in [ROADMAP.md](ROADMAP.md).

## Publishing a release

The README's download link points at
`https://github.com/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases/latest/download/Watchlog.apk`,
so every release must attach the APK under exactly the name **`Watchlog.apk`**.

1. Commit and push everything (the version number comes from the commit count).
2. Build the signed release APK (see [Build](#build)), and note its version. `versionName` is
   `3.<commit count>`.
3. Write what changed in a notes file, then add the update steps from
   [release-update-steps.md](release-update-steps.md) to the end, so every release page says how
   to install it. The tag must be `v3.<N>`: the app's update check reads it. The notes start
   with the short part the update pop-up shows (decided with the user), then anything longer:

   ```markdown
   Importance: optional        (or recommended, important, required)

   ## New features
   - One short line per feature, no how-to

   ## Fixes
   - One short line per fix

   ## More about this release   (any other heading: release page and What's new only)
   ```

   Leave out a list that would be empty. **Required** forces everyone on an older version to
   update before using the app (unless their phone is offline), so use it only when older
   versions would break, e.g. a server change they can't handle.
4. Copy the APK to `Watchlog.apk` and create the release, tagged with that version:

   ```bash
   cp android/app/build/outputs/apk/release/app-release.apk Watchlog.apk
   cat notes.md docs/release-update-steps.md > release-notes.md
   gh release create v3.<N> Watchlog.apk --title "Watchlog 3.<N>" --notes-file release-notes.md
   ```

Users then download the new APK and install it over the old one; their data is kept.

**Update pop-up.** The Android app checks for a new release by itself (`public/scripts/appUpdate.js`):
every time the app is opened (decided with the user: started, the first page of the WebView's
session, sessionStorage `watchlog_app_update_session`; or back from the background,
`visibilitychange`), a few seconds in, it asks GitHub's
`/repos/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases?per_page=20` (no token; the
unauthenticated limit is 60 an hour per address). Opens within a minute of the last ask
(`UPDATE_OPEN_GAP_MS`) and moving between pages reuse the saved answer; a session left on screen
still asks once a day. It compares the
tag with the installed `versionName` (`WatchlogBackgroundPlugin.getAppInfo`). When the release is
newer it shows **Update available**, "Watchlog 3.<N> · Important update", then the notes'
**New features** and **Fixes** lists (`releaseSummary`; older notes without them show their first
lines), **Later** and **Update**. The label (`releaseImportance`; none = optional) is the
strongest of every release newer than the installed one (`updateImportance`), so skipping a
required version still forces the update. **Later** puts off an optional update until a newer
version (`snoozedTag`) and a recommended or important one for a day (`snoozedUntil`). A
**required** update says **Update required**, has no Later, can't be tapped away, shows at once on
every page (`knownRequiredUpdate`), and offers Try again / Open release page if the download
fails; while the phone is offline it isn't shown (and an open one lets go), and it comes back on
the `online` event. What's new (`news.js`) shows the label as a pill beside each version. The web app never checks: it always runs
the newest deploy. State is in localStorage `watchlog_app_update`. Tests: `tests/appUpdate.test.js`.

**Updating from the app.** Update downloads and installs the new version without the browser, so
nothing is left in the phone's Downloads folder (`installAppUpdate` in `appUpdate.js`,
`AppUpdater.java` behind `WatchlogBackgroundPlugin`):

1. `getUpdateSupport` says whether this Android can do it (7 or newer) and whether Watchlog is
   allowed under "Install unknown apps". If not allowed, the dialog explains and opens that
   settings screen; coming back with it allowed starts the download. Nothing is downloaded or
   snoozed before that, because Android may restart the app when the switch is turned on.
2. `downloadUpdate` fetches the release's `Watchlog.apk` asset into the app's private cache
   (`cache/updates/`), only from this repository's releases, sending `updateProgress` events. The
   file must match the SHA-256 GitHub lists for the asset, be this app, have the release's version
   and not be older than the installed one. Android refuses one signed with a different key.
3. `installUpdate` opens Android's installer on it through the FileProvider (permission
   `REQUEST_INSTALL_PACKAGES`). The person confirms there.
4. Every app start empties `cache/updates/` (the plugin's `load()`): the start after the update,
   or after a cancelled install or download.

If anything fails, the dialog offers the release page instead. So the tag, the APK's `versionName`
and the asset name `Watchlog.apk` must agree on every release.

To try it without publishing a release: build with `versionName` temporarily set below the latest
release but `versionCode` equal to the latest release's (Android accepts an equal code, never a
lower one), signed with the release key, and install it with `adb install -r`. Put `versionName`
back afterwards.

## Project structure

```
public/            the whole app: loaded into Capacitor's WebView, and published as the web app
  *.html           one page per screen (main, movies, shows, detail, episodes, person,
                   airing-soon, stats, lists, bookmarks (the Watchlist), media-list (every
                   "See all"), search, profile, settings, licences, login)
  scripts/         localApi.js (the fetch shim / local "server"), localDb.js (IndexedDB),
                   profiles.js, standardItem.js (shared item shape), media.js (shared UI
                   components), browse.js (Movies/Shows filter & sort), theme.js (theme and
                   accent, applied before paint), backup.js,
                   autoBackup.js, notifications.js, pwa.js (web app setup), one script per
                   page, vendor/ (Capacitor core and plugins as plain scripts)
  sw.js            the web app's service worker (offline)
  manifest.webmanifest, images/   the web app's name and icons
  styles/          tokens.css (design tokens), style.css (components and screens)
android/           Capacitor's native Android project. Hand-written parts: MainActivity.java,
                   WatchlogBackgroundPlugin.java, EpisodeCheckWorker.java, app/build.gradle
                   (versioning and signing), the launcher and notification icons
tests/             Node test suite (npm test)
server/            the Worker's server code: src/ (index.js, api.js, backup.js), migrations/
                   (database changes), test/ (npm run test:server)
tools/             write-web-version.js (version.json for the web deploy), backup-to-sql.js
                   (restores a weekly database copy)
docs/              this guide, design/ (the design system's tokens.json and reference
                   component CSS), screenshots/, icons/ (Material Symbols reference SVGs and
                   the app icon artwork)
CLAUDE.md          detailed architecture reference
```

## History

This repository was split off from
[Movie-and-Show-tracker-Website](https://github.com/EasyBuster200/Movie-and-Show-tracker-Website),
a server-backed multi-user website (Express + SQLite), at the commit that rebuilt it as this
local-first Android app. The earlier server version is still in this repository's git history.
Until 3.0 the Android application id was `com.tvtimeclone.app`, the app's earlier working name;
3.0 changed it once to `com.watchlogtracker.app` (a new install beside the old app), and it
must never change again. Backups since 3.0 say `watchlog` (older `tvtimeclone` files still
import). The `tvtc` storage names on devices keep the old name, because changing them would
touch data already stored there.
