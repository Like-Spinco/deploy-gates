# deploy-gates

Approval gates for deployments, plus the shared pieces the deploy workflows use.

Required reviewers on an environment work in private repositories only on GitHub
Enterprise, so the Approve buttons live here, in a public repository. Nothing but the
repository name, environment, run ID and short commit reaches this repository, and it
has no cloud access: approving only re-runs a job of the held run through a GitHub App.

## How a gated release runs

```
app repo run (attempt 1)                         deploy-gates
  test -> build -> Approve ──dispatch approve.yml──> Release (links)
                     │                                  │
                     └ deploy skipped                   Approve  (environment <repo>-<env>, reviewers)
                                                        │ approved
app repo run (attempt 2) <──re-run the Approve job──────┘
  Approve (approved: yes) -> deploy
```

The app's `Approve` job calls `request-approval`, which looks for an approved
`approve.yml` run for this run ID and commit (its title is
`<repo> <env>: <sha> · run <run_id>`). Approved: `approved` is `true` and the deploy runs.
Not approved: it opens a new button and the deploy is skipped, so a re-run by hand only
asks again. Re-running a job also re-runs the jobs that need it, and keeps the outputs
of the others, so the deploy gets the image built in attempt 1.

## Pieces

| Path | What |
|---|---|
| `.github/workflows/approve.yml` | the gate: one Approve button per `<repository>-<env>` |
| `.github/workflows/frontend-deploy.yml` | the frontend's gate: Switch traffic, then optionally stop the old slot; `stop_only` offers just the stop after a switch without approval |
| `.github/actions/request-approval` | used by an app's `Approve` job: dispatches `approve.yml`, returns the approval page |
| `.github/workflows/release-report.yml` | the whole "Release page" job of an app's deploy (reusable workflow) |
| `.github/actions/report-release` | reports the deploy result to the release page selected from this repository's numeric tags |
| `.github/actions/slack-card` | one Slack message per release, redrawn at every stage |
| `.github/actions/version-tag` | tags a successful prod deploy `vX.Y.Z` by the rules in `releases.md` |
| `releases.md` | release rules: repo versions |
| `.github/scripts/rerun-job.sh` | re-runs the held job and waits for the result |

Apps use the actions as `Like-Spinco/deploy-gates/.github/actions/<name>@main`.

## Connecting a repository

1. The gate GitHub App is installed on the repository (Actions: read and write).
2. Here: Settings → Environments → New environment `<repository>-<env>`, e.g.
   `api-php-prod`, with required reviewers and deployment branches limited to `main`.
   `approve.yml` refuses an environment that is missing or has no reviewers.
3. Organization (or repository) settings of the app, Actions:
   - variable `GATE_APP_CLIENT_ID`, secret `GATE_APP_PRIVATE_KEY`;
   - Slack: secret `SLACK_DEPLOY_TOKEN`, variables `SLACK_DEPLOY_CHANNEL_DEV` and
     `SLACK_DEPLOY_CHANNEL_PROD`.

   This repository needs `GATE_APP_CLIENT_ID` and `GATE_APP_PRIVATE_KEY` too.

## Slack card

The bot needs the scopes `chat:write`, `channels:read` and `groups:read` (the last two
list the channel members) and must be invited to the channel.

- The card is posted once and edited at each stage, which never notifies anyone.
- Waiting for approval, deployed, failed and cancelled also get a reply in the card's
  thread that mentions every channel member: `@channel` is silent in threads.
- Once approved, the Approval stage links the gate run and mentions the approver, found by the email of their commits or profile (an edit notifies nobody).
- `times` (JSON stage -> seconds) puts how long a finished stage took on its label, e.g.
  `Built in 4m 28s`, `Deployed in 1m 59s`, `Switched in 9s`; several objects are merged.
- The done card names the time from approval to live, the done reply repeats it with the switch
  or deploy time, and the waiting reply says how long after the start the release was ready.
