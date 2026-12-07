/** Small shared helpers for showing features. */

/** Features grouped by the site they belong to, each list in the order the server sent (newest first). */
export function bySite(features) {
  const groups = new Map();
  for (const f of features) {
    if (!groups.has(f.origin)) groups.set(f.origin, []);
    groups.get(f.origin).push(f);
  }
  return groups;
}

/** Where a feature runs, in words a person can read. */
export const runsOn = (f) => (f?.matches?.length ? f.matches.join(', ') : f?.origin || '');
