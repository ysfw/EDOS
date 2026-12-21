import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { LocationMode, useTelemetry } from '../../core/telemetry/TelemetryContext';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';
import {
  ALEXANDRIA_DEMO_PRESETS,
  AlexandriaDemoPreset,
  validateManualCoords,
} from './operatorHelpers';

export function DemoLocationPanel() {
  const { locationMode, manualCoords, setLocationMode, setManualCoords } = useTelemetry();

  const [expanded, setExpanded] = useState(false);
  const [latInput, setLatInput] = useState(String(manualCoords.lat));
  const [lonInput, setLonInput] = useState(String(manualCoords.lon));
  const [error, setError] = useState<string | null>(null);
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);

  useEffect(() => {
    setLatInput(String(manualCoords.lat));
    setLonInput(String(manualCoords.lon));
  }, [manualCoords.lat, manualCoords.lon]);

  const handleModeChange = (nextMode: LocationMode) => {
    setLocationMode(nextMode);
    setError(null);
    setAppliedNotice(null);
  };

  const handleSelectPreset = (preset: AlexandriaDemoPreset) => {
    setLatInput(String(preset.lat));
    setLonInput(String(preset.lon));
    setError(null);
    setManualCoords(preset.lat, preset.lon);
    setAppliedNotice(`Moved to ${preset.label}`);
  };

  const handleApply = () => {
    const result = validateManualCoords(latInput, lonInput);
    if (!result.valid || !result.coords) {
      setError(result.error ?? 'Enter valid coordinates.');
      setAppliedNotice(null);
      return;
    }
    setError(null);
    setManualCoords(result.coords.lat, result.coords.lon);
    setAppliedNotice('Manual coordinates applied.');
  };

  const isManual = locationMode === 'manual';
  const numericKeyboard = Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'decimal-pad';

  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((prev) => !prev)}
        style={styles.headerRow}
      >
        <View style={styles.headerLeft}>
          <Text style={styles.title}>Demo GPS Override</Text>
          <View style={styles.statusPill}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isManual ? incidentStatusColors.ASSIGNED : colors.inkMuted },
              ]}
            />
            <Text style={styles.statusPillText}>{isManual ? 'Manual' : 'Device GPS'}</Text>
          </View>
        </View>
        <Text style={styles.toggleText}>{expanded ? 'Hide' : 'Show'}</Text>
      </Pressable>

      {expanded ? (
        <View style={styles.body}>
          <View style={styles.segmentedTabs} accessibilityRole="tablist">
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: !isManual }}
              onPress={() => handleModeChange('gps')}
              style={[styles.tabButton, !isManual ? styles.tabButtonActive : null]}
            >
              <Text style={[styles.tabText, !isManual ? styles.tabTextActive : null]}>
                Device GPS
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: isManual }}
              onPress={() => handleModeChange('manual')}
              style={[styles.tabButton, isManual ? styles.tabButtonActive : null]}
            >
              <Text style={[styles.tabText, isManual ? styles.tabTextActive : null]}>
                Manual Override
              </Text>
            </Pressable>
          </View>

          {isManual ? (
            <>
              <View style={styles.presetsBlock}>
                <Text style={styles.fieldLabel}>Alexandria staging presets</Text>
                <View style={styles.presetRow}>
                  {ALEXANDRIA_DEMO_PRESETS.map((preset) => (
                    <Pressable
                      key={preset.label}
                      accessibilityRole="button"
                      onPress={() => handleSelectPreset(preset)}
                      style={({ pressed }) => [
                        styles.presetChip,
                        pressed ? styles.presetChipPressed : null,
                      ]}
                    >
                      <Text style={styles.presetChipText}>{preset.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={styles.inputsRow}>
                <View style={styles.inputField}>
                  <Text style={styles.fieldLabel}>Latitude</Text>
                  <TextInput
                    style={[styles.input, styles.tabular]}
                    value={latInput}
                    onChangeText={(value) => {
                      setLatInput(value);
                      if (error) setError(null);
                      if (appliedNotice) setAppliedNotice(null);
                    }}
                    placeholder="31.2156"
                    placeholderTextColor={colors.inkMuted}
                    keyboardType={numericKeyboard}
                    autoCorrect={false}
                  />
                </View>
                <View style={styles.inputField}>
                  <Text style={styles.fieldLabel}>Longitude</Text>
                  <TextInput
                    style={[styles.input, styles.tabular]}
                    value={lonInput}
                    onChangeText={(value) => {
                      setLonInput(value);
                      if (error) setError(null);
                      if (appliedNotice) setAppliedNotice(null);
                    }}
                    placeholder="29.9553"
                    placeholderTextColor={colors.inkMuted}
                    keyboardType={numericKeyboard}
                    autoCorrect={false}
                  />
                </View>
              </View>

              {error ? (
                <View style={styles.errorBanner} accessibilityRole="alert">
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              ) : null}

              {appliedNotice ? <Text style={styles.appliedText}>{appliedNotice}</Text> : null}

              <Pressable
                accessibilityRole="button"
                onPress={handleApply}
                style={({ pressed }) => [
                  styles.applyButton,
                  pressed ? styles.applyButtonPressed : null,
                ]}
              >
                <Text style={styles.applyButtonText}>Apply Coordinates</Text>
              </Pressable>
            </>
          ) : null}

          <Text style={styles.helperNote}>
            Real device GPS is used by default. Enable Manual Override only for local testing or nearest-unit demo staging.
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  title: {
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  toggleText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  body: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.md,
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
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabButtonActive: {
    backgroundColor: colors.surface,
  },
  tabText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  tabTextActive: {
    color: colors.ink,
    fontWeight: '600',
  },
  presetsBlock: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  presetChipPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  presetChipText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  inputsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  inputField: {
    flex: 1,
    gap: 5,
  },
  input: {
    width: '100%',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13.5,
  },
  errorBanner: {
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderRadius: radii.input,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
  },
  errorText: {
    fontSize: 12.5,
    color: colors.dangerInk,
  },
  appliedText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  applyButton: {
    width: '100%',
    minHeight: 40,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: spacing.md,
  },
  applyButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  applyButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.onAccent,
  },
  helperNote: {
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.inkMuted,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
