// Leak verification: rank ledger entries against a suspect image.

import type { AnalyzeResult, Side } from './engine/protocol';
import type { LedgerEntry } from './storage/vault';

const HEX64 = /^[0-9a-f]{1,16}$/i;

/** Bits that differ between two 64-bit hex hashes; malformed input counts as fully different. */
export function hammingHex(a: string, b: string): number {
  if (!HEX64.test(a) || !HEX64.test(b)) return 64;
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) {
    x &= x - 1n;
    n++;
  }
  return n;
}

export type Verdict = 'id-match' | 'strong' | 'possible' | 'unlikely';
const RANK: Record<Verdict, number> = { 'id-match': 0, strong: 1, possible: 2, unlikely: 3 };

export interface Match {
  entry: LedgerEntry;
  side: Side;
  phash: number;
  dhash: number;
  /** Payload bit distance, or null when no payload was detected in the suspect. */
  payload: number | null;
  verdict: Verdict;
}

/** Below this the extracted payload is indistinguishable from noise. */
export const MIN_PAYLOAD_CONFIDENCE = 0.25;

/**
 * Thresholds: 64-bit hashes of unrelated images sit around 32 bits apart. The payload
 * is error-corrected by 10× repetition, so a genuine hit is typically 0–3 bits off.
 */
export function rankMatches(a: AnalyzeResult, entries: LedgerEntry[], limit = 10): Match[] {
  const hasPayload = a.payloadConfidence >= MIN_PAYLOAD_CONFIDENCE;
  const matches: Match[] = [];
  for (const entry of entries) {
    const payload = hasPayload ? hammingHex(a.payloadHex, entry.payloadHex) : null;
    for (const img of entry.images) {
      const phash = hammingHex(a.phashHex, img.phashHex);
      const dhash = hammingHex(a.dhashHex, img.dhashHex);
      const verdict: Verdict =
        payload !== null && payload <= 6 ? 'id-match' : phash <= 8 && dhash <= 12 ? 'strong' : phash <= 16 ? 'possible' : 'unlikely';
      matches.push({ entry, side: img.side, phash, dhash, payload, verdict });
    }
  }
  return matches.sort(byStrength).slice(0, limit);
}

function byStrength(x: Match, y: Match): number {
  return RANK[x.verdict] - RANK[y.verdict] || (x.payload ?? 64) - (y.payload ?? 64) || x.phash + x.dhash - (y.phash + y.dhash);
}

/**
 * Two recorded copies whose stored hashes are this close come from the same photo of the
 * same card. The watermark is thin and semi-transparent, so pHash/dHash barely see it:
 * such copies can't be told apart by hashes, only by the hidden ID.
 */
const SAME_CARD_PHASH = 12;
/** A hash-only winner must beat the runner-up by more than this (pHash + dHash bits). */
const TIE_MARGIN = 6;

export type Assessment =
  | { kind: 'id'; match: Match }
  /** One recorded copy fits and nothing else recorded could be confused with it. */
  | { kind: 'one'; match: Match }
  /** It is a copy of a recorded card, but several recipients got copies of that card. */
  | { kind: 'ambiguous'; candidates: Match[] }
  | { kind: 'none' };

/**
 * What can honestly be concluded. The hidden ID identifies the recipient; visual hashes
 * only identify the card, so they name a recipient only when no other recorded copy of
 * the same card exists.
 */
export function assess(a: AnalyzeResult, entries: LedgerEntry[]): Assessment {
  const all = rankMatches(a, entries, Infinity);
  const best = all[0];
  if (!best) return { kind: 'none' };
  if (best.verdict === 'id-match') return { kind: 'id', match: best };
  const plausible = all.filter((m) => m.verdict === 'strong' || m.verdict === 'possible');
  if (plausible.length === 0) return { kind: 'none' };

  const top = plausible[0]!;
  const topImage = top.entry.images.find((i) => i.side === top.side);
  const score = (m: Match) => m.phash + m.dhash;
  const confusable = new Map<string, Match>();
  for (const m of plausible) {
    if (m.entry.id === top.entry.id) continue;
    const sameCard = topImage ? m.entry.images.some((i) => i.side === top.side && hammingHex(i.phashHex, topImage.phashHex) <= SAME_CARD_PHASH) : false;
    if (sameCard || score(m) - score(top) <= TIE_MARGIN) {
      if (!confusable.has(m.entry.id)) confusable.set(m.entry.id, m);
    }
  }
  if (confusable.size === 0) return { kind: 'one', match: top };
  return { kind: 'ambiguous', candidates: [top, ...confusable.values()].sort(byStrength) };
}
