// Reading hosts and repositories out of the URLs Composer writes to `dist` and `source`.

export const LOCAL = '(local path)';

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_STYLE = /^(?:[^@/\s]+@)?([^:/\s]{2,}):(.*)$/; // git@github.com:owner/repo.git
const CASE_INSENSITIVE_HOSTS = new Set(['github.com', 'api.github.com', 'gitlab.com', 'bitbucket.org']);

function split(url) {
  // URL parsers disagree about backslashes, spaces and control characters, so a
  // host read from such a URL may not be the host that gets contacted.
  if (/[\\\s\u0000-\u001f]/.test(url) && !/^[a-z]:\\/i.test(url)) return { host: `(unparseable: ${url})`, path: '' };
  if (HAS_SCHEME.test(url)) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { host: `(unparseable: ${url})`, path: '' };
    }
    if (parsed.protocol === 'file:') return { host: LOCAL, path: parsed.pathname };
    return { host: parsed.host.toLowerCase(), path: parsed.pathname };
  }
  const scp = SCP_STYLE.exec(url);
  if (scp) return { host: scp[1].toLowerCase(), path: scp[2] };
  return { host: LOCAL, path: url };
}

export function hostOf(url) {
  return split(url).host;
}

export function schemeOf(url) {
  if (!HAS_SCHEME.test(url)) return null;
  return url.slice(0, url.indexOf('://')).toLowerCase();
}

// Dist URLs embed a commit or version, so the repository has to be extracted.
// Shapes from Composer's GitHub, GitLab, Bitbucket and Forgejo drivers, plus
// GitHub's own archive and release download URLs.
const DIST_REPO = [
  /\/repos\/([^/]+\/[^/]+)\/(?:zipball|tarball|archive)\//,
  /\/api\/v4\/projects\/([^/]+)\/repository\/archive/,
  /^\/([^/]+\/[^/]+)\/(?:get|archive|releases\/download)\//,
  /^\/([^/]+\/[^/]+)\/(?:legacy\.)?(?:zip|tar\.gz)\//,
];

/** Repository a URL points at, or null when it cannot be told apart from the version part. */
export function repoOf(url, field) {
  const { host, path } = split(url);
  let repo = null;
  if (field === 'dist') {
    for (const pattern of DIST_REPO) {
      const match = pattern.exec(path);
      if (match) {
        repo = match[1].replace(/%2f/gi, '/');
        break;
      }
    }
  } else {
    repo = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }
  if (!repo) return null;
  return CASE_INSENSITIVE_HOSTS.has(host) ? repo.toLowerCase() : repo;
}
