import { Injectable, NgZone, inject, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from './environment';
import { WsEnvelope } from './models';

export type WsConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

@Injectable({ providedIn: 'root' })
export class AdminWsService {
  private readonly auth = inject(AuthService);
  private readonly zone = inject(NgZone);

  readonly state = signal<WsConnectionState>('disconnected');
  readonly events$ = new Subject<WsEnvelope>();
  readonly reconnected$ = new Subject<void>();

  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1000;
  private hasConnectedOnce = false;
  private manuallyClosed = false;

  connect(): void {
    const token = this.auth.getToken();
    if (!token) return;

    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.openSocket(token);
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.hasConnectedOnce = false;
    this.clearReconnectTimer();
    if (this.socket) {
      this.socket.close(1000, 'Admin signed out');
      this.socket = null;
    }
    this.state.set('disconnected');
  }

  private openSocket(token: string): void {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) {
      this.socket.close();
    }

    this.state.set(this.hasConnectedOnce ? 'reconnecting' : 'connecting');
    const url = `${environment.wsUrl}?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(url);
    this.socket = ws;

    ws.onopen = () => {
      this.zone.run(() => {
        const wasReconnect = this.hasConnectedOnce;
        this.hasConnectedOnce = true;
        this.backoffMs = 1000;
        this.state.set('connected');
        if (wasReconnect) {
          this.reconnected$.next();
        }
      });
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      try {
        const envelope = JSON.parse(event.data) as WsEnvelope;
        this.zone.run(() => this.events$.next(envelope));
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = (event: CloseEvent) => {
      this.zone.run(() => {
        this.socket = null;
        if (this.manuallyClosed) {
          this.state.set('disconnected');
          return;
        }
        // 1008 = policy/auth failure, 4001 = superseded session
        if (event.code === 1008 || event.code === 4001) {
          this.state.set('disconnected');
          this.auth.logout();
          return;
        }
        this.scheduleReconnect();
      });
    };
  }

  private scheduleReconnect(): void {
    this.state.set('reconnecting');
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 15000);
    this.reconnectTimer = setTimeout(() => {
      const token = this.auth.getToken();
      if (token && !this.manuallyClosed) {
        this.openSocket(token);
      }
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
