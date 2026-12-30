---
name: contributing
summary: Contributor workflows for adding endpoints and tools and publishing stable releases.
updated: 2026-12-30
scope:
  - /src/api/endpoints/**
  - /src/tool/**
  - /.github/workflows/publish.yml
---

# Contributor Workflows

These guides answer **how to add a capability**. They are not the authoritative schema or permission reference.

- [Adding an endpoint](endpoints.md) — add a documented or private SiYuan Kernel API endpoint.
- [Adding a tool](tools.md) — add a multi-step or presentation-oriented workflow tool.

Read the contracts when a workflow reaches these decisions:

- [EndpointSchema](../endpoint-schema.md) — endpoint metadata, guards, CLI mapping, compatibility, output, and extension parity.
- [Permission model](../permission-model.md) — permission phases, tool-level checks, bypass boundaries, and approval.
- [Error model](../error-model.md) — structured errors and exit behavior.

Use the local development CLI in examples:

```sh
pnpm run siyuan ...
```

## Publishing a stable release

1. Update `package.json` and `CHANGELOG.md`, then merge the release into `main`.
2. Create and push an annotated tag matching the package version, for example `v0.19.1`.
3. Monitor `.github/workflows/publish.yml`: it validates the tag, checks types, builds, runs tests, and publishes to npm with provenance. Failed checks prevent publishing.

The npm trusted publisher must authorize `frostime/siyuan-cli`, workflow filename `publish.yml`, no Environment, and direct `npm publish`. The workflow uses GitHub-hosted runners and OIDC; no stored npm publishing token or interactive OTP is needed. It publishes stable versions only; prereleases need a separate release policy.
