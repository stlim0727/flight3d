# Flight3d agent orientation

Flight3d is a browser flight simulator built with Three.js and Vite, using npm
and ES modules. Source and executable configuration take precedence over dated
claims in README.md, ARCHITECTURE.md, or CODE_METRICS.md.

## User shorthand

Treat these acronyms as instructions when used as commands in a task or PR context:

- **`arc` — address review comments:** run `npm run pr:arc` to inspect the PR's
  current review comments and checks in one call, validate feedback, implement
  actionable fixes, run relevant checks, push updates, reply to comments, and
  resolve threads (`npm run pr:arc -- --resolve <threadId> ...`) when addressed.
  Use `--wait` (`npm run pr:arc -- --wait`) to wait for in-flight CI checks in a single
  call instead of polling across turns. Explain any feedback that does not warrant a change.
  Follow the repository's review workflow.
- **`mac` — merge (PR) and clean up (worktree and directory):** run `npm run pr:mac`
  to verify required CI, reviews, and merge gates, merge the intended PR, remove its
  completed task worktree and directory, delete the merged branch, and fast-forward
  the clean shared checkout in one step. Preserve uncommitted or unrelated work. If
  merging is blocked, report the blocker and keep the task worktree intact.

Apply these commands to the current task/PR; ask which target only when ambiguous.
These shorthands retain the repository's existing checks and approval requirements.

## Start here

Workflow rules that apply to every agent:

1. Create a new git worktree for each task (`npm run wt:new -- <branch> [path]` or `git fetch origin && git worktree add -b <branch> <path> origin/main`) BEFORE reading or modifying files so you always inspect `origin/main` rather than a stale shared checkout. Never edit directly in the shared checkout and never blindly copy whole files across checkouts (apply focused edits or `git diff`/`git apply` to prevent clobbering concurrent work or recent commits).
2. Before committing or opening a PR, inspect `git diff origin/main` to verify that only intentional scoped changes are present and that no unrelated code or recent features from other PRs were accidentally deleted (`-` lines).
3. Open a pull request when the work is ready: commit to a focused branch, push, and open a PR — unless the user explicitly requests local-only work.
4. Multiple agents may work in this repository at the same time. Inspect git status before editing, never assume exclusive access, and leave other agents' and the user's edits untouched.
5. Avoid running the full test suite (`npm test`) locally when it is long and almost identical to the remote CI test suite. Run focused unit tests (`node --test tests/<name>.test.js`) and fast syntax checks (`npm run check`) locally, then boldly push to let CI test verify it.
6. After opening or updating a PR, follow the global `~/.agents/PR_FOLLOWTHROUGH.md` loop in the same task: one `npm run pr:arc` call (add `--wait` for in-flight checks) for status, validate and fix actionable feedback, rebase conflicts without clobbering other commits, reproduce CI failures before editing, recheck once, resolve only fixed threads, then `npm run pr:mac` to wait for CI and merge. Never poll `gh pr checks` across turns or merge with failing/pending checks.
7. Commit with your own real agent git identity (for example `-c user.name="Antigravity" -c user.email="antigravity@google.com"`), never blindly copying another agent's `git config` from a shared checkout.

- Read the relevant row in [the task map](docs/development/agent-task-map.md).
- Follow [working rules](docs/development/agent-working-rules.md). Load only
  references relevant to the change; exclude node_modules, dist, browser profiles,
  and worktrees from routine searches.
- Keep this file an orientation index; put detailed procedures under docs/development.

## Commands

Use Node 22.23.2 (`.node-version`; Vite 8 requires at least 22.12.0) and npm from the repository root.

```sh
npm ci
npm run check
npm test
npm run build
```

`check` verifies JavaScript syntax and immutable GitHub action references.
GitHub Actions runs the same checks, tests, and production build. Avoid running the
long local test suite (`npm test`) when it is almost identical to CI. Use a focused
`node --test tests/<name>.test.js` during development and boldly push to let CI test
verify it. Reserve full local test runs strictly for changing CI configuration
or when no remote CI result is available. Avoid repeated full runs without a new
change or unresolved failure.

Browser scenarios (`test:flight`, `test:crash`, `test:mobile`, `test:demo`) require
separate setup and are not part of the default CI gate. See
[CI and verification](docs/development/ci.md) before running them.
Hardware GPU acceleration is available via Vulkan (`--use-gl=angle --use-angle=vulkan`)
for accounts with `/dev/dri/renderD128` access (`render`/`video` groups), yielding
~8.25x real-time simulation and sub-second screenshot capture. Routine screenshots
are opt-in via `--screenshots` (`npm run test:flight:visual`).

## Browser and GPU requirements

- Use Obscura for ordinary browser work; use installed Chrome for WebGL/3D.
- Chrome WebGL/3D tests require hardware GPU acceleration, including headless.
  Never disable the GPU or silently select software rendering. Software requires
  explicit user approval for that task.
- Follow [browser GPU setup](docs/development/browser-gpu.md) before any browser
  scenario: check device access in the actual executor, inspect the hardware
  renderer, and verify shader drawing with readPixels using
  `node scripts/verify-browser-gpu.mjs <CDP endpoint>`.
- Audit browser wrappers, MCP arguments and old script defaults; a hidden device
  in the agent sandbox is not proof that the host has no GPU. Carry these rules
  into delegated-agent instructions and report which browser supplied evidence.

## Simulation changes

- Before changing flight behavior, use the [core change guide](docs/development/flightsim-core-change-guide.md)
  to choose flightsim-core, the Flight3d adapter, or coordinated changes in both repositories.
- Derive visible behavior from continuous physics state, not behavior-switch
  conditionals; see [modeling principles](docs/development/physics-modeling-principles.md).
- Check coordinate frames, units, force/moment signs, and timestep assumptions in
  ARCHITECTURE.md against current source before changing physics or cameras.
- Keep pure physics behavior testable independently of DOM, WebGL, and audio.
- Test stateful behavior across sequences: hold/release, reset, stage transitions,
  touchdown, and recovery, as relevant. A single frame does not prove stability.
- A production build proves bundling; Node tests prove only the logic exercised.
  Rendering, touch, camera framing, and audio changes need browser evidence.
- Record actual checks and limitations. Do not claim screenshots, deployment,
  browser acceptance, or remote CI success from a build alone.
- Keep core addon-agnostic: only the three built-in aircraft (`B738`, `F16`, `C172`)
  belong in core (`flight3d` and `flightsim-core`). Never hardcode addon planes
  (such as Concorde or any other external aircraft) in core code or registries;
  inject them solely via addon manifests.
