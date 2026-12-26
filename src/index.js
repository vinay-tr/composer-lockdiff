import { hostOf, repoOf } from './urls.js';

export const SEVERITIES = ['low', 'medium', 'high'];
export const RULES = ['new-plugin', 'scripts', 'url-host', 'url-repo', 'abandoned', 'big-version', 'license'];
export const DEFAULT_BIG_VERSION = 50;

// `composer-installer` is the deprecated spelling; Composer still loads it as a plugin.
const PLUGIN_TYPES = new Set(['composer-plugin', 'composer-installer']);

export class LockError extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Parse composer.lock text into a Map of lowercased package name to { pkg, dev }. */
export function parseLock(text, label = 'composer.lock') {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw new LockError(`${label}: not valid JSON (${error.message})`);
  }
  if (!isObject(doc) || !Array.isArray(doc.packages)) {
    throw new LockError(`${label}: not a composer.lock (no "packages" array)`);
  }
  const devPackages = doc['packages-dev'] ?? [];
  if (!Array.isArray(devPackages)) throw new LockError(`${label}: "packages-dev" is not an array`);

  const packages = new Map();
  for (const [list, dev] of [[doc.packages, false], [devPackages, true]]) {
    for (const pkg of list) {
      if (!isObject(pkg) || typeof pkg.name !== 'string' || typeof pkg.version !== 'string') {
        throw new LockError(`${label}: package entry without a string "name" and "version"`);
      }
      const key = pkg.name.toLowerCase();
      // Picking one of two entries could hide the other from review.
      if (packages.has(key)) throw new LockError(`${label}: duplicate entry for ${pkg.name}`);
      packages.set(key, { pkg, dev });
    }
  }
  return packages;
}

function urlsOf(pkg, field) {
  const entry = pkg[field];
  if (!isObject(entry)) return [];
  const mirrors = Array.isArray(entry.mirrors) ? entry.mirrors.map((mirror) => mirror?.url) : [];
  return [entry.url, ...mirrors].filter((url) => typeof url === 'string' && url !== '');
}

const hostsOf = (pkg, field) => new Set(urlsOf(pkg, field).map(hostOf));

function licensesOf(pkg) {
  const list = Array.isArray(pkg.license) ? pkg.license : [pkg.license];
  return list.filter((id) => typeof id === 'string' && id !== '').sort();
}

function scriptsOf(pkg) {
  const scripts = new Map();
  if (!isObject(pkg.scripts)) return scripts;
  for (const [event, value] of Object.entries(pkg.scripts)) {
    scripts.set(event, (Array.isArray(value) ? value : [value]).map(String));
  }
  return scripts;
}

const isPlugin = (pkg) => PLUGIN_TYPES.has(pkg.type);

function checkPlugin(before, after) {
  if (!isPlugin(after) || (before && isPlugin(before))) return [];
  return [{
    rule: 'new-plugin',
    severity: 'high',
    message: before
      ? `became a Composer plugin (type "${before.type ?? 'library'}" -> "${after.type}"); plugins run code inside Composer`
      : `new Composer plugin (type "${after.type}"); plugins run code inside Composer`,
    from: before ? before.type ?? 'library' : null,
    to: after.type,
  }];
}

function checkScripts(before, after) {
  const old = before ? scriptsOf(before) : new Map();
  const findings = [];
  for (const [event, commands] of scriptsOf(after)) {
    const previous = old.get(event) ?? null;
    if (previous && JSON.stringify(previous) === JSON.stringify(commands)) continue;
    findings.push({
      rule: 'scripts',
      severity: /^(pre|post)-/.test(event) ? 'medium' : 'low',
      message: `${previous ? 'changed' : 'new'} "${event}" script: ${commands.join(' && ')} (Composer does not run dependency scripts itself)`,
      from: previous,
      to: commands,
    });
  }
  return findings;
}

function checkUrls(before, after, knownHosts) {
  const findings = [];
  for (const field of ['dist', 'source']) {
    const oldHosts = before ? hostsOf(before, field) : new Set();
    const comparable = oldHosts.size > 0;
    const gained = [...hostsOf(after, field)].filter((host) => !(comparable ? oldHosts : knownHosts).has(host));
    if (gained.length > 0) {
      const to = gained.join(', ');
      const from = comparable ? [...oldHosts].join(', ') : null;
      findings.push({
        rule: 'url-host',
        severity: 'high',
        message: comparable
          ? `${field} host changed: ${from} -> ${to}`
          : `${field} host not used anywhere in the old lock: ${to}`,
        field,
        from,
        to,
      });
      continue;
    }
    const oldUrl = before?.[field]?.url;
    const newUrl = after[field]?.url;
    if (typeof oldUrl !== 'string' || typeof newUrl !== 'string') continue;
    const from = repoOf(oldUrl, field);
    const to = repoOf(newUrl, field);
    if (from && to && from !== to) {
      findings.push({
        rule: 'url-repo',
        severity: 'medium',
        message: `${field} repository changed on ${hostOf(newUrl)}: ${from} -> ${to}`,
        field,
        from,
        to,
      });
    }
  }
  return findings;
}

