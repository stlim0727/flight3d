/** Normalized Git metadata published by an add-on catalog. */
export function catalogGitInfo(catalog) {
  const info = catalog?.git;
  if (!info || typeof info !== 'object') return null;
  const commit = typeof info.commit === 'string' && /^[a-f0-9]{40}$/i.test(info.commit)
    ? info.commit
    : null;
  return {
    repository: typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
      ? info.repository
      : null,
    ref: typeof info.ref === 'string' && info.ref ? info.ref : null,
    revision: commit ? commit.slice(0, 7) : (typeof info.revision === 'string' && info.revision ? info.revision : null),
    commitDate: typeof info.commitDate === 'string' && info.commitDate ? info.commitDate : null,
    href: commit && typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
      ? `${info.repository}/commit/${commit}`
      : null,
  };
}
