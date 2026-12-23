# Versions, releases and commits

DAVE uses [semver](https://semver.org) (`MAJOR.MINOR.PATCH`) and [Conventional Commits](https://www.conventionalcommits.org).
Package versions live in `packages/dave/package.json` and `packages/guard/package.json`. The two previews currently use the same version so that Core ships the matching Guard. Each has a changelog. The root manifest and tag tooling below track the development checkout separately.

Each optional add-on has its own folder in `packages/`, with its own version and changelog.

Build every package with `node scripts/pack-core.mjs`, or one with `node scripts/pack-core.mjs <folder>`. It stages reviewed files, converts TypeScript to JavaScript for Node and checks each npm archive against the manifest. It stops if a listed file imports one that is not listed. Verify the archives in isolated Pi profiles before publishing. Release Core as described in [Releasing pi-dave to npm](#releasing-pi-dave-to-npm). The metadata directories alone lack runtime files. Standalone Guard remains private for a separate release.

## Releasing pi-dave to npm

Merging to `main` releases `pi-dave` when the merge changes what the package ships. `.github/workflows/release-pi-dave.yml` works
out the next version, checks and builds the package with it, commits `chore(release): pi-dave X.Y.Z` to `main`, stages the package on
npm, then tags that commit `pi-dave-vX.Y.Z`. A staged version is not public until a maintainer approves it with 2FA. The workflow
signs in through npm trusted publishing, so there is no npm token to store.

`scripts/bump-pi-dave.mjs` reads the commits since the last `pi-dave-v` tag. A commit counts only if it touches a file listed in
`packages/dave/package.json` or `packages/guard/package.json`, one of those manifests, or the pack script. The highest one decides:

| Commits that touch the package | Bump |
|---|---|
| a breaking change | major (while the version is 0.x, minor) |
| `feat` | minor |
| any other type, or none | patch |
| `docs`, `test`, `ci`, `style`, `chore(release)` | no release |

While the version is a pre-release, a bump its base version already covers only counts up: a `feat` takes `0.2.0-alpha.7` to
`0.2.0-alpha.8`. Preview a merge with `node scripts/bump-pi-dave.mjs --dry-run`.

1. Write commit messages for the people who read the changelog: they become its entry. With a squash merge, that is the squash message.
2. Merge. A merge that does not change the package does nothing.
3. When the workflow passes, compare the SHA-256 in its summary with the staged file, then approve it on npmjs.com or here.

   ```bash
   npm stage list pi-dave
   npm stage download <stage-id>
   npm stage approve <stage-id>
   ```

### Add-ons

Every folder in `packages/` whose `package.json` is not `private` is released by the same workflow and rules, with its own version and
a `<name>-vX.Y.Z` tag. Its name must start with `pi-dave-`. A merge releases only the packages whose files it changed. A change to a
helper file that several packages ship releases each of them, and each needs its own approval. Preview one with
`node scripts/bump-pi-dave.mjs <folder> --dry-run`.

An add-on's first release uses the version in its `package.json`, so write its first changelog entry by hand. Until the package exists on
npm, the workflow skips it with a warning and releases the others. If staging fails for one package, the others are still staged and
tagged: re-run the failed jobs, or merge a fix.

### Choosing a version and fixing a failed run

To choose the version yourself, such as the first stable one, set it in both package manifests and add both changelog entries in the
pull request. The workflow then releases that version as it is.

If a run fails before staging, nothing is tagged. Re-run it, or merge a fix, and the same version is tried again. If only the `tag`
job fails, re-run just that job: the version is already staged. A tag means the version was staged, so if you reject it on npm, the
next merge that changes the package moves on to the next number. If `main` moves during the checks, the newer merge's run releases
both. npm's build record names the merged commit, and the tag names the bump commit right after it. A manual run from the Actions
tab only checks and builds. If `main` gets branch protection, the workflow needs permission to push to it.

Every version gets npm's `latest` tag while there is no stable release. Once there is one, change `--tag` in the workflow so that
alphas stop replacing it. The `vX.Y.Z` tags below belong to the development checkout and do not start this workflow.

### One-time npm setup

Do this once the workflow is on GitHub and you are ready to release. npm drops the connection if its first publish does not succeed within two days.

```bash
npm trust github pi-dave --file release-pi-dave.yml --repo thesawdawg/agent-dave --allow-stage-publish
```

An add-on needs the same connection under its own name, to the same workflow file. Create its package on npm first.

After the first release works, choose **Require two-factor authentication and disallow tokens** under the package's
**Settings → Publishing access** on npmjs.com.

The check tools are pinned in `.github/ci`. Update that Pi version when DAVE starts to depend on a newer one.

## Commit messages

`type(scope): description`, first line at most 100 characters, types `feat fix docs style refactor perf test build ci chore revert`.
Add `!` after the type (or a `BREAKING CHANGE:` line in the body) for a breaking change. A `commit-msg` hook rejects anything else;
enable it in a clone with `git config core.hooksPath .githooks`. Merge, revert and fixup messages git writes itself pass.
The same format works with commitizen (`cz commit`, `cz bump`) if you prefer it; nothing here needs it.

## What bumps the development checkout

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
