# GitHub Governance Setup

This repository includes configuration and templates for dependency hygiene, issue intake, and backlog visibility.

## Automated dependency updates

- Dependabot is configured in `.github/dependabot.yml` for:
  - npm dependencies
  - GitHub Actions
- Update cadence: weekly

## Branch protection

`main` is protected by a repository ruleset, under **Settings → Rules → Rulesets**. It applies to everybody, the owner included:

- Require a pull request before merge, without an approval: the repository has one owner, and nobody can approve their own pull request
- Require status checks to pass before merge:
  - `Test, Lint & Build (ubuntu-latest, 22.x)`
  - `Test, Lint & Build (ubuntu-latest, 24.x)`
  - `Test, Lint & Build (windows-latest, 22.x)`
  - `Test, Lint & Build (windows-latest, 24.x)`
  - `Docker Image`
- Require branches to be up to date before merge (`strict: true`)
- No force push, and the branch cannot be deleted

> The ruleset is what counts. `.github/settings.yml` holds the same intent for the [Probot Settings app](https://github.com/apps/settings), which is not installed here; the file alone changes nothing.
> A renamed CI job needs the same change in the ruleset, or no pull request can be merged.

## GitHub Projects backlog board

1. Create a GitHub Project board (for example, `whoop-mcp backlog`).
2. Copy the board URL and set repository variable `BACKLOG_PROJECT_URL`.
3. Create a fine-grained PAT with `project` write access and set it as `ADD_TO_PROJECT_PAT`.
4. The workflow `.github/workflows/project-backlog.yml` will automatically add new issues and PRs to the board.

`.github/ISSUE_TEMPLATE/config.yml` sends security problems to private reports.
