/** Detect possible recovery by key only; never read another actor's payload. */
export function hasPotentialAlbumRecovery(
  albumId: string,
  storagePrefix: string,
  snapshots: ReadonlyMap<string, { kind: string }>,
  scopeMatches: (scope: string) => boolean,
): boolean {
  for (const [scope, snapshot] of snapshots) {
    if (snapshot.kind !== 'none' && scopeMatches(scope)) return true;
  }
  if (typeof window === 'undefined') return true;
  try {
    const storage = window.sessionStorage;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(storagePrefix) && key.endsWith(':' + albumId))
        return true;
    }
    return false;
  } catch {
    // If storage is unavailable, the normal recovery path must resolve it.
    return true;
  }
}
