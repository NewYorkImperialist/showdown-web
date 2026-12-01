// Small helpers that reproduce Python semantics the bot depends on.

const ALNUM = /[\p{L}\p{N}]/u;

/** poke_env.data.to_id_str: keep Unicode letters/digits (str.isalnum), lowercase. */
export function toId(name: string | null | undefined): string {
  if (!name) return "";
  let out = "";
  for (const ch of name) if (ALNUM.test(ch)) out += ch;
  return out.toLowerCase();
}

/** Python 3 round(x) for floats: round half to even. */
export function pyRound(x: number): number {
  const r = Math.round(x);
  if (Math.abs(x - Math.trunc(x)) === 0.5) return 2 * Math.round(x / 2);
  return r;
}

/** Python // on ints (floor division). */
export function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** Random source; `random()` returns a float in [0, 1). */
export interface Rng {
  random(): number;
}

/** Seedable PRNG (mulberry32). Not Python's Mersenne Twister: only the distribution matters. */
export class SeededRng implements Rng {
  private s: number;
  constructor(seed = Date.now()) {
    this.s = seed >>> 0;
  }
  random(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

export const mathRng: Rng = { random: () => Math.random() };

/** random.choices(population, weights)[0] (same cumulative-weights method). */
export function weightedChoice<T>(rng: Rng, items: T[], weights: number[]): T {
  let total = 0;
  const cum: number[] = [];
  for (const w of weights) cum.push((total += w));
  const x = rng.random() * total;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < cum[mid]) hi = mid; else lo = mid + 1;
  }
  return items[lo];
}

/** random.choice */
export function choice<T>(rng: Rng, items: T[]): T {
  return items[Math.floor(rng.random() * items.length)];
}

/** random.shuffle (in place) */
export function shuffle<T>(rng: Rng, items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

/** random.sample(population, k) */
export function sample<T>(rng: Rng, items: T[], k: number): T[] {
  const pool = items.slice();
  const out: T[] = [];
  for (let i = 0; i < k && pool.length; i++) out.push(pool.splice(Math.floor(rng.random() * pool.length), 1)[0]);
  return out;
}
