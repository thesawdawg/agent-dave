# Versions, releases and commits

DAVE uses [semver](https://semver.org) (`MAJOR.MINOR.PATCH`) and [Conventional Commits](https://www.conventionalcommits.org).
Package versions live in `packages/dave/package.json` and `packages/guard/package.json`. The two previews currently use the same version so that Core ships the matching Guard. Each has a changelog. The root manifest and tag tooling below track the development checkout separately.

Build both previews with `node scripts/pack-core.mjs`. It stages reviewed files, converts TypeScript to JavaScript for Node and checks each npm archive against the manifest. Verify the archives in isolated Pi profiles before publishing. Release Core as described in [Releasing pi-dave to npm](#releasing-pi-dave-to-npm). The metadata directories alone lack runtime files. Standalone Guard remains private for a separate release.

## Releasing pi-dave to npm

Merging a new version to `main` releases it. `.github/workflows/release-pi-dave.yml` checks and builds the package, stages it on
npm, then tags the commit `pi-dave-vX.Y.Z`. A staged version is not public until a maintainer approves it with 2FA. The workflow signs in through npm trusted publishing, so there is no npm token to store.

1. In a pull request, set the new version in `packages/dave/package.json` and `packages/guard/package.json` and add both changelog entries.
2. Merge it when you are ready to release. Merges that keep a released version do nothing.
3. When the workflow passes, compare the SHA-256 in its summary with the staged file, then approve it on npmjs.com or here.

   ```bash
   npm stage list pi-dave
   npm stage download <stage-id>
   npm stage approve <stage-id>
   ```

If a run fails before staging, nothing is tagged. Merge a fix and the same version is tried again. A tag means the version was
staged, so if you reject it on npm, move on to the next version number. A manual run from the Actions tab only checks and builds.

Every version gets npm's `latest` tag while there is no stable release. Once there is one, change `--tag` in the workflow so that
alphas stop replacing it. The `vX.Y.Z` tags below belong to the development checkout and do not start this workflow.

### One-time npm setup

Do this once the workflow is on GitHub and you are ready to release. npm drops the connection if its first publish does not succeed within two days.

```bash
npm trust github pi-dave --file release-pi-dave.yml --repo thesawdawg/agent-dave --allow-stage-publish
```

After the first release works, choose **Require two-factor authentication and disallow tokens** under the package's
**Settings → Publishing access** on npmjs.com.

The check tools are pinned in `.github/ci`. Update that Pi version when DAVE starts to depend on a newer one.

## Commit messages

`type(scope): description`, first line at most 100 characters, types `feat fix docs style refactor perf test build ci chore revert`.
Add `!` after the type (or a `BREAKING CHANGE:` line in the body) for a breaking change. A `commit-msg` hook rejects anything else;
enable it in a clone with `git config core.hooksPath .githooks`. Merge, revert and fixup messages git writes itself pass.
The same format works with commitizen (`cz commit`, `cz bump`) if you prefer it; nothing here needs it.

## What bumps the version

Once per push of a stage that is ready to test, `scripts/release.mjs` looks at the commits since the last tag and applies the highest bump:

| Commits since the last tag | Bump |
|---|---|
| a breaking change | major (while the version is 0.x, minor) |
| `feat` | minor |
| `fix`, `perf` | patch |
| only `docs`, `chore`, `test`, `refactor`, `style`, `build`, `ci` | no release |

## Cutting a release

```bash
node scripts/release.mjs --dry-run                       # what it would do
node scripts/release.mjs --summary-file notes.md         # do it
git push origin main --follow-tags                       # publish the commit and its tag
```

It updates `package.json` and `CHANGELOG.md`, commits just those two files as `chore(release): vX.Y.Z` (other uncommitted work stays as it is)
and creates the annotated tag. It never pushes. The summary is written by a person or the AI that did the work: a short paragraph on
what changed and what it means for someone using DAVE. The commit list under it is generated. pi shows the changelog to people when
the package version goes up. Make a GitHub Release by hand for major versions only.

## What users see

`/dave version` reads the installed manifest offline. `/dave upgrade` shows Pi's update command. For an unpinned npm installation, use `pi update --extensions`, restart Pi, then check `/guard policy update`. Local preview directories stay in place until replaced.

## Version 1.0.0

Not before all of these are true, each done by a user from the command line or terminal UI alone:

1. **Installs cleanly:** the one-line install works on a fresh machine (checklist N).
2. **Updates cleanly:** `pi update --extensions` from the previous release leaves everything working (checklist P).
3. **Passes security checks:** the guard, secrets protection and approval checklists (sections C to E, K, M) pass, and the gaps listed in the roadmap are closed or accepted.
4. **Performs Sawyer's own set of tasks:** the personal task list, to be written down here before 1.0.0 is cut: _(Sawyer to add)_.
