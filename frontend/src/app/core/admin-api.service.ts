import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from './environment';
import { AdminStats, IncidentItem, OperatorItem } from './models';

@Injectable({ providedIn: 'root' })
export class AdminApiService {
  private readonly http = inject(HttpClient);

  getIncidents(limit = 5000): Observable<IncidentItem[]> {
    return this.http.get<IncidentItem[]>(`${environment.apiBaseUrl}/api/admin/incidents`, {
      params: { limit },
    });
  }

  getOperators(): Observable<OperatorItem[]> {
    return this.http.get<OperatorItem[]>(`${environment.apiBaseUrl}/api/admin/operators`);
  }

  getStats(windowMinutes: number): Observable<AdminStats> {
    return this.http.get<AdminStats>(`${environment.apiBaseUrl}/api/admin/stats`, {
      params: { windowMinutes },
    });
  }
}