- Append `Report` to `stages` only when release page reporting is enabled. Pass
  `report-state` (`running`, `success`, `failure`, or `skipped`), `release-version`
  and `report-reason` from `report-release` to show the actual page, e.g. `Like_1.10.0`,
  on the card and in the final thread reply. A failure with a reason is red on that
  stage, e.g. `🔴 Release page (no release tag)`; a reason beside a success is a
  warning after it. Neither turns a successful deployment red. Send the final Slack result after reporting
  finishes so the last card includes its outcome and version.
- With no token or channel the action does nothing; Slack errors are warnings and never
  fail a deploy.

```yaml
- id: card
  uses: Like-Spinco/deploy-gates/.github/actions/slack-card@main
  continue-on-error: true
  with:
    state: start                     # running:<Stage>, waiting:<Stage>, done, failed:<Stage>, cancelled
    token: ${{ secrets.SLACK_DEPLOY_TOKEN }}
    channel: ${{ vars.SLACK_DEPLOY_CHANNEL_DEV }}
    stages: "Test Build Approval Deploy"
    environment: dev
    ref: ${{ github.sha }}
# later jobs pass ts and meta from this step, and check-run-id: ${{ job.check_run_id }}
```

## Release report workflow

An app's deploy calls one job instead of wiring tokens, the Slack card and `report-release`
itself. New reporting features then land here, not in every app.

```yaml
report:
  needs: [resolve, notify, build, approve, deploy]
  if: ${{ always() && ... }}
  uses: Like-Spinco/deploy-gates/.github/workflows/release-report.yml@main
  with:
    repo: backoffice-frontend
    needs: ${{ toJSON(needs) }}
    release-version: ${{ inputs.release_version }}
    slack-channel: ${{ needs.resolve.outputs.channel }}
    slack-ts: ${{ needs.notify.outputs.ts }}
    slack-meta: ${{ needs.notify.outputs.meta }}
  secrets: inherit
```

From `needs` it reads, by job name:

| Job | Output | Used as |
|---|---|---|
| any | `result` | `failure` if a job failed or was cancelled, else `success` |
| `build` | `sha` | deployed commit (else `github.sha`) |
| `build`, `migrate`, `deploy`, `switch` | `seconds` | stage time on the card and the page (Start, End, Took) |
| `build`, `migrate`, `deploy`, `switch` | `url` | stage link on the card |
| any | `times` | stage -> seconds JSON, one or more objects; empty values and `Report` are dropped |

A stage link may also be `outputs.job_url`. A stage the jobs do not give goes in the `times`
input; a matrix deploy job without outputs passes `deploy-started-at` (Unix time) and its time
runs until the report starts. `component-version` replaces `needs.build.outputs.sha`. Outputs:
`url`, `started_at`, `seconds`, `release_version`, `reason`, `state`, for the app's Slack result job. Secrets
`QA_APP_PRIVATE_KEY`, `ATTLASSIAN_TOKEN`, `SLACK_DEPLOY_TOKEN` come with `secrets: inherit`;
`vars.QA_APP_CLIENT_ID` is the caller's. To test a branch of this repository, put it in
`uses:` and in `gates-ref`: a called workflow cannot reach the actions next to it by path.

## Version tag

After a successful prod deploy, tag the deployed commit `vMAJOR.MINOR.PATCH` by rule B
in [releases.md](releases.md): a PR from `dev`, `dev-to-main-*` or `main-YYYY-MM-DD` is a
release (MINOR + 1), any other a hotfix (PATCH + 1), the first tag is `v1.0.0`. A commit
that already has a version keeps it (re-run, rollback). An existing tag is never moved:
creating it again fails.

```yaml
version:
  needs: deploy
  if: needs.deploy.result == 'success' && needs.deploy.outputs.deployed == 'true'
  runs-on: ubuntu-latest
  permissions:
    contents: write          # creates the tag with the job's github.token
    pull-requests: read      # finds the PR merged as the commit (release or hotfix)
  steps:
  - id: tag
    uses: Like-Spinco/deploy-gates/.github/actions/version-tag@main
    continue-on-error: true  # a missing tag never fails a deploy
    with:
      sha: ${{ needs.deploy.outputs.sha }}
```

