import { joinUrl } from "@bargames/sdk/client";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { RoomStateForClient } from "@tabletop-judge/shared";
import { socket } from "../socket.js";
import { useOnBox, useVenueContext } from "../useVenue.js";

/**
 * The host's co-host controls (Bar Games boxes only): "Add a co-host" makes
 * a fresh single-use invite and shows it as a QR code with its expiry, and
 * the current co-hosts are listed with Remove.
 *
 * A co-host runs the game alongside the host (start, skip a turn, settings)
 * but can't close the room, hand host over, or remove the host or another
 * co-host. Staff can make the same invites from the box's Rooms page; this
 * is the host's own way to do it. Renders nothing off a box, for a co-host,
 * and for anyone who isn't the host.
 */
export default function CohostPanel({ state }: { state: RoomStateForClient }) {
  const onBox = useOnBox();
  const venue = useVenueContext();
  const [invite, setInvite] = useState<{ url: string; qr: string; expiresAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);

  // The invite is single-use: once someone new is a co-host, it is spent.
  const cohostIds = state.players
    .filter((p) => p.isCohost)
    .map((p) => p.id)
    .join(",");
  useEffect(() => setInvite(null), [cohostIds]);

  useEffect(() => {
    if (!invite) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [invite]);

  if (!onBox || !state.you.isHost || state.you.isCohost) return null;

  const cohosts = state.players.filter((p) => p.isCohost);
  const expired = invite !== null && now >= invite.expiresAt;

  function addCohost() {
    setFailed(false);
    socket.emit("createCohostInvite", (res) => {
      if (!res.ok || !res.token || !res.expiresAt) {
        setFailed(true);
        return;
      }
      // The venue's public address on a box, whatever address this screen
      // was opened on, with any path prefix.
      const url = joinUrl(venue, `/room/${state.code}?cohost=${encodeURIComponent(res.token)}`);
      const expiresAt = Date.parse(res.expiresAt);
      QRCode.toDataURL(url, { margin: 1, width: 240 }).then((qr) => {
        setNow(Date.now());
        setInvite({ url, qr, expiresAt });
      });
    });
  }

  function remove(playerId: string, name: string) {
    if (window.confirm(`Remove ${name} as a co-host? They stay in the game as a player.`)) {
      socket.emit("removeCohost", { playerId });
    }
  }

  return (
    <div className="panel cohost-panel">
      <h2>Co-hosts</h2>
      <p className="muted">
        A co-host can run the game with you: start it, skip a turn, change settings. They can't close the room or
        remove you.
      </p>
      {cohosts.length > 0 && (
        <ul className="player-list">
          {cohosts.map((p) => (
            <li key={p.id} className="player-row">
              <span>
                {p.name} <span className="tag">Co-host</span>
                {!p.connected && <span className="tag muted">Disconnected</span>}
              </span>
              <button type="button" onClick={() => remove(p.id, p.name)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {invite && !expired && (
        <div className="cohost-invite">
          <img src={invite.qr} alt="Co-host invite QR code" className="invite-qr" />
          <p>
            Have your co-host scan this. It works once and expires at{" "}
            <strong>{new Date(invite.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</strong>{" "}
            ({formatLeft(invite.expiresAt - now)} left).
          </p>
        </div>
      )}
      {expired && <p className="muted">That invite expired. Make a new one.</p>}
      {failed && <p className="error">Couldn't make an invite. Try again.</p>}
      <button type="button" onClick={addCohost}>
        {invite && !expired ? "New invite" : "Add a co-host"}
      </button>
    </div>
  );
}

function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s}s`;
}
