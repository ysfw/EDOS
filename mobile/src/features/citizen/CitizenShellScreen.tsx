import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '../../core/api/types';
import { useAuth } from '../../core/auth/AuthContext';
import { useRealtime } from '../../core/realtime/RealtimeContext';
import type { CitizenIncident } from '../../core/state/citizenStore';
import { BrandHeader } from '../../shared/components/BrandHeader';
import { getWsStatusDisplay } from '../../shared/components/WsStatusPill';
import { colors, radii, spacing } from '../../shared/theme';
import { ServerSettingsModal } from '../auth/ServerSettingsModal';
import { CitizenFilterTab, filterCitizenIncidents } from './citizenHelpers';
import { IncidentCard } from './IncidentCard';
import { IncidentDetailView } from './IncidentDetailView';
import { ReportIncidentView } from './ReportIncidentView';

type CitizenView =
  | { name: 'list' }
  | { name: 'report' }
  | { name: 'detail'; incidentId: number };

const RECENT_LIMIT_CAP = 100;

export function CitizenShellScreen() {
  const { session, serverBaseUrl, apiClient, logout } = useAuth();
  const { wsStatus, reconnectWs, citizenState, citizenIncidents, dispatchCitizen, syncError } =
    useRealtime();

  const [view, setView] = useState<CitizenView>({ name: 'list' });
  const [selectedTab, setSelectedTab] = useState<CitizenFilterTab>('active');
  const [signingOut, setSigningOut] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [settingsVisible, setSettingsVisible] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (view.name === 'list') {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setView({ name: 'list' });
      return true;
    });
    return () => subscription.remove();
  }, [view.name]);

  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      if (mountedRef.current) {
        setSigningOut(false);
      }
    }
  }, [logout]);

  const refreshIncidents = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const incidents = await apiClient.getMyIncidents();
      if (!mountedRef.current) return;
      dispatchCitizen({ type: 'snapshot_loaded', incidents });
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.kind === 'HTTP' && error.status === 401) {
        return;
      }
      setRefreshError(
        error instanceof Error ? error.message : 'Unable to refresh incident reports.',
      );
    } finally {
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  }, [apiClient, dispatchCitizen]);

  const activeIncidents = useMemo(
    () => filterCitizenIncidents(citizenIncidents, 'active'),
    [citizenIncidents],
  );
  const resolvedIncidents = useMemo(
    () => filterCitizenIncidents(citizenIncidents, 'resolved'),
    [citizenIncidents],
  );
  const filteredIncidents = useMemo(() => {
    if (selectedTab === 'active') return activeIncidents;
    if (selectedTab === 'resolved') return resolvedIncidents;
    return citizenIncidents;
  }, [activeIncidents, citizenIncidents, resolvedIncidents, selectedTab]);

  const handleOpenDetail = useCallback((incidentId: number) => {
    setView({ name: 'detail', incidentId });
  }, []);

  const renderIncidentItem = useCallback(
    ({ item }: { item: CitizenIncident }) => (
      <IncidentCard incident={item} onPress={handleOpenDetail} />
    ),
    [handleOpenDetail],
  );

  if (view.name === 'report') {
    return (
      <ReportIncidentView
        onBack={() => setView({ name: 'list' })}
        onCreated={(incidentId) => setView({ name: 'detail', incidentId })}
      />
    );
  }

  if (view.name === 'detail') {
    return (
      <IncidentDetailView
        incidentId={view.incidentId}
        onBack={() => setView({ name: 'list' })}
      />
    );
  }

  const wsDisplay = getWsStatusDisplay(wsStatus);
  const bannerError = refreshError ?? syncError;
  const displayServerHost = serverBaseUrl.replace(/^https?:\/\//, '');

  const tabs: ReadonlyArray<{ key: CitizenFilterTab; label: string; count: number }> = [
    { key: 'active', label: 'Active', count: activeIncidents.length },
    { key: 'resolved', label: 'Resolved', count: resolvedIncidents.length },
    { key: 'all', label: 'All', count: citizenIncidents.length },
  ];

  return (
    <SafeAreaView style={styles.safeArea}>
      <BrandHeader
        statusPill={{ label: wsDisplay.label, color: wsDisplay.dotColor }}
        subtitle={session?.fullName}
        onSignOut={() => void handleSignOut()}
        signingOut={signingOut}
      />

      <View style={styles.subBar}>
        <Text style={styles.serverHostText} numberOfLines={1}>
          {displayServerHost}
        </Text>
        <View style={styles.subBarActions}>
          {wsStatus === 'reconnecting' || wsStatus === 'disconnected' ? (
            <Pressable
              accessibilityRole="button"
              onPress={reconnectWs}
              style={({ pressed }) => [
                styles.reconnectButton,
                pressed ? styles.reconnectButtonPressed : null,
              ]}
            >
              <Text style={styles.reconnectButtonText}>Reconnect</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Server Settings"
            onPress={() => setSettingsVisible(true)}
            style={({ pressed }) => [
              styles.serverButton,
              pressed ? styles.reconnectButtonPressed : null,
            ]}
          >
            <Text style={styles.serverButtonText}>Server</Text>
          </Pressable>
        </View>
      </View>

      {bannerError ? (
        <View style={styles.alertStrip} accessibilityRole="alert">
          <Text style={styles.alertText}>{bannerError}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={refreshing}
            onPress={() => void refreshIncidents()}
          >
            <Text style={styles.retrySyncLink}>Retry sync</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.tabsContainer}>
        <View style={styles.segmentedTabs} accessibilityRole="tablist">
          {tabs.map((tab) => {
            const active = selectedTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => setSelectedTab(tab.key)}
                style={[styles.tabButton, active ? styles.tabButtonActive : null]}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    styles.tabular,
                    active ? styles.tabLabelActive : null,
                  ]}
                  numberOfLines={1}
                >
                  {tab.label} ({tab.count})
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <FlatList
        data={filteredIncidents}
        keyExtractor={(item) => String(item.incidentId)}
        renderItem={renderIncidentItem}
        contentContainerStyle={
          filteredIncidents.length === 0 ? styles.listEmptyContent : styles.listContent
        }
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refreshIncidents()}
            tintColor={colors.ink}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyCard}>
            {!citizenState.hasSyncedSnapshot && citizenIncidents.length === 0 ? (
              <Text style={styles.emptyBody}>Syncing your incident reports...</Text>
            ) : selectedTab === 'resolved' ? (
              <>
                <Text style={styles.emptyTitle}>No resolved reports yet.</Text>
                <Text style={styles.emptyBody}>
                  Completed emergency dispatches will appear here once resolved by a response unit.
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.emptyTitle}>No reports yet</Text>
                <Text style={styles.emptyBody}>
                  Report an emergency to dispatch the nearest available response unit and track status live.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setView({ name: 'report' })}
                  style={({ pressed }) => [
                    styles.emptyCtaButton,
                    pressed ? styles.primaryButtonPressed : null,
                  ]}
                >
                  <Text style={styles.emptyCtaText}>Report Emergency</Text>
                </Pressable>
              </>
            )}
          </View>
        }
        ListFooterComponent={
          citizenIncidents.length >= RECENT_LIMIT_CAP ? (
            <Text style={styles.footerNotice}>Showing up to 100 most recent reports.</Text>
          ) : undefined
        }
      />

      <View style={styles.bottomBar}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setView({ name: 'report' })}
          style={({ pressed }) => [
            styles.primaryButton,
            pressed ? styles.primaryButtonPressed : null,
          ]}
        >
          <Text style={styles.primaryButtonText}>Report Emergency</Text>
        </Pressable>
      </View>

      <ServerSettingsModal
        visible={settingsVisible}
        onClose={() => setSettingsVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  alertStrip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.dangerBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  alertText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.dangerInk,
  },
  retrySyncLink: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.dangerInk,
    textDecorationLine: 'underline',
  },
  subBar: {
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  serverHostText: {
    flex: 1,
    fontSize: 12,
    color: colors.inkMuted,
  },
  subBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  reconnectButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  serverButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  serverButtonText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  reconnectButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  reconnectButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink,
  },
  tabsContainer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  segmentedTabs: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.chip,
    padding: 2,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabButtonActive: {
    backgroundColor: colors.surface,
  },
  tabLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  tabLabelActive: {
    color: colors.ink,
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.lg,
  },
  listEmptyContent: {
    flexGrow: 1,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    justifyContent: 'center',
  },
  separator: {
    height: spacing.md,
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.ink,
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.inkMuted,
    textAlign: 'center',
  },
  emptyCtaButton: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: 9,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
  },
  emptyCtaText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.onAccent,
  },
  footerNotice: {
    marginTop: spacing.md,
    textAlign: 'center',
    fontSize: 12,
    color: colors.inkMuted,
  },
  bottomBar: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  primaryButton: {
    width: '100%',
    minHeight: 44,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
  },
  primaryButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
