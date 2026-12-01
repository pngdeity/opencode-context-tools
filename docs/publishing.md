# Publishing these packages

Read this before changing any `publish.yml`, before bumping a version, and
before concluding that a failed run is a repository problem. Everything below
was checked against npm's own documentation and against runs that actually
published. The mistakes listed at the end are ones that were made here.

## The trigger is `workflow_dispatch`, not a tag

Both released repositories carry a ruleset named `release-gating` that blocks
tag creation, update, and deletion with no bypass actors. A `push: tags: v*`
trigger could therefore only be reached by granting a bypass, which is the hole
the ruleset exists to close. A GitHub Release is not an alternative: the ruleset
applies to tags however they are created. Do not reintroduce a tag check into
the workflow either — it would deadlock, because the tag it tests for can never
be created.

A release is therefore a dispatched run of `publish.yml` from `main`:

```bash
git push origin main
gh workflow run publish.yml --repo pngdeity/opencode-<name> --ref main
```

The `npm-publish` environment pins the run to `main` and requires a reviewer, so
the dispatch parks at `waiting` until the deployment is approved:

```bash
RUN=$(gh run list --repo pngdeity/opencode-<name> --workflow publish.yml \
  --limit 1 --json databaseId -q '.[0].databaseId')
gh api repos/pngdeity/opencode-<name>/actions/runs/$RUN/pending_deployments \
  -q '.[] | .environment.name'                     # expect npm-publish
ENVID=$(gh api repos/pngdeity/opencode-<name>/environments/npm-publish -q '.id')
gh api -X POST repos/pngdeity/opencode-<name>/actions/runs/$RUN/pending_deployments \
  -F "environment_ids[]=$ENVID" -f state=approved -f comment="approve <version>"
```

The reviewer gate is about a stolen or automated credential: whoever holds one
can dispatch a workflow but still cannot approve the deployment.

## Versions must stay ahead of npm, not ahead of the tag

npm rejects a version that has already been published. **The first CI release of
each package failed for exactly this reason**, not for an authentication reason:
the field publish that bootstrapped the registry entry had already consumed the
version named on `main`. The error is
`cannot publish over the previously published versions: <version>`.

So: check the registry, then bump `package.json` past whatever it reports.
Never assume that "the version on `main` is newer than the tag" is enough.

## The first publish of a new package name

Trusted publishing needs the package to exist: npm can only attach a trusted
publisher to an existing package, and an OIDC exchange for an unknown name is
refused with `404 Not Found - PUT https://registry.npmjs.org/<pkg>`, which reads
like a permissions problem and is not. The bootstrap, in order:

1. `npm login --auth-type=web` (browser flow; see the terminal section below).
2. Publish once, **without** `--provenance`: `npm publish --access public`.
3. Attach the trusted publisher, either on npmjs.com under the package's
   Settings → Trusted Publisher, or with the CLI:

   ```bash
   npm trust github @pngdeity/opencode-<name> \
     --file publish.yml --repo pngdeity/opencode-<name> \
     --env npm-publish --allow-publish
   ```

   `npm trust` needs npm ≥ 11.15.0, account-level 2FA, and an interactive 2FA
   challenge; a granular access token with bypass-2FA is refused. `--allow-publish`
   is not optional: a configuration created after 2026-09-03 defaults to
   allowing only `npm stage publish`, which this workflow does not use.
   Verify with `npm trust list @pngdeity/opencode-<name>` — it must show
   `permissions: publish, stage publish` and the expected repository, file and
   environment.
4. Bump the version again, because the bootstrap publish consumed the current
   one (see above), and dispatch the workflow.
5. `npm logout`, once the OIDC path is proven.

Two traps in that sequence. A new trusted publisher must complete its first
successful publish within **2 days** or it expires and has to be recreated. And
npm does not validate the configuration when saving it, so a wrong field only
surfaces when the publish fails. All fields are case-sensitive and the workflow
filename is a filename, not a path.

Deleting a package does not free its versions: after deleting a package the
same name and version cannot be republished for 24 hours.

## Running npm by hand from an agent session

npm's browser flows need a terminal. Without a pseudo-terminal, `npm login`
prints a URL and then cannot observe the completion, and an `npm publish` that
needs a one-time password prints `https://www.npmjs.com/auth/cli/***` and exits
— **with the URL already redacted**, so it cannot be handed to a human
afterwards.