function checkAbandoned(before, after) {
  // Composer writes `true`, or the suggested replacement as a string.
  if (!after.abandoned || before?.abandoned) return [];
  const replacement = typeof after.abandoned === 'string' ? after.abandoned : null;
  return [{
    rule: 'abandoned',
    severity: 'medium',
    message: `${before ? 'newly marked abandoned' : 'new package is already abandoned'}${replacement ? `; suggested replacement: ${replacement}` : ''}`,
    from: false,
    to: after.abandoned,
  }];
}

function checkBigVersion(before, after, threshold) {
  if (before) return [];
  const major = /^v?(\d+)/i.exec(after.version);
  if (!major || Number(major[1]) < threshold) return [];
  return [{
    rule: 'big-version',
    severity: 'medium',
    message: `new package starts at ${after.version} (major >= ${threshold}); very high versions are used in dependency confusion`,
    from: null,
    to: after.version,
  }];
}

function checkLicense(before, after) {
  if (!before) return [];
  const from = licensesOf(before);
  const to = licensesOf(after);
  if (JSON.stringify(from) === JSON.stringify(to)) return [];
  const show = (list) => list.join(' or ') || '(none)';
  return [{ rule: 'license', severity: 'low', message: `license changed: ${show(from)} -> ${show(to)}`, from, to }];
}

/**
 * Compare two parsed locks.
 * `allow` holds "rule" or "rule:vendor/package" strings; matches are kept but marked allowed.
 */
export function compareLocks(oldLock, newLock, { bigVersion = DEFAULT_BIG_VERSION, allow = [] } = {}) {
  const allowed = new Set(allow.map((entry) => entry.toLowerCase()));
  const knownHosts = new Set();
  for (const { pkg } of oldLock.values()) {
    for (const field of ['dist', 'source']) for (const host of hostsOf(pkg, field)) knownHosts.add(host);
  }

  const packages = { added: 0, removed: 0, changed: 0 };
  const findings = [];
  for (const [key, { pkg: after, dev }] of newLock) {
    const before = oldLock.get(key)?.pkg;
    if (!before) packages.added += 1;
    else if (before.version !== after.version) packages.changed += 1;

    const found = [
      ...checkPlugin(before, after),
      ...checkScripts(before, after),
      ...checkUrls(before, after, knownHosts),
      ...checkAbandoned(before, after),
      ...checkBigVersion(before, after, bigVersion),
      ...checkLicense(before, after),
    ];
    for (const { rule, severity, message, ...rest } of found) {
      findings.push({
        rule,
        severity,
        package: after.name,
        oldVersion: before?.version ?? null,
        newVersion: after.version,
        dev,
        allowed: allowed.has(rule) || allowed.has(`${rule}:${key}`),
        message,
        ...rest,
      });
    }
  }
  for (const key of oldLock.keys()) if (!newLock.has(key)) packages.removed += 1;

  findings.sort((a, b) =>
    SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity)
    || (a.package < b.package ? -1 : a.package > b.package ? 1 : 0)
    || RULES.indexOf(a.rule) - RULES.indexOf(b.rule));
  return { packages, findings };
}

/** True when a finding that is not allowed reaches the `failOn` severity ("none" never fails). */
export function shouldFail(findings, failOn) {
  if (failOn === 'none') return false;
  const limit = SEVERITIES.indexOf(failOn);
  return findings.some((finding) => !finding.allowed && SEVERITIES.indexOf(finding.severity) >= limit);
}

// Lock contents are untrusted: keep them from forging lines or terminal escapes.
export const clean = (text) => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');

export function formatText({ packages, findings }) {
  const lines = [`packages: ${packages.added} added, ${packages.removed} removed, ${packages.changed} changed version`];
  if (findings.length === 0) lines.push('no findings');
  for (const f of findings) {
    const version = f.oldVersion === null || f.oldVersion === f.newVersion ? f.newVersion : `${f.oldVersion} -> ${f.newVersion}`;
    const tags = `${f.dev ? ' [dev]' : ''}${f.allowed ? ' [allowed]' : ''}`;
    lines.push('', `${f.severity.toUpperCase().padEnd(6)} ${f.rule.padEnd(11)} ${clean(f.package)} ${clean(version)}${tags}`);
    lines.push(`       ${clean(f.message)}`);
  }
  if (findings.length > 0) {
    const active = findings.filter((f) => !f.allowed);
    const counts = [...SEVERITIES].reverse().map((s) => `${active.filter((f) => f.severity === s).length} ${s}`);
    const skipped = findings.length - active.length;
    lines.push('', `findings: ${counts.join(', ')}${skipped ? ` (+${skipped} allowed)` : ''}`);
  }
  return lines.join('\n');
}

// Lock contents are untrusted, so a cell must not break the table, start
// inline HTML or code, forge a link, or mention a user in a pull request.
const markdownCell = (value) => clean(value)
  .replace(/\\/g, '\\\\')
  .replace(/([|`<@[\]])/g, '\\$1');

export function formatMarkdown({ findings }) {
  const lines = [
    '| Severity | Rule | Package | Version | Message |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const f of findings) {
    const version = f.oldVersion === null || f.oldVersion === f.newVersion ? f.newVersion : `${f.oldVersion} -> ${f.newVersion}`;
    const tags = `${f.dev ? ' [dev]' : ''}${f.allowed ? ' [allowed]' : ''}`;
    const cells = [f.severity.toUpperCase(), f.rule, f.package, version, `${f.message}${tags}`];
    lines.push(`| ${cells.map(markdownCell).join(' | ')} |`);
  }
  return lines.join('\n');
}
