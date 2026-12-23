import type { MySection, PullRequest, ReviewSection } from "../shared/rpc";
import type { RawActor, RawCheck, RawPullRequest, RawReview } from "./github";

export interface ReviewRules {
  viewer: string;
  readyPattern: RegExp;
  botLogins: ReadonlySet<string>;
  botActivityResetsReady: boolean;
}

type Base = Omit<PullRequest, "section">;

const FAILED_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase().replace(/\[bot\]$/, "");
}

export function stripNoise(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
}

function mentionedLogins(body: string): string[] {
  const text = stripNoise(body).replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return [...text.matchAll(/(?:^|[^\w/@.-])@([a-z\d][a-z\d-]*)(?![\w/-])/gi)].map((match) => match[1]!);
}

function latest(times: Array<string | null | undefined>): string | null {
  let result: string | null = null;
  for (const time of times) {
    if (time && (!result || time > result)) result = time;
  }
  return result;
}

function checkName(check: RawCheck): string {
  return check.__typename === "CheckRun" ? check.name : check.context;
}

function isFailed(check: RawCheck): boolean {
  return check.__typename === "CheckRun"
    ? FAILED_CONCLUSIONS.has(check.conclusion ?? "")
    : check.state === "FAILURE" || check.state === "ERROR";
}

function isPending(check: RawCheck): boolean {
  return check.__typename === "CheckRun"
    ? check.status !== "COMPLETED"
    : check.state === "PENDING" || check.state === "EXPECTED";
}

function ciSummary(pr: RawPullRequest): Pick<Base, "ci" | "failingChecks" | "pendingChecks"> {
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup;
  if (!rollup) return { ci: "none", failingChecks: [], pendingChecks: 0 };
  const checks = rollup.contexts.nodes.filter((check): check is RawCheck => check !== null);
  const ci =
    rollup.state === "SUCCESS"
      ? "success"
      : rollup.state === "FAILURE" || rollup.state === "ERROR"
        ? "failure"
        : "pending";
  return {
    ci,
    failingChecks: [...new Set(checks.filter(isFailed).map(checkName))],
    pendingChecks: checks.filter(isPending).length,
  };
}

interface Activity {
  body: string;
  author: RawActor | null;
}

interface FeedbackInput<
  C extends Activity & { createdAt: string },
  R extends Activity & { submittedAt: string | null; state: RawReview["state"] },
  T extends { isResolved: boolean; tail: { createdAt: string; author: RawActor | null } | undefined },
> {
  committedDate: string | undefined;
  comments: C[];
  reviews: R[];
  threads: T[];
}

function isViewer(author: RawActor | null | undefined, rules: ReviewRules): boolean {
  return !!author && normalizeLogin(author.login) === normalizeLogin(rules.viewer);
}

function isReviewer(author: RawActor | null | undefined, rules: ReviewRules): boolean {
  return (
    !!author &&
    !isViewer(author, rules) &&
    (author.__typename !== "Bot" || rules.botLogins.has(normalizeLogin(author.login)))
  );
}

export function newFeedback<
  C extends Activity & { createdAt: string },
  R extends Activity & { submittedAt: string | null; state: RawReview["state"] },
  T extends { isResolved: boolean; tail: { createdAt: string; author: RawActor | null } | undefined },
>(input: FeedbackInput<C, R, T>, rules: ReviewRules): { comments: C[]; reviews: R[]; threads: T[] } {
  const submitted = input.reviews.filter((review) => !!review.submittedAt && review.state !== "PENDING");
  const open = input.threads.filter((thread) => !thread.isResolved && thread.tail);
  const myLastActivity = latest([
    input.committedDate,
    ...input.comments.filter((comment) => isViewer(comment.author, rules)).map((comment) => comment.createdAt),
    ...submitted.filter((review) => isViewer(review.author, rules)).map((review) => review.submittedAt),
    ...open.filter((thread) => isViewer(thread.tail!.author, rules)).map((thread) => thread.tail!.createdAt),
  ]);
  const isNew = (entry: Activity, at: string) =>
    !!entry.body.trim() &&
    isReviewer(entry.author, rules) &&
    !rules.readyPattern.test(entry.body) &&
    (!myLastActivity || at > myLastActivity);
  return {
    threads: open.filter((thread) => isReviewer(thread.tail!.author, rules)),
    comments: input.comments.filter((comment) => isNew(comment, comment.createdAt)),
    reviews: submitted.filter(
      (review) => (review.state === "COMMENTED" || review.state === "CHANGES_REQUESTED") && isNew(review, review.submittedAt!),
    ),
  };
}

