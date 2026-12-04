/** Normalized Git metadata published by an add-on catalog, optionally refreshed with its live HEAD. */
export function catalogGitInfo(catalog, liveHead = null) {
  const info = catalog?.git;
  if (!info || typeof info !== 'object') return null;
  const catalogCommit = typeof info.commit === 'string' && /^[a-f0-9]{40}$/i.test(info.commit)
    ? info.commit
    : null;
  const commit = typeof liveHead?.commit === 'string' && /^[a-f0-9]{40}$/i.test(liveHead.commit)
    ? liveHead.commit
    : catalogCommit;
  return {
    repository: typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
      ? info.repository
      : null,
    ref: typeof info.ref === 'string' && info.ref ? info.ref : null,
    revision: commit ? commit.slice(0, 7) : (typeof info.revision === 'string' && info.revision ? info.revision : null),
    commitDate: typeof liveHead?.commitDate === 'string' && liveHead.commitDate
      ? liveHead.commitDate
      : (typeof info.commitDate === 'string' && info.commitDate ? info.commitDate : null),
    href: commit && typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
      ? `${info.repository}/commit/${commit}`
      : null,
  };
}
