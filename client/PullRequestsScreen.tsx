import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { PullRequest } from "../shared/rpc";
import { Badge, CollapsibleSection, type Styles, type Tone, useOpenUrl, useStyles } from "./components";
import {
  mentionCount,
  MY_SECTIONS,
  REVIEW_SECTIONS,
  reviewCount,
  type SectionInfo,
  timeAgo,
  unreleasedCount,
  useMentions,
  useMerged,
  useOverview,
} from "./data";
import { type Filter, filterMentions, filterMerged, filterOverview, ownersIn, searchWords, useOwnerFilter } from "./filter";
import { MentionsList } from "./Mentions";
import { MergedList } from "./Merged";
import { type Reviews, useReviews } from "./review";

type Tab = "reviews" | "mine" | "merged" | "mentions";

interface Props extends PluginScreenProps {
  openSettings(): void;
}

interface BadgeSpec {
  label: string;
  tone: Tone;
  icon?: string;
}

function badgesFor(pr: PullRequest, tab: Tab): BadgeSpec[] {
  const badges: BadgeSpec[] = [];
  if (pr.ci === "failure") {
    const names = pr.failingChecks.slice(0, 2).join(", ");
    const more = pr.failingChecks.length > 2 ? ` +${pr.failingChecks.length - 2}` : "";
    badges.push({ label: names ? `Failing: ${names}${more}` : "Checks failing", tone: "danger", icon: "CircleX" });
  } else if (pr.ci === "pending") {
    badges.push({ label: pr.pendingChecks ? `${pr.pendingChecks} checks running` : "Checks running", tone: "warning", icon: "Clock" });
  } else if (pr.ci === "success") {
    badges.push({ label: "Checks passed", tone: "success", icon: "CircleCheck" });
  }
  if (pr.conflicting) badges.push({ label: "Merge conflict", tone: "danger", icon: "GitMerge" });
  if (pr.reviewDecision === "approved") badges.push({ label: "Approved", tone: "success", icon: "Check" });
  else if (pr.reviewDecision === "changes_requested") badges.push({ label: "Changes requested", tone: "danger", icon: "MessageSquareWarning" });
  else if (pr.approvals > 0) badges.push({ label: `${pr.approvals} approval${pr.approvals > 1 ? "s" : ""}`, tone: "success" });

  if (pr.stage === "ready" && pr.readyAt) badges.push({ label: `Ready ${timeAgo(pr.readyAt)}`, tone: "muted", icon: "Flag" });
  else if (pr.stage === "bot") badges.push({ label: "With review bot", tone: "muted", icon: "Bot" });

  if (tab === "mine" && pr.newComments > 0) {
    badges.push({ label: `${pr.newComments} new comment${pr.newComments > 1 ? "s" : ""}`, tone: "warning", icon: "MessageSquare" });
  }

  if (tab === "reviews") {
    if (pr.myReview === "approved") badges.push({ label: "You approved", tone: "success" });
    else if (pr.myReview === "changes_requested") badges.push({ label: "You requested changes", tone: "warning" });
    else if (pr.myReview === "commented") badges.push({ label: "You commented", tone: "muted" });
    else if (pr.otherReviewers.length > 0) {
      const names = pr.otherReviewers.slice(0, 2).join(", ");
      const more = pr.otherReviewers.length > 2 ? ` +${pr.otherReviewers.length - 2}` : "";
      badges.push({ label: `Reviewed by ${names}${more}`, tone: "muted", icon: "Users" });
    } else if (pr.mentionedOthers.length > 0) {
      const names = pr.mentionedOthers.slice(0, 2).map((login) => `@${login}`).join(", ");
      const more = pr.mentionedOthers.length > 2 ? ` +${pr.mentionedOthers.length - 2}` : "";
      badges.push({ label: `Mentions ${names}${more}`, tone: "muted", icon: "Users" });
    }
    if (pr.changedSinceMyReview) badges.push({ label: "Updated since your review", tone: "warning", icon: "RefreshCw" });
  }
  return badges;
}

function ReviewButton({
  pr,
  own,
  reviews,
  theme,
  styles,
}: {
  pr: PullRequest;
  own: boolean;
  reviews: Reviews;
  theme: PluginTheme;
  styles: Styles;
}) {
  const job = reviews.jobFor(pr);
  const record = reviews.recordFor(pr);
  const running = job?.state === "running";
  const upToDate = !!record && (!pr.headSha || record.headSha === pr.headSha);
  const label = running ? `${job.step}…` : upToDate ? "Open review" : record ? (own ? "Review again" : "Re-review") : "Review";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        upToDate
          ? `Open code review of pull request ${pr.number}`
          : record && !own
            ? `Re-review pull request ${pr.number} in the previous review session`
            : `Start code review of pull request ${pr.number} in the background`
      }
      accessibilityState={{ busy: running, disabled: running }}
      disabled={running}
      onPress={() => (upToDate ? reviews.open(record) : reviews.start(pr, own))}
      style={styles.smallButton}
    >
      <Icon
        name={running ? "Loader" : upToDate ? "Bot" : record ? "RefreshCw" : "ScanSearch"}
        size={12}
        color={theme.colors.foreground}
      />
      <Text style={styles.smallButtonText}>{label}</Text>
    </Pressable>
  );
}

