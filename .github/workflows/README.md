# CI workflows

## Repository settings

The workflows read these repository secrets and variables. A job fails with an
error naming the missing setting when one of these settings is empty.

| Name | Kind | Used by | Purpose |
| --- | --- | --- | --- |
| `ARTIFACTORY_URL` | variable | every job that installs dependencies | Artifactory base URL for the OIDC exchange and the package registry |
| `E2E_CREDENTIAL_VENDOR_URL` | secret | `upload-*`, `e2e-*` in `ci.yml` | Endpoint of the RN Service, described below |
| `E2E_CREDENTIAL_VENDOR_AUDIENCE` | variable | `upload-*`, `e2e-*` in `ci.yml` | Audience of the GitHub OIDC token sent to the RN Service |
| `SAUCE_UPLOAD_URL` | variable | `upload-*` in `ci.yml` | SauceLabs app storage upload endpoint |
| `SAUCE_HOSTNAME` | variable | `e2e-*` in `ci.yml` | SauceLabs Appium hostname for the orchestrator |
| `SAUCE_PORT` | variable | `e2e-*` in `ci.yml` | SauceLabs Appium port for the orchestrator. Must be numeric. |
| `SAUCE_BASE_URL` | variable | `e2e-*` in `ci.yml` | SauceLabs Appium base path for the orchestrator |

## RN Service

The RN Service is the credential vendor at `E2E_CREDENTIAL_VENDOR_URL`. CI holds
no SauceLabs or Twilio credentials of its own. Each job that needs a credential
requests a GitHub OIDC token for `E2E_CREDENTIAL_VENDOR_AUDIENCE` and sends the
token to the RN Service.

CI calls two RN Service actions.

- `get-saucelabs-credentials` returns the SauceLabs service account. The
  `saucelabs-upload` and `e2e-credentials` actions call it.
- `mint-voice-token` returns the Voice access token that the harness app dials
  with. The `e2e-credentials` action calls it with a ttl of 3600 seconds.

A job that calls the RN Service needs `permissions: id-token: write`.

## Release gate

Release publishes only a commit that already passed CI. The steps are:

1. Run Prepare Release. Prepare Release pushes a `release/<version>` branch
   whose head is the built commit. Then the `dispatch-ci` job dispatches CI on
   that branch. The `GITHUB_TOKEN` push starts no push run, so the dispatch is
   what starts CI.
2. Wait for that CI run to pass. If the dispatch failed, dispatch CI on the
   `release/<version>` branch by hand.
3. Dispatch Release on the same branch.

The `verify-ci` job in `release.yml` fails unless a dispatched CI run passed
`e2e-required` on the exact commit that Release publishes. A failed `verify-ci`
job skips `deploy` and every job after `deploy`. A dry run goes through the
same gate.
