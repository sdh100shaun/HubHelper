# Organisation SBOM setup

These files mirror the layout of your organisation's `.github` repository. Together with an
organisation ruleset, they make every repository generate a Software Bill of Materials on each
pull request. HubHelper's HH-GH-022 control checks the result.

| File | Purpose |
|------|---------|
| `.github/workflows/sbom.yml` | The workflow the ruleset runs. Copy it to `<org>/.github`. |
| `workflow-templates/sbom.yml`, `sbom.properties.json` | Optional: lets teams add the same workflow from the Actions tab. |
| `ruleset.json` | Example organisation ruleset. Replace `repository_id` with the ID of `<org>/.github` and `sha` with the commit that added the workflow. It starts in `evaluate` mode. |

Follow the full guide, including plan requirements and rollout steps:
https://sdh100shaun.github.io/HubHelper/docs/features/sbom/
