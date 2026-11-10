// ---- App / API runtime config ----
// Despite the legacy "Secrets" name, this object carries non-secret runtime
// configuration only (NODE_ENV, ports, paths, worker mode, optional Cognito
// settings). The actual secrets — ANTHROPIC_API_KEY, GH_PAT — live in the
// encrypted secrets store (src/secrets) and are read on demand by the modules
// that need them.
export interface IAppSecrets {
  NODE_ENV: "development" | "production";
  PORT: string;
  API_KEY_HASH: string;
  REPOS_PATH: string;
  POLL_INTERVAL_SECONDS?: string;
  // How often (in seconds) the background pull worker fetches+pulls each
  // git-backed repo's clone to keep it fresh. Defaults to 600s when unset.
  PULL_WORKER_INTERVAL_SECONDS?: string;
  IS_WORKER?: string;
  // Selects which auth provider chain protects the API. Comma-separated list;
  // providers are tried in the order listed. When omitted, defaults to
  // 'apikey' for backwards compatibility.
  AUTH_PROVIDER?: "apikey" | "cognito" | "apikey,cognito" | "cognito,apikey";
  // Cognito auth provider config (optional — only required when AUTH_PROVIDER
  // selects Cognito).
  COGNITO_USER_POOL_ID?: string;
  COGNITO_CLIENT_ID?: string;
  // Cognito hosted-UI config (only required when the GUI should redirect to
  // the Cognito-hosted login page). e.g. "mygrunt.auth.us-east-1.amazoncognito.com".
  COGNITO_DOMAIN?: string;
  // Region of the Cognito user pool, used for region-aware Cognito IdP calls
  // (in-app username/password login). Inferred from the user pool id when omitted.
  COGNITO_REGION?: string;
  // Selects how the GUI obtains a token when AUTH_PROVIDER includes cognito.
  //   "hosted" → redirect to the Cognito-hosted UI (OAuth code flow)
  //   "inapp"  → render an in-app username/password form that POSTs to
  //              /api/auth/login (server-side InitiateAuth USER_PASSWORD_AUTH)
  // Defaults to "hosted" when COGNITO_DOMAIN is configured, otherwise "inapp".
  COGNITO_LOGIN_MODE?: "hosted" | "inapp";
  // Add additional app-level secrets here as needed
}

// ---- Failure policy enums (per-repo) ----
export type RepoOnFailure = "halt_repo" | "halt_subtree" | "retry" | "continue";
export type RepoOnParentChildFail = "cascade_fail" | "mark_partial" | "ignore";

// ---- Ordering mode (per-repo default; per-task override) ----
export type OrderingMode = "sequential" | "parallel";

// ---- Clone status (per-repo) ----
// 'pending' is the initial state for a row that has not yet been cloned;
// 'cloning' is set while the clone is in progress; 'ready' means the working
// tree is on disk and usable; 'error' means the clone (or local-path
// validation) failed and clone_error carries a human-readable reason.
export type RepoCloneStatus = "pending" | "cloning" | "ready" | "error";

// ---- Git provider (per-repo) ----
export type GitProvider = "github" | "azuredevops";

// ---- Repos table row ----
export interface Repo {
  id: number;
  owner: string | null;
  repo_name: string | null;
  active: boolean;
  base_branch: string;
  base_branch_parent: string;
  require_pr: boolean;
  git_pat: string | null;
  git_provider: GitProvider;
  ado_project: string | null;
  is_local_folder: boolean;
  local_path: string | null;
  on_failure: RepoOnFailure;
  max_retries: number;
  on_parent_child_fail: RepoOnParentChildFail;
  ordering_mode: OrderingMode;
  clone_status: RepoCloneStatus;
  clone_error: string | null;
  created_at: Date;
}

// ---- Tasks table row ----
export interface Task {
  id: number;
  repo_id: number;
  parent_id: number | null;
  title: string;
  description: string;
  order_position: number;
  status: "pending" | "active" | "done" | "failed";
  retry_count: number;
  pr_url: string | null;
  worker_id: string | null;
  leased_until: Date | null;
  ordering_mode: OrderingMode | null;
  log_path: string | null;
  requires_approval: boolean;
  // Phase 11: per-task Claude model override. NULL means "inherit"; the
  // effective model is resolved by walking parent_id, then falling back to
  // settings.default_model (see db/tasks.ts → resolveTaskModel).
  model: string | null;
  created_at: Date;
}

// ---- Acceptance criteria table row ----
export interface AcceptanceCriterion {
  id: number;
  task_id: number;
  description: string;
  order_position: number;
  met: boolean;
  created_at: Date;
}

