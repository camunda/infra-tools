# Frozen copy of the infra-tools action

The action's only source is [`camunda/infra-global-github-actions`](https://github.com/camunda/infra-global-github-actions/tree/main/infra-tools) (`infra-tools/`): change it there, by pull request. This copy (`../action.yml` and this folder) stays only for what still uses it here, the action tests, the release's smoke test and the sign job's keyring, and is deleted once they move ([PLAN.md](../PLAN.md) F1 to F4, accepted risk A20).
