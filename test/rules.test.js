import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareLocks, formatText, LockError, parseLock, shouldFail } from '../src/index.js';

const REF = 'a'.repeat(40);
const pkg = (extra = {}) => ({
  name: 'acme/http',
  version: '1.0.0',
  type: 'library',
  license: ['MIT'],
  source: { type: 'git', url: 'https://github.com/acme/http.git', reference: REF },
  dist: { type: 'zip', url: `https://api.github.com/repos/acme/http/zipball/${REF}`, reference: REF, shasum: '' },
  ...extra,
});
const lock = (packages, dev = []) => parseLock(JSON.stringify({ packages, 'packages-dev': dev }));
const diff = (before, after, options) => compareLocks(lock(before), lock(after), options).findings;
const rules = (findings) => findings.map((f) => f.rule);
const source = (url) => ({ source: { type: 'git', url, reference: REF } });
const dist = (url, extra = {}) => ({ dist: { type: 'zip', url, reference: REF, ...extra } });

test('identical locks have no findings', () => {
  assert.deepEqual(diff([pkg()], [pkg()]), []);
});

test('new-plugin: type change, legacy type, and an already present plugin', () => {
  assert.deepEqual(rules(diff([pkg()], [pkg({ type: 'composer-plugin' })])), ['new-plugin']);
  assert.deepEqual(rules(diff([pkg()], [pkg(), pkg({ name: 'acme/old', type: 'composer-installer' })])), ['new-plugin']);
  assert.deepEqual(diff([pkg({ type: 'composer-plugin' })], [pkg({ type: 'composer-plugin', version: '1.1.0' })]), []);
});

test('scripts: added, changed, unchanged, string form', () => {
  const withScript = (command) => pkg({ scripts: { 'post-install-cmd': command } });
  assert.deepEqual(rules(diff([pkg()], [withScript(['a'])])), ['scripts']);
  const [changed] = diff([withScript(['a'])], [withScript(['b'])]);
  assert.deepEqual([changed.from, changed.to, changed.severity], [['a'], ['b'], 'medium']);
  assert.deepEqual(diff([withScript('a')], [withScript(['a'])]), []);
  assert.equal(diff([pkg()], [pkg({ scripts: { test: ['x'] } })])[0].severity, 'low');
});

test('scripts: an event named like an Object.prototype member is still seen', () => {
  assert.deepEqual(rules(diff([pkg({ scripts: { x: ['1'] } })], [pkg({ scripts: { x: ['1'], constructor: ['2'] } })])), ['scripts']);
});

test('url-host: dist, source and mirrors', () => {
  const [onDist] = diff([pkg()], [pkg(dist('https://evil.example/x.zip'))]);
  assert.deepEqual([onDist.rule, onDist.field, onDist.from, onDist.to], ['url-host', 'dist', 'api.github.com', 'evil.example']);
  assert.equal(diff([pkg()], [pkg(source('https://evil.example/acme/http.git'))])[0].field, 'source');
  const mirrored = pkg(dist(pkg().dist.url, { mirrors: [{ url: 'https://evil.example/%package%.zip', preferred: true }] }));
  assert.deepEqual(rules(diff([pkg()], [mirrored])), ['url-host']);
});

test('url-host: lookalike and parser-confusing URLs do not pass as the old host', () => {
  for (const url of [
    'https://github.com@evil.example/acme/http.git',
    'https://github.com\\@evil.example/acme/http.git',
    'https://github.com:8443/acme/http.git',
    '--config=alias.x/acme/http.git',
    'http://[bad/acme/http.git',
  ]) assert.deepEqual(rules(diff([pkg()], [pkg(source(url))])), ['url-host'], url);
});

test('url-host: the same repository over ssh is not a change', () => {
  assert.deepEqual(diff([pkg()], [pkg(source('git@github.com:acme/http.git'))]), []);
  assert.deepEqual(diff([pkg()], [pkg(source('ssh://git@github.com/Acme/http'))]), []);
});

test('url-host: a new package is flagged only when its host is new to the lock', () => {
  assert.deepEqual(diff([pkg()], [pkg(), pkg({ name: 'acme/two' })]), []);
  assert.deepEqual(rules(diff([pkg()], [pkg(), pkg({ name: 'acme/two', ...dist('https://new.example/a.zip') })])), ['url-host']);
});

test('url-host: moving from a path repository to a remote host', () => {
  const local = pkg({ source: undefined, dist: { type: 'path', url: '../http', reference: REF } });
  const [finding] = diff([local], [pkg({ source: undefined })]);
  assert.deepEqual([finding.rule, finding.from], ['url-host', '(local path)']);
});

