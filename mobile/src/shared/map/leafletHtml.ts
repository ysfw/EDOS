import { ALEXANDRIA_CENTER, DEFAULT_MAP_ZOOM } from './mapTypes';

export function buildLeafletHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    overflow: hidden;
  }
  .leaflet-popup-content-wrapper {
    border-radius: 8px;
    border: 1px solid #e2e8f0;
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
  }
  .leaflet-popup-content {
    margin: 10px 12px;
    font-family: inherit;
    font-size: 12px;
    color: #0f172a;
    line-height: 1.45;
  }
  .edos-marker {
    background: transparent;
    border: none;
  }
  .edos-operator {
    transition: transform 0.35s linear;
  }
  @keyframes edos-pulse {
    0% { transform: scale(0.85); opacity: 0.65; }
    70% { transform: scale(1.45); opacity: 0; }
    100% { transform: scale(1.45); opacity: 0; }
  }
  .edos-pin-pulse {
    transform-origin: center;
    animation: edos-pulse 2s ease-out infinite;
  }
  .map-legend {
    position: absolute;
    left: 10px;
    bottom: 10px;
    z-index: 500;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.1);
    padding: 6px 10px;
    display: none;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
    color: #334155;
    pointer-events: none;
  }
  .legend-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .legend-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
</style>
</head>
<body>
<div id="map"></div>
<div id="legend" class="map-legend">
  <div class="legend-row">
    <span class="legend-item"><span class="legend-dot" style="background:#dc2626"></span>Pending</span>
    <span class="legend-item"><span class="legend-dot" style="background:#d97706"></span>Assigned</span>
    <span class="legend-item"><span class="legend-dot" style="background:#2563eb"></span>Arrived</span>
    <span class="legend-item"><span class="legend-dot" style="background:#64748b"></span>Resolved</span>
  </div>
  <div class="legend-row">
    <span class="legend-item"><span class="legend-dot" style="background:#16a34a"></span>Available</span>
    <span class="legend-item"><span class="legend-dot" style="background:#0284c7"></span>On mission</span>
  </div>
