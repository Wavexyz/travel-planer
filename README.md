# Travel planner

Create a trip in your browser with no account, AI subscription or API key. Start with empty
days, import a JSON trip or open the Japan sample. Sign in to sync across devices. AI generation,
the assistant and Google services are optional.

## Start it

Use a current Node.js release (22+ recommended). From the project root run

```bash
npm ci
npm start
```

The site opens at <http://127.0.0.1:4173>. Use `npm start -- --no-open` to skip opening a browser.
Keep the same host and port to see trips saved in this browser. The Node server initializes
embedded PostgreSQL (PGlite) in `.trip-data/` for single-process development. Keep this directory
private and back it up. Set `DATA_DIR` to move local storage or `DATABASE_URL` to connect to PostgreSQL.

Configuration comes from the process environment. For local overrides, copy [.env.example](.env.example)
to `.env` and run `node --env-file=.env server.mjs --no-open` on Node 22+. Keep credentials out of Git.

## Accounts and sync

1. Select **Sign in**, enter a username and a unique password of at least 12 characters, then
   choose **Create account**. Save the password securely. There is no recovery flow yet.
2. Select **Copy local trips** in the account dialog and confirm to include existing trips,
   notes and traveller preferences. The originals stay in this browser. A second copy skips
   IDs already in the account. Use JSON export and import to create a separate copy.
3. Sign in on another device at the same site. Open the account button for sync status,
   **Sync now**, hosted usage and sign-out. New trips and edits made while signed in sync automatically.
4. The planner checks for changes on focus, reconnection and every 30 seconds while visible.
   Use **Reload trips** when another device changes the open trip. For conflicting edits, choose
   **Save my changes as a separate trip** to keep both versions. A stale deletion can be cancelled.

The open page queues unsent changes in browser storage and retries on reconnect or the next sign-in.
Wait for **Synced** before clearing site data. An initial account load requires connectivity.
Each account can keep 100 active trips, up to about 5 MB each, subject to browser storage limits.
Signing out returns to guest trips and clears that account's saved personal keys and chat on this browser.

## Plan a trip without keys

1. Choose **Create a trip**, enter the destination, check the local time zone and select 1–30 days.
2. Use **Add activity** on a day or select free time in the calendar. Enter a place by name,
   choose an existing one, or leave it blank. Activities support notes, a web link, a category,
   a travel mode, all-day scheduling and a lock that prevents assistant edits.
3. Click **Edit** or a calendar block to change or delete any activity. On desktop, drag a row
   onto another itinerary day to keep the original time. Drag a timed calendar block to change
   day and time in 15-minute steps while keeping its duration. On phones use the day and time fields.
4. Open **Wishlist** to search the trip catalogue by place or city, save ideas and schedule them.
   Use **Pin on map** in the activity editor to set a location, then save. The keyless **Map**
   uses Leaflet with approximate city centers and manual pins. Names shared by several cities
   may match the wrong one. Individual stops can also be opened in Google Maps.
5. Use **Copy day** to copy activities to an existing day. The **Trips** menu lets you rename,
   resize, shift or duplicate the trip. Moving the start date keeps activities on their day numbers.
   Shortening removes trailing days after confirmation.
6. Use the undo and redo arrows or Ctrl/Command+Z and Ctrl/Command+Shift+Z. History covers the last
   30 edits in the open trip and resets when you reload or switch trips.

Timed activities must start and end on the same day without overlapping. All-day items are exempt.
The planner checks dates, references, activity IDs and time ranges. Travel feasibility, opening
hours and availability still need independent confirmation.

**Backups.** Choose **Trips → Export JSON** to save the current trip, including your profile,
preferences, notes, links and wishlist. Keep the file private. API keys, chat and undo history
are excluded. **Import JSON** accepts a trip object up to 5 MB and creates a separate trip.
Browser storage capacity may be smaller. Clearing site data removes local trips.

## Hosted AI

Set `AI_API_KEY` on the server and restart it. In production also set `AI_ACCOUNT_IDS` to a
comma-separated list of account UUIDs shown in the account dialog. Production defaults to
no grants. Development defaults to all accounts. An explicit `*` grants every account access,
including new registrations. There is no checkout or paid subscription verification yet.

| AI_PROVIDER | Default AI_MODEL | Endpoint |
|---|---|---|
| `deepseek` (default) | `deepseek-flash` | DeepSeek Chat Completions |
| `openai` | `gpt-4.1-mini` | OpenAI Chat Completions |
| `compatible` | Set `AI_MODEL` | Set `AI_ENDPOINT` to a full HTTPS Chat Completions URL. Localhost also accepts HTTP. |