Run it in the workflow's `concurrency` group so two deploys never read the same last tag.
Outputs: `version` (`v1.5.0`), `created` (`false` when the commit already had one) and
`kind` (`release`, `hotfix` or `existing`); the version also goes to the job summary.
`release-branches` (space-separated globs) and `branch` change how release and hotfix are told.

Run its tests locally with:

```sh
node --test .github/actions/version-tag/version-tag.test.mjs
```

## Release page reports

A tag such as `1.1.1` in **Like-Spinco/deploy-gates** marks an open release. qa-tests
creates it for the next unreleased Jira version and deletes it once that version is
released, when `RELEASE_TAG_ENABLED` is set there. `report-release` reads all tags from
this repository when it runs, selects the lowest numeric `major.minor.patch` version,
the oldest release still open, and reports to `Like_<tag>` (for example, `Like_1.1.1`).
So a `7.0.2` hotfix still reports to `Like_7.0.2` while `7.1.0` is already tagged. With a full commit sha in `component-version`, the report also records the ticket keys in the deployed commit history, read with the calling job's `github.token` (`contents: read`; override with `github-token`). qa-tests moves a ticket to Done only when its key is there. Repositories do not pass a
release version. Tag creation dates and GitHub's tag ordering do not affect selection.

Only plain `X.Y.Z` tags with no leading zeroes are release versions. Tags such as
`v1.2.3`, `Like_1.2.3`, `1.2.3-rc.1`, and `1.2.3+build.1` are ignored. Numeric
ordering applies to each part: `1.10.0` is newer than `1.9.99`, and `2.0.0` is newer
than `1.99.99`. Tag lookup and reporting errors never fail the deployment.

The `release-version` input (`Like_X.Y.Z`) replaces the tag lookup, e.g. when an old
deploy is re-run after the next release started.

A report fails, with a short `reason` output for the Slack card, when:

| Reason | Meaning |
| --- | --- |
| `no release tag` | no `X.Y.Z` tag in deploy-gates |
| `bad release-version` | the input is not `Like_X.Y.Z` |
| `no release page` | Confluence has no page for the version |
| `release already released` | the Jira version is released; pass `release-version` |
| `tag lookup failed`, `qa-tests not readable` | the tag list or the qa-tests checkout failed |

Each report sends `github.run_attempt`. A re-run replaces the row on the release page,
and the replaced results stay in the page data (last 3).

With `refresh-page: "true"` the action starts the qa-tests workflow
`release-docs-reconcile` for this version, so the row shows within minutes instead of
after the next reconcile. It needs **Actions: write** on qa-tests: pass a separate
token as `refresh-token` (`permission-actions: write`), so a failed token never stops
the report itself; empty uses `qa-tests-token`. If the start fails the report
stays successful and `reason` is `page refresh not started`.

The caller supplies a GitHub App installation token with **Contents: read** for
`Like-Spinco/qa-tests` as `qa-tests-token` (created with `vars.QA_APP_CLIENT_ID` and
`secrets.QA_APP_PRIVATE_KEY`), and `secrets.ATTLASSIAN_TOKEN` as
`service-account-token`. The checked-out reporting script still receives the latter
as `JIRA_SERVICE_ACCOUNT`, its existing environment variable. No secrets are stored
in this public repository. The action exposes the selected page version as its
`release-version` output, plus `outcome` (`success` or `failure`) and `reason` outputs
for Slack and other callers.

Run the version selection tests locally with:

```sh
node --test .github/actions/report-release/resolve-release-version.test.mjs
```

Run the Slack rendering tests locally with:

```sh
node --test .github/actions/slack-card/slack-card.test.mjs
```
