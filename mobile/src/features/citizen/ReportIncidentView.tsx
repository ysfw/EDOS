import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Location from 'expo-location';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../core/auth/AuthContext';
import { useRealtime } from '../../core/realtime/RealtimeContext';
import { LeafletMapView } from '../../shared/map/LeafletMapView';
import { ALEXANDRIA_CENTER, MapCoordinate, MapScenePayload } from '../../shared/map/mapTypes';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';
import {
  formatAccuracy,
  formatCoord,
  isWithinAlexandria,
  MAX_INCIDENT_DESCRIPTION_LENGTH,
  validateIncidentForm,
} from './citizenHelpers';

const GPS_TIMEOUT_MS = 8000;
const LOW_ACCURACY_THRESHOLD_M = 100;
const SEVERITY_OPTIONS = [1, 2, 3, 4, 5] as const;

type GpsStatus = 'acquiring' | 'ready' | 'denied' | 'error';

export interface ReportIncidentViewProps {
  onBack: () => void;
  onCreated: (incidentId: number) => void;
}

export function ReportIncidentView({ onBack, onCreated }: ReportIncidentViewProps) {
  const { apiClient } = useAuth();
  const { dispatchCitizen } = useRealtime();

  const [coords, setCoords] = useState<MapCoordinate>({
    lat: ALEXANDRIA_CENTER.lat,
    lon: ALEXANDRIA_CENTER.lon,
  });
  const [mapCenter, setMapCenter] = useState<MapCoordinate>({
    lat: ALEXANDRIA_CENTER.lat,
    lon: ALEXANDRIA_CENTER.lon,
  });
  const [mapZoom, setMapZoom] = useState<number>(13);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>('acquiring');
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);

  const [severity, setSeverity] = useState<number>(3);
  const [description, setDescription] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const gpsRequestIdRef = useRef(0);
  const userPickedLocationRef = useRef(false);

  const acquireGps = useCallback(async (isRetry: boolean) => {
    const requestId = ++gpsRequestIdRef.current;
    if (isRetry) {
      userPickedLocationRef.current = false;
    }
    setGpsStatus('acquiring');
    setGpsNotice(null);

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!mountedRef.current || gpsRequestIdRef.current !== requestId) return;

      if (permission.status !== 'granted') {
        setGpsStatus('denied');
        setGpsNotice('Location permission denied. Tap or drag the pin on the map to set coordinates.');
        return;
      }

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('GPS lookup timed out.'));
        }, GPS_TIMEOUT_MS);
      });

      const position = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        timeoutPromise,
      ]);

      if (!mountedRef.current || gpsRequestIdRef.current !== requestId) return;

      // Do not overwrite coordinates if the user manually moved the pin while initial GPS was resolving.
      if (!userPickedLocationRef.current) {
        const nextCoords = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        };
        setCoords(nextCoords);
        setMapCenter(nextCoords);
        setMapZoom(15);
        setAccuracyM(
          typeof position.coords.accuracy === 'number' && Number.isFinite(position.coords.accuracy)
            ? position.coords.accuracy
            : null,
        );
      }
      setGpsStatus('ready');
      setGpsNotice(null);
    } catch (error) {
      if (!mountedRef.current || gpsRequestIdRef.current !== requestId) return;
      const reason = error instanceof Error ? error.message : 'Unable to determine GPS location.';
      setGpsStatus('error');
      setGpsNotice(`${reason} Tap the map to place the pin or retry GPS.`);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void acquireGps(false);
    return () => {
      mountedRef.current = false;
    };
  }, [acquireGps]);

  const handleMapPress = useCallback((lat: number, lon: number) => {
    userPickedLocationRef.current = true;
    setCoords({ lat, lon });
    setAccuracyM(null);
    setSubmitError(null);
  }, []);

  const handleCenterAlexandria = useCallback(() => {
    userPickedLocationRef.current = true;
    const alex = { lat: ALEXANDRIA_CENTER.lat, lon: ALEXANDRIA_CENTER.lon };
    setCoords(alex);
    setMapCenter(alex);
    setMapZoom(13);
    setAccuracyM(null);
    setSubmitError(null);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (submittingRef.current) {
      return;
    }

    const validation = validateIncidentForm({
      lat: coords.lat,
      lon: coords.lon,
      severity,
      description,
    });
    if (!validation.valid || !validation.payload) {
      const firstError =
        validation.errors.description ??
        validation.errors.severity ??
        validation.errors.location ??
        'Please complete all required fields.';
      setSubmitError(firstError);
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const created = await apiClient.reportIncident(validation.payload);
      if (!mountedRef.current) return;
      dispatchCitizen({ type: 'incident_created', incident: created });
      onCreated(created.incidentId);
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(
        error instanceof Error ? error.message : 'Unable to submit report. Please try again.',
      );
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  }, [apiClient, coords.lat, coords.lon, description, dispatchCitizen, onCreated, severity]);

  const mapScene = useMemo<MapScenePayload>(
    () => ({
      center: mapCenter,
      zoom: mapZoom,
      interactive: true,
      pickerPin: {
        lat: coords.lat,
        lon: coords.lon,
        severity,
      },
    }),
    [coords.lat, coords.lon, mapCenter, mapZoom, severity],
  );

  const accuracyLabel = formatAccuracy(accuracyM);
  const lowAccuracy = accuracyM !== null && accuracyM > LOW_ACCURACY_THRESHOLD_M;
  const outsideAlexandria = !isWithinAlexandria(coords.lat, coords.lon);

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to reports"
          disabled={isSubmitting}
          onPress={onBack}
          style={({ pressed }) => [
            styles.backButton,
            pressed && !isSubmitting ? styles.backButtonPressed : null,
          ]}
        >
          <Text style={styles.backButtonText}>Back</Text>
        </Pressable>
        <Text style={styles.topBarTitle}>Report Emergency</Text>
        <View style={styles.topBarSpacer} />
      </View>

      <View style={styles.mapFrame}>
        <LeafletMapView scene={mapScene} height={250} onMapPress={handleMapPress} />
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.formScroll}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card}>
            <View style={styles.coordsHeader}>
              <View style={styles.coordsBlock}>
                <Text style={styles.sectionLabel}>Selected Location</Text>
                <Text style={[styles.coordsValue, styles.tabular]}>
                  {formatCoord(coords.lat)}, {formatCoord(coords.lon)}
                </Text>
              </View>
              {accuracyLabel ? (
                <View style={styles.accuracyPill}>
                  <Text style={[styles.accuracyText, styles.tabular]}>{accuracyLabel}</Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.helperText}>
              Tap anywhere on the map or drag the red pin to refine location.
            </Text>

            {lowAccuracy ? (
              <Text style={styles.cautionText}>
                Low GPS precision ({accuracyLabel}) — drag the pin to confirm the exact spot.
              </Text>
            ) : null}

            {gpsStatus === 'acquiring' ? (
              <View style={styles.gpsRow}>
                <ActivityIndicator size="small" color={colors.ink} />
                <Text style={styles.gpsRowText}>Acquiring GPS fix...</Text>
              </View>
            ) : null}

            {gpsNotice ? (
              <View style={styles.noticeRow}>
                <Text style={styles.noticeText}>{gpsNotice}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void acquireGps(true)}
                  style={({ pressed }) => [
                    styles.inlineButton,
                    pressed ? styles.inlineButtonPressed : null,
                  ]}
                >
                  <Text style={styles.inlineButtonText}>Retry GPS</Text>
                </Pressable>
              </View>
            ) : null}

            {outsideAlexandria ? (
              <View style={styles.noticeRow}>
                <Text style={styles.noticeText}>
                  Pin is outside Alexandria. You can still submit or recenter.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={handleCenterAlexandria}
                  style={({ pressed }) => [
                    styles.inlineButton,
                    pressed ? styles.inlineButtonPressed : null,
                  ]}
                >
                  <Text style={styles.inlineButtonText}>Center on Alexandria</Text>
                </Pressable>
              </View>
            ) : null}
          </View>

          <View style={styles.card}>
            <View style={styles.fieldHeader}>
              <Text style={styles.sectionLabel}>Severity</Text>
              <Text style={styles.helperText}>1 = Lowest, 5 = Highest</Text>
            </View>
            <View style={styles.severityRow}>
              {SEVERITY_OPTIONS.map((level) => {
                const selected = severity === level;
                return (
                  <Pressable
                    key={level}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={`Severity ${level}`}
                    disabled={isSubmitting}
                    onPress={() => {
                      setSeverity(level);
                      if (submitError) setSubmitError(null);
                    }}
                    style={[
                      styles.severityButton,
                      selected ? styles.severityButtonSelected : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.severityButtonText,
                        styles.tabular,
                        selected ? styles.severityButtonTextSelected : null,
                      ]}
                    >
                      {level}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.descriptionBlock}>
              <View style={styles.fieldHeader}>
                <Text style={styles.sectionLabel}>Description</Text>
                <Text style={[styles.counterText, styles.tabular]}>
                  {description.length}/{MAX_INCIDENT_DESCRIPTION_LENGTH}
                </Text>
              </View>
              <TextInput
                style={styles.textArea}
                value={description}
                onChangeText={(text) => {
                  setDescription(text);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="Describe what happened, landmarks, and any injuries..."
                placeholderTextColor={colors.inkMuted}
                multiline
                maxLength={MAX_INCIDENT_DESCRIPTION_LENGTH}
                textAlignVertical="top"
                editable={!isSubmitting}
              />
            </View>

            {submitError ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{submitError}</Text>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={() => void handleSubmit()}
              style={({ pressed }) => [
                styles.submitButton,
                pressed && !isSubmitting ? styles.submitButtonPressed : null,
                isSubmitting ? styles.submitButtonDisabled : null,
              ]}
            >
              {isSubmitting ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <Text style={styles.submitButtonText}>Submit Report</Text>
              )}
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  flex: {
    flex: 1,
  },
  topBar: {
    height: 50,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  backButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  backButtonText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  topBarTitle: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  topBarSpacer: {
    width: 52,
  },
  mapFrame: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  formScroll: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  coordsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  coordsBlock: {
    gap: 2,
    flexShrink: 1,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.ink,
  },
  coordsValue: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  accuracyPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  accuracyText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  helperText: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  cautionText: {
    fontSize: 12,
    color: incidentStatusColors.ASSIGNED,
    fontWeight: '500',
  },
  gpsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.xs,
  },
  gpsRowText: {
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  noticeRow: {
    marginTop: spacing.xs,
    padding: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  noticeText: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkSecondary,
  },
  inlineButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  inlineButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  inlineButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink,
  },
  fieldHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  severityRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  severityButton: {
    flex: 1,
    minHeight: 40,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  severityButtonSelected: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  severityButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.inkSecondary,
  },
  severityButtonTextSelected: {
    color: colors.onAccent,
  },
  descriptionBlock: {
    marginTop: spacing.sm,
    gap: 6,
  },
  counterText: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  textArea: {
    minHeight: 96,
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 14,
    lineHeight: 20,
  },
  errorBanner: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
  },
  errorText: {
    fontSize: 13,
    color: colors.dangerInk,
  },
  submitButton: {
    marginTop: spacing.xs,
    width: '100%',
    minHeight: 44,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
  },
  submitButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  submitButtonDisabled: {
    opacity: 0.6,
  },
  submitButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
