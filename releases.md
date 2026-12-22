# Release rules

The rules every service repository follows when it ships. Changes go through a PR reviewed
by the leads. AI assistants read this file as the source of release rules.

The other sections are still a draft in qa-tests (`docs/reqs/releases.draft.md`) and move
here once agreed.

## 1. Repo versions

Every repository has its own version, a git tag `vMAJOR.MINOR.PATCH`. Rule B, chosen on
03.12.2026 (LO-116).

| Rule | Detail |
|------|--------|
| Where | Prod only. Dev keeps showing the commit sha |
| When | Set by CI after a **successful** prod deploy, never before or on a failed one |
| Release | A PR merged into `main` from `dev`, `dev-to-main-*` or `main-YYYY-MM-DD` adds 1 to MINOR, PATCH goes back to 0: `v1.4.2` → `v1.5.0` |
| Hotfix | A PR from any other branch (`DTL-123-main`, …) adds 1 to PATCH: `v1.4.2` → `v1.4.3`. A deploy with no merged PR behind it counts as a hotfix |
| Older untagged commit | A manual deploy of an older commit with no tag (code shipped before tagging started) has no merged PR behind it, so it is a hotfix and gets a version above the current one, although the code is older |
| Same commit again | A commit that already has a version keeps it: a re-run or a rollback gets the tag the commit already has, nothing new is created |
| Never moved | An existing tag is never overwritten or moved |
| Start | `v1.0.0`, whatever the branch |
| MAJOR | By hand only: a release without backward compatibility |
| Two deploys at once | The prod deploy workflow's `concurrency` group, so two runs never read the same last tag |
| Shown | In the deploy job summary |

Rejected: A (dev adds to PATCH, prod to MINOR: the prod version would not match the one
checked on dev, and hotfixes skip dev) and C (separate dev and prod versions).

CI applies the rule with `.github/actions/version-tag` (README: Version tag).