Choose a model supporting JSON object responses, system messages and SSE chat with usage reporting.
Eligible travellers select **AI settings → Hosted AI → Save** on each device. Hosted requests send
questionnaire answers, relevant trip details and conversation context through the server to the
configured provider. There is no automatic switch between personal and hosted inference.
Personal DeepSeek keys use the API directly. Connecting a consumer AI subscription via OAuth
is outside this release.

The server reserves one request before each provider call. Defaults are 30 requests per account
(`AI_DAILY_REQUESTS`) and 300 across the service (`AI_GLOBAL_DAILY_REQUESTS`), resetting at midnight
UTC. Failed and cancelled provider calls consume their reservation. The API also limits each account
to 15 calls a minute, 128 KiB per request, and up to 2,400 output tokens for chat, 6,000 for an
outline or 8,000 for a day batch. Usage records include completed calls and provider-reported tokens.
Request limits do not guarantee a dollar budget. Configure spending controls at the provider too.

## Optional personal keys

Open **Keys & settings** (the gear in the top bar, or on the start screen). Both keys are stored in
this browser's `localStorage` and sent only to their own service.

| Key | Used for | Where to get it |
|---|---|---|
| **DeepSeek** | Generating itineraries and the trip assistant | [platform.deepseek.com](https://platform.deepseek.com/api_keys) |
| **Google Maps Platform** | Map, place search, photos, ratings, reviews, routes | [Google Cloud console](https://console.cloud.google.com/google/maps-apis/credentials) |

For the Google key, enable these three APIs on the project:

- **Maps JavaScript API** — the map
- **Places API (New)** — finding each place, its photos, rating and reviews
- **Routes API** — walking, driving and public-transport routes and times

Then restrict the key to your site's address (HTTP referrers, e.g. `http://127.0.0.1:4173/*` and
your production domain), because it is used from the browser. The **Map ID** is optional; without
one the app uses Google's `DEMO_MAP_ID`. For a custom map style, create a Map ID in the console.

## How a trip is generated

1. **Questions** — destination, dates, arrival/departure, who is travelling, interests, pace,
   walking, transport, accommodation, budget, diet, must-dos and things to avoid.
2. **Outline** — route, hotels, a title and purpose for each day, and the day's
   highlights.
3. **Days** (three days per call, in parallel) — timed items, meals, travel modes,
   rain plans, alternatives and watch-outs.
4. **Validation** rejects incomplete days and conflicting times before place lookups.
5. **Places** runs when a Google key is present. Each search is biased toward the planned city.

The planner reads [skills/itinerary.md](skills/itinerary.md) for itinerary instructions.
The JSON format is defined in `assets/generator.js`.

## What is stored where

| Data | Storage |
|---|---|
| Guest trips | Browser local storage until deleted |
| Signed-in trips including preferences, notes, coordinates and wishlist | PostgreSQL, with local copies of pending writes. Deletions retain a revision marker without the trip document. |
| Accounts and sessions | Salted scrypt password hashes and session token digests in PostgreSQL. The browser holds a 30-day HttpOnly cookie. |
| Hosted usage and request limits | Daily aggregate counters and short-lived rate limit records in PostgreSQL |
| Personal keys and chat history | Browser local storage, separate for each account and guest |
| Google place details and routes | Browser session storage |

Opening the keyless map sends tile requests for the viewed area to the tile host. City matching uses
a bundled list. When Google is configured, the browser requests place details and photos as rows
enter view. Review provider terms, retention and attribution before public deployment.

## Cost

With a Google key configured, the app can make billable requests for the following operations.

- Generating a trip: one Places Text Search per place (typically 40–120 per trip).
- Viewing a trip: one Place Details request per place shown and one Place Photo request per photo
  shown, once per session. Opening a place panel adds a details request with reviews.
- Map: one map load per page view; one Routes request per leg the first time a day is shown in a
  session.

AI generation typically uses one outline call plus one call per three days. Each assistant question
uses one chat call. For example, generating an 18-day trip takes seven requests.

## Using the app

- **Trips menu** (top left) — switch between saved trips, start a new one, add the sample, delete.
- **Itinerary** — all days with times, places, ratings, plan B, budget notes and warnings. Click
  any place for photos, reviews and the days it appears on.
- **Calendar** — one week at a time (one day on phones). Drag across a free time, or use
  **Plan a time**, to add an activity or ask the connected assistant for a suggestion.
- **Map** — whole trip (one pin per base, with the legs between them) or one day (numbered stops
  with walking, transit, bus, taxi or flight routes).
- **Assistant** — ask anything, or ask for changes (“move the museum to the morning”, “drop
  lunch on Day 3”). It replies with a **Proposed changes** card; nothing changes until you press
  **Apply changes**.
- **Print** — the full itinerary, all days expanded.
- **Deep links** — `#day-3`, `#calendar`, `#map`, `#place-<id>`.

## Tests

Run `npm test` for planner, API and simulated two-device tests. These use isolated PGlite
databases, loopback HTTP, jsdom and a mock AI endpoint. No provider credentials are required.
Set `TEST_DATABASE_URL` to exercise the API against a separate PostgreSQL test database.
The test role must be able to create and drop a temporary schema.

## Files

```
index.html            page shell: trip page, questionnaire, dialogs
assets/app.css        all styles, including dark mode and print
assets/google.js      Google key, Maps JS loader, Places search/details/photos (session cache)
assets/settings.js    the Keys & settings dialog
assets/boot.js        loads the session and initializes the planner
assets/trips.js       guest trip storage
assets/cloud.js       accounts, migration, sync and conflict handling
assets/inference.js   personal and hosted AI request interface
assets/maps.js        keyless map and manual activity pins
assets/routing.js     Google Routes API: legs, geometry and times (session cache)
assets/planner.js     trip validation, changes, history and import rules
assets/editor.js      manual trip and activity dialogs, wishlist and JSON transfer
assets/app.js         itinerary, calendar, map, place panels, slot selection
assets/assistant.js   streaming chat, slot planner, plan and change cards
assets/generator.js   questionnaire answers → trip (AI + optional Google Places)
assets/onboarding.js  start screen, questionnaire, generation progress, Trips menu
skills/itinerary.md   the itinerary-generation skill (replace with your own)
samples/              the Japan in Autumn sample trip
icons/                walk, train, bus, taxi and flight route badges
server.mjs            HTTP server for public assets and the API
backend/api.mjs       trip endpoints, map data and request handling
backend/auth.mjs      passwords and sessions
backend/database.mjs  PostgreSQL and PGlite adapters
backend/schema.sql    database initialization
backend/inference.mjs hosted providers, streaming and usage limits
```

## Trip format

A trip is one JSON object (see `samples/japan-in-autumn.json`):

- `meta` — `title`, `emoji`, `version`, `start`, `end`, `days`, `nights`, `budget`, `budgetNote`,
  `route`, `routeLine`, `timeZone`.
- `profile` — the traveller's answers as text; the assistant reads it.
- `places` — keyed by id: `name`, `kind` (`sight`, `nature`, `food`, `hotel`, `shop`,
  `transport`, `city`), `city` (a city place id), `lat`, `lng`, `placeId` (Google).
- `wishlist` — optional list of saved place IDs.
- `days` — `d`, `date`, `tz`, `title`, `city`, `stay`, `purpose`, `items`, `planB`, `alts`,
  `spend`, `watch`. Each item has `s`/`e` (start/end), `t` (title), optional `p` (place id),
  `n` (note), `c` (kind), `k` (label such as “Sit-down”), `mode` (how you get there), `allDay`, `sid` (activity ID), `link`, `locked` and `pin` ([latitude, longitude]).
- `plan` — markdown summary for the assistant.

Place mentions in markdown use `{{place-id}}`; the page turns them into chips.

## Deploying

Run `npm ci --omit=dev` and `npm start` with `NODE_ENV=production`, an HTTPS `APP_ORIGIN`
such as `https://planner.example.com` and a private `DATABASE_URL`. Use a dedicated database
and a role allowed to initialize the schema. Changing the database connection leaves existing
data in the previous database. Set up backups before accepting user trips.

Serve the Node process at the site root behind an HTTPS proxy. Bind `HOST=0.0.0.0` only when
needed by the deployment network. Keep the backend port private. Forward cookies, Origin and
client headers, allow trip uploads up to 5 MB plus JSON overhead, and disable buffering for
`/api/ai` with a timeout above 120 seconds. The login IP limiter uses the socket address, so
clients behind the same proxy share its 30 attempts per minute. Configure edge limits accordingly.
Serve only the public paths exposed by the server. Publishing the entire checkout can expose secrets.

The default tiles are subject to the [OpenStreetMap tile policy](https://operations.osmfoundation.org/policies/tiles/).
For higher traffic configure an appropriate HTTPS `MAP_TILE_URL` with `{z}`, `{x}` and `{y}`
placeholders and `MAP_ATTRIBUTION` for additional credit. This URL is visible to browsers.
Use only public credentials here.

## Credits

- [Leaflet](https://leafletjs.com/) and [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) — keyless maps
- [city-timezones](https://www.npmjs.com/package/city-timezones) — approximate city centers
- [Google Maps Platform](https://developers.google.com/maps) — map, places, photos and routes
- [DeepSeek](https://platform.deepseek.com/) — itinerary generation and the assistant
