#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  clean, compareLocks, DEFAULT_BIG_VERSION, formatMarkdown, formatText, LockError, parseLock, RULES, SEVERITIES, shouldFail,
} from '../src/index.js';

const HELP = `Usage: composer-lockdiff <old.lock> <new.lock> [options]

Compare two composer.lock files and flag supply-chain-relevant changes.

Options:
  --json                 print JSON instead of text
  --markdown             print findings as a Markdown table (cannot be combined with --json)
  --fail-on <severity>   exit 1 at this severity or above: low, medium, high, none (default: low)
  --allow <rule[:pkg]>   accept a finding; repeatable (e.g. --allow new-plugin:symfony/flex)
  --big-version <n>      major version that counts as big for a new package (default: ${DEFAULT_BIG_VERSION})
  --version              print the version
  -h, --help             print this help

Rules: ${RULES.join(', ')}
Exit codes: 0 nothing at or above --fail-on, 1 findings, 2 bad usage or unreadable lock
`;

class UsageError extends Error {}

function readLock(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new LockError(`${path}: cannot read (${error.code ?? error.message})`);
  }
  return parseLock(text, path);
}

function parseCli(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean', default: false },
        markdown: { type: 'boolean', default: false },
        'fail-on': { type: 'string', default: 'low' },
        allow: { type: 'string', multiple: true, default: [] },
        'big-version': { type: 'string', default: String(DEFAULT_BIG_VERSION) },
        version: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
}

function main(argv) {
  const { values, positionals } = parseCli(argv);
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${version}\n`);
    return 0;
  }
  if (positionals.length !== 2) throw new UsageError('expected exactly two lock files: <old.lock> <new.lock>');
  if (values.json && values.markdown) throw new UsageError('--json and --markdown cannot be combined');
  const failOn = values['fail-on'];
  if (failOn !== 'none' && !SEVERITIES.includes(failOn)) throw new UsageError(`unknown severity for --fail-on: ${failOn}`);
  if (!/^[1-9]\d*$/.test(values['big-version'])) throw new UsageError('--big-version needs a positive whole number');
  for (const entry of values.allow) {
    // A typo here would otherwise look like an accepted finding that still fails.
    if (!/^[^:]+(:[^:/\s]+\/[^:/\s]+)?$/.test(entry) || !RULES.includes(entry.split(':')[0])) {
      throw new UsageError(`--allow needs <rule> or <rule>:<vendor/package>, got: ${entry}`);
    }
  }

  const [oldFile, newFile] = positionals;
  const result = compareLocks(readLock(oldFile), readLock(newFile), {
    bigVersion: Number(values['big-version']),
    allow: values.allow,
  });
  const failed = shouldFail(result.findings, failOn);
  process.stdout.write(values.json
    ? `${JSON.stringify({ oldFile, newFile, failOn, failed, ...result }, null, 2)}\n`
    : values.markdown ? `${formatMarkdown(result)}\n` : `${formatText(result)}\n`);
  return failed ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError) && !(error instanceof LockError)) throw error;
  process.stderr.write(`composer-lockdiff: ${clean(error.message)}\n`);
  if (error instanceof UsageError) process.stderr.write('Run with --help for usage.\n');
  process.exitCode = 2;
}
