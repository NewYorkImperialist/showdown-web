// The part of showdown_rl/encoder_v4._track that search reads: hist[role]["last"], the last
// move a side's active Pokemon used itself (not called by another move) since it switched in.

import { toId } from "./util.ts";

export class History {
  last: Record<string, string | null> = { p1: null, p2: null };

  track(msg: string[]): void {
    if (msg.length < 2) return;
    const kind = msg[1];
    if ((kind === "switch" || kind === "drag" || kind === "replace") && msg.length > 2) {
      this.last[msg[2].slice(0, 2)] = null;
    } else if (kind === "move" && msg.length > 3) {
      const role = msg[2].slice(0, 2);
      if (!(role in this.last)) return; // KeyError in Python
      const called = msg.slice(4).some((p) => p.startsWith("[from]"));
      if (!called) this.last[role] = toId(msg[3]);
    }
  }
}
