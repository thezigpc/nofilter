# No Filter on Bar Games

How No Filter integrates with a Bar Games venue box: what it emits, what it accepts, how its TV view behaves, and how the image is built. Off a box (no `BG_*` environment variables) none of this changes how the game looks or behaves.

| | |
|---|---|
| Level | **3** (branded, events, commands and status, plus casting from the host screen) |
| SDK | `@bargames/sdk` 0.25.0, vendored at `vendor/bargames-sdk-0.25.0.tgz` (with `@bargames/gamekit` 0.10.6) |
| Manifest | [`bargames.json`](bargames.json): id `nofilter`, version `1.5.2`, port 3001 |
| Box wiring | [`server/src/bargames.ts`](server/src/bargames.ts) (the only file that talks to the SDK on the server) |
| Tests | `test/specs/33-bargames-standalone.mjs`, `test/specs/34-bargames-box.mjs` (the second runs a fake box core in-process) |

## `npx bargames check`

Run against the SDK's mock box (`npx bargames mock-box . --game http://127.0.0.1:3101`, game on port 3101 with `BG_GAME_ID=nofilter BG_CORE_URL=http://127.0.0.1:7199 BG_GAME_TOKEN=dev-token DATA_DIR=<tmp>`):

```
nofilter@1.5.2 · level 3 · http://127.0.0.1:3101
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("No Filter (mock)")
✓ /__bargames/theme.css served
✓ "room_closed" declared (the box takes a closed room off the TVs at once)
✓ status refuses requests without the game token
✓ status → 0 room(s)
✓ unknown commands are rejected
✓ command "start" is wired (and refuses a missing room)
✓ command "next_round" is wired (and refuses a missing room)
✓ command "end" is wired (and refuses a missing room)
✓ create_room → room T8GM5 (with hostUrl)
✓ status lists T8GM5 as a venue room
✓ table view /room/T8GM5?role=table&display=1 → 200
✓ end closes T8GM5
✓ T8GM5 left status after "end"

all checks passed
```

`npx bargames check --room NQZMU` (a live phone room) also passed: status entry `{"code":"NQZMU","kind":"patron","players":2,"phase":"lobby","hostConnected":true,"hostName":"Hostie","tables":0,"createdAt":…,"lastActivityAt":…}` and the table view returned 200. Its only note was the expected one: No Filter has no claims.

**Note for anyone repeating this on the dev PC:** port 3001 there is the live Windows beta. Run the game and the mock box on another port with `--game`.

## Events

Rooms report through a plain hook (`Room.onGameEvent`, set by `RoomManager`), so `Room` has no SDK import. `RoomManager` forwards events to `bg.emit` only when running on a box.

