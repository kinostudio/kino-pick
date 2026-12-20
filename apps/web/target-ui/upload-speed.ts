export type Transfer = { at: number; bytes: number };
const RECENT_MS = 10_000;

// shortcut: fetch reports no upload progress, so bytes count when a file
// lands; switch to XHR progress if single files often take over 10 seconds.
export function uploadSpeed(
  transfers: readonly Transfer[],
  started: number,
  now: number,
) {
  const rate = (list: readonly Transfer[], ms: number) =>
    list.length && ms > 0
      ? (list.reduce((sum, item) => sum + item.bytes, 0) * 1000) / ms
      : null;
  return {
    average: rate(transfers, now - started),
    recent: rate(
      transfers.filter((item) => item.at > now - RECENT_MS),
      Math.min(RECENT_MS, now - started),
    ),
  };
}
