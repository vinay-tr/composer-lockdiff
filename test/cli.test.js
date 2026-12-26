import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatMarkdown } from '../src/index.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (...args) => spawnSync(process.execPath, ['bin/composer-lockdiff.js', ...args], { cwd: root, encoding: 'utf8' });
const pair = (name) => [`fixtures/${name}/old.lock`, `fixtures/${name}/new.lock`];

// Fixture directory -> exact findings, as "severity rule package".
const EXPECTED = {
  'clean-update': [],
  'new-plugin': ['high new-plugin acme/installer'],
  scripts: ['medium scripts acme/http', 'low scripts acme/http'],
  'url-host': ['high url-host acme/http'],
  'url-repo': ['medium url-repo acme/http', 'medium url-repo acme/http'],
  abandoned: ['medium abandoned acme/http', 'medium abandoned acme/log'],
  'big-version': ['medium big-version acme/internal-billing'],
  license: ['low license acme/http'],
  combined: [
    'high url-host acme/http',
    'high new-plugin acme/installer',
    'medium big-version acme/internal-billing',
    'medium abandoned acme/log',
    'low license acme/log',
  ],
};

test('every fixture directory has an expectation', () => {
  assert.deepEqual(readdirSync(`${root}/fixtures`).sort(), Object.keys(EXPECTED).sort());
});

for (const [name, expected] of Object.entries(EXPECTED)) {
  test(`fixture ${name}`, () => {
    const { status, stdout, stderr } = run(...pair(name), '--json');
    const report = JSON.parse(stdout);
    assert.equal(stderr, '');
    assert.deepEqual(report.findings.map((f) => `${f.severity} ${f.rule} ${f.package}`), expected);
    assert.equal(report.failed, expected.length > 0);
    assert.equal(status, expected.length > 0 ? 1 : 0);
  });
}

test('text output names the finding and counts it', () => {
  const { status, stdout } = run(...pair('new-plugin'));
  assert.equal(status, 1);
  assert.match(stdout, /^packages: 1 added, 0 removed, 0 changed version$/m);
  assert.match(stdout, /^HIGH {3}new-plugin {2}acme\/installer 1\.0\.0$/m);
  assert.match(stdout, /^findings: 1 high, 0 medium, 0 low$/m);
});

test('--markdown prints one table row per finding', () => {
  const { status, stdout } = run(...pair('combined'), '--markdown');
  assert.equal(status, 1);
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines[0], '| Severity | Rule | Package | Version | Message |');
  assert.equal(lines[1], '| --- | --- | --- | --- | --- |');
  assert.equal(lines.length, 2 + EXPECTED.combined.length);
  assert.match(lines[2], /^\| HIGH \| url-host \| acme\/http \| 2\.4\.0 \| dist host changed: /);
});

test('--markdown with no findings prints just the table header', () => {
  const { status, stdout } = run(...pair('clean-update'), '--markdown');
  assert.equal(status, 0);
  assert.equal(stdout, '| Severity | Rule | Package | Version | Message |\n| --- | --- | --- | --- | --- |\n');
});

test('formatMarkdown escapes untrusted cell values', () => {
  const table = formatMarkdown({
    findings: [{
      severity: 'high', rule: 'new-plugin', package: 'acme/a|b`c<d@e',
      oldVersion: null, newVersion: '1.0.0', dev: false, allowed: false,
      message: 'pipe | and @mention',
    }],
  });
  assert.match(table, /acme\/a\\\|b\\`c\\<d\\@e/);
  assert.match(table, /pipe \\\| and \\@mention/);
});

test('--fail-on sets the exit code without hiding findings', () => {
  const { status, stdout } = run(...pair('license'), '--fail-on', 'medium');
  assert.equal(status, 0);
  assert.match(stdout, /license changed: MIT -> proprietary/);
  assert.equal(run(...pair('combined'), '--fail-on', 'none').status, 0);
});

test('--allow accepts a finding and still prints it', () => {
  const { status, stdout } = run(...pair('new-plugin'), '--allow', 'new-plugin:acme/installer');
  assert.equal(status, 0);
  assert.match(stdout, /\[allowed\]/);
});

test('--big-version changes the threshold', () => {
  assert.equal(run(...pair('big-version'), '--big-version', '100').status, 0);
});

test('bad usage and unreadable input exit 2, never 0 or 1', () => {
  const cases = [
    [],
    ['one.lock'],
    [...pair('license'), '--nope'],
    [...pair('license'), '--json', '--markdown'],
    [...pair('license'), '--fail-on', 'critical'],
    [...pair('license'), '--allow', 'new-plugins'],
    [...pair('license'), '--allow', 'new-plugin:'],
    [...pair('license'), '--big-version', '0'],
    ['missing.lock', 'fixtures/license/new.lock'],
    ['README.md', 'fixtures/license/new.lock'],
    ['package.json', 'fixtures/license/new.lock'],
  ];
  for (const args of cases) {
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 2, args.join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, /^composer-lockdiff: /);
  }
});

test('--help and --version', () => {
  assert.match(run('--help').stdout, /^Usage: composer-lockdiff/);
  assert.match(run('--help').stdout, /--markdown/);
  assert.match(run('--version').stdout, /^\d+\.\d+\.\d+\n$/);
});
