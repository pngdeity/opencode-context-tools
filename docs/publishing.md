# Publishing these packages

Written after a release run failed in a way the workflow made look like a
repository problem. Read this before changing any `publish.yml`.

## The trigger is `workflow_dispatch`, not a tag

Both released repositories carry a ruleset named `release-gating` that blocks
tag creation, update, and deletion with no bypass actors. A `push: tags: v*`
trigger could therefore only be reached by granting a bypass, which is the hole
the ruleset exists to close. A GitHub Release is not an alternative: the ruleset
applies to tags however they are created.

So a release is a dispatched run of `publish.yml` from `main`. The
`npm-publish` environment pins the run to `main` and requires a reviewer. The
reviewer step is mostly about a stolen or automated token: an attacker holding
a credential that can dispatch a workflow still cannot approve the deployment.

## First publish of a new package name

Trusted publishing cannot be configured before the package exists, and npm
rejects the OIDC exchange for an unknown package with `404 Not Found - PUT
https://registry.npmjs.org/<pkg>`, which reads like a permissions problem and is
not. The bootstrap is:

1. `npm login` locally, publish once **without** `--provenance`, then
   `npm logout`.
2. On npmjs.com, add the trusted publisher: repository `opencode-<name>`,
   workflow filename `publish.yml`, environment `npm-publish`.
3. Turn on "Require two-factor authentication and disallow tokens".

From then on the unchanged workflow publishes with an attestation. Provenance
does not fall back: if the attestation cannot be generated the whole publish
aborts.

## A successful publish run does not prove a version was published

`opencode-codeintel` has a tag `v0.1.2` whose publish run concluded `success`
while no 0.1.2 exists on npm. Mistype a version, or tag a commit whose
`package.json` repeats a published version, and the run can do nothing
interesting and still exit zero. Verify against the registry, not the run list:

```bash
curl -fsSL https://registry.npmjs.org/@pngdeity/<pkg> \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(list(d["versions"]), d["dist-tags"])'
```

The attestation is the authority on what a version contains. Its
`resolvedDependencies[0].digest.gitCommit` names the exact commit and its
`buildDefinition.externalParameters.workflow` names the workflow ref and path:

```bash
curl -fsSL "https://registry.npmjs.org/-/npm/v1/attestations/@pngdeity%2f<pkg>@<version>" \
  | python3 -c 'import json,sys,base64; a=json.load(sys.stdin)["attestations"]; print([x["predicateType"] for x in a])'
```

`dist.signatures` is not provenance. It is npm's own registry signature and
every package has one.

## Versioning

`package.json` is the source of truth for a version, and the environment pin is
what makes that safe to say. Do not reintroduce a tag-exists check: the ruleset
blocks tag creation, so such a check would deadlock releases.