function CommentsButton({
  pr,
  reviews,
  theme,
  styles,
}: {
  pr: PullRequest;
  reviews: Reviews;
  theme: PluginTheme;
  styles: Styles;
}) {
  const job = reviews.jobFor(pr, "comments");
  const record = reviews.recordFor(pr, "comments");
  const running = job?.state === "running";
  const upToDate = !!record && record.reviewedAt > pr.updatedAt;
  if (!running && !upToDate && pr.newComments === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        upToDate
          ? `Open the agent addressing comments on pull request ${pr.number}`
          : `Start an agent that addresses the new comments on pull request ${pr.number}`
      }
      accessibilityState={{ busy: running, disabled: running }}
      disabled={running}
      onPress={() => (upToDate ? reviews.open(record) : reviews.start(pr, true, "comments"))}
      style={styles.smallButton}
    >
      <Icon name={running ? "Loader" : upToDate ? "Bot" : "Wrench"} size={12} color={theme.colors.foreground} />
      <Text style={styles.smallButtonText}>{running ? `${job.step}…` : upToDate ? "Open fixes" : "Address comments"}</Text>
    </Pressable>
  );
}

function PullRequestCard({
  pr,
  tab,
  reviews,
  theme,
  styles,
}: {
  pr: PullRequest;
  tab: Tab;
  reviews: Reviews;
  theme: PluginTheme;
  styles: Styles;
}) {
  const openUrl = useOpenUrl();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${pr.repo} pull request ${pr.number}: ${pr.title}`}
      onPress={() => openUrl(pr.url)}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      <View style={styles.meta}>
        <Text style={styles.metaText} numberOfLines={1}>
          {pr.repo} #{pr.number}
          {tab === "reviews" ? ` · @${pr.author}` : ""}
        </Text>
        <View style={styles.metaSpacer} />
        <Text style={styles.metaText}>{timeAgo(pr.updatedAt)}</Text>
      </View>
      <Text style={styles.title} numberOfLines={2}>
        {pr.title}
      </Text>
      <View style={styles.meta}>
        <View style={[styles.badges, { flexShrink: 1 }]}>
          {badgesFor(pr, tab).map((badge) => (
            <Badge key={badge.label} {...badge} theme={theme} styles={styles} />
          ))}
        </View>
        <View style={styles.metaSpacer} />
        <View style={styles.actions}>
          {tab === "mine" ? <CommentsButton pr={pr} reviews={reviews} theme={theme} styles={styles} /> : null}
          <ReviewButton pr={pr} own={tab === "mine"} reviews={reviews} theme={theme} styles={styles} />
        </View>
      </View>
    </Pressable>
  );
}

function OwnerFilterBar({ owners, filter, styles }: { owners: string[]; filter: Filter; styles: Styles }) {
  if (owners.length < 2 && !filter.active) return null;
  const chips: Array<{ key: string; label: string; a11y: string; selected: boolean; onPress(): void }> = [
    { key: "", label: "All", a11y: "Show all organizations", selected: !filter.active, onPress: () => filter.active && filter.clear() },
    ...owners.map((owner) => ({
      key: owner,
      label: owner,
      a11y: `Show ${owner}`,
      selected: filter.includes(owner),
      onPress: () => filter.toggle(owner),
    })),
  ];
  return (
    <View style={styles.chips}>
      {chips.map((chip) => (
        <Pressable
          key={chip.key}
          accessibilityRole="button"
          accessibilityLabel={chip.a11y}
          accessibilityState={{ selected: chip.selected }}
          onPress={chip.onPress}
          style={[styles.chip, chip.selected ? styles.chipActive : null]}
        >
          <Text style={chip.selected ? styles.chipTextActive : styles.chipText} numberOfLines={1}>
            {chip.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function SearchField({
  value,
  onChange,
  theme,
  styles,
}: {
  value: string;
  onChange(value: string): void;
  theme: PluginTheme;
  styles: Styles;
}) {
  return (
    <View style={styles.search}>
      <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
      <TextInput
        accessibilityLabel="Search pull requests by title or repository"
        placeholder="Search by title or repository"
        placeholderTextColor={theme.colors.foregroundMuted}
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.searchInput}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange("")} style={styles.searchClear}>
          <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

function PullRequestList({
  prs,
  sections,
  tab,
  filtered,
  reviews,
  theme,
  styles,
}: {
  prs: PullRequest[];
  sections: SectionInfo<string>[];
  tab: Tab;
  filtered: boolean;
  reviews: Reviews;
  theme: PluginTheme;
  styles: Styles;
}) {
  if (prs.length === 0) {
    return (
      <Text style={styles.empty}>
        {filtered
          ? "No pull requests match your filters."
          : tab === "mine"
            ? "You have no open pull requests."
            : "Nothing in your review queue."}
      </Text>
    );
  }
  return (
    <>
      {sections.map((info) => {
        const items = prs.filter((pr) => pr.section === info.id);
        return (
          <CollapsibleSection
            key={`${tab}-${info.id}`}
            title={info.title}
            count={items.length}
            collapsed={info.collapsed}
            theme={theme}
            styles={styles}
          >
            {items.map((pr) => (
              <PullRequestCard key={pr.id} pr={pr} tab={tab} reviews={reviews} theme={theme} styles={styles} />
            ))}
          </CollapsibleSection>
        );
      })}
    </>
  );
}

function initialTab(value: string | undefined): Tab {
  return value === "mine" || value === "merged" || value === "mentions" ? value : "reviews";
}

export function PullRequestsScreen({ theme, layout, params, navigation, openSettings }: Props) {
  const styles = useStyles(theme, layout.compact);
  const reviews = useReviews(navigation);
  const [tab, setTab] = useState<Tab>(initialTab(params.tab));
  const overview = useOverview();
  const mentions = useMentions();
  const merged = useMerged();
  const filter = useOwnerFilter();
  const [search, setSearch] = useState("");
  const words = searchWords(search);
  const filtered = filter.active || words.length > 0;
  const active = tab === "mentions" ? mentions : tab === "merged" ? merged : overview;
  const overviewData = filterOverview(overview.data, filter, words);
  const mentionsData = filterMentions(mentions.data, filter, words);
  const mergedData = filterMerged(merged.data, filter, words);

  if (overview.isPending && mentions.isPending) {
    return <Loading />;
  }

  const tabs: Array<[Tab, string]> = [
    ["reviews", `To review · ${reviewCount(overviewData)}`],
    ["mine", `My PRs · ${overviewData?.mine.length ?? 0}`],
    ["merged", `Merged · ${unreleasedCount(mergedData)}`],
    ["mentions", `Mentions · ${mentionCount(mentionsData)}`],
  ];
  const warnings = [
    ...new Set([...(overview.data?.warnings ?? []), ...(mentions.data?.warnings ?? []), ...(merged.data?.warnings ?? [])]),
  ];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.toolbar}>
        <Text style={styles.toolbarText} numberOfLines={1}>
          {active.data ? `@${active.data.login} · updated ${timeAgo(active.data.fetchedAt)}` : "GitHub"}
          {overview.isFetching || mentions.isFetching || merged.isFetching ? " · refreshing…" : ""}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh"
          onPress={() => {
            void overview.refetch();
            void mentions.refetch();
            void merged.refetch();
          }}
          style={styles.iconButton}
        >
          <Icon name="RefreshCw" size={16} color={theme.colors.foreground} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="GitHub PR settings" onPress={openSettings} style={styles.iconButton}>
          <Icon name="Settings" size={16} color={theme.colors.foreground} />
        </Pressable>
      </View>

      {warnings.length ? (
        <View style={[styles.notice, { borderColor: theme.colors.statusWarning }]}>
          {warnings.map((warning) => (
            <Text key={warning} style={styles.noticeText}>
              {warning}
            </Text>
          ))}
        </View>
      ) : null}

      <OwnerFilterBar owners={ownersIn(overview.data, mentions.data, merged.data, filter)} filter={filter} styles={styles} />

      <SearchField value={search} onChange={setSearch} theme={theme} styles={styles} />

      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map(([id, label]) => (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === id }}
            onPress={() => setTab(id)}
            style={[styles.tab, tab === id ? styles.tabActive : null]}
          >
            <Text style={tab === id ? styles.tabTextActive : styles.tabText} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>

      {active.error ? (
        <View style={[styles.notice, { borderColor: theme.colors.statusDanger }]}>
          <Text style={styles.noticeText}>{active.error.message}</Text>
          <Pressable accessibilityRole="button" onPress={openSettings} style={styles.button}>
            <Text style={styles.buttonText}>Open settings</Text>
          </Pressable>
        </View>
      ) : null}

      {active.isPending ? (
        <Loading />
      ) : tab === "mentions" ? (
        mentionsData ? <MentionsList data={mentionsData} filtered={filtered} theme={theme} styles={styles} /> : null
      ) : tab === "merged" ? (
        mergedData ? <MergedList data={mergedData} filtered={filtered} theme={theme} styles={styles} /> : null
      ) : overviewData ? (
        <PullRequestList
          prs={tab === "mine" ? overviewData.mine : overviewData.reviews}
          sections={tab === "mine" ? MY_SECTIONS : REVIEW_SECTIONS}
          tab={tab}
          filtered={filtered}
          reviews={reviews}
          theme={theme}
          styles={styles}
        />
      ) : null}
    </ScrollView>
  );
}
