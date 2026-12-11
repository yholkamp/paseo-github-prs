import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readOwnerFilter, saveOwnerFilter } from "./server/filter";
import { fetchViewer, ownerExists } from "./server/github";
import { loadMentions, markMentionsDone } from "./server/mentions";
import { loadMerged } from "./server/merged";
import { startNightlyReviews, stopNightlyReviews } from "./server/nightly";
import { authStatus, loadOverview } from "./server/overview";
import { currentReviewJobs, currentReviewRecords, startReviewJob } from "./server/review";
import { normalizeOwner, removeStoredToken, storeToken } from "./server/token";
import { listWorkspacePullRequests as loadWorkspacePullRequests } from "./server/workspaces";
import {
  getAuthStatus,
  getMentions,
  getMerged,
  getOverview,
  getOwnerFilter,
  listReviewJobs,
  listWorkspacePullRequests,
  removeToken,
  saveToken,
  setMentionsDone,
  setOwnerFilter,
  startReview,
} from "./shared/rpc";
import { NIGHTLY_REVIEW_TITLE, preferences } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);

  server.handle(getOverview, ({ allowStale }) => loadOverview(settings, !!allowStale));
  server.handle(getMentions, ({ allowStale }) => loadMentions(settings, !!allowStale));
  server.handle(getMerged, ({ allowStale }) => loadMerged(settings, !!allowStale));
  server.handle(setMentionsDone, ({ ids, done }) => markMentionsDone(ids, done));
  server.handle(getOwnerFilter, () => readOwnerFilter());
  server.handle(setOwnerFilter, (filter) => saveOwnerFilter(filter));
  server.handle(startReview, (target, { paseo }) => startReviewJob(target, paseo, settings));
  server.handle(listReviewJobs, async () => ({ jobs: currentReviewJobs(), reviews: await currentReviewRecords() }));
  server.handle(listWorkspacePullRequests, async (_input, { paseo }) => ({
    workspaces: await loadWorkspacePullRequests(paseo),
  }));
  server.handle(getAuthStatus, () => authStatus());
  server.handle(saveToken, async ({ token, owner }) => {
    const scope = normalizeOwner(owner);
    await fetchViewer(token.trim());
    if (scope && !(await ownerExists(token.trim(), scope))) {
      throw new Error(`GitHub has no user or organization named ${scope}.`);
    }
    await storeToken(token, scope);
    return authStatus();
  });
  server.handle(removeToken, async ({ id }) => {
    await removeStoredToken(id);
    return authStatus();
  });

  server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    if (agent.title?.trim() !== NIGHTLY_REVIEW_TITLE) return;
    const snapshot = await paseo.agents.ref(agent.id).refresh().catch(() => null);
    if (!snapshot?.agent.labels?.["paseo.schedule-id"]) return;
    void startNightlyReviews(paseo, settings);
  });

  return () => stopNightlyReviews();
}
