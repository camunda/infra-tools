# AGENTS.md

`camunda/infra-tools` publishes the tools CI jobs need as OCI artifacts and installs them in jobs with one action step. See [README.md](./README.md), [GLOSSARY.md](./GLOSSARY.md) and [docs/adr/](./docs/adr/).

- Stack: GitHub Actions workflows, Node.js scripts in `scripts/` (`.tool-versions`), Dockerfiles in `build/`.
- Build and test: `make install`, `make test` (tests of `scripts/`), `make lint` (pre-commit hooks).

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `camunda/infra-tools` (via `gh`). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## 🧪 Test-driven development

- No change goes untested: every usage path a change touches is covered by a test that CI runs when that path changes, or by an accepted risk the maintainers signed off, recorded in [TESTING.md](./TESTING.md).
- Find and close gaps with the [`test-gap-closer`](https://github.com/camunda/infra-core/tree/stage/.claude/skills/test-gap-closer) skill. If it is not loaded, read its `SKILL.md` from there.
- Renovate automerges a dependency only while its tests cover every way this repo uses it. A change that adds a new usage of an automerged dependency extends its tests or disables its automerge (local entries removed, inherited rules overridden with `automerge: false`), in the same PR.
