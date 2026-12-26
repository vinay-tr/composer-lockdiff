# composer-lockdiff

Compare two `composer.lock` files and flag the changes that matter for supply-chain review: new Composer plugins, changed download hosts, moved repositories, abandoned packages and more.

For PHP teams who review `composer update` pull requests and want CI to stop on the few lines that need a human. It runs offline, needs no PHP, and has zero dependencies.

```console
$ node bin/composer-lockdiff.js fixtures/combined/old.lock fixtures/combined/new.lock
packages: 2 added, 0 removed, 1 changed version

HIGH   url-host    acme/http 2.4.0
       dist host changed: api.github.com -> dl.example.net

HIGH   new-plugin  acme/installer 1.0.0 [dev]
       new Composer plugin (type "composer-plugin"); plugins run code inside Composer

MEDIUM big-version acme/internal-billing 99.0.1
       new package starts at 99.0.1 (major >= 50); very high versions are used in dependency confusion

MEDIUM abandoned   acme/log 3.1.0 -> 3.2.0
       newly marked abandoned; suggested replacement: acme/log-next

LOW    license     acme/log 3.1.0 -> 3.2.0
       license changed: MIT -> BUSL-1.1

findings: 2 high, 2 medium, 1 low
```

It exits 1 here, so a CI job would fail.

## Install and run

You need Node.js 22 or newer. There is nothing to `npm install`.

```sh
git clone https://github.com/vinay-tr/composer-lockdiff.git
cd composer-lockdiff
node bin/composer-lockdiff.js fixtures/combined/old.lock fixtures/combined/new.lock
```

Run the tests:

```sh
npm test
```

## What it flags

| Rule | Severity | Fires when |
| --- | --- | --- |
| `new-plugin` | high | a plugin package is added, or an existing package becomes one |
| `url-host` | high | a `dist` or `source` URL (or mirror) moves to another host, or a new package uses a host the old lock never used |
| `url-repo` | medium | the host is the same but the repository is different, e.g. `acme/http` -> `someone/http` on GitHub |
| `scripts` | medium, or low for custom script names | a locked package gains or changes a `scripts` entry |
| `abandoned` | medium | a package becomes abandoned, or arrives already abandoned |
| `big-version` | medium | a new package's major version is 50 or higher |
| `license` | low | an existing package's license list changes |

## Examples

**Compare your working copy with `main`** (bash or zsh, inside your PHP project):

```sh
node /path/to/composer-lockdiff/bin/composer-lockdiff.js <(git show main:composer.lock) composer.lock
```

**A real update.** These are two consecutive revisions of the lock in [monicahq/monica](https://github.com/monicahq/monica):

```sh
base=https://raw.githubusercontent.com/monicahq/monica
curl -fsSo old.lock $base/b7d812978546fa60e12b282edd85322d3f92425f/composer.lock
curl -fsSo new.lock $base/76fdb05924528daaef6285f145df003c5747ab35/composer.lock
node bin/composer-lockdiff.js old.lock new.lock
```

```text
packages: 0 added, 0 removed, 36 changed version

MEDIUM abandoned   dragon-code/pretty-array 4.2.0 [dev]
       newly marked abandoned

MEDIUM abandoned   dragon-code/support 6.17.1 [dev]
       newly marked abandoned; suggested replacement: illuminate/support

MEDIUM url-repo    vlucas/phpdotenv v5.7.0
       dist repository changed on api.github.com: vlucas/phpdotenv -> phpdotenv/phpdotenv

MEDIUM url-repo    vlucas/phpdotenv v5.7.0
       source repository changed on github.com: vlucas/phpdotenv -> phpdotenv/phpdotenv

findings: 0 high, 4 medium, 0 low
```

A finding is a question for the reviewer, not a verdict. Here it is "did phpdotenv really move?"

**Accept a finding, choose what fails, get JSON or Markdown:**

```sh
node bin/composer-lockdiff.js old.lock new.lock --allow url-repo:vlucas/phpdotenv --allow abandoned
node bin/composer-lockdiff.js old.lock new.lock --fail-on high
node bin/composer-lockdiff.js old.lock new.lock --json
node bin/composer-lockdiff.js old.lock new.lock --markdown
```

Allowed findings are still printed, marked `[allowed]`. `--markdown` prints the findings as one table with severity, rule, package, version and message, ready to paste into a pull request comment; it cannot be combined with `--json`. JSON findings have `rule`, `severity`, `package`, `oldVersion`, `newVersion`, `dev`, `allowed`, `message`, `from` and `to`; URL findings add `field`.

| Exit code | Meaning |
| --- | --- |
| 0 | nothing at or above `--fail-on` (default `low`, so any finding fails) |
| 1 | at least one finding that is not allowed |
| 2 | bad usage, or a file that is not a readable lock |

Run with `--help` for all options.

## Why it exists, and how it differs

A `composer update` can rewrite thousands of lock lines. Good tools already summarise versions; this one ignores ordinary version bumps and reports only the metadata changes above.

- [ion-bazan/composer-diff](https://github.com/IonBazan/composer-diff) is the better choice for a readable list of version changes. It can show licenses and same-version metadata changes, and `--strict` fails on any change. It has no rules for plugins, URL hosts or abandonment.
- [lockvet](https://github.com/matteo-sung/lockvet) covers many ecosystems and checks vulnerabilities, release age and licenses through online services. Its Composer parser does not read package type, URLs, scripts or `abandoned` from the lock.
- [composer-guard](https://github.com/OTA-EITA/composer-guard) checks the current project's configuration and lock, rather than what changed between two locks.
- [Private Packagist Update Review](https://packagist.com/docs/update-review) comments on pull requests, including on URL changes. It is part of a commercial hosted product.
- `composer audit` checks known advisories. Keep running it; this tool does not look up vulnerabilities.

Checked in December 2026. [NOTES.md](NOTES.md) has the details.

## Gotchas

- **Dependency scripts are not executed by Composer.** [Only the root `composer.json` scripts run](https://getcomposer.org/doc/articles/scripts.md). The `scripts` rule reports an unusual lock entry, not code that will run. Your own hooks live in `composer.json`, which this tool does not read, so review that file too.
- **A new plugin does not always run.** Since Composer 2.2, [`allow-plugins`](https://getcomposer.org/doc/06-config.md#allow-plugins) decides that. Check it when `new-plugin` fires.
- **`abandoned` is only as fresh as the lock.** Composer records it when the lock is written.
- **`big-version` is a rough heuristic.** Calendar versions such as `2026.1.0` trigger it, and a package you already had jumping to 99.0 does not. Tune it with `--big-version`.
- **`url-repo` knows GitHub, GitLab, Bitbucket and Forgejo dist URLs.** For other dist hosts only a host change is detected. Source URLs are always compared.
- **Same URL, new commit is not flagged.** A malicious release from the usual repository looks like any other update here.
- **Comparing against an empty lock flags every package's host**, because every host is new.
