/** Look up the current add-on repository HEAD for a catalog's published ref. */
export async function resolvePackGitHead(catalog, { fetchImpl = globalThis.fetch, catalogUrl = '' } = {}) {
  const info = catalog?.git;
  if (!info || typeof info !== 'object') return null;
  const repository = typeof info.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(info.repository)
    ? info.repository
    : null;
  const ref = typeof info.ref === 'string' && info.ref ? encodeURIComponent(info.ref) : null;
  if (!repository || !ref) return null;
  try {
    const url = new URL(catalogUrl);
    const isPages = /(^|\.)github\.io$/.test(url.hostname);
    if (!isPages && url.hostname !== 'raw.githubusercontent.com') return null;
    const slug = repository.slice('https://github.com/'.length);
    const [owner, repo] = slug.split('/');
    const repoSlug = owner + '/' + repo;
    const pagesSegments = url.pathname.split('/').filter(Boolean);
    const pagesRepo = isPages
      ? url.hostname === `${owner}.github.io` ? repoSlug : pagesSegments[0] ?? ''
      : pagesSegments.slice(0, 2).join('/');
    if (pagesRepo !== repoSlug) return null;
    const response = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/commits/${ref}`, {
      headers: { accept: 'application/vnd.github+json' },
    });
    if (!response?.ok) return null;
    const data = await response.json();
    const commit = typeof data?.sha === 'string' && /^[a-f0-9]{40}$/i.test(data.sha) ? data.sha : null;
    const commitDate = typeof data?.commit?.committer?.date === 'string' && data.commit.committer.date
      ? data.commit.committer.date
      : null;
    if (!commit || !commitDate || !Number.isFinite(Date.parse(commitDate))) return null;
    return { commit, commitDate };
  } catch {
    return null;
  }
}
