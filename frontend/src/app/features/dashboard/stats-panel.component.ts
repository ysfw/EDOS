import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { AdminApiService } from '../../core/admin-api.service';
import { AdminStats } from '../../core/models';

export interface WindowOption {
  label: string;
  minutes: number;
}

@Component({
  selector: 'app-stats-panel',
  standalone: true,
  templateUrl: './stats-panel.component.html',
  styleUrl: './stats-panel.component.css',
})
export class StatsPanelComponent implements OnInit, OnDestroy {
  private readonly api = inject(AdminApiService);

  readonly windows: WindowOption[] = [
    { label: '15m', minutes: 15 },
    { label: '1h', minutes: 60 },
    { label: 'All', minutes: 0 },
  ];

  readonly selectedWindow = signal(60);
  readonly stats = signal<AdminStats | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  private pollTimer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    this.refresh();
    this.pollTimer = setInterval(() => this.refresh(), 3000);
  }

  ngOnDestroy(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
    }
  }

  setWindow(minutes: number): void {
    this.selectedWindow.set(minutes);
    this.refresh();
  }

  refresh(): void {
    this.api.getStats(this.selectedWindow()).subscribe({
      next: (data) => {
        this.stats.set(data);
        this.loading.set(false);
        this.error.set(null);
      },
      error: () => {
        this.loading.set(false);
        this.error.set('Could not load statistics.');
      },
    });
  }

  formatDuration(seconds: number | null): string {
    if (seconds === null || Number.isNaN(seconds)) return '—';
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const mins = Math.floor(seconds / 60);
    const rem = Math.round(seconds % 60);
    return `${mins}m ${rem}s`;
  }
}