export function describe(pr: RawPullRequest, rules: ReviewRules): Base {
  const viewer = normalizeLogin(rules.viewer);
  const reviews = pr.reviews.nodes.filter(
    (review): review is NonNullable<typeof review> => !!review?.submittedAt && review.state !== "PENDING",
  );
  const comments = pr.comments.nodes.filter((comment): comment is NonNullable<typeof comment> => !!comment);
  const activity = [
    ...comments.map((comment) => ({ at: comment.createdAt, body: comment.body, author: comment.author?.login })),
    ...reviews.map((review) => ({ at: review.submittedAt!, body: review.body, author: review.author?.login })),
  ];

  const markedAt = latest(activity.filter((entry) => rules.readyPattern.test(entry.body)).map((entry) => entry.at));
  const requestedAt = latest(pr.reviewRequests.nodes.map((node) => node?.createdAt));
  const readyAt = latest([markedAt, requestedAt]);
  const botAt = latest(
    activity
      .filter((entry) => entry.author && rules.botLogins.has(normalizeLogin(entry.author)))
      .map((entry) => entry.at),
  );
  const markerStands = !!markedAt && !(rules.botActivityResetsReady && botAt && botAt > markedAt);
  const stage = pr.isDraft ? "draft" : requestedAt || markerStands ? "ready" : "bot";

  const mine = reviews.filter((review) => review.author && normalizeLogin(review.author.login) === viewer);
  const myLatest = mine[mine.length - 1];
  const myReview =
    !myLatest || myLatest.state === "DISMISSED"
      ? null
      : myLatest.state === "APPROVED"
        ? "approved"
        : myLatest.state === "CHANGES_REQUESTED"
          ? "changes_requested"
          : "commented";
  const feedback = newFeedback(
    {
      committedDate: pr.commits.nodes[0]?.commit.committedDate,
      comments,
      reviews,
      threads: pr.reviewThreads.nodes.flatMap((thread) =>
        thread ? [{ isResolved: thread.isResolved, tail: thread.comments.nodes[0] ?? undefined }] : [],
      ),
    },
    rules,
  );
  const newComments = feedback.threads.length + feedback.comments.length + feedback.reviews.length;

  const prAuthor = normalizeLogin(pr.author?.login ?? "");
  const otherReviewers = [
    ...new Set(
      reviews
        .filter((review) => isReviewer(review.author, rules) && review.author!.__typename !== "Bot")
        .map((review) => review.author!.login)
        .filter((login) => normalizeLogin(login) !== prAuthor),
    ),
  ];

  const human = [...comments, ...reviews].filter(
    (entry) => entry.author && entry.author.__typename !== "Bot" && !isViewer(entry.author, rules),
  );
  const botsHere = [...comments, ...reviews].flatMap((entry) =>
    entry.author?.__typename === "Bot" ? [normalizeLogin(entry.author.login)] : [],
  );
  const notOthers = new Set([viewer, prAuthor, ...rules.botLogins, ...botsHere]);
  const mentioned = human.flatMap((entry) => mentionedLogins(entry.body));
  const mentionedOthers = mentioned.some((login) => normalizeLogin(login) === viewer)
    ? []
    : [...new Map(mentioned.map((login) => [normalizeLogin(login), login])).entries()]
        .filter(([normalized]) => !notOthers.has(normalized))
        .map(([, login]) => login);

  const changedSinceMyReview =
    myReview !== null &&
    (myLatest!.commit?.oid !== pr.headRefOid || (!!readyAt && readyAt > myLatest!.submittedAt!));

  return {
    id: pr.id,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    repo: pr.repository.nameWithOwner,
    author: pr.author?.login ?? "ghost",
    isDraft: pr.isDraft,
    updatedAt: pr.updatedAt,
    headRefName: pr.headRefName,
    headSha: pr.headRefOid,
    baseRefName: pr.baseRefName,
    isCrossRepository: pr.isCrossRepository,
    ...ciSummary(pr),
    reviewDecision:
      pr.reviewDecision === "APPROVED"
        ? "approved"
        : pr.reviewDecision === "CHANGES_REQUESTED"
          ? "changes_requested"
          : pr.reviewDecision === "REVIEW_REQUIRED"
            ? "review_required"
            : "none",
    conflicting: pr.mergeable === "CONFLICTING",
    approvals: pr.latestOpinionatedReviews.nodes.filter((review) => review?.state === "APPROVED").length,
    stage,
    readyAt,
    myReview,
    otherReviewers,
    mentionedOthers,
    changedSinceMyReview,
    newComments,
  };
}

function isApproved(pr: Base): boolean {
  return pr.reviewDecision === "approved" || (pr.reviewDecision === "none" && pr.approvals > 0);
}

export function mySection(pr: Base): MySection {
  if (pr.isDraft) return "draft";
  if (pr.conflicting || pr.ci === "failure" || pr.reviewDecision === "changes_requested") return "action";
  if (pr.newComments > 0) return "comments";
  if (isApproved(pr)) return pr.ci === "pending" ? "checks" : "merge";
  return pr.stage === "ready" ? "review" : "bot";
}

export function reviewSection(pr: Base, skipOthersReviewing: boolean): ReviewSection {
  if (!pr.myReview && isApproved(pr)) return "approved";
  if (pr.stage !== "ready") return "bot";
  if (!pr.myReview) {
    return skipOthersReviewing && (pr.otherReviewers.length > 0 || pr.mentionedOthers.length > 0) ? "others" : "ready";
  }
  return pr.changedSinceMyReview ? "rereview" : "reviewed";
}
