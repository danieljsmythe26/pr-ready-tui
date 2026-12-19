import { gh, getPages, getReviewComments, getStructuredConversationComments, getCommitDates } from './github.js';
import type { RepoConfig } from './types.js';

interface Review {
  user: { login: string } | null;
  body: string;
  state: string;
  commit_id: string | null;
  submitted_at: string | null;
}

async function getReviews(repo: RepoConfig, number: number) {
  const reviews = await getPages<Review>(`repos/${repo.owner}/${repo.repo}/pulls/${number}/reviews`);
  return reviews.map(review => {
    if (typeof review.body !== 'string' || !review.state) throw new Error('Invalid review');
    return {
      author: review.user?.login ?? null, state: review.state, body: review.body,
      commit: review.commit_id, submittedAt: review.submitted_at,
    };
  });
}

interface Page<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

interface Reply {
  author: { login: string } | null;
  body: string;
  createdAt: string;
}

interface Thread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  comments: Page<Reply>;
}

async function collectPages<T>(first: Page<T>, next: (cursor: string) => Promise<Page<T>>) {
  const nodes: T[] = [];
  const seen = new Set<string>();
  let page = first;
  while (true) {
    if (!Array.isArray(page.nodes) || typeof page.pageInfo.hasNextPage !== 'boolean') {
      throw new Error('Invalid GraphQL page');
    }
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    const cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw new Error('Invalid pagination cursor');
    seen.add(cursor);
    page = await next(cursor);
  }
}

async function graphql<T>(query: string, ...args: string[]) {
  const response = await gh<{ data: T; errors?: unknown[] }>(['api', 'graphql', '-f', 'query=' + query, ...args]);
  if (response.errors?.length) throw new Error('GraphQL returned partial data');
  return response.data;
}

const pageInfo = 'pageInfo { hasNextPage endCursor }';
const replies = `nodes { author { login } body createdAt } ${pageInfo}`;

async function getThreads(repo: RepoConfig, number: number) {
  const load = async (after?: string) => {
    const data = await graphql<{ repository: { pullRequest: { reviewThreads: Page<Thread> } } }>(`
      query($owner:String!, $repo:String!, $number:Int!, $after:String) {
        repository(owner:$owner, name:$repo) { pullRequest(number:$number) {
          reviewThreads(first:50, after:$after) {
            nodes { id isResolved isOutdated path line comments(first:50) { ${replies} } }
            ${pageInfo}
          }
        } }
      }`, '-f', 'owner=' + repo.owner, '-f', 'repo=' + repo.repo, '-F', 'number=' + number,
      ...(after ? ['-f', 'after=' + after] : []));
    return data.repository.pullRequest.reviewThreads;
  };
  const threads = await collectPages(await load(), load);
  const result = [];
  for (const thread of threads) {
    if (typeof thread.isResolved !== 'boolean' || typeof thread.isOutdated !== 'boolean') {
      throw new Error('Missing thread status');
    }
    const comments = await collectPages(thread.comments, async after => {
      const data = await graphql<{ node: { comments: Page<Reply> } }>(`
        query($id:ID!, $after:String!) {
          node(id:$id) { ... on PullRequestReviewThread { comments(first:50, after:$after) { ${replies} } } }
        }`, '-f', 'id=' + thread.id, '-f', 'after=' + after);
      return data.node.comments;
    });
    if (comments.some(c => typeof c.body !== 'string')) throw new Error('Invalid thread comment');
    result.push({ ...thread, comments });
  }
  return result;
}

export async function collectReviewInventory(repo: RepoConfig, number: number) {
  const errors: string[] = [];
  async function collect<T>(source: string, request: Promise<T[]>) {
    try {
      return await request;
    } catch (error) {
      errors.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }
  const [reviews, reviewThreads, reviewComments, structuredConversationComments, commitDates] = await Promise.all([
    collect('reviews', getReviews(repo, number)),
    collect('reviewThreads', getThreads(repo, number)),
    collect('reviewComments', getReviewComments(repo, number, true)),
    collect('structuredConversationComments', getStructuredConversationComments(repo, number, true)),
    collect('commitDates', getCommitDates(repo, number, true)),
  ]);
  return { reviews, reviewThreads, reviewComments, structuredConversationComments, commitDates,
    detailCollection: { complete: errors.length === 0, errors } };
}
