import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { colors, radii, spacing } from '../theme';
import { buildLeafletHtml } from './leafletHtml';
import {
  buildInjectSceneScript,
  MapScenePayload,
  parseMapWebViewMessage,
} from './mapTypes';

const MAP_BASE_URL = 'https://edos.alex.eg/';
const MAP_USER_AGENT = 'EDOSMobile/1.0 (Alexandria University DB Project)';

export interface LeafletMapViewProps {
  scene: MapScenePayload;
  height?: number;
  onMapPress?: (lat: number, lon: number) => void;
  style?: StyleProp<ViewStyle>;
}

export function LeafletMapView({
  scene,
  height = 240,
  onMapPress,
  style,
}: LeafletMapViewProps) {
  const webViewRef = useRef<WebView<unknown> | null>(null);
  const readyRef = useRef(false);
  const pendingSceneRef = useRef<MapScenePayload>(scene);
  const onMapPressRef = useRef(onMapPress);
  onMapPressRef.current = onMapPress;

  const [isReady, setIsReady] = useState(false);
  const [hasTileError, setHasTileError] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  const source = useMemo(
    () => ({
      html: buildLeafletHtml(),
      baseUrl: MAP_BASE_URL,
    }),
    [],
  );

  useEffect(() => {
    pendingSceneRef.current = scene;
    if (readyRef.current && webViewRef.current) {
      webViewRef.current.injectJavaScript(buildInjectSceneScript(scene));
    }
  }, [scene]);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    const msg = parseMapWebViewMessage(event.nativeEvent.data);
    if (!msg) {
      return;
    }

    if (msg.type === 'ready') {
      readyRef.current = true;
      setIsReady(true);
      setInitError(null);
      if (webViewRef.current) {
        webViewRef.current.injectJavaScript(buildInjectSceneScript(pendingSceneRef.current));
      }
      return;
    }

    if (msg.type === 'map_press') {
      onMapPressRef.current?.(msg.lat, msg.lon);
      return;
    }

    if (msg.type === 'tile_error') {
      setHasTileError(true);
      return;
    }

    if (msg.type === 'init_error') {
      setInitError(msg.message);
      setIsReady(true);
    }
  }, []);

  const handleWebViewError = useCallback(() => {
    setInitError('Unable to initialize the map view.');
    setIsReady(true);
  }, []);

  return (
    <View style={[styles.container, { height }, style]}>
      {initError ? (
        <View style={styles.fallbackCard}>
          <Text style={styles.fallbackTitle}>Map unavailable</Text>
          <Text style={styles.fallbackBody}>
            {initError} Coordinates and reporting remain available below.
          </Text>
        </View>
      ) : (
        <WebView<unknown>
          ref={webViewRef}
          source={source}
          originWhitelist={['*']}
          userAgent={MAP_USER_AGENT}
          javaScriptEnabled
          domStorageEnabled
          nestedScrollEnabled
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          onMessage={handleMessage}
          onError={handleWebViewError}
          style={styles.webView}
        />
      )}

      {!isReady && !initError ? (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="small" color={colors.ink} />
          <Text style={styles.loadingText}>Loading map...</Text>
        </View>
      ) : null}

      {hasTileError && !initError ? (
        <View style={styles.tileWarningBanner} pointerEvents="none">
          <Text style={styles.tileWarningText}>
            Map tiles unavailable. Coordinates and pin placement still work.
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    backgroundColor: colors.surfaceMuted,
    overflow: 'hidden',
    position: 'relative',
  },
  webView: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  tileWarningBanner: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    right: spacing.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  tileWarningText: {
    fontSize: 11.5,
    color: colors.inkSecondary,
    textAlign: 'center',
  },
  fallbackCard: {
    flex: 1,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
    gap: spacing.xs,
  },
  fallbackTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.ink,
  },
  fallbackBody: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkMuted,
    textAlign: 'center',
  },
});