</div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" onerror="window.__edosLeafletLoadError=true"></script>
<script>
(function () {
  function postMsg(payload) {
    if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
      window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    }
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clampSeverity(severity) {
    if (typeof severity !== 'number' || !isFinite(severity)) return 1;
    return Math.min(5, Math.max(1, Math.round(severity)));
  }

  if (window.__edosLeafletLoadError || typeof window.L === 'undefined') {
    postMsg({ type: 'init_error', message: 'Failed to load Leaflet map library.' });
    return;
  }

  var INCIDENT_COLORS = {
    PENDING: '#dc2626',
    ASSIGNED: '#d97706',
    ARRIVED: '#2563eb',
    RESOLVED: '#64748b'
  };

  var OPERATOR_COLORS = {
    AVAILABLE: '#16a34a',
    ON_MISSION: '#0284c7',
    OFF_DUTY: '#94a3b8'
  };

  var map;
  var incidentLayer;
  var operatorLayer;
  var routeLayer;
  var pickerMarker = null;
  var incidentMarkers = {};
  var operatorMarkers = {};
  var isInteractive = false;
  var lastCenterKey = null;
  var lastFitBoundsKey = null;
  var tileErrorCount = 0;

  function buildIncidentIcon(status, severity) {
    var clamped = clampSeverity(severity);
    var fill = INCIDENT_COLORS[status] || '#dc2626';
    var size = status === 'RESOLVED' ? 22 : 24 + clamped * 2;
    var opacity = status === 'RESOLVED' ? 0.72 : 1;
    var glyph =
      status === 'RESOLVED'
        ? '<path d="M9 9.5l2 2 4-4" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>'
        : status === 'ARRIVED'
          ? '<circle cx="12" cy="9.5" r="2.2" fill="#fff"/>'
          : '<path d="M12 6.5v4.2M12 13.2h.01" stroke="#fff" stroke-width="2" stroke-linecap="round"/>';
    var pulse =
      status === 'PENDING'
        ? '<circle class="edos-pin-pulse" cx="12" cy="9.5" r="7.5" fill="none" stroke="' + fill + '" stroke-width="1.6"/>'
        : '';
    var html =
      '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" style="opacity:' + opacity + '" aria-hidden="true">' +
      pulse +
      '<path d="M12 2C7.8 2 4.5 5.2 4.5 9.3c0 5.1 7.5 12.7 7.5 12.7s7.5-7.6 7.5-12.7C19.5 5.2 16.2 2 12 2Z" fill="' + fill + '" stroke="#fff" stroke-width="1.5"/>' +
      glyph +
      '</svg>';

    return L.divIcon({
      className: 'edos-marker edos-incident',
      html: html,
      iconSize: [size, size],
      iconAnchor: [size / 2, size - 2],
      popupAnchor: [0, -(size - 4)]
    });
  }

  function buildOperatorIcon(dutyStatus) {
    var fill = OPERATOR_COLORS[dutyStatus] || '#94a3b8';
    var opacity = dutyStatus === 'OFF_DUTY' ? 0.78 : 1;
    var html =
      '<svg width="26" height="26" viewBox="0 0 24 24" style="opacity:' + opacity + '" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="10" fill="' + fill + '" stroke="#0f172a" stroke-width="1.75"/>' +
      '<path d="M7 13.5l1.2-3.5h7.6l1.2 3.5v3h-1.5v-1H8.5v1H7v-3Zm1.8-1h6.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>' +
      '</svg>';

    return L.divIcon({
      className: 'edos-marker edos-operator',
      html: html,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
      popupAnchor: [0, -13]
    });
  }

  function buildPickerIcon(severity) {
    var clamped = clampSeverity(severity || 3);
    var size = 24 + clamped * 2;
    var html =
      '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 2C7.8 2 4.5 5.2 4.5 9.3c0 5.1 7.5 12.7 7.5 12.7s7.5-7.6 7.5-12.7C19.5 5.2 16.2 2 12 2Z" fill="#dc2626" stroke="#fff" stroke-width="1.5"/>' +
      '<path d="M12 6.5v4.2M12 13.2h.01" stroke="#fff" stroke-width="2" stroke-linecap="round"/>' +
      '</svg>';

    return L.divIcon({
      className: 'edos-marker edos-picker',
      html: html,
      iconSize: [size, size],
      iconAnchor: [size / 2, size - 2],
      popupAnchor: [0, -(size - 4)]
    });
  }

  function buildIncidentPopup(inc) {
    var title = inc.label ? escapeHtml(inc.label) : 'Incident #' + escapeHtml(inc.id);
    var op = inc.operatorId != null ? '<br>Operator: #' + escapeHtml(inc.operatorId) : '';
    var desc = inc.description ? '<br>' + escapeHtml(inc.description) : '';
    return '<strong>' + title + '</strong> (' + escapeHtml(inc.status) + ')<br>Severity: ' + escapeHtml(clampSeverity(inc.severity)) + '/5' + op + desc;
  }

  function buildOperatorPopup(op) {
    var title = op.label ? escapeHtml(op.label) : 'Operator #' + escapeHtml(op.id);
    var mission = op.activeIncidentId != null ? '<br>Assigned: Incident #' + escapeHtml(op.activeIncidentId) : '';
    return '<strong>' + title + '</strong><br>Status: ' + escapeHtml(op.dutyStatus) + mission;
  }

  function syncIncidents(list) {
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var inc = list[i];
      var key = String(inc.id);
      seen[key] = true;
      var icon = buildIncidentIcon(inc.status, inc.severity);
      var zIndex = inc.status === 'PENDING' ? 300 + clampSeverity(inc.severity) * 10 : 100;
      var popup = buildIncidentPopup(inc);
      var existing = incidentMarkers[key];
      if (existing) {
        existing.setLatLng([inc.lat, inc.lon]);
        existing.setIcon(icon);
        existing.setZIndexOffset(zIndex);
        existing.setPopupContent(popup);
      } else {
        incidentMarkers[key] = L.marker([inc.lat, inc.lon], { icon: icon, zIndexOffset: zIndex })
          .bindPopup(popup)
          .addTo(incidentLayer);
      }
    }
    for (var k in incidentMarkers) {
      if (Object.prototype.hasOwnProperty.call(incidentMarkers, k) && !seen[k]) {
        incidentLayer.removeLayer(incidentMarkers[k]);
        delete incidentMarkers[k];
      }
    }
  }

  function syncOperators(list) {
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var op = list[i];
      var key = String(op.id);
      seen[key] = true;
      var icon = buildOperatorIcon(op.dutyStatus);
      var zIndex = op.dutyStatus === 'ON_MISSION' ? 500 : 200;
      var popup = buildOperatorPopup(op);
      var existing = operatorMarkers[key];
      if (existing) {
        existing.setLatLng([op.lat, op.lon]);
        existing.setIcon(icon);
        existing.setZIndexOffset(zIndex);
        existing.setPopupContent(popup);
      } else {
        operatorMarkers[key] = L.marker([op.lat, op.lon], { icon: icon, zIndexOffset: zIndex })
          .bindPopup(popup)
          .addTo(operatorLayer);
      }
    }
    for (var k in operatorMarkers) {
      if (Object.prototype.hasOwnProperty.call(operatorMarkers, k) && !seen[k]) {
        operatorLayer.removeLayer(operatorMarkers[k]);
        delete operatorMarkers[k];
      }
    }
  }

  function syncRoute(points, dashed) {
    routeLayer.clearLayers();
    if (!points || points.length < 2) return;
    var latLngs = [];
    for (var i = 0; i < points.length; i++) {
      latLngs.push([points[i].lat, points[i].lon]);
    }
    var opts = dashed
      ? { color: '#0284c7', weight: 4, opacity: 0.75, dashArray: '6, 8' }
      : { color: '#0284c7', weight: 4, opacity: 0.85 };
    L.polyline(latLngs, opts).addTo(routeLayer);
  }

  function syncPickerPin(pin) {
    if (!pin) {
      if (pickerMarker) {
        map.removeLayer(pickerMarker);
        pickerMarker = null;
      }
      return;
    }
    var icon = buildPickerIcon(pin.severity);
    if (pickerMarker) {
      pickerMarker.setLatLng([pin.lat, pin.lon]);
      pickerMarker.setIcon(icon);
      if (pickerMarker.dragging) {
        if (isInteractive) pickerMarker.dragging.enable();
        else pickerMarker.dragging.disable();
      }
    } else {
      pickerMarker = L.marker([pin.lat, pin.lon], {
        icon: icon,
        draggable: isInteractive,
        zIndexOffset: 600
      }).addTo(map);
      pickerMarker.on('dragend', function () {
        if (!isInteractive || !pickerMarker) return;
        var pos = pickerMarker.getLatLng();
        postMsg({ type: 'map_press', lat: pos.lat, lon: pos.lng });
      });
    }
  }

  try {
    map = L.map('map', {
      center: [${ALEXANDRIA_CENTER.lat}, ${ALEXANDRIA_CENTER.lon}],
      zoom: ${DEFAULT_MAP_ZOOM},
      zoomControl: true
    });

    var tiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19
    });
    tiles.on('tileerror', function () {
      tileErrorCount += 1;
      postMsg({ type: 'tile_error', count: tileErrorCount });
    });
    tiles.addTo(map);

    routeLayer = L.layerGroup().addTo(map);
    incidentLayer = L.layerGroup().addTo(map);
    operatorLayer = L.layerGroup().addTo(map);

    map.on('click', function (e) {
      if (!isInteractive || !e || !e.latlng) return;
      postMsg({ type: 'map_press', lat: e.latlng.lat, lon: e.latlng.lng });
    });

    window.__edosApplyScene = function (scene) {
      if (!scene || !map) return;
      isInteractive = Boolean(scene.interactive);

      var legendEl = document.getElementById('legend');
      if (legendEl) {
        legendEl.style.display = scene.showLegend ? 'flex' : 'none';
      }

      syncIncidents(Array.isArray(scene.incidents) ? scene.incidents : []);
      syncOperators(Array.isArray(scene.operators) ? scene.operators : []);
      syncRoute(Array.isArray(scene.route) ? scene.route : [], Boolean(scene.routeDashed));
      syncPickerPin(scene.pickerPin || null);

      if (scene.fitBoundsKey) {
        if (scene.fitBoundsKey !== lastFitBoundsKey) {
          lastFitBoundsKey = scene.fitBoundsKey;
          var pts = [];
          var incs = Array.isArray(scene.incidents) ? scene.incidents : [];
          var ops = Array.isArray(scene.operators) ? scene.operators : [];
          var rt = Array.isArray(scene.route) ? scene.route : [];
          for (var i = 0; i < incs.length; i++) pts.push([incs[i].lat, incs[i].lon]);
          for (var j = 0; j < ops.length; j++) pts.push([ops[j].lat, ops[j].lon]);
          for (var r = 0; r < rt.length; r++) pts.push([rt[r].lat, rt[r].lon]);
          if (scene.pickerPin) pts.push([scene.pickerPin.lat, scene.pickerPin.lon]);

          if (pts.length >= 2) {
            map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16 });
          } else if (pts.length === 1) {
            map.setView(pts[0], typeof scene.zoom === 'number' ? scene.zoom : 15);
          } else if (scene.center) {
            map.setView(
              [scene.center.lat, scene.center.lon],
              typeof scene.zoom === 'number' ? scene.zoom : ${DEFAULT_MAP_ZOOM}
            );
          }
        }
      } else if (scene.center) {
        var centerKey =
          scene.center.lat.toFixed(6) + ',' + scene.center.lon.toFixed(6) + ':' + (scene.zoom || '');
        if (centerKey !== lastCenterKey) {
          lastCenterKey = centerKey;
          map.setView(
            [scene.center.lat, scene.center.lon],
            typeof scene.zoom === 'number' ? scene.zoom : map.getZoom()
          );
        }
      }
    };

    postMsg({ type: 'ready' });
  } catch (err) {
    postMsg({ type: 'init_error', message: err && err.message ? err.message : 'Map initialization failed.' });
  }
})();
</script>
</body>
</html>`;
}
