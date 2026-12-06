# Contributing

Thanks for helping. bc-whale is a wrapper: most contributions are catalog entries
or gap-filling features, not re-implementations of existing tools.

## Before you start

- Read the [tool contract](docs/CONTRACT.md).
- For a new third-party tool, open an issue or PR with the catalog entry only.
- For a new own capability, describe the gap it fills and why no catalog tool covers it.

## Workflow

```powershell
npm ci --ignore-scripts
npm run verify
```

- The repository is one npm workspace: a single `npm ci` installs the root and both packages.
- `npm run verify` lints first. `npm run format` applies Biome formatting and safe fixes.
- Keep `packages/*/runtime/` in sync: run `npm run build` and commit the result.
  CI rejects stale runtime artifacts. This includes Dependabot updates of bundled dependencies.
- Add tests for behavior you change. Live BC/Docker/cloud checks go in the package's
  `EVALUATIONS.md`, run only against disposable targets you are authorized to use.
- Never commit secrets, tenant ids, customer data, profiles or personal host configuration.
- Catalog changes must keep the [setup smoke](.github/workflows/smoke.yml) green; run
  `node scripts/smoke.mjs --allow-blocked copilot,code` locally for a plan-only check.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` ...).

## Releasing

1. Bump the version in the package's `package.json`, `plugin.json` and the marketplace entry,
   and add a `## <version>` section to its `CHANGELOG.md` (`npm run validate` checks they agree).
2. Merge to `main`. The [release workflow](.github/workflows/release.yml) runs on every push to
   `main`: for each plugin whose version has no tag yet it runs the full verification, then creates
   the tag `<plugin>-v<version>` and a GitHub release with the changelog section as notes.