| Event | Where | `data` |
|---|---|---|
| `room_created` | `server/src/rooms/RoomManager.ts:144` (`register`, used by phone, Table and venue rooms) | `{ title? }` |
| `room_closed` | `RoomManager.ts:230` (`closeRoom`, the single close path) and `:206` (a room dropped after its idle check threw) | `{ reason: "host" \| "admin" \| "idle" \| "error" \| "shutdown" }` |
| `players_changed` | `Room.ts:385` (new player) and `:646` (leave or kick), debounced 2 s per room in `RoomManager.ts:152` | `{ players }`: real players only |
| `round_started` | `Room.ts:1483` (`dealPhase`; a redeal of the same round isn't re-sent) | `{ round }` |
| `round_ended` | `Room.ts:2309` (the round-end timer, when the game continues) | `{ round }` |
| `winner` | `Room.ts:2283` (the Judge's or the vote's pick) | `{ name, round }` |
| `game_over` | `Room.ts:2335` (`buildFinalResult`, reached by both ways a game ends) | `{ winners: string[] }`, with ties included |

Every close path goes through `RoomManager.closeRoom(code, reason, cause)`, which removes the room from the map (and so from status) before emitting:
- the host's **Close Room** button (`host`);
- `/admin`'s close and close-all (`admin`);
- the box's `end` command (`admin`);
- the idle sweep (`idle`);
- a room's own phase-timer crash (`error`, via `Room.onFatalError`);
- shutdown on SIGTERM, SIGINT, uncaughtException or unhandledRejection (`shutdown`).

Spec 34 checks the `admin`, `idle` and `host` causes. `shutdown` was checked in the container (`docker stop` logged `closed … cause=shutdown`, exit 0); a Windows test can't send a catchable SIGTERM.

`winner` can name the Wild Card bot when it wins a round. That name is set by the host or admin rather than typed by a player; no other non-typed names are sent.

## Commands

| Command | Room method | Refuses when |
|---|---|---|
| `create_room` | `RoomManager.createVenueRoom(title)` | never (the room count isn't capped) |
| `start` | `Room.startGame(VENUE_ACTOR_ID)`, the host's own Start | unknown room; not in the Lobby; no packs; too few players. Messages are the host's own (e.g. "Pick at least one pack…") |
| `next_round` | at GameEnd: `Room.playAgain` then `Room.startGame` (a new game, same players and settings) | unknown room; a game still in progress (rounds advance when the Judge picks, so there's nothing for staff to push) |
| `end` | `RoomManager.closeRoom(code, "The venue closed this room.", "admin")`, the same path as `/admin`'s close | unknown room |

No `pause`/`resume`: No Filter has no automatic progress worth pausing. No claims.

### Venue rooms (`create_room`)

No Filter's host is normally the first Player to join. In a venue room that would hand a random patron the power to close the room, kick people or end the game, so venue rooms work differently:

- **Nobody becomes host by joining.** Host claim and host transfer are refused ("run by the venue").
- **Host authority** comes from two places:
  - **The box's commands.** They act as a non-seat *venue actor* (`VENUE_ACTOR_ID`) that `requireHost` and `requireLobbyAuthority` accept. It is never in `players`: no hand, no Judge turn, no scoreboard line. No socket can claim its id, because socket player ids are assigned by the server.
  - **`hostUrl`**, which is `/room/{code}?role=table&key=<host token>`. A Table that joins with the room's host token (`Room.seats.hostToken`) is a *venue controller*, the staff screen holding the host seat: the staff iPad gets the full Lobby (settings, Start) and the host header (Players, Close Room, TVs).
    - It is on the device staff are holding, so since 1.5.2 it is laid out like a phone or tablet page, not like the Shared Screen: no enlarged type, no "Shared Screen size" zoom, no shrink-to-fit (`you.isVenueController`, `client/src/bigScreen.ts`). Up to 1.5.1 the link carried `display=1` and the staff screen got the TV layout. An old link still works and gets the handheld layout too. The link from `host_link` is the same shape.
- **Settings:** a plain Table (a cast TV, or a patron who opened `?role=table`) can't change a venue room's settings.
- **Idle:** the room is not closed for inactivity while a Table is connected; `end` closes it.
- **Players** join by code exactly as in any room.

Standalone none of this can be reached: a room's host token only ever leaves the server in an answer to the box (`create_room`, `host_link`), so nobody off a box can know one. Spec 33 checks that a made-up key is ignored.

### "Show on this TV" (`create_room` with `firstJoinerHosts: true`, SDK 0.7.0)

The box puts a new room on one TV with no host. The room is still kind `venue` (the box can `start` and `end` it, it gets a `hostUrl`, and it stays open while a TV shows it), but it is not venue-run:

- the first player to join (scanning the TV's QR code) becomes the host, exactly as in a room made on a phone: settings, Start, Players, Close Room, TVs;
- host hand-over works as usual (Make host, claim after a disconnect, the next player when the host leaves);
- a Shared Screen has the same settings and casting rights as in a room people started themselves.

Without the flag nothing changes: nobody becomes host by joining, and only the keyed controller has host authority. The switch is `Room.venueRun` (spec 34).

Since 1.4.0 staff opening the `hostUrl` take the host seat and that closes the offer: see the next section.

### Hosting from the box, and co-hosts (SDK 0.14.0, kit 0.8.0, game 1.4.0)

**The hole this closed.** Up to 1.3.4, in a `firstJoinerHosts` room, staff who opened the `hostUrl` got host authority but the offer stayed open, so the next person to scan the QR code became host as well. No Filter never put two people in one seat as Bingo and BuzzBoard did (staff were a keyed Table, the patron a player), but the result was the same: a patron with Close Room and Kick in a room staff were hosting. Found by reading the old join code, which made the first player host whenever the room was not venue-run; spec 37 covers the fixed behaviour.

**One rule set, the kit's.** Every room has a `HostSeats` (`Room.seats`). `isHost`, `isVenueController` and `isCohost` on a player are copies of it (`Room.syncSeats`), never set by hand.

| Who | How they get there | What they can do |
|---|---|---|
| Host (a player) | first player into a room made on a phone or with `firstJoinerHosts`; Make host; claim after the host has been gone 2 minutes; next in line when the host leaves | everything |
| Host (the staff screen) | a Table that opens the box's host link | everything; no hand, no Judge turn |
| Co-host | a single-use invite; or the host at the moment staff took over | run the game: settings, Start, End Game, Play Again, Skip, Kick a player, cast to TVs |
| Player | everyone else | play |

A co-host can't close the room, hand host over, make or remove co-hosts, or kick the host or another co-host (`Room.requireFullHost`; the client hides those controls). `you.isHost` in the room state is true for a co-host, because it gates the run-the-game controls; `you.isCohost` marks the difference.

- **Staff attach = the offer closes.** A Table joining with the host token calls `seats.hostAttached`. The room becomes staff-hosted (`Room.staffHosted`, which is what `venueRun` now reads): no player is made host by joining, by claiming, or by a host leaving. Whoever was host stays on as a co-host and their screen says "Venue staff took over hosting. You're a co-host now".
- **`host_link`** (staff take over, any room): a new host token, so the old link opens nothing. The answer's `url` is the same shape as `hostUrl`. A staff screen still open from the old link becomes a co-host.
- **`cohost_link`**: `/room/{code}?cohost=<invite>`, the phone join screen. A new player joining with it, or a seated player whose phone opens it, becomes a co-host. A used, expired or unknown invite leaves them a player and tells them so. Players only: a Shared Screen can't be a co-host by invite.
- **`remove_cohost`** `{ memberId }`: `memberId` is the player's id in the room. They are a player again and are told.
- **On the host's own screen** ([`CohostPanel.tsx`](client/src/components/CohostPanel.tsx), in the Lobby and in the in-game Players panel, on a box only): "Add a co-host" shows a QR code of a fresh invite with the time it expires, and the co-host list has Remove. Co-hosts carry a "Co-host" tag in player lists, and a co-host sees one in their own header.
- **Hand-overs are not take-overs.** Make host, a claim, and next-in-line leave nobody behind as a co-host, so a room off a box behaves as it always did (spec 37, last block).

Tested by spec 37 (staff first; the offer once without staff; take-over, dead old link; invites single-use, the 10-minute default, expiry on the kit's clock; what a co-host can and can't do; removal from the box and by the host). `npx bargames check` on the mock box passes its `host_link` and `cohost_link` checks. In Chromium on the mock box under `/nofilter`: the host's invite QR and expiry, joining through an invite, a spent invite, Remove, and a take-over as seen on the old host's phone and the staff screen.

## Staff sign-in (SDK 0.7.0)

Staff signed in to the box's admin open No Filter's admin page (`routes.admin`: `/admin`) without the game's password.

- **Server** ([`index.ts`](server/src/index.ts)): `GET /api/admin/status` answers `{ trusted }` and `POST /api/admin/trusted` answers `{ ok, token }`, both from `bg.isStaff(req)`. These are the two routes the kit's `staffSignIn()` calls; the game doesn't use the kit's `adminRouter` because its admin session runs over the socket. The token is an ordinary admin session (`auth.trustedSession()`), so everything admin-gated accepts it.
- **Client** ([`adminSession.ts`](client/src/adminSession.ts)): `/admin` and Card Management try the stored session, then `staffSignIn()`, before showing a form. Staff also skip the first-run wizard, so a box install needs no game password at all. After an explicit Sign out, the tab doesn't sign back in through the box.
- **Off a box** `isStaff` is always false, even with forged gateway headers (spec 33), so the password stays the only way in.

Tested on the mock box: `/__bargames/staff?next=/admin` lands on the signed-in admin page with no form; `?off=1` brings the form back.

## The box's admin password (SDK 0.8.0)

Typed into No Filter's admin login, the venue box's admin password signs in, even before the game has a password of its own.

- **Server** ([`auth.ts`](server/src/admin/auth.ts)): `createAdminAuth({ venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip) })`. The kit asks the box only when the game's own password didn't match (or none is set). The box limits wrong guesses itself.
- **The box password takes over** (kit 0.5.1, `onBox: bg.connected`). On a box:
  - `/admin` leads with "Sign in with the venue's admin password", and Card Management shows its sign-in form, even when the game has no password;
  - the first-run wizard is for staff only. `adminStatus` carries `venueLogin` and `setupAllowed`, and `adminCompleteSetup` refuses a client that is neither signed in nor vouched for by the box (`bg.isStaff`), so a guest on the venue's Wi-Fi can't claim the game by setting a password first;
  - the home page's "no admin password yet" warning is off (`/api/config` `setupNeeded` is false).
- **Off a box** `checkVenuePassword` is always false and makes no network call (spec 33).

Tested on the mock box (`box-password`): a guest saw the sign-in form and no wizard, a wrong password was refused, and the box password signed in on a game with no password set. Spec 34 covers the same against a fake core, including the refused setup; spec 33 checks that standalone setup is unchanged.

## Under a path prefix (SDK 0.10.0, kit 0.6.0)

The game runs at `https://<venue host>/nofilter/` as well as at the root. `bargames.json` declares `"routing": { "basePath": true }`. The proxy (the box's gateway, or a self-hoster's own) strips the prefix, so no server route changed. The prefix comes from `BG_BASE_PATH` (box) or `BASE_PATH` (self-hosted). With neither set, the game is at the root as before.

- **Server** ([`index.ts`](server/src/index.ts)): the kit's `serveSpa(app, { dist })` serves the client and writes the prefix into index.html (`<meta name="bargames-base">` and `<base href="/nofilter/">`).
- **Build** ([`vite.config.ts`](client/vite.config.ts)): `base: "./"`, so asset URLs are relative.
- **index.html has its own `<base href="/">`.** This game's pages sit at nested routes (`/room/ABCD`, `/editor/preview`). The kit injects no `<base>` at the root, so relative assets would resolve to `/room/assets/...` and a cold load of a room link would get index.html back in place of the script. Under a prefix the injected `<base>` is placed first, and the first one in a document wins.
- **Client:**
  - [`socket.ts`](client/src/socket.ts): `serverUrl` is `serverBase(dev)` (every `fetch` builds on it); the socket is `io(serverOriginUrl, { path: socketPath() })`; the SDK's venue calls get the origin alone.
  - [`main.tsx`](client/src/main.tsx): `<BrowserRouter basename={basePath()}>`. Every in-app move already went through `navigate()`.
  - The three places that built a URL by hand carry the prefix: the invite link and QR ([`InvitePanel.tsx`](client/src/components/InvitePanel.tsx)), the Template Editor's pop-out window, and the sample-cards link.
- **Shared origin.** Under path routing every game is on one origin. This game sets no cookies and has no service worker. Its storage keys are its own: `ttj_*` (seat tokens, the turn-sound mute) and `tj-admin-token` / `tj-admin-no-staff`.
- **Inline SVG under `<base>`:** the theme scenes use `fill="url(#sky)"` references. They render under the prefix in Chromium and WebKit (checked by screenshot).

Tested on the mock box with `--base /nofilter`, in Chromium and WebKit: home, create a room, join from the invite link (a cold load of `/nofilter/room/CODE`), the TV route and its QR, start a round, reload (same seat), drop and restore the network (reconnects), admin with the box password, staff sign-in, Card Management, the Template Editor and its preview. No request left the prefix and none failed. The same run at the root, off a box, passed too. [Spec 36](test/specs/36-base-path.mjs) checks the HTML both ways.

In Git Bash, set `MSYS_NO_PATHCONV=1` for these commands, or `/nofilter` is rewritten to a Windows path.

## Status

`Room.toOverview()` returns these fields, using the same names as `@bargames/gamekit`'s `RoomOverview`:

| Field | Value |
|---|---|
| `code`, `kind`, `phase` | the room's own values (`kind` is `venue` or `patron`) |
| `players` | real players only: no Tables, no Wild Card bot |
| `title` | venue rooms only |
| `hostConnected` | the host's connection; for venue rooms, any connected controller |
| `hostName` | phone rooms only |
| `tables` | connected Tables |
| `createdAt`, `lastActivityAt` | ISO times |
| `joinPath` | `/room/{code}`, the join screen (name and role). The venue's games list links its **Join** button here |

There's no `maxPlayers`: rooms have no player cap. Rooms are listed most recently active first.

## The venue around the game (SDK 0.4.0, 0.5.0, 0.11.0)

Both come from the game kit and render nothing off a box.

- **"← All games"** (`<BackToGames />`): at the very bottom of the landing page ([`HomePage.tsx`](client/src/pages/HomePage.tsx)) and nowhere else, with "Also playing: …" under it.
- **Staff announcements** (`<VenueAnnouncement />`): one strip at the app root ([`App.tsx`](client/src/App.tsx)), so every page has it, the Shared Screen included.
  - Staff choose where it shows (SDK 0.11.0): everywhere, phones only or TVs only, at the top or the bottom. The strip hides itself where it doesn't belong.
  - A page counts as a TV when it is marked as a shared screen. `tableMode()` marks the cast TV. `useIsSharedScreen` ([`useVenue.ts`](client/src/useVenue.ts)) calls `markSharedScreen()` for every other Table (a `role=table` URL, or a Table made with "Set up the Shared Screen", which sits on a plain `/room/{code}`) and for the Template Editor's preview frame.
  - A strip at the bottom would sit on the scoreboard and the Submit bar, and nobody can dismiss it on a TV. `App.tsx` measures it into `--venue-announcement-bottom`, and both bars (and the page's bottom padding) move up by that much. The value is 0 when the strip is at the top, hidden, dismissed or absent.
- **"← Box admin"** (`<BoxAdminLink />`, SDK 0.11.0): in the header of [`AdminPage.tsx`](client/src/pages/AdminPage.tsx), so staff who opened the game's settings from the box get back. It needs box 0.12.0, which sends `venue.adminUrl`.
- The game has no wake-lock code of its own; `tableMode()` keeps the cast TV awake.
- Venue changes arrive within seconds on box 0.12.0, which holds `watchVenue()`'s request until something changes. Older boxes and the mock box are polled every 30 s ([`useVenue.ts`](client/src/useVenue.ts)).

Tested on the mock box under `/nofilter` in Chromium. The mock box sends only an announcement's text and no `adminUrl`, so the browser test patched `show`, `position` and `adminUrl` into the venue response. Each of everywhere, phones and TVs showed on the right screens only; with a bottom strip the scoreboard and Submit bar sat directly above it on a phone and on the TV, and dropped back when it was dismissed; the box-admin link showed for staff, opened the patched address, and was absent without one.

## Family venues, box presets and room details (SDK 0.21.0 to 0.23.0, game 1.5.0)

- **A family venue.** The box admin's "Content on screens" arrives as `venue.contentLevel`. [`bargames.ts`](server/src/bargames.ts) reads it at start-up and every 30 seconds. While it is `"family"`:
  - a new room starts with **Exclude vulgar cards** on;
  - only venue staff (the box's commands, or the staff screen from the host link) can change Exclude vulgar cards or Vulgar white cards only. For a host, a co-host or a Shared Screen a request to change either is refused (`FAMILY_VENUE`), and a change to anything else, or a whole quick setup, leaves the two as they are (`Room.updateDeckOptions`). The Lobby greys both out with a line saying why (`contentLock` in the room state);
  - the lock follows the venue's setting live; what a room already has switched on is not rewritten.

  `"adult"`, or no setting, changes nothing, and off a box there is no setting. Exclude vulgar is a keyword filter (see the vulgar-filter spec), not a guarantee, and it covers the cards players write themselves in the same way.
- **Presets.** `bargames.json` lists the four built-in quick setups (Classic, Quick, Chaos, Everyone writes) as `presets`. `create_room` with `args.preset` applies that setup to the new room; an id this version doesn't know makes a room with the usual setup.
  - SDK 0.23.0's `onCreateRoom`, which the kit uses, dropped the preset, so game 1.5.0 answered `create_room` itself. SDK 0.23.1 passes it through and 1.5.1 removed that: the preset arrives through the kit's `createVenueRoom` (spec 38 checks it end to end).
- **Room details for the Rooms page** (`Room.overviewExtra`): `phaseLabel` ("In the lobby", "Playing cards", "Judging" or "Voting", "Game over"…), `rounds` when the game is played to a round count, and `next: { label: "Play again" }` at the end of a game, the only time `next_round` does anything. `round` was already sent.
- **Not adopted:** members (0.22.0), the review list, manifest `actions`, the three extra theme variables. 0.23.0 is for check-in apps.

Tested by spec 38 against a fake box core, with the venue set to family and with no setting. `npx bargames check` on the mock box (whose venue is family) passes, including its checks of the new room details. In Chromium on the mock box the Lobby showed Exclude vulgar ticked and greyed out and Vulgar only greyed out for the host.

## On-screen keyboard (kit 0.10.3 to 0.10.6, game 1.4.1 and 1.4.2)

A touchscreen plugged into the box (box 0.21.0) has no keyboard. The kit's `<OnScreenKeyboard />` is mounted once at the app root ([`App.tsx`](client/src/App.tsx)), which covers every page: this game is one client app. It shows only on such a screen; phones, tablets and PCs keep their own keyboard and see no change.

- **Cold loads.** The join screen's name field focuses itself as the page loads, before the keyboard is listening. Kit 0.10.5 opens the keyboard for a field that already has focus; 1.4.1 carried its own blur-and-refocus workaround in `App.tsx`, removed in 1.4.2.
- **Bottom bars.** The scoreboard and the Submit bar add `--bargames-keyboard` to their `bottom`, so they sit above the open keyboard. The name-a-preset pop-up ends above it too.
- **Fields.** Password fields have `autoCapitalize="none"` (the keyboard starts an empty field in capitals otherwise). The fields that lacked a `maxLength` have one: passwords, the TV PIN, the pack filters, the preset-name pop-up. Number settings (Win at, Hand size, the Action Card tier weights) are `type="text"` with `inputMode="numeric"` or `"decimal"` since 1.4.2 ([`BufferedNumberInput.tsx`](client/src/components/BufferedNumberInput.tsx)): a number input has no caret, so the keyboard's backspace misbehaved in it. The field keeps digits only, Up and Down arrows still step it, and a value out of range is not sent and reverts when the field is left. The server checks each range as before. The join name and room code were already in forms, so Enter submits them; the other fields either send on Enter themselves or have a button.
- **Not a kiosk.** Nothing here is one screen used by many people in turn: a seat belongs to one player for the game, and no name is remembered between visits. `useSharedScreen()` is not used.

Tested on the mock box under `/nofilter` with `?bg_keyboard=1`, in Chromium at 1920×1080 and 3840×2160: typing a room code (capitals), typing a name on a cold load and creating a room with Enter, a second screen joining with Enter, the pack filter, Done, the admin password starting in lower case; and at 1920×1080 a round in play with the number pad open, the scoreboard directly above the keys and the Submit bar above that. On a phone-sized touch screen without the flag there was no keyboard element and no added padding.

1.4.2, same setup: on a cold load of the join screen the keyboard was up with no tap; Win at and Hand size got the number pad, backspace removed one digit at a time, a fifth digit was refused, and an out-of-range hand size went back to the last good value; the admin password typed in lower case. On a PC without the flag, letters typed into a number setting were dropped and the arrow keys stepped it. On a phone-sized touch screen without the flag there was no keyboard element. The game has no dropdowns (`<select>`), so kit 0.10.6's list has nothing to open, and no global `button { white-space: nowrap }`. The tier-weight (decimal) fields were not exercised in the browser.

SDK 0.15.0 (bracket matches) and 0.16.0 (guest hosts, team results) need nothing from this game.

## Table (TV) view: `/room/{code}?role=table&display=1`

`display=1` is a new flag, so the existing `?role=table` link still asks for a name exactly as before.

| Checklist item | Result |
|---|---|
| The URL alone joins as a display | ✓ Joins as "Shared Screen" with no prompt. |
| No audio dependency | ✓ No sound on the Table. |
| Fills 1920×1080, readable, safe margins, no scrolling | ✓ Checked in headless Chromium at 1920×1080: Lobby (big code, QR and rules summary), submission and judging, `scrollHeight` ≤ viewport. Safe margins come from `--bg-safe-x/y`, and the existing Table auto-fit scales content. |
| Recovers on its own | ✓ Rejoins with its saved token on every reconnect (No Filter's existing resume path). A room that's gone shows "This room has closed" (`tableMode`'s screen on a box, the game's own off a box) instead of navigating home. |
| Light on animation | ✓ Static, except an optional animated theme background that is off by default and respects reduced motion. |
| Nothing needs a pointer | ✓ Header buttons and the invite "Copy link" are hidden in display mode. Card reveals and spotlight on the Table are optional extras; the Judge's phone drives judging. |

`tableMode()` (pointer hidden, wake lock, banners) runs for the cast TV only, not for the keyed staff controller.

### The join address on the Lobby screen (SDK 0.13.1 and 0.13.2, kit 0.7.3 and 0.7.4)

- **What it prints.** Under the QR code the Shared Screen's Lobby prints "Join at" and the game's address (`play.example.net/nofilter`: no scheme, no room path) with the kit's `<JoinAddress>` ([`InvitePanel.tsx`](client/src/components/InvitePanel.tsx)). The room code is the big heading above it. Before 1.3.3 it printed the full room link.
- **Which address.** The link, the QR code and the printed address come from the SDK's `joinDisplay(venue, "/room/CODE", code)`: the venue's public address on a box, whatever address the screen itself was opened on; the page's own origin (plus any path prefix) anywhere else.
- **Short room link (1.3.4, SDK 0.13.2, box 0.16.0).** When the box serves short room links (`venue.roomLinks`), the screen prints `roomShort` (`play.example.net/AB12`) in place of the game's address. The box redirects it to the room's `joinPath`, which every room's status carries ([`RoomManager.ts`](server/src/rooms/RoomManager.ts): `/room/CODE`, the phone join screen). The QR code keeps the full link. Off a box and on older boxes the game's address is printed as before.
- **Width.** The cap is the game's: at most 44rem and never wider than the panel, set as a `style` on the element, because the component's own inline `max-width` beats a class (1.3.3 set it in CSS, where it had no effect). With `minScale={1}` (kit 0.7.4) a long address keeps its full size and wraps after a "." or "/".
- **Phones** keep the full link in the Invite panel, because it is there to be copied. It already wrapped.
- **The cast TV's Lobby is fitted to the screen** ([`RoomPage.tsx`](client/src/pages/RoomPage.tsx)). Nobody can scroll a cast TV, so in display mode the invite panel is scaled to fit, as a round is. Before 1.3.3 the QR code ran off the bottom of a 1366×768 TV. A Table that staff opened by hand keeps its scrolling Lobby.
- **The invite's three columns wrap** on a narrow or portrait screen. Before 1.3.3 they ran off both edges.

1.3.4, on the mock box under `/nofilter` in Chromium: `/CODE` at the box's root answered 302 to `/nofilter/room/CODE` and landed on the join screen. At 1920×1080, 1366×768, 1080×1920 and 3840×2160 the short link, an 81-character short link and (with `roomLinks` removed) the 50-character game address each sat inside the panel, below the QR code and the settings column, with the whole invite on screen. The last of those at 3840×2160 was measured only before the width cap was fixed.

1.3.3: tested on the mock box under `/nofilter` with `--public-url` and a 50-character address, in Chromium at 1920×1080, 1366×768, 1080×1920 and 3840×2160: the address sat inside the panel and below the QR code, the whole invite panel was on screen, and nothing scrolled sideways. An 84-character address wrapped onto two lines in portrait and stayed inside the panel. At 800×600 the fit reaches its smallest scale (0.55) and the bottom of the panel is cut off.

## Branding

- `/api/config` returns the venue's `displayName` on a box, and the game's own admin-set name otherwise.
- `--bg`, `--accent` and the base font fall back to `--venue-*`, with the old values as fallbacks. Standalone the venue variables are never set, so nothing changes.
- No Filter's room themes (nine of them, set per room or as an admin default) still override inside a room, so the venue look replaces only the defaults (home page, edges) and the theme picker keeps working.
- Meaning-carrying colours (black and white cards) are untouched.

## Casting from the host screen (step 6b)

A **TVs** button appears in the room header only when the box says casting is enabled, for whoever is running the room (`state.you.canCast`):

- the host (the first player to join a room made on a phone);
- the Shared Screen of a room people started themselves. A room made with "Set up the Shared Screen" has no host until a player joins, and its Table never becomes one, so until 1.1.1 that screen had no way to cast;
- in a venue room, only the keyed venue controller. A plain Table there is a cast TV or a patron.

The cast TV itself (`display=1`) never shows the button.

| Socket intent | SDK call |
|---|---|
| `listTvs` | `bg.displays()` |
| `castToTvs { ids, pin }` | `bg.cast()` |
| `stopTvs { ids, pin }` | `bg.stopCast()` |

All three check `Room.requireCastAuthority` on the server. Anyone else gets `enabled: false` or a refusal (spec 34).

Tested against the mock box:
- the host saw the three fake TVs, and so did a Shared Screen that created its own room;
- a non-host was refused;
- `fake-bar` cast (the mock printed the table URL);
- `fake-unpaired` returned `needsCode`, which the UI explains as "ask staff to pair it";
- stop worked.

Off a box: `enabled: false` and no network call (spec 33).

## Container

- Writes only to `DATA_DIR` (`/data`). Every persisted file defaults under it when it's set (`server/src/config.ts`), and each still honours its own `*_PATH` variable. The files are:
  - `admin-password.json`
  - `game-name.json`
  - `role-names.json`
  - `default-theme.json`
  - `core-set.json`
  - `custom-cards.json`
  - `custom-sets.json`
  - `table-style-presets.json`
  - `pack-selection-presets.json`
  - `game-setup-presets.json`

  Writes are atomic (temp file plus rename in the same directory).
- `USER node`, with `/data` owned by node.
- **Read-only test** (on the Docker VM, as a throwaway container on 127.0.0.1:3199, removed afterwards):
  - run with `--read-only --tmpfs /tmp --cap-drop ALL -v nftest-data:/data`;
  - `/health` and `/api/config` OK;
  - ran as uid 1000;
  - admin setup, a role-names save and room creation all worked, and the files landed in `/data` owned by node;
  - writing to `/app` failed with "Read-only file system";
  - `docker stop` closed rooms with `cause=shutdown`, exit 0.
- **Clean-checkout build:** `git archive HEAD` (tracked files only) built with `docker build --platform linux/amd64 .` on the VM. `.dockerignore` now also keeps runtime data, the private corpus, `.env` and private notes out of local builds.

**Existing self-hosted Docker deployments (not the box):** the image now runs as uid 1000. A deployment whose `./data` bind mount is owned by root needs `sudo chown -R 1000:1000 ./data` before its next `docker compose up --build`; otherwise saving anything fails.

## Standalone: what changed and how it was verified

- **Server:**
  - SDK middleware: it serves only `/__bargames/*`, and standalone that's `venue.json` with `"standalone": true`; status and commands return 401.
  - `/api/config` name: unchanged off a box.
  - `RoomManager` refactor: create and close now share helpers. Behaviour is unchanged apart from close causes appearing in log lines.
  - The `requireHost` and `requireLobbyAuthority` additions only apply to the venue actor and venue rooms.
  - `DATA_DIR` default: it only applies when `DATA_DIR` is set.
- **Client:**
  - `useVenueBranding` never fires standalone.
  - The CSS fallbacks equal the old values.
  - Display mode and the TVs control only appear with `display=1` or on a box.
- **Verification:**
  - the full suite passes (32 specs, including the two new ones);
  - spec 33 asserts the standalone surfaces;
  - the Lobby, header and TV views were screenshot-checked.

## The image

- **Name:** `ghcr.io/thezigpc/nofilter:1.5.2`, from the workflow `.github/workflows/publish-image.yml` (unchanged from the SDK snippet). A new repo's first publish needs a manual run of the workflow.
- **Not published yet:** this repository has **no GitHub remote**. Publishing needs the user to:
  1. create the repo;
  2. push `main` (the workflow runs when `bargames.json` changes);
  3. make the GHCR package **Public** on its first publish.
- The workflow has not run, and the package doesn't exist yet.

## SDK requests

Sent to the platform session with the Phase A report. The ones that affect the box:

1. **Venue-level renameable terms.** The manifest would declare `terms`, venue admins would edit them, and `VenueContext.game.terms` would carry the result. No Filter already layers room override > default, so venue terms would slot in as a layer.
2. **A venue content level** (`family` | `adult`) in `VenueContext`, so No Filter can default or lock "exclude vulgar" per venue.
3. **Staff sign-in for game admin pages:** a signed gateway header plus `bg.isStaff(req)`, so staff don't need each game's password.
4. **Provisioned admin passwords.** On a box, the first-run setup wizard is a land grab on the venue's Wi-Fi.
5. **`create_room` presets**, e.g. `{ preset: "Chaos" }`. No Filter's Quick Setups apply a whole configuration in one call.
6. **Custom commands with an args schema in the manifest**, so the iPad could render `x-end-game`, `x-skip-card`, `x-skip-turn`.
7. **SDK-side coalescing of `players_changed`.**
8. **Optional `round` and `phaseLabel` in status.**
9. **An optional display name on the table route.**
