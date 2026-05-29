export interface RepoConfig {
  owner: string;
  repo: string;
  localPath?: string;
}

import { homedir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const CODING_DIR = process.env.PRT_REPOS_DIR || `${homedir()}/Documents/coding`;

/**
 * Load repos from (in priority order):
 *   1. PRT_REPOS env var — comma-separated "owner/repo" strings
 *   2. .pr-ready.json config file in cwd or home dir
 *   3. Empty array (shows setup instructions)
 */
function loadRepos(): RepoConfig[] {
  // 1. Environment variable
  const envRepos = process.env.PRT_REPOS;
  if (envRepos) {
    return envRepos.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
      const [owner, repo] = entry.split('/');
      if (!owner || !repo) {
        throw new Error(`Invalid PRT_REPOS entry "${entry}" — expected "owner/repo" format`);
      }
      return { owner, repo };
    });
  }

  // 2. Config file (.pr-ready.json)
  const candidates = [
    path.join(process.cwd(), '.pr-ready.json'),
    path.join(homedir(), '.pr-ready.json'),
  ];
  for (const configPath of candidates) {
    if (existsSync(configPath)) {
      const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
      if (Array.isArray(raw.repos)) {
        return raw.repos.map((entry: string | RepoConfig) => {
          if (typeof entry === 'string') {
            const [owner, repo] = entry.split('/');
            if (!owner || !repo) throw new Error(`Invalid repo "${entry}" in ${configPath}`);
            return { owner, repo };
          }
          return entry;
        });
      }
    }
  }

  // 3. No config found
  return [];
}

export const REPOS: RepoConfig[] = loadRepos();

export interface PR {
  number: number;
  title: string;
  state: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: string[];
  author: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  isDraft: boolean;
  reviewDecision: string;
  statusCheckRollup: CICheck[];
  // Added by our pipeline
  repo: RepoConfig;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  reviewComments: ReviewComment[];
  conversationComments: string;
  structuredConversationComments: ConversationComment[];
  commitDates: { author: string; date: string }[];
  reviewVerdict: string | null;
  localState?: LocalPRState;
  mergeQueueParentNumber: number | null;
  mergeQueueChildNumbers: number[];
  // Detail (reviewComments/conversation/commitDates) is fetched lazily via useFetchPRDetail
  // when the PR is selected in the detail pane. False on initial list load; true after
  // the per-PR detail fetch completes. Drives the `≈` preliminary-score marker in PRCard.
  detailLoaded: boolean;
}

export type LocalPRMarker = '-' | 'L' | 'W' | 'W*' | 'L↑' | 'L↓' | 'L↕';

export interface LocalPRState {
  marker: LocalPRMarker;
  branchExists: boolean;
  worktreePath: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
}

export interface CICheck {
  name: string;
  conclusion: string | null;
  status: string;
}

export interface ReviewComment {
  path: string;
  line: number | null;
  body: string;
  author: string;
  createdAt: string;
}

export interface ConversationComment {
  author: string;
  createdAt: string;
  body: string;
}

export interface ScoreBreakdown {
  ci: number;
  reviews: number;
  reviewPenalty: number;
  conflicts: number;
  staleness: number;
  total: number;
}

export type View = 'list' | 'detail' | 'agent-picker' | 'merge-confirm' | 'help';

export type AgentAction = 'review' | 'fix' | 'fix-types';

export interface Agent {
  id: string;
  name: string;
  command: (repo: RepoConfig, pr: PR, action: AgentAction) => string;
}

/** Escape a string for safe interpolation inside a double-quoted shell argument. */
function escapeForDoubleQuotes(s: string): string {
  return s.replace(/[$`\\"!]/g, '\\$&');
}

export const AGENTS: Agent[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    command: (repo, pr, action) => {
      const owner = escapeForDoubleQuotes(repo.owner);
      const repoName = escapeForDoubleQuotes(repo.repo);
      const branch = escapeForDoubleQuotes(pr.headRefName);
      if (action === 'review') {
        return `claude "Run /pr-readiness ${pr.number} on ${owner}/${repoName}. The PR branch is ${branch}. Do NOT switch branches — review using gh CLI and git diff only."`;
      }
      if (action === 'fix') {
        return `claude "Fix the issues found in PR #${pr.number} on ${owner}/${repoName}. The PR branch is ${branch}. Do NOT switch branches — use gh CLI to read review comments and apply fixes without checking out."`;
      }
      return `claude "Fix TypeScript errors on PR #${pr.number} in ${owner}/${repoName}. The PR branch is ${branch}. Do NOT switch branches — run npm run typecheck and fix errors without checking out."`;


    },
  },
  {
    id: 'codex',
    name: 'Codex',
    command: (repo, pr, action) => {
      const owner = escapeForDoubleQuotes(repo.owner);
      const repoName = escapeForDoubleQuotes(repo.repo);
      const branch = escapeForDoubleQuotes(pr.headRefName);
      if (action === 'review') {
        return `codex -a full-auto "Review PR #${pr.number} on ${owner}/${repoName}. Run the pr-readiness checklist."`;
      }
      if (action === 'fix') {
        return `codex -a full-auto "Fix the issues in PR #${pr.number} on ${owner}/${repoName}. Check out ${branch}, fix review comments, commit and push."`;
      }
      return `codex -a full-auto "Check out ${branch} in ${owner}/${repoName}, run npm run typecheck, fix errors, commit and push."`;
    },
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    command: (repo, pr, action) => {
      const owner = escapeForDoubleQuotes(repo.owner);
      const repoName = escapeForDoubleQuotes(repo.repo);
      const branch = escapeForDoubleQuotes(pr.headRefName);
      if (action === 'review') {
        return `gh copilot suggest "Review PR #${pr.number} on ${owner}/${repoName}"`;
      }
      if (action === 'fix') {
        return `gh copilot suggest "Fix issues in PR #${pr.number} on ${owner}/${repoName}"`;
      }
      return `gh copilot suggest "Fix TypeScript errors on branch ${branch} in ${owner}/${repoName}"`;
    },
  },
  {
    id: 'amp',
    name: 'Amp',
    command: (repo, pr, action) => {
      const owner = escapeForDoubleQuotes(repo.owner);
      const repoName = escapeForDoubleQuotes(repo.repo);
      const branch = escapeForDoubleQuotes(pr.headRefName);
      if (action === 'review') {
        return `amp "Review PR #${pr.number} on ${owner}/${repoName}. Run the pr-readiness checklist."`;
      }
      if (action === 'fix') {
        return `amp "Fix the issues in PR #${pr.number} on ${owner}/${repoName}. Check out ${branch}, fix review comments, commit and push."`;
      }
      return `amp "Check out ${branch} in ${owner}/${repoName}, run npm run typecheck, fix errors, commit and push."`;
    },
  },
];

export const BOT_AUTHORS = ['dependabot', 'dependabot[bot]', 'snyk-bot', 'renovate', 'renovate[bot]', 'app/dependabot', 'app/snyk-bot', 'app/renovate'];

export function isBotAuthor(author: string): boolean {
  const lower = author.toLowerCase();
  return BOT_AUTHORS.some(b => lower === b || lower.includes('dependabot') || lower.includes('snyk') || lower.includes('renovate'));
}
