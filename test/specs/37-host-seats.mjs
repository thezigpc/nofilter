import http from "node:http";
import { HostSeats } from "@bargames/gamekit/server";
import { startServer, makeClient, makeRoom, selectOfficialPacks, waitFor, wait, assert, assertEqual } from "../harness.mjs";

export const name = "Bar Games: host seats - staff-first host link, take-over, co-host invites and limits";

const TOKEN = "spec-token";

/** The least a box's core has to answer for the SDK to count as connected. */
async function fakeCore() {
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    if (req.method === "GET" && req.url === "/internal/venue") {
      const theme = { colors: { background: "#003333", surface: "#004444", text: "#ffffff", primary: "#ff3399", accent: "#ffcc00" } };
      return void res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          protocol: 1,
          venue: { name: "Spec Bar", theme },
          game: { id: "nofilter", displayName: "No Filter", theme },
          standalone: false,
          generatedAt: new Date().toISOString(),
        })
      );
    }
    if (req.method === "POST") {
      req.resume();
      return void req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export default async function () {
  const core = await fakeCore();
  let game;
  const clients = [];
  try {
    game = await startServer({
      port: 3499,
      env: { BG_GAME_ID: "nofilter", BG_CORE_URL: core.url, BG_GAME_TOKEN: TOKEN },
    });
    const base = game.baseUrl;
    const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    const command = async (command, roomCode, args) =>
      (await fetch(`${base}/__bargames/command`, { method: "POST", headers: auth, body: JSON.stringify({ command, roomCode, args }) })).json();
    const keyOf = (url) => decodeURIComponent(url.split("key=")[1]);
    const inviteOf = (url) => decodeURIComponent(url.split("cohost=")[1]);

    /** Joins and waits for state. `extra` carries venueKey / cohostInvite / token. */
    const join = async (code, name, role, extra = {}) => {
      const c = makeClient(base, name);
      c.notices = [];
      c.socket.on("notice", (n) => c.notices.push(n.message));
      clients.push(c);
      await waitFor(() => c.socket.connected, { label: `${name} connect` });
      const ack = await c.ack("joinRoom", { roomCode: code, name, role, ...extra });
      assert(ack.ok, `${name} joins: ${JSON.stringify(ack)}`);
      c.token = ack.token;
      await waitFor(() => c.state, { label: `${name} state` });
      return c;
    };
    const refused = async (c, event, payload, label) => {
      const before = c.errors.length;
      payload === undefined ? c.emit(event) : c.emit(event, payload);
      await waitFor(() => c.errors.length > before, { label: `${label} to be refused` });
      return c.errors.at(-1);
    };

    // ---- 1. Staff open the host link first: the next joiner is not host.
    // (The Bingo/BuzzBoard bug: the first-joiner offer stayed open.)
    const made = await command("create_room", undefined, { kind: "venue", firstJoinerHosts: true });
    assert(made.ok, `create_room: ${JSON.stringify(made)}`);
    const codeA = made.data.roomCode;
    const staff = await join(codeA, "Venue staff", "table", { venueKey: keyOf(made.data.hostUrl) });
    assertEqual(staff.state.you.isHost, true, "staff with the host link hold the host seat");
    assert(!staff.state.you.isCohost, "as the host, not a co-host");
    const ann = await join(codeA, "Ann", "player");
    assertEqual(ann.state.you.isHost, false, "the next joiner is NOT host once staff took the seat");
    assertEqual(ann.me.isHost, false, "and isn't shown as one");
    const ben = await join(codeA, "Ben", "player");
    assertEqual(ben.state.you.isHost, false, "nor the one after");

    // ---- 2. Without staff, the offer still works, once.
    const made2 = await command("create_room", undefined, { kind: "venue", firstJoinerHosts: true });
    const codeB = made2.data.roomCode;
    const first = await join(codeB, "First", "player");
    const second = await join(codeB, "Second", "player");
    assertEqual(first.state.you.isHost, true, "first joiner hosts");
    assertEqual(second.state.you.isHost, false, "second joiner doesn't");
    // Staff then open the link they were given: they host, First co-hosts.
    const lateStaff = await join(codeB, "Venue staff", "table", { venueKey: keyOf(made2.data.hostUrl) });
    assertEqual(lateStaff.state.you.isHost, true, "staff take the seat with the original link");
    await waitFor(() => first.state.you.isCohost === true, { label: "the first joiner to become a co-host" });
    assertEqual(first.me.isHost, false, "the old host no longer holds the seat");
    await waitFor(() => first.notices.some((m) => /took over hosting/.test(m)), { label: "the old host to be told" });

    // ---- 3. Take-over (host_link) in a room made on a phone.
    const room = await makeRoom(base, ["Alice", "Bob", "Carol"]);
    clients.push(...room.clients);
    const [alice, bob, carol] = room.clients;
    for (const c of room.clients) {
      c.notices = [];
      c.socket.on("notice", (n) => c.notices.push(n.message));
    }
    assertEqual(alice.state.you.isHost, true, "Alice hosts her own room");
    const link1 = await command("host_link", room.code);
    assert(link1.ok && /\?role=table&key=/.test(link1.data.url) && !/display=1/.test(link1.data.url), `host_link: ${JSON.stringify(link1)}`);
    await waitFor(() => alice.state.you.isCohost === true, { label: "Alice to become a co-host" });
    assertEqual(alice.me.isHost, false, "Alice no longer holds the host seat");
    assertEqual(alice.me.isCohost, true, "and is shown as a co-host");
    assertEqual(alice.state.you.isHost, true, "she can still run the game");
    await waitFor(() => alice.notices.some((m) => /took over hosting/.test(m)), { label: "Alice to be told" });

    // A second host_link is a new link, and the first one is dead.
    const link2 = await command("host_link", room.code);
    assert(link2.ok && link2.data.url !== link1.data.url, "each host_link is a new link");
    const stale = await join(room.code, "Old link", "table", { venueKey: keyOf(link1.data.url) });
    assertEqual(stale.state.you.isHost, false, "the old host link opens nothing");
    const boss = await join(room.code, "Venue staff", "table", { venueKey: keyOf(link2.data.url) });
    assertEqual(boss.state.you.isHost, true, "the new host link opens the host seat");
    assert(!boss.state.you.isCohost, "as the host");
    // The client lays the staff screen out for a handheld, not a TV, on this.
    assertEqual(boss.state.you.isVenueController, true, "the staff screen is told it is one");
    assert(!stale.state.you.isVenueController, "a plain Table is not");
    assert(!alice.state.you.isVenueController, "nor is a player");
    // Nobody is promoted to host by joining a staff-hosted room.
    const dan = await join(room.code, "Dan", "player");
    assertEqual(dan.state.you.isHost, false, "a later joiner is a player");

    // ---- 4. Co-host invites: single use.
    const inv = await command("cohost_link", room.code);
    assert(inv.ok && inv.data.url.startsWith(`/room/${room.code}?cohost=`), `cohost_link: ${JSON.stringify(inv)}`);
    const left = Date.parse(inv.data.expiresAt) - Date.now();
    assert(left > 9 * 60_000 && left <= 10 * 60_000 + 2000, `the invite lasts 10 minutes by default (${left}ms)`);
    // Bob is already seated: his phone rejoins with the invite.
    assert((await bob.ack("joinRoom", { roomCode: room.code, name: "Bob", role: "player", token: bob.token, cohostInvite: inviteOf(inv.data.url) })).ok, "Bob takes the invite");
    await waitFor(() => bob.state.you.isCohost === true, { label: "Bob to become a co-host" });
    // The same invite again: nothing.
    assert((await carol.ack("joinRoom", { roomCode: room.code, name: "Carol", role: "player", token: carol.token, cohostInvite: inviteOf(inv.data.url) })).ok, "Carol's rejoin still succeeds");
    await waitFor(() => carol.notices.some((m) => /used or has expired/.test(m)), { label: "Carol to be told the invite is spent" });
    assertEqual(carol.state.you.isHost, false, "a used invite makes nobody a co-host");
    // A made-up invite: a plain player.
    const eve = await join(room.code, "Eve", "player", { cohostInvite: "not-a-real-invite" });
    assertEqual(eve.state.you.isHost, false, "an unknown invite makes nobody a co-host");
    // Expiry is the kit's rule; the game treats an expired invite like a used one.
    let clock = 1_000_000;
    const seats = new HostSeats({ now: () => clock });
    const short = seats.invite(60_000);
    clock += 60_001;
    assertEqual(seats.redeem(short.token), false, "an invite past its time is refused");
    const live = seats.invite(60_000);
    assertEqual(seats.redeem(live.token), true, "a live invite is accepted once");
    assertEqual(seats.redeem(live.token), false, "and never twice");

    // ---- 5. A co-host runs the game but can't end the room.
    assertEqual((await refused(bob, "closeRoom", undefined, "a co-host closing the room")).code, "NOT_HOST", "co-host can't close the room");
    assertEqual((await refused(bob, "transferHost", { playerId: carol.state.you.id }, "a co-host handing host over")).code, "NOT_HOST", "co-host can't hand host over");
    assertEqual((await refused(bob, "kickPlayer", { playerId: alice.state.you.id }, "a co-host kicking a co-host")).code, "NOT_HOST", "co-host can't remove another co-host");
    assertEqual((await refused(bob, "kickPlayer", { playerId: boss.state.you.id }, "a co-host kicking the host")).code, "NOT_HOST", "co-host can't remove the host");
    assertEqual((await refused(bob, "removeCohost", { playerId: alice.state.you.id }, "a co-host removing a co-host")).code, "NOT_HOST", "co-host can't demote a co-host");
    assertEqual((await bob.ack("createCohostInvite")).ok, false, "co-host can't make co-host invites");
    assert(bob.state.players.length > 0 && (await fetch(`${base}/__bargames/status`, { headers: auth }).then((r) => r.json())).rooms.some((r) => r.code === room.code), "the room is still open");
    // ...but can change settings, kick a player and start the game.
    bob.emit("updateHouseRules", { houseRules: { tradeIn: true } });
    await waitFor(() => bob.state.houseRules.tradeIn === true, { label: "a co-host to change settings" });
    bob.emit("kickPlayer", { playerId: eve.state.you.id });
    await waitFor(() => eve.kicked.length === 1, { label: "a co-host to kick a player" });
    await selectOfficialPacks(bob);
    bob.emit("startGame");
    await bob.waitForPhase("submission");

    // ---- 6. The host makes invites and removes co-hosts from their own screen.
    const own = await boss.ack("createCohostInvite");
    assert(own.ok && typeof own.token === "string" && !Number.isNaN(Date.parse(own.expiresAt)), `host invite: ${JSON.stringify(own)}`);
    assert((await carol.ack("joinRoom", { roomCode: room.code, name: "Carol", role: "player", token: carol.token, cohostInvite: own.token })).ok, "Carol takes the host's invite");
    await waitFor(() => carol.state.you.isCohost === true, { label: "Carol to become a co-host" });
    boss.emit("removeCohost", { playerId: carol.state.you.id });
    await waitFor(() => carol.state.you.isHost === false, { label: "the host to remove Carol as co-host" });
    await waitFor(() => carol.notices.some((m) => /no longer a co-host/.test(m)), { label: "Carol to be told" });

    // ---- 7. remove_cohost from the box.
    const removed = await command("remove_cohost", room.code, { memberId: bob.state.you.id });
    assert(removed.ok, `remove_cohost: ${JSON.stringify(removed)}`);
    await waitFor(() => bob.state.you.isHost === false && !bob.state.you.isCohost, { label: "Bob to be a player again" });
    assertEqual((await command("remove_cohost", room.code, { memberId: bob.state.you.id })).ok, false, "removing a non-co-host is refused");
    assertEqual((await refused(bob, "updateWinCondition", { target: 3 }, "a removed co-host changing the game")).code, "NOT_HOST", "a removed co-host has no host powers");
    // The game went on throughout.
    assertEqual(boss.state.phase, "submission", "the round is still running");

    // ---- 8. Handing host over yourself is not a take-over: no co-host is left behind.
    const plain = await makeRoom(base, ["Gus", "Hal", "Ivy"]);
    clients.push(...plain.clients);
    const [gus, hal] = plain.clients;
    gus.emit("transferHost", { playerId: hal.state.you.id });
    await waitFor(() => hal.state.you.isHost === true, { label: "Hal to become host" });
    await wait(100);
    assertEqual(gus.state.you.isHost, false, "the old host has no host powers after handing over");
    assert(!gus.me.isCohost && !hal.state.you.isCohost, "and nobody is a co-host");
  } finally {
    clients.forEach((c) => c.close());
    if (game) await game.stop();
    core.close();
  }
}
