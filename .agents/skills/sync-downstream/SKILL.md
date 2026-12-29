---
name: sync-downstream
description: Pull and merge upstream commits into a downstream fork via git merge (preserving ancestry rather than duplicating changes), resolve merge conflicts while keeping downstream customizations, verify, and open a PR. Use when syncing an upstream PR or branch into a downstream fork.
---

# Sync Downstream Fork

Merge upstream changes into a downstream fork through git ancestry — always `git merge` the upstream ref onto a downstream branch, never copy files, duplicate edits, or cherry-pick when merge ancestry is valid.

## Inputs

- **Downstream repo path** (e.g., `../my-portfolio`) — ask if not provided.
- **Upstream ref** — defaults to `upstream/main` after the upstream PR is merged; use `upstream/<branch>` only when the user explicitly asks to preview an unmerged branch.
- **Downstream branch name** — match the upstream branch/PR topic (e.g., `feat/<topic>`).

## Workflow

### 1. Verify target and remotes

Check that the downstream repo exists, has a clean working tree on `main`, and configures both `origin` (the fork) and `upstream` (this starter repo).

```bash
git -C <downstream> status
git -C <downstream> remote -v
```

If `upstream` is missing, confirm the upstream URL with the user before adding it. If the working tree is dirty or not on `main`, stop and ask before proceeding.

**Done when:** clean working tree on `main`, `origin` and `upstream` verified.

### 2. Fetch upstream and create a sync branch

Update both refs and inspect the exact upstream commits not yet in downstream `main`.

```bash
git -C <downstream> fetch origin main
git -C <downstream> fetch upstream <upstream-branch>
git -C <downstream> log --oneline --graph origin/main..upstream/<upstream-branch>
```

If there are zero new commits, report that downstream is already up to date and stop. Otherwise fast-forward local `main` and create the sync branch:

```bash
git -C <downstream> merge --ff-only origin/main
git -C <downstream> checkout -b <branch>
```

**Done when:** on a new branch off current `origin/main` with the upstream commit(s) fetched and listed.

### 3. Merge upstream directly

Always merge — never manually re-implement or cherry-pick upstream commits that can be merged.

```bash
git -C <downstream> merge --no-edit upstream/<upstream-branch>
```

If git reports conflicts, list every conflicted file and move to Step 4:

```bash
git -C <downstream> diff --name-only --diff-filter=U
```

**Done when:** either the merge commit succeeded cleanly, or every conflicted path is listed.

### 4. Resolve merge conflicts

Resolve each conflicted path according to ownership, keeping upstream improvements and downstream identity intact:

| File category | Resolution rule |
| --- | --- |
| Code, styles, tests (`app/**`, `lib/**`, `tests/**`) | Integrate upstream behavior cleanly while keeping intentional downstream customizations. Watch CSS import order/specificity and preserve progressive-enhancement gates (`prefers-reduced-motion`, `@supports`). |
| Fork identity & content (`app/config/*`, `public/**`, `lib/medium-list.json`, `lib/posts-data/**`, `posts/**`) | Keep downstream values/assets. Port only schema, type, or required new fields introduced by upstream code. |
| Docs (`CHANGELOG.md`, `CLAUDE.md`, `README.md`) | Keep downstream history and site-specific notes; incorporate upstream architecture/workflow additions that apply downstream. |
| Dependencies (`package.json`, `package-lock.json`) | Merge `package.json` entries intentionally (keep downstream pins where required), then regenerate `package-lock.json` via `npm install`. Never hand-edit lockfile conflict hunks. |
| Ambiguous conflict (both sides rewrote the same logic with conflicting intent) | Inspect both commits (`git show`) and ask the user before discarding either behavior. |

After resolving all files:

```bash
git -C <downstream> grep -n -E '^(<<<<<<<|=======|>>>>>>>)' || true
git -C <downstream> add -A
git -C <downstream> commit --no-edit
```

Confirm the merge commit preserves ancestry (`git -C <downstream> log -n 1 --pretty=format:'%h %P %s'` must show two parents, with the upstream commit as the second parent).

**Done when:** zero unmerged paths, zero conflict markers, and a two-parent merge commit exists on `<branch>`.

### 5. Verify downstream

Run the full validation pipeline inside the downstream repo against its real content:

```bash
npm --prefix <downstream> run lint
npm --prefix <downstream> run typecheck
npm --prefix <downstream> run test
PORT=3001 npm --prefix <downstream> run test:e2e
```

Use another free port if `3001` is occupied. If an upstream change touches visual layout, scroll effects, or WebGL, also inspect computed styles or screenshots against the downstream content (different entry counts and image aspect ratios can surface edge cases absent in the template). Fix any downstream breakage as a small follow-up commit on the same branch rather than rewriting the merge commit.

**Done when:** lint, typecheck, unit tests, and E2E tests all pass (and visual check passes when applicable).

### 6. Push and open the downstream PR

Confirm `git -C <downstream> status` is clean, push the branch, and open a PR targeting downstream `main` via `gh pr create` (passing `-R <downstream-owner>/<downstream-repo>` when running outside the downstream directory).

Include in the PR body:
- Link to the upstream PR/commit(s) merged via `git merge upstream/<branch>`
- Summary of whether conflicts occurred and how each conflicted file was resolved
- Exact validation command results from Step 5

**Done when:** branch is pushed, PR URL is returned, and downstream working tree is clean.
