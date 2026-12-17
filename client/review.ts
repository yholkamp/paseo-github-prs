import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import {
  commentsKey,
  listReviewJobs,
  type PullRequest,
  type ReviewJob,
  type ReviewOutcome,
  type ReviewRecord,
  reviewKey,
  startReview,
} from "../shared/rpc";
import { WORKSPACES_KEY } from "./WorkspaceBadge";

const REVIEW_JOBS_KEY = ["github-prs", "review-jobs"] as const;

type JobKind = ReviewJob["kind"];

const STARTED: Record<JobKind, Record<ReviewOutcome, string>> = {
  review: {
    new_workspace: "Review started in a new worktree.",
    existing_workspace: "Review started in the existing workspace.",
    follow_up: "Re-review started in the previous review session.",
    unchanged: "No new commits since the last review.",
    no_comments: "No new commits since the last review.",
  },
  comments: {
    new_workspace: "Agent addressing comments started in a new worktree.",
    existing_workspace: "Agent addressing comments started in the branch workspace.",
    follow_up: "Agent addressing comments started.",
    unchanged: "Agent addressing comments started.",
    no_comments: "No open reviewer comments to address.",
  },
};

const ACTION: Record<JobKind, string> = { review: "Review of", comments: "Addressing comments on" };

type ReviewSession = Pick<ReviewJob, "agentId" | "workspaceId">;

export interface Reviews {
  jobFor(pr: PullRequest, kind?: JobKind): ReviewJob | undefined;
  recordFor(pr: PullRequest, kind?: JobKind): ReviewRecord | undefined;
  start(pr: PullRequest, own: boolean, kind?: JobKind): void;
  open(session: ReviewSession): void;
}

function keyFor(pr: PullRequest, kind: JobKind): string {
  return kind === "comments" ? commentsKey(pr.repo, pr.number) : reviewKey(pr.repo, pr.number);
}

export function useReviews(navigation: PluginScreenProps["navigation"]): Reviews {
  const toast = useToast();
  const queryClient = useQueryClient();
  const fetchJobs = useRpc(listReviewJobs);
  const startJob = useRpc(startReview);
  const started = useRef(new Map<string, PullRequest>());

  const jobs = useQuery({
    queryKey: REVIEW_JOBS_KEY,
    queryFn: () => fetchJobs({}),
    refetchInterval: (query) => (query.state.data?.jobs.some((job) => job.state === "running") ? 1500 : false),
  });

  const start = useMutation({
    mutationFn: ({ pr, own, kind }: { pr: PullRequest; own: boolean; kind: JobKind }) =>
      startJob({
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        headRefName: pr.headRefName,
        baseRefName: pr.baseRefName,
        isCrossRepository: pr.isCrossRepository,
        own,
        kind,
      }),
    onSuccess({ jobId }, { pr }) {
      started.current.set(jobId, pr);
      void queryClient.invalidateQueries({ queryKey: REVIEW_JOBS_KEY });
    },
    onError(error, { pr, kind }) {
      toast.error(`${ACTION[kind]} #${pr.number} failed: ${error.message}`);
    },
  });

  const open = (session: ReviewSession) => {
    if (session.agentId && navigation) navigation.openAgent({ agentId: session.agentId });
    else if (session.workspaceId && navigation) navigation.openWorkspace({ workspaceId: session.workspaceId });
  };

  useEffect(() => {
    for (const job of jobs.data?.jobs ?? []) {
      const pr = job.state === "running" ? undefined : started.current.get(job.id);
      if (!pr) continue;
      started.current.delete(job.id);
      void queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
      if (job.state === "failed") {
        toast.error(`${ACTION[job.kind]} #${pr.number} failed: ${job.error ?? "unknown error"}`);
        continue;
      }
      const warning = job.warnings.length ? ` ${job.warnings.join(" ")}` : "";
      toast.show(`#${pr.number}: ${STARTED[job.kind][job.outcome ?? "new_workspace"]}${warning}`, {
        variant: job.warnings.length ? "warning" : "success",
        durationMs: job.warnings.length ? 6000 : 3000,
      });
    }
  }, [jobs.data]);

  const byKey = useMemo(() => {
    const map = new Map<string, ReviewJob>();
    for (const job of jobs.data?.jobs ?? []) {
      const current = map.get(job.key);
      if (!current || current.state !== "running") map.set(job.key, job);
    }
    return map;
  }, [jobs.data]);

  const records = useMemo(
    () => new Map((jobs.data?.reviews ?? []).map((record) => [record.key, record])),
    [jobs.data],
  );

  return {
    jobFor: (pr, kind = "review") => byKey.get(keyFor(pr, kind)),
    recordFor: (pr, kind = "review") => records.get(keyFor(pr, kind)),
    start: (pr, own, kind = "review") => start.mutate({ pr, own, kind }),
    open,
  };
}
