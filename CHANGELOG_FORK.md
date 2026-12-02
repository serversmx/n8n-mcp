# Fork Changelog

Tracks fork-specific changes on top of upstream [czlonkowski/n8n-mcp](https://github.com/czlonkowski/n8n-mcp).

For upstream changes see [CHANGELOG.md](./CHANGELOG.md).

Versioning: `v<upstream-version>-chatwoot.<n>` where:

- `<upstream-version>` is the n8n-mcp version we synced from (e.g., `2.51.1`)
- `<n>` is the iteration number for fork-specific changes on that base

## [Unreleased] - n8n 3.4 catalog

### Changed

- **Catalog moved to n8n 3.x:** n8n-nodes-base, n8n-core, @n8n/n8n-nodes-langchain and n8n-workflow are now 3.4.1. That is the
  highest published sub-package release; the `n8n` 3.x package itself is not on npm, but production runs the n8n 3.4.2 image.
  `data/nodes.db` was rebuilt (3,117 nodes, with Chatwoot 0.9.0 and Evolution API 0.1.0 re-registered, plus 2,352 templates).
  n8n 3.x removed 37 core nodes, such as `function`, `functionItem`, `nodes-base.openAi`, `cron`, `interval` and the langchain
  `code` node, and added 4.
- `scripts/sync-n8n-catalog.js`: new `--allow-major` opt-in, so the 2.x → 3.x jump is a deliberate step. Without it a
  major change is still refused (exit 2).
- `TYPE_STRUCTURES` drops `button`, which `NodePropertyTypes` no longer has in n8n-workflow 3.x. Tests that relied on removed
  nodes were adapted.
## [Unreleased] - Bundled skills tool

### Added

- **`n8n_skills`**: lists bundled skill guides and reads their markdown files through a read-only MCP tool,
  including in multi-tenant mode, for clients that do not read MCP resources.

## [Unreleased] - n8n 2.45 catalog and automatic catalog sync

### Changed

- **Node catalog moved from n8n 2.44.x to 2.45.x**: n8n-nodes-base, n8n-core and @n8n/n8n-nodes-langchain
  2.45.6, n8n-workflow 2.45.4 (the newest published of each; n8n latest is 2.45.7, production runs 2.45.5).
  `data/nodes.db` was rebuilt: 3,150 nodes (one new core node, none removed), community nodes and templates
  untouched, Chatwoot 0.9.0 and Evolution API 0.1.0 re-registered.
- `src/mappers/docs-mapper.ts` also looks for `<node>/README.md`. The `n8n-docs` repo moved to the GitBook
  layout, so a rebuild against it found `index.md` for almost nothing and dropped the core documentation from
  713 to 0 nodes. With `README.md` it is 750 (37 nodes gained documentation, 1 lost it).

### Added

- **`.github/workflows/sync-n8n-catalog.yml`** (Mondays 06:23 UTC, or manually): when a new n8n minor is out it
  rebuilds `data/nodes.db`, re-registers the fork nodes, runs `scripts/verify-nodes-db.js` and the unit suite,
  then pushes `auto/n8n-catalog-<version>` and opens a PR. It never merges or deploys. Patch-only releases are
  ignored (each resync adds ~70 MB of `nodes.db` to git history); run it manually with `include_patches` to force one.
- `scripts/sync-n8n-catalog.js`: resolves the four n8n sub-package versions from the npm registry. Upstream's
  `update-n8n-deps.js` reads them from `n8n@latest`'s `dependencies`, which n8n 2.x no longer lists, so it skips
  every package. Refuses major changes and downgrades.
- `scripts/verify-nodes-db.js`: fails the sync when a rebuild loses community nodes, templates, core
  documentation, the FTS index or the fork's own packages.

## [Unreleased] - Sync with upstream v2.99.2 (n8n 2.44.x)

### Changed

- **Merged `czlonkowski/n8n-mcp` v2.99.2** (was 2.53.0). n8n-nodes-base, n8n-core and
  @n8n/n8n-nodes-langchain 2.44.3, n8n-workflow 2.44.2, MCP SDK 1.30.0. Brings the upstream security fixes
  (SSRF hostname normalization, multi-tenant session isolation, validation DoS limits, telemetry/log
  redaction, prototype pollution) and node validation for n8n up to 2.44 (deprecated-node warnings, current
  typeVersions). Node 20 is no longer supported: use Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- **`data/nodes.db` is upstream's 2.44.x database plus the registered fork nodes**: the three
  `@renatoascencio/n8n-nodes-chatwoot` 0.9.0 nodes and the three `@renatoascencio/n8n-nodes-evolution-api` 0.1.0
  nodes (3,149 nodes in total).
- **Fork tools moved to upstream's `additionalTools` seam** (`src/mcp/fork-additional-tools.ts`):
  `chatwoot_doctor`, `n8n_login`, `n8n_create_folder` and `n8n_move_workflow` no longer patch the tool lists
  and dispatch switch in `server.ts`, which removes the recurring merge conflicts there. A host that passes
  its own `additionalTools` keeps full control of the tool surface. REST tools stay off in multi-tenant mode.
- Dropped fork-only edits that upstream now covers: visible-defaults handling in the config validator and
  the unknown community node warning (`COMMUNITY_NODE_NOT_IN_CATALOG` is now upstream's plain warning).
  Kept: `multiOptions` membership validation (Chatwoot Trigger events) and Chatwoot registration in `rebuild`.
- CI: removed the fork-deleted `docker-build*.yml` again and restored upstream's generated
  `issue-triage.lock.yml` (the self-hosted runner edit would queue jobs on a public repo).

### Added

- **`npm run register:community -- --package <built package root>`**
  (`src/scripts/register-community-package.ts`): registers any built community package (nodes, Tool variants,
  triggers) in an existing `data/nodes.db`, replacing its previous rows and keeping fetched README data.
  Used for `@renatoascencio/n8n-nodes-evolution-api`, so `search_nodes`, `get_node` and `validate_workflow`
  know the node.

### Fixed

- **`n8n_move_workflow` / `n8n_create_folder` with `parentFolderId: null`**. n8n 2.45 answers HTTP 400 (its DTOs
  take a string or no field), and on 2.38 the `null` was silently ignored, so nothing moved. Moving to the
  project root now sends the root id `"0"` and creating at the root omits the field
  (`buildMoveWorkflowPayload`, `buildCreateFolderPayload`).

### Compatibility checked

- **Live n8n 2.45.7** (real container, owner + API key) against the published image: `n8n_health_check`,
  `n8n_create_workflow` (Webhook 2.1, IF 2.3), `n8n_get_workflow`, `n8n_validate_workflow` (0 errors),
  `n8n_update_partial_workflow`, `n8n_list_workflows`, `n8n_delete_workflow`, `n8n_login` and
  `n8n_move_workflow` all work. `n8n_create_folder` answers 403 "Plan lacks license for this feature" on an
  unregistered community instance; n8n 2.38.7 gates folders by the same `feat:folders` license.
- `@renatoascencio/n8n-nodes-chatwoot` 0.9.0 and `@renatoascencio/n8n-nodes-evolution-api` 0.1.0 install and
  load in n8n 2.45.7; the six node types it serves (main, Tool and Trigger of each) are the ones registered in
  `data/nodes.db`.
- The MCP blocks private hosts for `N8N_API_URL` (SSRF protection, `WEBHOOK_SECURITY_MODE`): an internal
  hostname such as a Docker/EasyPanel service name needs `WEBHOOK_SECURITY_MODE=permissive`; a public URL does not.
- The public API of 2.45.7 differs from 2.44.5 only by additions (the schemas are identical).

## [Unreleased] - Chatwoot node 0.9.0

### Changed

- **Chatwoot catalog generated from the node package** (`src/integrations/chatwoot/chatwoot-node-snapshot.json`,
  `npm run generate:chatwoot-catalog -- --package <built n8n-nodes-chatwoot> --version <x.y.z>`). It now lists
  all 39 resources and 269 operations of the `@renatoascencio/n8n-nodes-chatwoot` 0.9.0 source worktree with its real
  properties (the old hand-written list had 27 resources and no operations or parameters), credentials shown per
  resource, and the author URL `https://github.com/RenatoAscencio`. See
  [catalog regeneration and provenance](docs/CHATWOOT_CATALOG.md), including the captured source digest,
  the manifest's pending version bump and `--check` for reproducibility.
- **AI Agent tool**: the main node sets `usableAsTool`, so the catalog marks it `isAITool` and registers the
  `@renatoascencio/n8n-nodes-chatwoot.chatwootTool` variant.
- **Chatwoot Trigger**: events are exactly Chatwoot's `ALLOWED_WEBHOOK_EVENTS` (removed the invalid
  `conversation_assignee_changed` / `conversation_team_changed`, added typing and inbox events), plus the manual
  (agent bot / API channel) source, filters and options. Webhook payload shapes of Chatwoot 4.18 are documented
  in `get_node` docs.
- **Workflow templates**: fixed payload paths (`$json.name` for `contact_created`, conversation display id for
  `conversation_created`), parameter names (`options.message_type`/`options.private`,
  `additionalFields.name`/`email`, `assignmentType`), the online-agent filter (`availability_status === 'online'`),
  the send-message webhook response mode, and removed the empty trigger `webhookId` (every import shared one
  webhook path). New template `chatwoot-ai-agent` (Chatwoot Tool on an AI Agent), restricted to pending
  conversations so it stops replying after handing off to a human.
- **Template checker** (`template-validator.ts`): validates Chatwoot parameters, trigger events and payload paths
  of any workflow against the catalog; `chatwoot_doctor` uses it instead of expecting exactly 5 templates.
- **Installation guide**: env-managed install (`N8N_COMMUNITY_PACKAGES_MANAGED_BY_ENV` + `N8N_COMMUNITY_PACKAGES`),
  n8n 3.0 `N8N_UNVERIFIED_PACKAGES_ENABLED=true`; `N8N_CUSTOM_EXTENSIONS` takes directories, not package names.
- **Connection validator / `chatwoot_doctor`**: agent bot tokens, Public API (inbox identifier), Platform API
  inputs, Chatwoot error texts, catalog version and an n8n 3.x advisory. Failed probes and credential lookups
  make the summary unhealthy; supplied tokens are redacted from messages. Credential presence is explicitly
  distinguished from verified installation. Bot probes require Chatwoot's resource-not-found response.
- **Workflow validation**: applies defaults only from visible properties and checks static multi-select
  values, preventing missing Chatwoot search queries and invalid trigger events from passing validation.
  Removed obsolete `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE` guidance.
- `npm run register:chatwoot` atomically refreshes Chatwoot nodes in an existing `data/nodes.db`, preserving
  fetched documentation and rolling back on failure.

---

## [v2.51.1-chatwoot.1] - 2026-05-06

### Synced from upstream (v2.35.4 → v2.51.1, 83 commits)

- Sanitizer hardening for telemetry workflow ingestion (#779)
- New tools: `n8n_manage_datatable`, `n8n_manage_credentials`, `n8n_audit_instance`, `n8n_generate_workflow`
- `includeUsage` flag for credential listing — shows which workflows reference each credential
- `WWW-Authenticate` Bearer challenge on 401 responses (RFC 6750)
- FTS5 graceful unavailability fallback in sql.js adapter (#398)
- Critical memory leak fix in sql.js adapter (#335)
- HTTP handlers: defensive JSON.parse for stringified params (#605)
- Workflow validator improvements
- And ~75 other upstream fixes/features. See [upstream CHANGELOG](./CHANGELOG.md) for full details.

### Fork-specific (preserved through sync)

- **`chatwoot_doctor` MCP tool** — diagnostic tool for Chatwoot integration health
- **`@renatoascencio/n8n-nodes-chatwoot` registered in nodes.db** — 2 nodes (Chatwoot, Chatwoot Trigger) discoverable via MCP catalog
- **Chatwoot connection validator** — graceful degradation, hardened error messages
- **5 Chatwoot workflow templates** — pre-built examples for common use cases
- **Multi-arch Docker support** (amd64 + arm64) via `docker-publish.yml`
- **Docker MCP Toolkit metadata labels** for image discoverability

### Conflict resolutions during sync

- `src/mcp/server.ts`: kept both `chatwoot_doctor` handler + new upstream tools
- `src/scripts/rebuild.ts`: kept both Chatwoot node registration + upstream's FTS5 rebuild guard
- `README.md`: kept fork's Chatwoot-specific README
- `data/nodes.db`: took upstream's fresh DB and re-registered `@renatoascencio/n8n-nodes-chatwoot`

---

## [v2.35.2-chatwoot.x] - 2026-02-19

Initial Chatwoot integration baseline. See git history for details.

- Chatwoot integration scaffold (`src/integrations/chatwoot/`)
- `chatwoot_doctor` diagnostic tool
- Connection validator with timeout/error classification
- 5 workflow templates (monitoring, sync, messaging, automation, public API)
- Unit tests (19/19 passing, 88%+ coverage)
- Docker CI workflow for GHCR
- Multi-arch support (amd64 + arm64)

---

## How to update

1. Work in a separate worktree: `git worktree add <dir> -b <branch> origin/main`
2. Sync with upstream: `git fetch upstream && git merge upstream/main`
3. Resolve conflicts (preserve fork-specific files). Take upstream's `data/nodes.db`, workflows and generated
   files; keep `docker-build*.yml` and `CLAUDE.md` deleted
4. Inside a `node:22.23.4` container: `npm ci --legacy-peer-deps && npm run build`, then re-register the fork
   nodes in the database: `npm run register:chatwoot` and
   `npm run register:community -- --package <built @renatoascencio/n8n-nodes-evolution-api>`
5. Run `tsc`, the unit tests and a stdio smoke test (`tools/list` shows `chatwoot_doctor`, `n8n_login`...)
6. Add entry to this file; merge through a PR; the GHCR image rebuilds
