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
| `.github/actions/report-release` | reports the deploy result to the release page selected from this repository's numeric tags |
| `.github/actions/slack-card` | one Slack message per release, redrawn at every stage |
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
  `report-state` (`running`, `success`, `failure`, or `skipped`) and `release-version`
  from `report-release` to show the actual page, e.g. `Like_1.10.0`, on the card and
  in the final thread reply. A report failure is a warning on that stage and does
  not turn a successful deployment red. Send the final Slack result after reporting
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

## Release page reports

Create a tag such as `1.1.1` in **Like-Spinco/deploy-gates** to select the release
page for subsequent deployment reports. `report-release` reads all tags from this
repository when it runs, selects the highest numeric `major.minor.patch` version,
and reports to `Like_<tag>` (for example, `Like_1.1.1`). Repositories do not pass a
release version. Tag creation dates and GitHub's tag ordering do not affect selection.

Only plain `X.Y.Z` tags with no leading zeroes are release versions. Tags such as
`v1.2.3`, `Like_1.2.3`, `1.2.3-rc.1`, and `1.2.3+build.1` are ignored. Numeric
ordering applies to each part: `1.10.0` is newer than `1.9.99`, and `2.0.0` is newer
than `1.99.99`. With no matching tag, the action warns and skips the report. Tag
lookup and reporting errors never fail the deployment.

The caller supplies a GitHub App installation token with **Contents: read** for
`Like-Spinco/qa-tests` as `qa-tests-token` (created with `vars.QA_APP_CLIENT_ID` and
`secrets.QA_APP_PRIVATE_KEY`), and `secrets.ATTLASSIAN_TOKEN` as
`service-account-token`. The checked-out reporting script still receives the latter
as `JIRA_SERVICE_ACCOUNT`, its existing environment variable. No secrets are stored
in this public repository. The action exposes the selected page version as its
`release-version` output, plus an `outcome` output (`success`, `failure`, or
`skipped`) for Slack and other callers.

Run the version selection tests locally with:

```sh
node --test .github/actions/report-release/resolve-release-version.test.mjs
```

Run the Slack rendering tests locally with:

```sh
node --test .github/actions/slack-card/slack-card.test.mjs
```
