---
description: "Plane Autopilot: polls mapped Plane projects, analyzes each work item that enters a trigger state in its own root Session with an analyst subagent, and asks blocking questions as Plane comments."
kind: "package-reference"
---

# @deepseek-ai/dsh-plane-autopilot

## Summary

Plane Autopilot turns Plane work items into automated requirement analyses and isolated branch deliveries. The Host polls every mapped Plane project; a work item that enters one of the project's trigger states gets its own root Session (`origin: 'side'`, attached to no Workspace, so it stays out of Workspace lists and global Session search). An analyst subagent reads the work item, its comments, and the mapped local repository, and ends with a verdict. Blocking questions are posted on the work item as a comment that starts with the configured prefix; a human reply on Plane continues the same analyst conversation. A work item without blocking questions enters development in an isolated Git worktree (`.agents/worktrees/<branch>`), where a developer subagent implements and tests the change and the Host commits (with local Git identity plus configured trailers) and pushes the branch.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The web-app bundle mounts the plugin after `@deepseek-ai/dsh-plane`. It needs the Host Plane binding of [`dsh-host-authentication-plane`](../../host/authentication-plane/README.md), the storage domain facility, the agent registry, the subagent service with a continuable provider, agent presets, the default model, permission presets, and Session persistence.

```yaml
- id: plane-autopilot
  name: '@deepseek-ai/dsh-plane-autopilot'
  config:
    maxActiveTickets: 3
```

| Field | Default | Meaning |
|---|---|---|
| `pollIntervalMs` | `60000` | Interval between work item polls; at least 10000 |
| `commentPollIntervalMs` | `30000` | Interval between comment polls; at least 5000 |
| `requestTimeoutMs` | `15000` | Timeout of one Plane request |
| `maxActiveTickets` | `3` | Work items analyzed at once across all projects |
| `agentPreset` | `''` | Agent preset of work item Sessions; empty selects the registry default |
| `permissionPreset` | `'danger-full-access'` | Permission preset recorded on each work item Session; the analyst inherits it |
| `subagentProvider` | `'spawn'` | Continuable subagent provider that runs analysts |
| `commentPrefix` | `'【Agent评论】：'` | Text every plugin comment starts with |
| `gitTimeoutMs` | `60000` | Timeout of one Git command (fetch, worktree, commit, push) |
| `setupTimeoutMs` | `300000` | Timeout of a project's optional `setupCommand` |
| `pushOnTestFailure` | `false` | Push the branch even when tests fail or development is incomplete |
| `commitTrailers` | `['Plane-Work-Item: {key}', 'Generated-by: DSH Plane Autopilot']` | Git trailers appended to every commit message |

The plugin's own concurrency limit is needed because the subagent service limits children per subagent tree, each work item is its own tree, and a full tree refuses a child instead of queueing it.

### Project mappings

Nothing is polled until a project mapping exists. Read a project's states, then save the mappings; saving replaces every mapping.

```sh
curl "$HOST/api/plane-autopilot/plane-project?workspaceSlug=acme&projectId=<project uuid>"
curl -X POST "$HOST/api/plane-autopilot/projects" -H 'content-type: application/json' -d '{
  "projects": [{
    "workspaceSlug": "acme",
    "projectId": "<project uuid>",
    "enabled": true,
    "repositoryPath": "/Users/me/src/app",
    "triggerStateIds": ["<state uuid>"]
  }]
}'
```

Saving fails with `planeAutopilot/invalid-mapping` when the repository path is not an absolute Git repository root, the project does not exist on Plane, or any trigger or `writeBack` state is not one of the project's states. Optional `writeBack` fields (`analyzing`, `blocked`, `developing`, `done`) update the Plane work item's state on phase entry (best-effort) without cancelling the work item while it remains in its expected write-back state. The first poll after a mapping is enabled, or after its trigger states change, records the work items already in a trigger state and skips them until they leave it; later arrivals are taken over.

### Routes

All routes are authenticated Host routes under `/api/plane-autopilot`.

| Route | Behavior |
|---|---|
| `GET /state` | Engine status, project mappings, and work item records |
| `GET /plane-project?workspaceSlug=&projectId=` | The Plane project and its states |
| `POST /projects` | Validate and replace every project mapping |
| `POST /poll` | Poll work items and comments now |
| `POST /retry` | Retry a `failed` work item (push-only retry when push failed after completed dev; otherwise re-queues dev or analysis); body `{ "workItemId": "<uuid>" }` |
| `POST /cleanup-worktree` | Remove a clean worktree for a non-active work item while keeping its Git branch; body `{ "workItemId": "<uuid>" }` |

