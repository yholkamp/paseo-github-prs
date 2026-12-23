import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text } from "react-native";
import { type AuthStatus, getAuthStatus, removeToken, saveToken, type TokenStatus } from "../shared/rpc";
import {
  DEFAULT_COMMENTS_PROMPT,
  DEFAULT_FOLLOW_UP_PROMPT,
  DEFAULT_PRODUCTION_BRANCHES,
  DEFAULT_READY_PATTERN,
  DEFAULT_REVIEW_PROMPT,
  DEFAULT_REVIEW_PROVIDER,
  DEFAULT_REVIEW_QUERIES,
  DEFAULT_STAGING_BRANCHES,
  isValidPattern,
  NIGHTLY_REVIEW_TITLE,
  preferences,
} from "../shared/settings";
import { AUTH_KEY, MENTIONS_KEY, MERGED_KEY, OVERVIEW_KEY } from "./data";

type Preferences = ReturnType<typeof preferences.schema.parse>;

const SOURCE_LABELS: Record<AuthStatus["source"], string> = {
  saved: "saved token",
  env: "GITHUB_TOKEN / GH_TOKEN on the daemon",
  gh: "GitHub CLI (gh auth token)",
  none: "none",
};

const REFRESH_OPTIONS = [
  { label: "Manual only", value: "0" },
  { label: "Every 2 minutes", value: "2" },
  { label: "Every 5 minutes", value: "5" },
  { label: "Every 10 minutes", value: "10" },
  { label: "Every 15 minutes", value: "15" },
  { label: "Every 30 minutes", value: "30" },
];

const MENTION_DAY_OPTIONS = [
  { label: "7 days", value: "7" },
  { label: "14 days", value: "14" },
  { label: "30 days", value: "30" },
  { label: "90 days", value: "90" },
];

const STAGGER_OPTIONS = [
  { label: "5 minutes", value: "5" },
  { label: "10 minutes", value: "10" },
  { label: "15 minutes", value: "15" },
  { label: "30 minutes", value: "30" },
];

const ACTIVITY_WEEK_OPTIONS = [
  { label: "1 week", value: "1" },
  { label: "2 weeks", value: "2" },
  { label: "4 weeks", value: "4" },
  { label: "8 weeks", value: "8" },
  { label: "Any time", value: "0" },
];

function branchNames(text: string): string[] {
  return text
    .split(",")
    .map((branch) => branch.trim())
    .filter(Boolean);
}

function describeSource(status: AuthStatus | undefined): string {
  if (!status) return "Checking…";
  if (status.source === "none") return "No token found";
  return `Using ${SOURCE_LABELS[status.source]}`;
}

function TokenRow({
  entry,
  removable,
  removing,
  onRemove,
}: {
  entry: TokenStatus;
  removable: boolean;
  removing: boolean;
  onRemove(): void;
}) {
  const label = entry.owner ?? "Other owners";
  const hint = entry.login ? `Signed in as @${entry.login}` : "Token failed";
  if (!removable) return <SettingsRow label={label} hint={hint} error={entry.error} />;
  return (
    <SettingsAction
      label={label}
      hint={hint}
      error={entry.error}
      actionLabel="Remove"
      disabled={removing}
      onPress={onRemove}
    />
  );
}

