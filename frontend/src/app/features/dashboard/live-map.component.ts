import {
  AfterViewInit,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import * as L from 'leaflet';
import {
  DutyStatus,
  IncidentItem,
  IncidentStatus,
  OperatorItem,
  OperatorLocationItem,
} from '../../core/models';

const ALEXANDRIA_CENTER: L.LatLngExpression = [31.2156, 29.9553];

@Component({
  selector: 'app-live-map',
  standalone: true,
  templateUrl: './live-map.component.html',
  styleUrl: './live-map.component.css',
})
export class LiveMapComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('mapContainer', { static: true })
  private readonly mapContainer!: ElementRef<HTMLDivElement>;

  @Input() showResolved = false;
  @Input() showOffDuty = false;

  private map: L.Map | null = null;
  private readonly incidentLayer = L.layerGroup();
  private readonly operatorLayer = L.layerGroup();

  private readonly incidents = new Map<number, IncidentItem>();
  private readonly operators = new Map<number, OperatorItem>();
  private readonly incidentMarkers = new Map<number, L.Marker>();
  private readonly operatorMarkers = new Map<number, L.Marker>();
  private readonly iconCache = new Map<string, L.DivIcon>();

  ngAfterViewInit(): void {
    this.map = L.map(this.mapContainer.nativeElement, {
      center: ALEXANDRIA_CENTER,
      zoom: 12,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(this.map);

    this.incidentLayer.addTo(this.map);
    this.operatorLayer.addTo(this.map);
    this.renderAll();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['showResolved'] || changes['showOffDuty']) && this.map) {
      this.renderAll();
    }
  }

  ngOnDestroy(): void {
    this.map?.remove();
    this.map = null;
  }

  setSnapshot(incidents: IncidentItem[], operators: OperatorItem[]): void {
    this.incidents.clear();
    for (const inc of incidents) {
      this.incidents.set(inc.incidentId, inc);
    }
    this.operators.clear();
    for (const op of operators) {
      this.operators.set(op.operatorId, op);
    }
    this.renderAll();
  }

  upsertIncident(inc: IncidentItem): void {
    this.incidents.set(inc.incidentId, inc);
    this.syncIncidentMarker(inc);
  }

  updateIncidentFromEvent(patch: {
    incidentId: number;
    citizenId: number;
    status: IncidentStatus;
    operatorId: number | null;
    assignedAt: string | null;
    arrivedAt: string | null;
    resolvedAt: string | null;
    lat: number;
    lon: number;
    severity: number;
  }): void {
    const prev = this.incidents.get(patch.incidentId);
    const merged: IncidentItem = {
      incidentId: patch.incidentId,
      citizenId: patch.citizenId,
      lat: patch.lat,
      lon: patch.lon,
      severity: patch.severity,
      description: prev?.description ?? '',
      status: patch.status,
      createdAt: prev?.createdAt ?? patch.assignedAt ?? '',
      operatorId: patch.operatorId,
      assignedAt: patch.assignedAt,
      arrivedAt: patch.arrivedAt,
      resolvedAt: patch.resolvedAt,
    };
    this.upsertIncident(merged);
  }

  updateOperatorStatus(patch: {
    operatorId: number;
    dutyStatus: DutyStatus;
    lat: number | null;
    lon: number | null;
    activeIncidentId: number | null;
    updatedAt: string | null;
  }): void {
    const prev = this.operators.get(patch.operatorId);
    const merged: OperatorItem = {
      operatorId: patch.operatorId,
      fullName: prev?.fullName ?? `Operator #${patch.operatorId}`,
      dutyStatus: patch.dutyStatus,
      lat: patch.lat ?? prev?.lat ?? null,
      lon: patch.lon ?? prev?.lon ?? null,
      locationUpdatedAt: patch.updatedAt ?? prev?.locationUpdatedAt ?? null,
      activeIncidentId: patch.activeIncidentId,
    };
    this.operators.set(merged.operatorId, merged);
    this.syncOperatorMarker(merged);
  }

  applyLocationBatch(updates: OperatorLocationItem[]): void {
    for (const item of updates) {
      const prev = this.operators.get(item.operatorId);
      const merged: OperatorItem = {
        operatorId: item.operatorId,
        fullName: prev?.fullName ?? `Operator #${item.operatorId}`,
        dutyStatus: prev?.dutyStatus ?? 'AVAILABLE',
        lat: item.lat,
        lon: item.lon,
        locationUpdatedAt: item.updatedAt,
        activeIncidentId: prev?.activeIncidentId ?? null,
      };
      this.operators.set(merged.operatorId, merged);
      this.syncOperatorMarker(merged);
    }
  }

  private renderAll(): void {
    if (!this.map) return;

    for (const marker of this.incidentMarkers.values()) {
      this.incidentLayer.removeLayer(marker);
    }
    this.incidentMarkers.clear();

    for (const marker of this.operatorMarkers.values()) {
      this.operatorLayer.removeLayer(marker);
    }
    this.operatorMarkers.clear();

    for (const inc of this.incidents.values()) {
      this.syncIncidentMarker(inc);
    }
    for (const op of this.operators.values()) {
      this.syncOperatorMarker(op);
    }
  }

  private syncIncidentMarker(inc: IncidentItem): void {
    if (!this.map) return;

    const existing = this.incidentMarkers.get(inc.incidentId);
    if (inc.status === 'RESOLVED' && !this.showResolved) {
      if (existing) {
        this.incidentLayer.removeLayer(existing);
        this.incidentMarkers.delete(inc.incidentId);
      }
      return;
    }

    const icon = this.incidentIcon(inc.status, inc.severity);
    const popup = this.buildIncidentPopup(inc);

    if (existing) {
      existing.setLatLng([inc.lat, inc.lon]);
      existing.setIcon(icon);
      existing.setPopupContent(popup);
      return;
    }

    const marker = L.marker([inc.lat, inc.lon], {
      icon,
      zIndexOffset: inc.status === 'PENDING' ? 300 + inc.severity * 10 : 100,
    })
      .bindPopup(popup)
      .addTo(this.incidentLayer);
    this.incidentMarkers.set(inc.incidentId, marker);
  }

  private syncOperatorMarker(op: OperatorItem): void {
    if (!this.map) return;

    const existing = this.operatorMarkers.get(op.operatorId);
    const visible = op.lat !== null && op.lon !== null && (this.showOffDuty || op.dutyStatus !== 'OFF_DUTY');
    if (!visible || op.lat === null || op.lon === null) {
      if (existing) {
        this.operatorLayer.removeLayer(existing);
        this.operatorMarkers.delete(op.operatorId);
      }
      return;
    }

    const icon = this.operatorIcon(op.dutyStatus);
    const popup = this.buildOperatorPopup(op);

    if (existing) {
      existing.setLatLng([op.lat, op.lon]);
      existing.setIcon(icon);
      existing.setPopupContent(popup);
      return;
    }

    const marker = L.marker([op.lat, op.lon], {
      icon,
      zIndexOffset: op.dutyStatus === 'ON_MISSION' ? 500 : 200,
    })
      .bindPopup(popup)
      .addTo(this.operatorLayer);
    this.operatorMarkers.set(op.operatorId, marker);
  }

  private incidentIcon(status: IncidentStatus, severity: number): L.DivIcon {
    const key = `inc:${status}:${status === 'RESOLVED' ? 0 : severity}`;
    const cached = this.iconCache.get(key);
    if (cached) return cached;

    const colorMap: Record<IncidentStatus, string> = {
      PENDING: '#dc2626',
      ASSIGNED: '#d97706',
      ARRIVED: '#2563eb',
      RESOLVED: '#64748b',
    };
    const fill = colorMap[status];
    const size = status === 'RESOLVED' ? 22 : 24 + severity * 2;
    const opacity = status === 'RESOLVED' ? 0.72 : 1;

    const glyph =
      status === 'RESOLVED'
        ? '<path d="M9 9.5l2 2 4-4" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>'
        : status === 'ARRIVED'
          ? '<circle cx="12" cy="9.5" r="2.2" fill="#fff"/>'
          : '<path d="M12 6.5v4.2M12 13.2h.01" stroke="#fff" stroke-width="2" stroke-linecap="round"/>';

    const pulse =
      status === 'PENDING'
        ? `<circle class="edos-pin-pulse" cx="12" cy="9.5" r="7.5" fill="none" stroke="${fill}" stroke-width="1.6"/>`
        : '';

    const html = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="opacity:${opacity}" aria-hidden="true">${pulse}<path d="M12 2C7.8 2 4.5 5.2 4.5 9.3c0 5.1 7.5 12.7 7.5 12.7s7.5-7.6 7.5-12.7C19.5 5.2 16.2 2 12 2Z" fill="${fill}" stroke="#fff" stroke-width="1.5"/>${glyph}</svg>`;

    const icon = L.divIcon({
      className: 'edos-marker edos-incident',
      html,
      iconSize: [size, size],
      iconAnchor: [size / 2, size - 2],
      popupAnchor: [0, -(size - 4)],
    });
    this.iconCache.set(key, icon);
    return icon;
  }

  private operatorIcon(dutyStatus: DutyStatus): L.DivIcon {
    const key = `op:${dutyStatus}`;
    const cached = this.iconCache.get(key);
    if (cached) return cached;

    const colorMap: Record<DutyStatus, string> = {
      AVAILABLE: '#16a34a',
      ON_MISSION: '#0284c7',
      OFF_DUTY: '#94a3b8',
    };
    const fill = colorMap[dutyStatus];
    const opacity = dutyStatus === 'OFF_DUTY' ? 0.78 : 1;
    const html = `<svg width="26" height="26" viewBox="0 0 24 24" style="opacity:${opacity}" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="${fill}" stroke="#0f172a" stroke-width="1.75"/><path d="M7 13.5l1.2-3.5h7.6l1.2 3.5v3h-1.5v-1H8.5v1H7v-3Zm1.8-1h6.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

    const icon = L.divIcon({
      className: 'edos-marker edos-operator',
      html,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
      popupAnchor: [0, -13],
    });
    this.iconCache.set(key, icon);
    return icon;
  }

  private buildIncidentPopup(inc: IncidentItem): string {
    const desc = inc.description ? `<br>${this.escapeHtml(inc.description)}` : '';
    const op = inc.operatorId !== null ? `<br>Operator: #${inc.operatorId}` : '';
    return `<strong>Incident #${inc.incidentId}</strong> (${inc.status})<br>Severity: ${inc.severity}/5${op}${desc}`;
  }

  private buildOperatorPopup(op: OperatorItem): string {
    const mission = op.activeIncidentId !== null ? `<br>Assigned: Incident #${op.activeIncidentId}` : '';
    return `<strong>${this.escapeHtml(op.fullName)}</strong> (#${op.operatorId})<br>Status: ${op.dutyStatus}${mission}`;
  }

  private escapeHtml(text: string): string {
    return text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }
}
