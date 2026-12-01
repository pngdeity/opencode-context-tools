# Publishing these packages

Written after a release run failed in a way the workflow made look like a
repository problem. Read this before changing any `publish.yml`. Everything
below was checked against npm's own documentation and against runs that actually
published, not inferred.

## The trigger is `workflow_dispatch`, not a tag

Both released repositories carry a ruleset named `release-gating` that blocks
tag creation, update, and deletion with no bypass actors. A `push: tags: v*`
trigger could therefore only be reached by granting a bypass, which is the hole
the ruleset exists to close. A GitHub Release is not an alternative: the ruleset
applies to tags however they are created.

So a release is a dispatched run of `publish.yml` from `main`. The
`npm-publish` environment pins the run to `main` and requires a reviewer. The
reviewer step is mostly about a stolen or automated token: an attacker holding a
credential that can dispatch a workflow still cannot approve the deployment.

## Versions must stay ahead of npm, not ahead of the tag

npm rejects a version that has already been published, and the first CI release
of each package failed for exactly that reason: the field publish that
bootstrapped the registry entry had already consumed the version named on
`main`. Bump `package.json` **past the published version** before dispatching.
A version equal to or below a published one fails with
`cannot publish over the previously published versions`.

## The first publish of a new package name

Trusted publishing needs the package to exist: the npm site can only attach a
trusted publisher to a package that already exists, and `npm trust` requires it
too. npm rejects the OIDC exchange for an unknown package with `404 Not Found -
PUT https://registry.npmjs.org/<pkg>`, which reads like a permissions problem
and is not. The bootstrap:

1. `npm login --auth-type=web`, then publish once **without** `--provenance`
   (provenance outside CI is not supported and aborts the publish).
2. Attach the trusted publisher — either on npmjs.com under the package's
   Settings → Trusted Publisher, or with `npm trust github`, which needs npm
   ≥ 11.15.0, account 2FA, and interactive 2FA. Fields: repository
   `pngdeity/opencode-<name>`, workflow filename `publish.yml` (filename only,
   with extension), environment `npm-publish`, and **Allow npm publish** — the
   permission checkboxes are required, and a configuration created today
   defaults to allowing only `npm stage publish`, which this workflow does not
   use.
3. `npm logout`.

Two traps in that step. A new trusted publisher must complete its first
successful publish within **2 days** or it expires and must be recreated. And
npm does not validate the configuration when saving it, so a wrong field only
surfaces when the publish fails.

Deleting a package does not free its versions: after deleting a package the
same name and version cannot be republished for 24 hours.

## The workflow needs no provenance flag

Publishing through a trusted publisher from GitHub Actions generates provenance
automatically, and the released versions carry both
`github.com/npm/attestation/.../publish/v0.1` and `slsa.dev/provenance/v1`
attestations that name the commit and `.github/workflows/publish.yml` on
`refs/heads/main`. `--provenance` was redundant and has been removed;
`publishConfig.provenance: true` is worse than redundant — it makes a local
publish abort, because there is no CI provider to attest to.

Attestation is skipped unless all three hold: trusted publishing, a public
repository, and a public package.

The workflow's `id-token: write` is the requirement that matters, and the
`repository.url` in `package.json` must match the GitHub repository exactly or
the publish is refused.

## Locking publishing down

On npmjs.com under the package's Settings → Publishing access, choose "Require
two-factor authentication and disallow tokens" once the trusted publisher is
confirmed working. Note what that does to a local publish: it requires an
interactive 2FA prompt and forbids granular access tokens, so a machine publish
becomes impossible rather than merely awkward. Order matters — verify the OIDC
publish first, then restrict, then `npm logout`.

npm's recommended maximum is stage-only publishing (trusted publisher limited to
`npm stage publish`, released with `npm stage approve`). That is stricter than
what is configured here and would require redesigning the workflow around the
staged flow; the current setup allows direct `npm publish`.

## A successful publish run does not prove a version was published

A tag whose publish run concluded `success` while npm never received the version
is not hypothetical: `opencode-codeintel`'s `v0.1.2` is exactly that. Mistype a
version, or tag a commit whose `package.json` repeats a published version, and
the run can do nothing interesting and still exit zero. Verify against the
registry, not the run list:

```bash
curl -fsSL https://registry.npmjs.org/@pngdeity/<pkg> \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(list(d["versions"]), d["dist-tags"])'
```

The packument can lag a successful publish by a minute or two. That is
propagation, not failure — fetch the exact version URL to check.

The attestation is the authority on what a version contains. Its
`resolvedDependencies[0].digest.gitCommit` names the exact commit and its
`buildDefinition.externalParameters.workflow` names the workflow ref and path:

```bash
curl -fsSL "https://registry.npmjs.org/-/npm/v1/attestations/@pngdeity%2f<pkg>@<version>" \
  | python3 -c 'import json,sys; a=json.load(sys.stdin)["attestations"]; print([x["predicateType"] for x in a])'
```

`dist.signatures` is not provenance. It is npm's own registry signature and
every package has one.

## Versioning

`package.json` is the source of truth for a version, and the environment pin is
what makes that safe to say. Do not reintroduce a tag-exists check: the ruleset
blocks tag creation, so such a check would deadlock releases.