function TokenSettings() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const tokenInput = useRef<SettingsInputHandle>(null);
  const ownerInput = useRef<SettingsInputHandle>(null);
  const [token, setToken] = useState("");
  const [owner, setOwner] = useState("");
  const fetchStatus = useRpc(getAuthStatus);
  const saveTokenRpc = useRpc(saveToken);
  const removeTokenRpc = useRpc(removeToken);
  const status = useQuery({ queryKey: AUTH_KEY, queryFn: () => fetchStatus({}) });

  const onChanged = (next: AuthStatus) => {
    queryClient.setQueryData(AUTH_KEY, next);
    void queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY });
    void queryClient.invalidateQueries({ queryKey: MENTIONS_KEY });
    void queryClient.invalidateQueries({ queryKey: MERGED_KEY });
  };
  const save = useMutation({
    mutationFn: saveTokenRpc,
    onSuccess(next) {
      onChanged(next);
      tokenInput.current?.replaceText("");
      ownerInput.current?.replaceText("");
      setToken("");
      setOwner("");
      toast.show("Token saved", { variant: "success" });
    },
    onError(error) {
      toast.error(error.message);
    },
  });
  const remove = useMutation({
    mutationFn: removeTokenRpc,
    onSuccess(next) {
      onChanged(next);
      toast.show("Saved token removed");
    },
    onError(error) {
      toast.error(error.message);
    },
  });

  const saved = status.data?.source === "saved";
  return (
    <SettingsSection title="GitHub tokens">
      <SettingsCard>
        <SettingsRow label="Status" hint={describeSource(status.data)} error={status.error?.message ?? null} />
        {status.data?.tokens.map((entry) => (
          <TokenRow
            key={entry.id}
            entry={entry}
            removable={saved}
            removing={remove.isPending}
            onRemove={() => remove.mutate({ id: entry.id })}
          />
        ))}
        {saved && status.data?.tokens.length === 1 ? (
          <SettingsRow
            label="Fallback"
            hint="Removing the last saved token falls back to GITHUB_TOKEN, GH_TOKEN or the GitHub CLI login on the daemon."
          />
        ) : null}
      </SettingsCard>
      <SettingsCard>
        <SettingsInput
          ref={ownerInput}
          label="Organization or user"
          hint="The owner this token is limited to, as with fine-grained tokens. Only that owner's repositories are searched with it. Leave empty for a token that searches every other owner."
          placeholder="my-org"
          onChangeText={setOwner}
        />
        <SettingsInput
          ref={tokenInput}
          label="Personal access token"
          hint="Stored on the daemon machine in ~/.config/paseo-github-prs/tokens.json and never sent to clients. Needs read access to pull requests, contents and commit statuses; authorize it for SSO if your organization requires it. Saving a token for an owner that already has one replaces it."
          placeholder="github_pat_… or ghp_…"
          secureTextEntry
          onChangeText={setToken}
        />
        <SettingsAction
          label="Add token"
          actionLabel={save.isPending ? "Checking…" : "Save"}
          disabled={!token.trim() || save.isPending}
          onPress={() => save.mutate({ token: token.trim(), owner: owner.trim() || undefined })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function PreferencesForm({
  values,
  saving,
  onSave,
  onReset,
}: {
  values: Preferences;
  saving: boolean;
  onSave(values: Preferences): void;
  onReset(): void;
}) {
  const [draft, setDraft] = useState(values);
  const queryInput = useRef<SettingsInputHandle>(null);
  const [newQuery, setNewQuery] = useState("");
  const patternValid = isValidPattern(draft.readyPattern);
  const dirty = JSON.stringify(draft) !== JSON.stringify(values);

  const addQuery = () => {
    const query = newQuery.trim();
    if (!query || draft.reviewQueries.includes(query)) return;
    setDraft({ ...draft, reviewQueries: [...draft.reviewQueries, query] });
    queryInput.current?.replaceText("");
    setNewQuery("");
  };

  return (
    <>
      <SettingsSection title="Review flow">
        <SettingsCard>
          <SettingsInput
            label="Ready for review marker"
            hint="Case-insensitive regular expression matched against PR comments and review bodies. A PR counts as ready once a matching comment exists or a review is requested."
            initialValue={values.readyPattern}
            placeholder={DEFAULT_READY_PATTERN}
            onChangeText={(readyPattern) => setDraft({ ...draft, readyPattern })}
          />
          {!patternValid ? <SettingsRow label="Marker" error="Not a valid regular expression." /> : null}
          <SettingsInput
            label="Review bot logins"
            hint="Comma-separated GitHub logins of the code review bot, for example coderabbitai. Used to detect new bot iterations."
            initialValue={values.reviewBotLogins.join(", ")}
            placeholder="coderabbitai, copilot-pull-request-reviewer"
            onChangeText={(text) =>
              setDraft({
                ...draft,
                reviewBotLogins: text
                  .split(",")
                  .map((login) => login.trim())
                  .filter(Boolean),
              })
            }
          />
          <SettingsSwitch
            label="New bot activity resets readiness"
            hint="When the bot comments or reviews after the latest ready marker, treat the PR as back with the bot until it is marked ready again."
            value={draft.botActivityResetsReady}
            onValueChange={(botActivityResetsReady) => setDraft({ ...draft, botActivityResetsReady })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Review queue searches">
        <SettingsCard>
          {draft.reviewQueries.map((query) => (
            <SettingsAction
              key={query}
              label={query}
              actionLabel="Remove"
              onPress={() => setDraft({ ...draft, reviewQueries: draft.reviewQueries.filter((item) => item !== query) })}
            />
          ))}
          <SettingsInput
            ref={queryInput}
            label="Add search"
            hint="GitHub search qualifiers, run as “is:pr is:open draft:false archived:false <search>”. Your own PRs are excluded. Examples: team-review-requested:acme/backend, org:acme mentions:@me."
            placeholder="org:acme team-review-requested:acme/backend"
            onChangeText={setNewQuery}
          />
          <SettingsAction label="Add search" actionLabel="Add" disabled={!newQuery.trim()} onPress={addQuery} />
          <SettingsSelect
            label="Recent activity"
            hint="Only pull requests updated within this period are listed."
            value={String(draft.reviewActivityWeeks)}
            options={ACTIVITY_WEEK_OPTIONS}
            onValueChange={(value) => setDraft({ ...draft, reviewActivityWeeks: Number(value) })}
          />
          <SettingsSwitch
            label="Hide Dependabot pull requests"
            value={draft.hideDependabot}
            onValueChange={(hideDependabot) => setDraft({ ...draft, hideDependabot })}
          />
          <SettingsSwitch
            label="Skip pull requests others are reviewing"
            hint="Pull requests you have not reviewed where another person already left a review, or a comment mentions someone other than you, move to Others reviewing and are not counted. You still see mentions."
            value={draft.skipOthersReviewing}
            onValueChange={(skipOthersReviewing) => setDraft({ ...draft, skipOthersReviewing })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Mentions">
        <SettingsCard>
          <SettingsSelect
            label="Look back"
            hint="Comments older than this are not listed."
            value={String(draft.mentionDays)}
            options={MENTION_DAY_OPTIONS}
            onValueChange={(value) => setDraft({ ...draft, mentionDays: Number(value) })}
          />
          <SettingsSwitch
            label="Include closed issues and pull requests"
            value={draft.mentionsIncludeClosed}
            onValueChange={(mentionsIncludeClosed) => setDraft({ ...draft, mentionsIncludeClosed })}
          />
          <SettingsSwitch
            label="Hide mentions by bots"
            hint="Skips comments from bot accounts such as the review bot."
            value={draft.mentionsHideBots}
            onValueChange={(mentionsHideBots) => setDraft({ ...draft, mentionsHideBots })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Merged pull requests">
        <SettingsCard>
          <SettingsSelect
            label="Look back"
            hint="Pull requests you merged longer ago than this are not listed."
            value={String(draft.mergedDays)}
            options={MENTION_DAY_OPTIONS}
            onValueChange={(value) => setDraft({ ...draft, mergedDays: Number(value) })}
          />
          <SettingsInput
            label="Staging branches"
            hint="Comma-separated branch names. The first one that exists in a repository is checked for the merge commit."
            initialValue={values.stagingBranches.join(", ")}
            placeholder={DEFAULT_STAGING_BRANCHES.join(", ")}
            onChangeText={(text) => setDraft({ ...draft, stagingBranches: branchNames(text) })}
          />
          <SettingsInput
            label="Production branches"
            hint="Comma-separated branch names. The first one that exists in a repository is checked for the merge commit."
            initialValue={values.productionBranches.join(", ")}
            placeholder={DEFAULT_PRODUCTION_BRANCHES.join(", ")}
            onChangeText={(text) => setDraft({ ...draft, productionBranches: branchNames(text) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Code review">
        <SettingsCard>
          <SettingsInput
            label="Agent model"
            hint="Provider and model for the review agent, as provider/model."
            initialValue={values.reviewProvider}
            placeholder={DEFAULT_REVIEW_PROVIDER}
            onChangeText={(text) => setDraft({ ...draft, reviewProvider: text.trim() || DEFAULT_REVIEW_PROVIDER })}
          />
          <SettingsInput
            label="Review prompt"
            hint="First message sent to the review agent. Placeholders: {number}, {branch}, {base}, {repo}, {url}, {title}, {description}. The pull request description is added at the end when {description} is left out."
            initialValue={values.reviewPrompt}
            placeholder={DEFAULT_REVIEW_PROMPT}
            onChangeText={(text) => setDraft({ ...draft, reviewPrompt: text.trim() ? text : DEFAULT_REVIEW_PROMPT })}
          />
          <SettingsInput
            label="Re-review prompt"
            hint="Sent to the previous review agent when the pull request has new commits since its review. Adds {previous} and {head} for the reviewed and new commits. The current description is included the same way as in the review prompt."
            initialValue={values.followUpPrompt}
            placeholder={DEFAULT_FOLLOW_UP_PROMPT}
            onChangeText={(text) => setDraft({ ...draft, followUpPrompt: text.trim() ? text : DEFAULT_FOLLOW_UP_PROMPT })}
          />
          <SettingsInput
            label="Address comments prompt"
            hint="Sent to the agent that handles new reviewer comments on your own pull requests. {comments} is replaced by the comments and review threads; the other placeholders are the same as for the review prompt, except {description}."
            initialValue={values.commentsPrompt}
            placeholder={DEFAULT_COMMENTS_PROMPT}
            onChangeText={(text) => setDraft({ ...draft, commentsPrompt: text.trim() ? text : DEFAULT_COMMENTS_PROMPT })}
          />
          <SettingsInput
            label="Clone folder"
            hint="Where repositories without a local checkout are cloned. When empty, they are cloned next to another checkout from the same GitHub owner."
            initialValue={values.cloneDirectory}
            placeholder="~/workspace"
            onChangeText={(cloneDirectory) => setDraft({ ...draft, cloneDirectory })}
          />
          <SettingsSelect
            label="Nightly review spacing"
            hint={`Time between review agents in a nightly run. A run starts when a Paseo schedule whose prompt starts with the line “${NIGHTLY_REVIEW_TITLE}” fires.`}
            value={String(draft.nightlyStaggerMinutes)}
            options={STAGGER_OPTIONS}
            onValueChange={(value) => setDraft({ ...draft, nightlyStaggerMinutes: Number(value) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Refresh">
        <SettingsCard>
          <SettingsSelect
            label="Refresh automatically"
            value={String(draft.refreshMinutes)}
            options={REFRESH_OPTIONS}
            onValueChange={(value) => setDraft({ ...draft, refreshMinutes: Number(value) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsCard>
        <SettingsAction
          label="Save changes"
          actionLabel={saving ? "Saving…" : "Save"}
          disabled={!dirty || !patternValid || saving}
          onPress={() => onSave(draft)}
        />
        <SettingsAction
          label="Restore defaults"
          hint={`Searches: ${DEFAULT_REVIEW_QUERIES.join(", ")}`}
          actionLabel="Reset"
          disabled={saving}
          onPress={onReset}
        />
      </SettingsCard>
    </>
  );
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  const toast = useToast();

  return (
    <>
      <TokenSettings />
      {settings.status === "ready" ? (
        <PreferencesForm
          key={settings.revision}
          values={settings.values}
          saving={settings.saving}
          onSave={(values) =>
            void settings.save(values, settings.revision).then((ok) => {
              if (ok) toast.show("Settings saved", { variant: "success" });
              else toast.error("Could not save settings");
            })
          }
          onReset={() => void settings.reset()}
        />
      ) : settings.status === "loading" ? null : (
        <SettingsSection title="Preferences">
          <SettingsCard>
            <SettingsAction label="Settings could not be read" hint={settings.error} actionLabel="Reset" onPress={() => void settings.reset()} />
          </SettingsCard>
        </SettingsSection>
      )}
      {settings.saveError ? <Text style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text> : null}
    </>
  );
}
