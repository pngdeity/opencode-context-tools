# AGENTS.md

<!-- Keep this file short. It is a table of contents, not a manual: instructions
     that are not in context while an agent is working do not exist, and a second
     full copy of the README rots into rules nobody can verify. Long-form
     decisions belong in docs/ or the README, referenced from here. -->

## This repository

`opencode-context-tools`: an OpenCode V2 plugin exposing two agent-callable
tools (`context_report`, `context_compact`), a `session.hook("context")`
compaction reminder, and the occupancy TUI components that other plugins import
as `@pngdeity/opencode-context-tools/tui` and
`@pngdeity/opencode-context-tools/occupancy-metric`.

What lives where:

- `README.md` is the user-facing surface: install, configuration, the local
  development loop, and the export map. Read it before changing anything a user
  sees.
- `docs/publishing.md` is the release runbook and the record of what went wrong
  getting here. Read it before touching versioning, `.github/workflows/`, or
  anything npm-related.
- `index.ts` is the manifest entrypoint (a re-export); `src/` is the plugin,
  `tui.tsx` is the TUI half, `src/occupancy*.ts` is the metric and view logic.
- `tests/` and `src/**/*.test.ts` are the suite. Do not create a `docs/`
  document for anything already covered by a comment in the code it describes.

## Commands

Run these before claiming work is done. From the repository root.

```bash
bun test                     # the suite; no install step is needed
bunx biome check .           # formatter and linter of record
bun pm pack --dry-run        # proves the published file list
```

There is no build step and no `node_modules` here: the package is TypeScript
sources run directly by bun, and its devDependencies are not installed. That
means **`tsc --noEmit` cannot run** (it fails with `TS2688` on the
`bun-types` declaration). Biome is the static gate instead; do not add a `tsc`
step to CI as if it worked.

## Releasing

Releases are dispatched from `main`. `.github/workflows/publish.yml`, the
`npm-publish` environment, and the trusted publisher on npm all have to agree on
the repository name, the workflow filename, and the environment name.

The two rules that cost real time to learn:

- **Bump the version past what npm already has.** npm refuses to publish over an
  existing version, and every field publish updates what "already has" means.
- **Never re-add `--provenance`, and never set
  `publishConfig.provenance: true`.** Attestation is automatic under trusted
  publishing; the local override makes a field publish abort.

Procedure, verification, and the full set of prior mistakes: `docs/publishing.md`.

## The local installation is not this repository

This repository is one of several places the loaded plugin can come from. On the
developer's own host the config root pins either a packed tarball from
`~/.local/share/opencode/packs/` or the repository path itself, depending on the
plugin; the pin is visible in `~/.config/opencode/package.json`. Editing this
tree changes what the server loads **only** when the pin is a path.

Never assume an edit is live. If it must be applied, follow the "Local
development loop" section of the README — pack, re-install with
`--linker=hoisted`, then restart the service — and treat an unpinned change as
unshipped.

## Tool contracts that are easy to break silently

The suite exercises pure helpers, and for a long time nothing invoked the
registered tools at all. A commit that deleted two imports while leaving their
call sites shipped to users as a `ReferenceError` on every `context_report` call,
and the suite stayed green. There is now a regression test that executes every
registered tool — keep it, and add to it when you add a tool or an import. The
first version of that test passed an empty message list and a stub context, so
it exercised only the early-return arms; the real failure was in the report and
compact paths. The suite therefore also drives both tools with messages that
carry token usage and with a context that has no `compact` or `model`, which is
the shape the server actually hands over.

Rules of thumb:

- A tool is `{ tool: { transform: (fn) => fn({ namespace, add }) }, session:
  { context: async () => [] } }` in tests; no real server is needed.
- Anything that reads the live session database must degrade rather than throw
  when the database or a column is missing.
- `context_compact` resets the window's baseline. It is not a way to reclaim
  space inside an open task.

## Conventions

- No comments unless they carry a decision that the code cannot.
- Long-form decisions go in `docs/`; this file stays a table of contents.
- Commits are signed (`git commit -S`) and describe why, not what.
