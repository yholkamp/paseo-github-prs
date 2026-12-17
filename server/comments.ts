import { z } from "zod";
import { preferences } from "../shared/settings";
import { newFeedback } from "./classify";
import { fetchPullRequestFeedback, type RawFeedbackComment, type RawFeedbackThread } from "./github";
import { reviewRules } from "./overview";
import { tokenForRepo } from "./token";

type PreferenceValues = z.infer<typeof preferences.schema>;

const MAX_BODY_CHARS = 6000;

function clean(comment: RawFeedbackComment): string {
  const body = comment.body.replace(/<!--[\s\S]*?-->/g, "").trim();
  return body.length > MAX_BODY_CHARS
    ? `${body.slice(0, MAX_BODY_CHARS)}\n…(truncated, full text at ${comment.url})`
    : body;
}

function author(comment: RawFeedbackComment): string {
  return comment.author ? `@${comment.author.login}` : "@ghost";
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

function formatThread(thread: RawFeedbackThread & { entries: RawFeedbackComment[] }): string {
  const line = thread.line ?? thread.originalLine;
  const location = `${thread.path}${line ? `:${line}` : ""}`;
  const heading = `### Review thread on ${location}${thread.isOutdated ? " (outdated: the code changed since)" : ""}`;
  const replies = thread.entries.map((comment) => `${author(comment)} wrote:\n${quote(clean(comment))}`);
  return [heading, thread.entries[0]!.url, ...replies].join("\n\n");
}

function formatComment(kind: string, comment: RawFeedbackComment): string {
  return [`### ${kind} by ${author(comment)}`, comment.url, quote(clean(comment))].join("\n\n");
}

export async function loadPullRequestFeedback(
  repo: string,
  number: number,
  prefs: PreferenceValues,
): Promise<{ count: number; markdown: string }> {
  const { login, pr } = await fetchPullRequestFeedback(await tokenForRepo(repo), repo, number);
  const present = <T>(nodes: Array<T | null>) => nodes.filter((node): node is T => node !== null);
  const feedback = newFeedback(
    {
      committedDate: pr.commits.nodes[0]?.commit.committedDate,
      comments: present(pr.comments.nodes),
      reviews: present(pr.reviews.nodes),
      threads: present(pr.reviewThreads.nodes).map((thread) => {
        const entries = present(thread.comments.nodes);
        return { ...thread, entries, tail: entries[entries.length - 1] };
      }),
    },
    reviewRules(prefs, login),
  );
  const sections = [
    ...feedback.threads.map(formatThread),
    ...feedback.reviews.map((review) =>
      formatComment(review.state === "CHANGES_REQUESTED" ? "Review requesting changes" : "Review", review),
    ),
    ...feedback.comments.map((comment) => formatComment("Comment", comment)),
  ];
  return { count: sections.length, markdown: sections.join("\n\n---\n\n") };
}