test('url-scheme: https to http on the same host is high, other scheme changes are not', () => {
  const [onDist] = diff(
    [pkg(dist('https://example.net/acme/http.zip'))],
    [pkg(dist('http://example.net/acme/http.zip'))],
  );
  assert.deepEqual(
    [onDist.rule, onDist.severity, onDist.field, onDist.from, onDist.to],
    ['url-scheme', 'high', 'dist', 'https', 'http'],
  );
  const [onSource] = diff(
    [pkg(source('https://example.net/acme/http.git'))],
    [pkg(source('http://example.net/acme/http.git'))],
  );
  assert.deepEqual([onSource.rule, onSource.field], ['url-scheme', 'source']);
  assert.deepEqual(diff(
    [pkg(source('http://example.net/acme/http.git'))],
    [pkg(source('https://example.net/acme/http.git'))],
  ), []);
  assert.deepEqual(diff(
    [pkg(source('https://example.net/acme/http.git'))],
    [pkg(source('ssh://git@example.net/acme/http.git'))],
  ), []);
  assert.deepEqual(diff(
    [pkg(source('https://example.net/acme/http.git'))],
    [pkg(source('git://example.net/acme/http.git'))],
  ), []);
  assert.deepEqual(rules(diff(
    [pkg(dist('https://example.net/acme/http.zip'))],
    [pkg(dist('http://other.example.net/acme/http.zip'))],
  )), ['url-host']);
});

test('url-repo: owner change on the same host, per known dist shape', () => {
  const shapes = [
    (o) => `https://api.github.com/repos/${o}/http/zipball/${REF}`,
    (o) => `https://codeload.github.com/${o}/http/legacy.zip/${REF}`,
    (o) => `https://github.com/${o}/http/releases/download/1.0.0/http.zip`,
    (o) => `https://gitlab.com/api/v4/projects/${o}%2Fhttp/repository/archive.zip?sha=${REF}`,
    (o) => `https://bitbucket.org/${o}/http/get/${REF}.zip`,
    (o) => `https://codeberg.org/api/v1/repos/${o}/http/archive/${REF}.zip`,
  ];
  for (const shape of shapes) {
    const [finding, ...rest] = diff([pkg(dist(shape('acme')))], [pkg(dist(shape('evil')))]);
    assert.deepEqual([finding.rule, finding.from, finding.to, rest.length], ['url-repo', 'acme/http', 'evil/http', 0]);
  }
});

test('url-repo: a new commit in the same repository is not a change', () => {
  assert.deepEqual(diff([pkg()], [pkg(dist(`https://api.github.com/repos/acme/http/zipball/${'b'.repeat(40)}`))]), []);
});

test('abandoned: true, replacement string, already abandoned, falsy', () => {
  assert.deepEqual(rules(diff([pkg()], [pkg({ abandoned: true })])), ['abandoned']);
  assert.match(diff([pkg()], [pkg({ abandoned: 'acme/next' })])[0].message, /acme\/next/);
  assert.deepEqual(diff([pkg({ abandoned: true })], [pkg({ abandoned: 'acme/next' })]), []);
  assert.deepEqual(diff([pkg()], [pkg({ abandoned: false })]), []);
});

test('big-version: threshold applies to new packages only', () => {
  const added = (version, options) => rules(diff([pkg()], [pkg(), pkg({ name: 'acme/two', version })], options));
  assert.deepEqual(added('50.0.0'), ['big-version']);
  assert.deepEqual(added('v99.1'), ['big-version']);
  assert.deepEqual(added('49.9.9'), []);
  assert.deepEqual(added('dev-main'), []);
  assert.deepEqual(added('50.0.0', { bigVersion: 100 }), []);
  assert.deepEqual(diff([pkg()], [pkg({ version: '99.0.0' })]), []);
});

test('license: order and string form do not matter, removal does', () => {
  assert.deepEqual(diff([pkg({ license: ['MIT', 'GPL-2.0-only'] })], [pkg({ license: ['GPL-2.0-only', 'MIT'] })]), []);
  assert.deepEqual(diff([pkg({ license: 'MIT' })], [pkg()]), []);
  assert.match(diff([pkg()], [pkg({ license: undefined })])[0].message, /MIT -> \(none\)/);
});

test('packages match across case and across packages/packages-dev', () => {
  assert.deepEqual(diff([pkg()], [pkg({ name: 'Acme/HTTP' })]), []);
  assert.deepEqual(compareLocks(lock([], [pkg()]), lock([pkg()])).packages, { added: 0, removed: 0, changed: 0 });
});

test('allow accepts one package or a whole rule, and shouldFail honours it', () => {
  const run = (allow) => diff([pkg()], [pkg({ type: 'composer-plugin' })], { allow });
  assert.equal(shouldFail(run([]), 'high'), true);
  assert.equal(shouldFail(run(['new-plugin:Acme/Http']), 'low'), false);
  assert.equal(shouldFail(run(['new-plugin']), 'low'), false);
  assert.equal(shouldFail(run(['new-plugin:acme/other']), 'low'), true);
  assert.equal(shouldFail(run([]), 'none'), false);
});

test('parseLock rejects input that is not a usable lock', () => {
  for (const text of ['', 'null', '[]', '{}', '{"packages":{}}', '{"packages":[],"packages-dev":{}}', '{"packages":[{"name":"a/b"}]}']) {
    assert.throws(() => parseLock(text), LockError, text);
  }
  assert.equal(parseLock('{"packages":[],"packages-dev":null}').size, 0);
  assert.throws(() => lock([pkg()], [pkg()]), /duplicate entry/);
});

test('text output cannot be forged by lock contents', () => {
  const evil = pkg({ name: 'acme/two\n::error::x', type: 'composer-plugin', version: '1.0\u001b[2K‮' });
  const text = formatText(compareLocks(lock([pkg()]), lock([pkg(), evil])));
  assert.doesNotMatch(text, /\u001b|‮|^::/m);
});
