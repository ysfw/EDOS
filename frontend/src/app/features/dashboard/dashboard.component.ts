import { Component, OnDestroy, OnInit, ViewChild, inject, signal } from '@angular/core';
import { Subscription, forkJoin } from 'rxjs';
import { AdminApiService } from '../../core/admin-api.service';
import { AdminWsService } from '../../core/admin-ws.service';
import { AuthService } from '../../core/auth.service';
import {
  IncidentCreatedPayload,
  IncidentUpdatedPayload,
  OperatorLocationsBatchPayload,
  OperatorStatusChangedPayload,
} from '../../core/models';
import { LiveMapComponent } from './live-map.component';
import { StatsPanelComponent } from './stats-panel.component';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [LiveMapComponent, StatsPanelComponent],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.css',
})
export class DashboardComponent implements OnInit, OnDestroy {
  private readonly api = inject(AdminApiService);
  private readonly ws = inject(AdminWsService);
  private readonly auth = inject(AuthService);

  @ViewChild(LiveMapComponent, { static: true })
  private readonly liveMap!: LiveMapComponent;

  @ViewChild(StatsPanelComponent)
  private readonly statsPanel?: StatsPanelComponent;

  readonly wsState = this.ws.state;
  readonly showResolved = signal(false);
  readonly showOffDuty = signal(false);
  readonly snapshotError = signal<string | null>(null);
  readonly adminName = this.auth.getUser()?.fullName ?? 'Admin';

  private readonly subs = new Subscription();

  ngOnInit(): void {
    this.loadSnapshot();
    this.ws.connect();

    this.subs.add(
      this.ws.reconnected$.subscribe(() => {
        this.loadSnapshot();
        this.statsPanel?.refresh();
      }),
    );

    this.subs.add(
      this.ws.events$.subscribe((env) => {
        switch (env.type) {
          case 'incident_created':
            this.liveMap.upsertIncident({
              ...(env.data as IncidentCreatedPayload),
              operatorId: null,
              assignedAt: null,
              arrivedAt: null,
              resolvedAt: null,
            });
            break;
          case 'incident_updated':
            this.liveMap.updateIncidentFromEvent(env.data as IncidentUpdatedPayload);
            break;
          case 'operator_status_changed':
            this.liveMap.updateOperatorStatus(env.data as OperatorStatusChangedPayload);
            break;
          case 'operator_locations_batch':
            this.liveMap.applyLocationBatch((env.data as OperatorLocationsBatchPayload).updates);
            break;
          default:
            break;
        }
      }),
    );
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.ws.disconnect();
  }

  loadSnapshot(): void {
    forkJoin({
      incidents: this.api.getIncidents(5000),
      operators: this.api.getOperators(),
    }).subscribe({
      next: ({ incidents, operators }) => {
        this.snapshotError.set(null);
        this.liveMap.setSnapshot(incidents, operators);
      },
      error: () => {
        this.snapshotError.set('Failed to load map snapshot from server.');
      },
    });
  }

  toggleResolved(): void {
    this.showResolved.update((v) => !v);
  }

  toggleOffDuty(): void {
    this.showOffDuty.update((v) => !v);
  }

  signOut(): void {
    this.ws.disconnect();
    this.auth.logout();
  }
}
