# Fork Changelog

Tracks fork-specific changes on top of upstream [czlonkowski/n8n-mcp](https://github.com/czlonkowski/n8n-mcp).

For upstream changes see [CHANGELOG.md](./CHANGELOG.md).

Versioning: `v<upstream-version>-chatwoot.<n>` where:

- `<upstream-version>` is the n8n-mcp version we synced from (e.g., `2.51.1`)
- `<n>` is the iteration number for fork-specific changes on that base

## [Unreleased] - Diagnostic tools

For an agent that operates and debugs a support bot: find the execution of one conversation and read it without
exposing customers' data or secrets.

### Added

- **`n8n_executions` action=`search`** (read-only): finds the executions of one workflow whose trigger input holds a
  value (`matchPath` such as `body.conversation.id`, `matchValue` compared as a string). The server lists the ids in
  the range, reads each execution (4 at a time, newest first, up to `maxScanned`, default 200, max 1000) and returns
  metadata only (`id`, `startedAt`, `stoppedAt`, `status`, `durationMs`) plus `scanned`, `matched`, `capReached` and a
  warning when the cap was hit. The entry node is read from the workflow stored with each execution (`workflowData`),
  so a renamed trigger still matches; the current workflow is the fallback. Without a range the last 24 hours are searched. `__proto__`, `constructor` and
  `prototype` are rejected in the path. Logic in `src/mcp/fork/execution-search.ts`.
- **`n8n_executions` action=`retry`**: `POST /executions/{id}/retry` (`loadWorkflow` optional). It is a real run, so
  it is a destructive operation and `DISABLED_TOOL_OPERATIONS=n8n_executions:retry` blocks it. A 404 on an execution
  that exists, or a 405, is reported as "not available on this n8n version" (nothing is simulated). The new run's data
  is not returned.
- **`startedAfter` / `startedBefore`** on `n8n_executions` list and search: ISO 8601 date or date-time (no zone = UTC),
  validated (`startedAfter` must not be later than `startedBefore`) and sent to the Public API.
- **Masking** (`src/mcp/fork/redact.ts`, `response-guard.ts`), applied in `executeTool` to `n8n_executions` (get, list),
  `n8n_test_workflow`, `n8n_get_workflow` and `n8n_workflow_versions`:
  - Always, in every detail mode, with or without `redact`: tokens, API keys, cookies and authentication headers
    (`authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-n8n-api-key`, `api_access_token`, `x-hub-signature*`,
    `x-telegram-bot-api-secret-token`, ...), `name`/`value` header pairs, query-string credentials, JWTs and well known
    token formats become `[redacted:secret]`.
  - `redact: true` on `n8n_executions` / `n8n_get_workflow`, or `N8N_MCP_REDACT=on|always`: emails, phones, card
    numbers (13-19 digits), CLABE and values under keys such as `phone` or `email` in execution data; webhook routes
    (`parameters.path` of webhook nodes, `webhookId`, `/webhook/<route>`) in both; plus the patterns in
    `N8N_MCP_REDACT_PATTERNS`. ISO dates, epoch timestamps, UUIDs and short ids are kept.
  - `N8N_MCP_REDACT=off|on|always` (default `off`). `always` ignores `redact: false`.
  - `N8N_MCP_REDACT_PATTERNS`: JSON array of regexes (at most 20, 200 characters each). Invalid ones, ones that match
    the empty string, ones with nested quantifiers or back-references, and ones with more than one variable-length
    quantifier (`?`, `+`, `*`, `{n,}`, `{n,m}`; fixed counts `{n}` are free) (ReDoS) are ignored with a warning. No pattern is built in.
  - Secrets written as text are masked too, in every response and in error messages: `"token":"x"`, `'apiKey': 'x'`,
    `password: x`, `token=x`, escaped JSON (`\"token\":\"x\"`) and percent-encoded forms (`token%3Dx`,
    `%22token%22%3A%22x%22`), including JSON strings over 100 KB that are not parsed. Quoted values are scanned up to
    their real closing quote, so escaped quotes and `\n` inside a value do not end it early. Text that holds percent
    or `\uXXXX` escapes is also decoded and scanned again; if that finds a secret, the decoded text is returned
    masked. Documentation tools keep their examples. Thrown errors that carry JSON are masked by key as well.
    Text masking is best effort: key-based masking of structured data is the primary guard.
  - An n8n expression that only reads data (`={{ $json.accessToken }}`,
    `=Bearer {{ $('Get token').item.json.token }}`) stays visible under a secret-named key, so a header can be
    diagnosed. Any literal in it keeps it masked.
  - `n8n_create_workflow`, `n8n_update_full_workflow` and `n8n_update_partial_workflow` refuse a payload that holds a
    `[redacted:...]` marker, so a masked read cannot overwrite the real value.
  - Strings are masked as data when they hold a JSON object or array (up to 100 KB; for example a serialized
    `jsonHeaders`), and the credentials of a URL (`https://user:password@host`) become `[redacted:secret]`. Data nested
    deeper than 200 levels is replaced by `[redacted:depth]` instead of being returned as is. With redaction active,
    `pinData` and `staticData` inside a workflow also get the personal data rules.
  - Operator patterns run over windows of 2048 characters with a 256 overlap (linear cost, no hard cut at 20000
    characters); the detector also rejects an alternation inside a repeated group such as `(a|aa)+`. A secret longer
    than the overlap that crosses a window boundary may not be matched.
  - Final secrets filter on **every** tool response and every error message (execution, workflow, `search`, `retry`,
    fork tools, text of `CallToolResult`): tokens, Bearer values and URL credentials never leave unmasked. It masks
    secrets only; personal data stays limited to the tools above. Documentation tools (`tools_documentation`,
    `search_nodes`, `get_node`, ...) get the string rules only, so field names such as `token` are not rewritten.
- **`n8n_community_packages`** (read-only, fork tool): lists `{name, installedVersion, nodes}` of the installed community
  packages from `GET /community-packages` (API key scope `communityPackage:list`, n8n 3.x) through the new
  `N8nApiClient.listCommunityPackages()`. Author names and emails are dropped in the client. A 403 is reported as a missing
  scope and a 404 as "not available on this n8n"; nothing is simulated. Tenant-aware through the instance context.
- **`chatwoot_doctor`** now reads that list: `chatwootNode` gets `installationVerified: true`, `installed`,
  `installedVersion` and `versionMatchesCatalog`, and an advisory is added when the package is missing or differs from
  `catalogVersion`. When the list cannot be read the old behaviour stays (`installationVerified: false`) and `note` and
  `packagesCheck` say why. The Chatwoot URL in the report no longer carries credentials or a query string.
- **`n8n_workflow_static_data`** (read-only, fork tool): `action=list` returns the first-level keys of a workflow's
  `staticData` with type and approximate bytes (never values); `action=get` returns one key, masked with the same rules
  as `n8n_executions` (secrets always, personal data with `redact: true` or `N8N_MCP_REDACT`) and capped by `maxBytes`
  (default 20000; larger values come back as a truncated preview, cut after masking). `__proto__`, `constructor` and
  `prototype` are rejected and inherited properties are never read. The value is masked under its key, so
  `{apiToken: "..."}` is masked by the key name. **Clearing staticData is deliberately not
  implemented**: the public API has no optimistic locking on `PUT /workflows/{id}` (`versionId` is read-only) and
  running executions rewrite staticData, so a delete from here could overwrite concurrent changes.
- **Skill `n8n-execution-diagnosis`** (read-only): from a workflow id, a business id (for example a Chatwoot conversation
  id) and a time, find the execution with `n8n_executions action=search` in a narrow window, read it with `mode=error` or
  `filtered` and `redact: true`, and report node, error and cause without personal data. Pairs with the Chatwoot MCP
  diagnosis skill, which ends with the conversation id and message time. Lists what not to do (no retry, edit,
  activate, delete). `using-n8n-mcp-skills`, `n8n-mcp-tools-expert` and `n8n-error-handling` mention the new tools.
  Note: `npm run sync:skills` clears `data/skills/` and copies the upstream n8n-skills pack, which would drop this
  skill and the edits above; re-apply them after a sync.
- Tests in `tests/unit/mcp/fork/` and `tests/unit/services/fork/`, including one that fails if a tool of `tools.ts` or
  `tools-n8n-manager.ts` lacks annotations or declares itself harmless while it can delete, run or change something,
  and one that reads the Read-Only recipes in the README, `docs/HTTP_DEPLOYMENT.md` and `.env.example` and fails if
  they miss a destructive operation.

### Changed

- **MCP annotations completed** on every tool of `tools.ts` and `tools-n8n-manager.ts` (`readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint`, all explicit). `destructiveHint: true` now also on
  `n8n_update_full_workflow`, `n8n_update_partial_workflow`, `n8n_autofix_workflow` and `n8n_manage_credentials`
  (they change workflows that may be active or replace secrets); the catalog tools are `openWorldHint: false`.
  The tools the fork adds itself are covered too (`tool-annotations.test.ts` reads `getForkAdditionalTools()`):
  `n8n_skills`, `chatwoot_doctor`, `n8n_community_packages` and `n8n_workflow_static_data` are read-only;
  `n8n_login` and `n8n_create_folder` write but only add (not destructive); `n8n_move_workflow` writes but only changes a
  workflow's folder (organisation metadata, reversible, active state and running executions untouched), so it is not
  destructive and is idempotent.
- **Read-only deployment, fork writers**: the `DISABLED_TOOLS` recipe in the README and `docs/HTTP_DEPLOYMENT.md` now
  also lists `n8n_login,n8n_create_folder,n8n_move_workflow`. A test reads both recipes and fails if a fork tool that is
  not read-only is missing, and another checks that `DISABLED_TOOLS` hides and blocks the fork tools.
- **No leaks from the fork tools**: `n8n_move_workflow` returns a summary (id, name, active, folder) instead of the whole
  workflow the REST API answers with; `n8n_create_folder` output and the error messages of the REST tools go through the
  secret masking of `redact.ts`.
- **Read-only deployment**: `retry` joins `delete` in `DESTRUCTIVE_TOOL_OPERATIONS` for `n8n_executions`, so the
  recipe is `n8n_executions:delete,retry;...`. README, `docs/HTTP_DEPLOYMENT.md`, `docs/SECURITY_HARDENING.md` and
  `.env.example` carry the full recipe, and `.env.example` documents the masking variables.
- `executeTool` now delegates to a private `executeToolUnguarded`, so the masking applies to every transport.
- The unknown-action hints for `n8n_executions` no longer call `search` and `retry` unsupported.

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
