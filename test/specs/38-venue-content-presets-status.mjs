import http from "node:http";
import { startServer, makeClient, makeRoom, selectOfficialPacks, waitFor, wait, assert, assertEqual } from "../harness.mjs";

export const name = "Bar Games: a family venue locks the vulgar options, box presets, and the Rooms page's room details";

const TOKEN = "spec-token";

/** A box core whose venue says `contentLevel` (or nothing at all). */
async function fakeCore(contentLevel) {
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    if (req.method === "GET" && req.url === "/internal/venue") {
      const theme = { colors: { background: "#003333", surface: "#004444", text: "#ffffff", primary: "#ff3399", accent: "#ffcc00" } };
      return void res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          protocol: 1,
          venue: { name: "Spec Bar", theme, ...(contentLevel ? { contentLevel } : {}) },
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
  const family = await fakeCore("family");
  const unset = await fakeCore(undefined);
  let game, game2;
  const clients = [];
  try {
    game = await startServer({ port: 3509, env: { BG_GAME_ID: "nofilter", BG_CORE_URL: family.url, BG_GAME_TOKEN: TOKEN } });
    const base = game.baseUrl;
    const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    const command = async (command, roomCode, args) =>
      (await fetch(`${base}/__bargames/command`, { method: "POST", headers: auth, body: JSON.stringify({ command, roomCode, args }) })).json();
    const statusOf = async (code) => (await (await fetch(`${base}/__bargames/status`, { headers: auth })).json()).rooms.find((r) => r.code === code);
    const refused = async (c, event, payload, label) => {
      const before = c.errors.length;
      c.emit(event, payload);
      await waitFor(() => c.errors.length > before, { label: `${label} to be refused` });
      return c.errors.at(-1);
    };
    // The game reads the venue's setting in the background at start-up.
    await wait(800);

    // ---- A family venue: new rooms leave vulgar cards out, and players can't change that.
    const room = await makeRoom(base, ["Alice", "Bob", "Carol"]);
    clients.push(...room.clients);
    const [alice] = room.clients;
    assertEqual(alice.state.deckOptions.excludeVulgar, true, "a new room at a family venue excludes vulgar cards");
    assertEqual(alice.state.contentLock, "family", "the host is told the options are locked");
    assertEqual((await refused(alice, "updateDeckOptions", { deckOptions: { excludeVulgar: false } }, "turning Exclude vulgar off")).code, "FAMILY_VENUE", "the host can't turn Exclude vulgar off");
    assertEqual((await refused(alice, "updateDeckOptions", { deckOptions: { vulgarOnly: true } }, "turning Vulgar only on")).code, "FAMILY_VENUE", "nor turn Vulgar only on");
    // Other deck options still work, and leave the vulgar ones alone.
    alice.emit("updateDeckOptions", { deckOptions: { excludeDuplicates: true } });
    await waitFor(() => alice.state.deckOptions.excludeDuplicates === true, { label: "another deck option to change" });
    assertEqual(alice.state.deckOptions.excludeVulgar, true, "Exclude vulgar is untouched by other changes");
    // A whole setup that says "vulgar allowed" applies everything else.
    alice.emit("applyGameSetup", { setup: { handSize: 8, deckOptions: { excludeDuplicates: false, excludeVulgar: false, vulgarOnly: true, useCustomCards: false } } });
    await waitFor(() => alice.state.handSize === 8 && alice.state.deckOptions.excludeDuplicates === false, { label: "the setup to apply" });
    assertEqual(alice.state.deckOptions.excludeVulgar, true, "a setup can't lift the lock");
    assertEqual(alice.state.deckOptions.vulgarOnly, false, "nor switch Vulgar only on");

    // Staff (the box's host link) are not locked.
    const link = await command("host_link", room.code);
    assert(link.ok, `host_link: ${JSON.stringify(link)}`);
    const staff = makeClient(base, "Venue staff");
    clients.push(staff);
    await waitFor(() => staff.socket.connected, { label: "staff connect" });
    assert((await staff.ack("joinRoom", { roomCode: room.code, name: "Venue staff", role: "table", venueKey: decodeURIComponent(link.data.url.split("key=")[1]) })).ok, "staff join");
    await waitFor(() => staff.state, { label: "staff state" });
    assert(!staff.state.contentLock, "staff aren't shown a lock");
    staff.emit("updateDeckOptions", { deckOptions: { excludeVulgar: false } });
    await waitFor(() => alice.state.deckOptions.excludeVulgar === false, { label: "staff to turn Exclude vulgar off" });
    // What staff chose stays: the (now co-host) player can't switch it back either way.
    assertEqual((await refused(alice, "updateDeckOptions", { deckOptions: { excludeVulgar: true } }, "a player changing what staff set")).code, "FAMILY_VENUE", "players can't change the option in either direction");

    // ---- Room details for the box's Rooms page.
    let s = await statusOf(room.code);
    assertEqual(s.phaseLabel, "In the lobby", "phase in words");
    assert(s.rounds === undefined && s.next === undefined, "no round count or next label in a first-to-N lobby");
    staff.emit("updateWinCondition", { target: 5, mode: "rounds" });
    await waitFor(() => alice.state.winCondition.mode === "rounds", { label: "rounds mode" });
    await selectOfficialPacks(staff);
    staff.emit("startGame");
    await alice.waitForPhase("submission");
    s = await statusOf(room.code);
    assertEqual(s.phaseLabel, "Playing cards", "phase in words during a round");
    assertEqual(s.round, 1, "the round being played");
    assertEqual(s.rounds, 5, "how many rounds there are");
    staff.emit("endGame");
    await alice.waitForPhase("gameEnd");
    s = await statusOf(room.code);
    assertEqual(s.phaseLabel, "Game over", "phase in words at the end");
    assertEqual(s.next?.label, "Play again", "what next_round does now");

    // ---- Presets: create_room { preset } applies a built-in quick setup.
    const quick = await command("create_room", undefined, { kind: "venue", preset: "quick" });
    assert(quick.ok, `create_room with a preset: ${JSON.stringify(quick)}`);
    const tv = makeClient(base, "TV");
    clients.push(tv);
    await waitFor(() => tv.socket.connected, { label: "tv connect" });
    assert((await tv.ack("joinRoom", { roomCode: quick.data.roomCode, name: "Shared Screen", role: "table" })).ok, "TV joins the preset room");
    await waitFor(() => tv.state, { label: "tv state" });
    assertEqual(tv.state.winCondition.mode, "rounds", "Quick is played to a round count");
    assertEqual(tv.state.winCondition.target, 5, "of five rounds");
    assertEqual(tv.state.houseRules.singleAnswerOnly, true, "with single-answer prompts");
    assertEqual(tv.state.deckOptions.excludeVulgar, true, "and still family-friendly");
    assertEqual((await statusOf(quick.data.roomCode)).rounds, 5, "status carries the round count");
    const odd = await command("create_room", undefined, { kind: "venue", preset: "no-such-preset" });
    assert(odd.ok, "an unknown preset still makes a room (the usual setup)");

    // ---- A venue that hasn't said: nothing changes.
    game2 = await startServer({ port: 3519, env: { BG_GAME_ID: "nofilter", BG_CORE_URL: unset.url, BG_GAME_TOKEN: TOKEN } });
    await wait(800);
    const plain = await makeRoom(game2.baseUrl, ["Gus", "Hal", "Ivy"]);
    clients.push(...plain.clients);
    const [gus] = plain.clients;
    assertEqual(gus.state.deckOptions.excludeVulgar, false, "no content level: the game's own default");
    assert(!gus.state.contentLock, "and no lock");
    gus.emit("updateDeckOptions", { deckOptions: { vulgarOnly: true } });
    await waitFor(() => gus.state.deckOptions.vulgarOnly === true, { label: "the host to change it freely" });
  } finally {
    clients.forEach((c) => c.close());
    await game?.stop().catch(() => {});
    await game2?.stop().catch(() => {});
    family.close();
    unset.close();
  }
}