The recipe that works:

```bash
(setsid script -qec "npm publish --access public" /tmp/opencode/pub.ts \
   > /tmp/opencode/pub.log 2>&1 &)
sleep 20 && tr '\r' '\n' < /tmp/opencode/pub.log \
  | rg -o 'https://www\.npmjs\.com/auth/cli/[A-Za-z0-9_-]+' | tail -1
```

- `script` gives the command the PTY it needs; `setsid` keeps it alive after the
  shell that started it exits.
- Impatience is a failure mode: the publish finishes **before** the verifying
  `curl` does. Do not kill a run because the packument is not updated yet, and
  do not start a second copy while the first is running.
- For y/N prompts (`npm trust` asks "Do you want to proceed?"), pipe the answer:
  `printf 'y\n' | setsid script -qec "..."`.
- npm's user config on this host is `~/.config/npm/npmrc`, not `~/.npmrc`.

## The workflow needs no provenance flag

Publishing through a trusted publisher from GitHub Actions generates provenance
automatically. Released versions carry both
`github.com/npm/attestation/.../publish/v0.1` and `slsa.dev/provenance/v1`
attestations naming the commit and `.github/workflows/publish.yml` on
`refs/heads/main`.

`--provenance` is redundant and has been removed from both workflows.
`publishConfig.provenance: true` is worse: it makes a **local** publish abort
with `Automatic provenance generation not supported for provider: null`, because
there is no CI provider to attest to. Do not re-add either.

Attestation is skipped unless all three hold: trusted publishing, a public
repository, and a public package. The workflow's `id-token: write` is the part
that matters, and `repository.url` in `package.json` must match the GitHub
repository exactly.

## Verifying a release actually happened

A green run list proves nothing about the registry. `opencode-codeintel`'s
`v0.1.2` has a publish run that concluded `success` while npm never received the
version. Check the registry:

```bash
curl -fsSL https://registry.npmjs.org/@pngdeity/opencode-<name> \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(list(d["versions"]), d["dist-tags"])'
```

The packument can lag a successful publish by a minute or two. Fetch the exact
version URL (`…/opencode-<name>/<version>`) to distinguish propagation from
failure.

The attestation is the authority on what a version contains:

```bash
curl -fsSL "https://registry.npmjs.org/-/npm/v1/attestations/@pngdeity%2fopencode-<name>@<version>" \
  | python3 -c 'import json,sys; a=json.load(sys.stdin)["attestations"]; print([x["predicateType"] for x in a])'
```

Expect exactly two predicate types after a CI publish; a bootstrap publish has
none. `dist.signatures` is **not** provenance — it is npm's own registry
signature and every package has one.

## Security posture

The trusted publisher is allowed direct `npm publish` rather than stage-only.
npm's recommended maximum (trusted publisher limited to `npm stage publish`,
released with `npm stage approve`, which always needs interactive auth) is
stricter and would require redesigning the workflow around the staged flow. That
redesign has not been done.

"Require two-factor authentication and disallow tokens" is **not** enabled on
either package. Enabling it is the last step and is not reversible in spirit: it
makes a local publish impossible rather than merely awkward, because it requires
an interactive 2FA prompt and rejects granular access tokens even with bypass
2FA. Turn it on only after you are satisfied with the CI path, and then
`npm logout` so no token sits on the host.

## Mistakes already made here

Listed so they are not repeated.

- Editing the `.github` workflow without first checking whether the version on
  `main` was already published, then reading the resulting refusal as a broken
  pipeline. It was working correctly.
- Carrying `--provenance` in the workflow and `publishConfig.provenance: true`
  in `package.json` at the same time, which made the local bootstrap abort while
  doing nothing useful in CI.
- Reaching for `npm stage publish`, which can never work from a non-interactive
  runner: every `stage` subcommand except `publish` requires interactive auth,
  and `stage publish` needs a TTY (`runner=false`).
- Treating a printed `https://www.npmjs.com/auth/cli/***` as a usable URL. It is
  the redacted form printed after the CLI has given up; the real URL only
  appears under a PTY.
- Killing a `setsid script` publish because the registry had not updated yet.
  Both bootstrap publishes succeeded and only appeared a minute or two later.