Failures answer `{ ok: false, code, message }` with a `planeAutopilot/*` code: `not-connected`, `invalid-request`, `invalid-mapping`, `conflict`, or `plane-failed`.

### Work item phases

| Phase | Meaning |
|---|---|
| `queued` | Waiting for an analysis slot, ordered by Plane priority and then by queue time |
| `analyzing` | The analyst holds a slot |
| `blocked` | The questions are posted, or are retried on every comment poll until Plane accepts them |
| `ready` | No blocking question; waiting for a slot (and repo lock when `serialDevelopment` is enabled) to develop |
| `developing` | The developer subagent holds a slot and implements in an isolated Git worktree |
| `done` | Development finished and the Host committed and pushed the work item branch |
| `failed` | Analysis, worktree setup, development, tests, commit, or push failed; `retry` resumes from the failed stage |
| `cancelled` | The work item left its trigger states; it is queued again when it re-enters one |

A work item that leaves its trigger states while its analyst works finishes as `cancelled` when that turn ends. A Host restart queues interrupted analyses again and tells the analyst to continue.

### Replies

The plugin posts with the user's own token, so Plane shows the user as the author of its comments. A comment is a reply when its text does not start with `commentPrefix`, its id is not one the plugin posted, and it is newer than the newest comment already handled. Replies to a blocked work item queue it again, and the analyst receives them with their authors and times. A user can also reply directly in the blocked analyst's own conversation: a turn that ends with a `clear` or follow-up `blocked` verdict posts the prefixed comment back to Plane and advances or updates the work item, while a turn without a verdict is treated as conversation.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration, routes, timers, and composition |
| [`src/engine.ts`](src/engine.ts) | Polling, the analysis queue, verdict handling, and comments |
| [`src/runtime.ts`](src/runtime.ts) | Root Sessions through `ctx.agents`, analysts through `ctx.subagents`, and turn observation |
| [`src/plane-client.ts`](src/plane-client.ts) | Plane REST requests with `work-items` and `issues` paths |
| [`src/comments.ts`](src/comments.ts) | Comment bodies and reply selection |
| [`src/result.ts`](src/result.ts) | The `autopilot-result` verdict block |
| [`src/prompts.ts`](src/prompts.ts) | The analyst task and follow-ups |
| [`src/phase.ts`](src/phase.ts) | Allowed phase transitions |
| [`src/store.ts`](src/store.ts) | The `plane_autopilot` storage domain |

The engine changes a record only through one update step that validates the phase transition, publishes the record in memory, and then persists it; the analysis slot count is derived from the published records. The root Session id is `plane-<work item id>`; it is created with `origin: 'side'` and the mapped repository as its directory (so both the root Session and its `origin: 'subagent'` analysts stay out of Workspace lists, ungrouped rows, and global Session search), resumed when stored, and shared without being closed when another client opened it first. Analysts are started with `delivery: 'caller'` under a reserved Session id and a per-attempt name (`analyst-<suffix>`), so retries never collide with an earlier cataloged child and every turn end is attributed before the analyst produces output. Each analyst turn is read from `session/event`: the text of its last assistant message is parsed for the last `autopilot-result` block. Follow-ups go through `ctx.subagents.sendMessage` from the root, which cold-resumes the analyst. Failed and cancelled work items close their root Session after stopping its subagents.

</details>

-----

<a id="model-experience"></a>
## Model Experience

The analyst receives one task message with its role, the rule to read but not change the repository, the rule to ask only questions whose answers cannot be found and whose wrong guess changes the result, the required `autopilot-result` block with both verdict forms, and the work item's key, title, priority, URL, description, and human comments. Follow-ups deliver Plane replies, an interruption notice after a restart, a retry notice, a requeue notice with the current title and description, or a single correction naming why the last block was missing or invalid. Every follow-up repeats the block instructions.

#### KV Cache effect

Each analyst is a fresh subagent whose prefix is its composition and task; follow-ups append to its own history, so earlier turns stay cached.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No client page yet** — mappings and records are reachable through the routes; the sidebar page with the work item list and the embedded conversations is a later milestone.
- **Deleted work items** — a work item deleted on Plane keeps its record and phase.
- **Duplicate comment after a crash** — a crash after Plane accepted a comment but before the record was saved posts it again on the next comment poll.
- **Plane client location** — the REST client lives in this package; sharing it with the Plane dashboard is deferred.
