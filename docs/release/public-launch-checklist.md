# AgentLink — Public Launch Checklist

Intended for the maintainer completing the transition from private repo to public open-source.
Work through sections in order. Do not flip the repo public until Sections 1–4 are complete.

---

## 1. Repo content readiness

- [ ] `README.md` reflects current repo state (no aspirational dirs presented as present)
- [ ] `LICENSE` present and copyright name/year is correct
- [ ] `CONTRIBUTING.md` present
- [ ] `SECURITY.md` present and security contact is filled in (no TODO placeholders)
- [ ] `CODE_OF_CONDUCT.md` present
- [ ] `CODEOWNERS` present and GitHub handle is correct
- [ ] `.github/pull_request_template.md` present
- [ ] `.github/ISSUE_TEMPLATE/bug_report.md` present
- [ ] `.github/ISSUE_TEMPLATE/feature_request.md` present
- [ ] `.github/ISSUE_TEMPLATE/config.yml` present
- [ ] `.github/dependabot.yml` present
- [ ] All `package.json` files have `"private": true` unless intentionally publishable
- [ ] `github-settings-export/` is gitignored and not committed
- [ ] `coverage.xml` and other generated artifacts are gitignored and not committed
- [ ] No `.env` files, tokens, or secrets committed (run `git log --all -- '*.env*'` to confirm)
- [ ] `git secret scan` or equivalent run to confirm no leaked credentials in history

---

## 2. Documentation readiness

- [ ] `README.md` getting started section works end-to-end for a new contributor
- [ ] `CONTRIBUTING.md` describes the actual workflow correctly
- [ ] `SECURITY.md` private advisory link resolves (will need repo to be public first)
- [ ] `CODE_OF_CONDUCT.md` is complete with a real enforcement contact, not a placeholder
- [ ] Issue templates are self-explanatory to outside contributors
- [ ] Architecture overview in `README.md` matches the actual implemented components
- [ ] `docs/` directory is coherent — no stale or orphaned milestone spec files visible to public
- [ ] `docs/release/` present with this checklist

---

## 3. Security readiness

- [ ] GitHub → Settings → Security → **Dependency graph** enabled
- [ ] GitHub → Settings → Security → **Dependabot alerts** enabled
- [ ] GitHub → Settings → Security → **Dependabot security updates** enabled
- [ ] GitHub → Settings → Security → **Secret scanning** enabled (auto-enables when repo goes public)
- [ ] GitHub → Settings → Security → **Push protection** enabled (blocks accidental secret commits)
- [ ] `github-settings-export/` confirmed not committed; `temp_clone_token` treated as expired
- [ ] `API_SECRET_KEY` placeholder in `.env.example` is clearly a placeholder and never a real value
- [ ] `infra/docker/` reviewed — no hardcoded credentials in Dockerfiles

---

## 4. CI / validation readiness

- [ ] `node scripts/release-gate.js` exits 0 on `main`
- [ ] GitHub Actions CI shows green for the latest commit on `main`
- [ ] CI job name is confirmed as `MVP release gate` (this is the name used in branch protection)
- [ ] Coverage thresholds in release-gate comments match actual vitest/pytest config
- [ ] Wiring verification step passes (confirms `pnpm release:gate` and `make release-gate` both delegate to the script)

---

## 5. GitHub settings to apply once public

Apply these **after** the repo is made public, before announcing.

### Branch protection / ruleset on `main`
- [ ] Require a pull request before merging
- [ ] Require at least 1 approval
- [ ] Dismiss stale reviews when new commits are pushed
- [ ] Require status check: `MVP release gate`
- [ ] Require branches to be up to date before merging
- [ ] Block force pushes
- [ ] Block deletions

### Repository settings
- [ ] Limit Actions permissions to this repo only (restrict third-party Actions if not already scoped)
- [ ] Enable **auto-delete head branches** after merge (Settings → General)
- [ ] Disable **Allow merge commits** if squash-only is preferred (or leave all three enabled and communicate in CONTRIBUTING)
- [ ] Enable **GitHub Discussions** if you want a discussion forum (updates `config.yml` link)

---

## 6. First public release steps

- [ ] Choose initial release tag — suggest `v0.1.0-alpha.1` or `v0.1.0` as appropriate
- [ ] Write release notes — what the release contains, what is not yet included, known limitations
- [ ] Create the GitHub release via `gh release create` or the GitHub UI
- [ ] Verify the tag points to the right commit on `main`
- [ ] Confirm release assets (source tarballs) are present on the release page
- [ ] State the support posture clearly in the release notes (e.g. "pre-release, no stability guarantee")

---

## 7. Immediate post-launch follow-up

Within the first week:

- [ ] Monitor new issues for setup failures, missing docs, or unclear instructions
- [ ] Respond to or triage all incoming issues within a few days
- [ ] Watch for any Dependabot PRs or secret scanning alerts and act on them promptly
- [ ] Review any CI friction reported by early contributors
- [ ] Update `README.md` or `CONTRIBUTING.md` if common confusion points emerge
- [ ] Enable Discussions if issue volume or question volume warrants a forum space
