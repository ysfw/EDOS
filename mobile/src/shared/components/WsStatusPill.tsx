import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { WsConnectionStatus } from '../../core/realtime/wsTypes';
import {
  colors,
  incidentStatusColors,
  operatorStatusColors,
  radii,
} from '../theme';

export interface WsStatusDisplay {
  label: string;
  dotColor: string;
}

export function getWsStatusDisplay(status: WsConnectionStatus): WsStatusDisplay {
  switch (status) {
    case 'connected':
      return { label: 'Live', dotColor: operatorStatusColors.AVAILABLE };
    case 'connecting':
      return { label: 'Connecting', dotColor: incidentStatusColors.ASSIGNED };
    case 'reconnecting':
      return { label: 'Reconnecting', dotColor: incidentStatusColors.ASSIGNED };
    case 'disconnected':
    case 'superseded':
      return { label: 'Offline', dotColor: operatorStatusColors.OFF_DUTY };
  }
}

export interface WsStatusPillProps {
  status: WsConnectionStatus;
}

export function WsStatusPill({ status }: WsStatusPillProps) {
  const { label, dotColor } = getWsStatusDisplay(status);

  return (
    <View style={styles.pill} accessibilityLabel={`Connection status: ${label}`}>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
});