// ---- Task events table row ----
export interface TaskEvent {
  id: number;
  task_id: number;
  ts: Date;
  event: string;
  data: Record<string, unknown> | null;
}

// ---- Task notes (Phase 4: cross-task notes and context) ----
export type NoteAuthor = "agent" | "user";
export type NoteVisibility =
  | "self"
  | "siblings"
  | "descendants"
  | "ancestors"
  | "all";

export interface TaskNote {
  id: number;
  task_id: number;
  author: NoteAuthor;
  visibility: NoteVisibility;
  tags: string[];
  content: string;
  created_at: Date;
}

// ---- Notes emitted by the agent via the NOTES_TO_SAVE protocol ----
// The agent embeds a <NOTES_TO_SAVE>...</NOTES_TO_SAVE> JSON-array block in its
// stdout. claudeRunner parses these into ParsedAgentNote entries; taskRunner
// then persists them with author='agent' and task_id=<current task>.
export interface ParsedAgentNote {
  visibility: NoteVisibility;
  content: string;
  tags?: string[];
}

// ---- Task payload for agent ----
export interface TaskPayloadNote {
  id: number;
  task_id: number;
  author: NoteAuthor;
  visibility: NoteVisibility;
  tags: string[];
  content: string;
  created_at: string;
}

export interface TaskPayload {
  task: {
    id: number;
    title: string;
    description: string;
    acceptanceCriteria: Array<{ id: number; description: string; met: boolean }>;
    parent: { id: number; title: string; description: string } | null;
    siblings: Array<{ id: number; title: string; status: string; order_position: number }>;
    notes: TaskPayloadNote[];
  };
}

// ---- Token usage parsed from a single Anthropic SDK / claude CLI response ----
// The four fields mirror the Anthropic API's `usage` object so we can store
// them verbatim and aggregate per-task / per-repo cost downstream without
// re-mapping. Cache hits live in `cache_read_input_tokens`; cache writes in
// `cache_creation_input_tokens`.
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

// A Claude run that stopped on a usage or rate limit rather than a real
// failure. `usage` is the plan's usage window, `rate` a 429-style throttle,
// `overloaded` the API's 529. resetAt is null when the message carried no
// parseable reset time; the scheduler falls back to backoff in that case.
export type LimitKind = "usage" | "rate" | "overloaded";

export interface ClaudeLimit {
  kind: LimitKind;
  resetAt: Date | null;
}

// ---- Webhooks (Phase 7: notify external systems on task state changes) ----
// Per-repo Slack-compatible webhook endpoints. Delivery is fire-and-forget with
// a small retry on 5xx responses; misconfigured URLs do not block the task
// pipeline.
export type WebhookEvent = "done" | "failed" | "halted";

export interface RepoWebhook {
  id: number;
  repo_id: number;
  url: string;
  events: WebhookEvent[];
  active: boolean;
  created_at: Date;
}

// ---- Repo links (Phase 8: symmetric repo-to-repo links) ----
// Links are stored as a single row per pair regardless of which side initiated
// the relationship. The CRUD layer normalizes to (min,max) on insert so that
// (a=1,b=2) and (a=2,b=1) collapse to the same row, matching the unique
// expression index on (MIN(repo_a_id, repo_b_id), MAX(repo_a_id, repo_b_id)).
// `permission` is reserved for Phase 10 cross-repo write authorization;
// `read` is the default and the only value the chat tools currently honor.
export type RepoLinkPermission = "read" | "write";

export interface RepoLink {
  id: number;
  repo_a_id: number;
  repo_b_id: number;
  role: string | null;
  permission: RepoLinkPermission;
  created_at: Date;
}

// ---- task_usage table row ----
// One row per agent run (success or failure). Aggregations for the GUI live in
// dedicated DB helpers (sum per task, sum per repo) rather than denormalised
// columns, so the audit trail of individual runs is preserved.
export interface TaskUsage {
  id: number;
  task_id: number;
  repo_id: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  created_at: Date;
}

// ---- Task templates (Phase 7: save/reuse task tree patterns) ----
// `tree` stores a TaskTreeProposal (parents → children → acceptance_criteria).
// Kept as JSONB rather than relational rows so a template is a single, atomic
// document that the materializer can replay verbatim into any repo.
export interface TaskTemplate {
  id: number;
  name: string;
  description: string;
  tree: {
    parents: Array<{
      title: string;
      description?: string;
      acceptance_criteria?: string[];
      children?: unknown[];
    }>;
  };
  created_at: Date;
}

// ---- DB health check result ----
export interface IDBHealth {
  connected: boolean;
  connectionUsesProxy: boolean;
  logs?: {
    messages: string[];
    host?: string;
    timestamp: string;
    error?: string;
  };
}
