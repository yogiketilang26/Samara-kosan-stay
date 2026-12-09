/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular Real-Time Synchronization Engine for Samara Stay.
 * Combines:
 * 1. Instant in-tab listener dispatch (0ms latency)
 * 2. Cross-tab BroadcastChannel ('samara_stay_realtime_bus') + localStorage storage-event fallback
 * 3. Single multiplexed global Supabase Realtime WebSocket channel ('db-global-realtime') per tab (R20.3)
 */

import { REALTIME_TABLES, invalidateMemoryCache } from './queryBudget';
import { egressGuard } from './egressGuard';

export type RealtimeCallback = (payload: any) => void;

export interface RealtimeBridgeDeps {
  isQuotaRestrictionActive: () => boolean;
  markQuotaExceeded: (reason?: string) => void;
}

export class SupabaseRealtimeManager {
  private client: any = null;
  private isConfigured = false;
  private globalChannel: any = null;
  private tabBroadcastChannel: BroadcastChannel | null = null;
  private isStorageBridgeRegistered = false;
  private tabId: string = Math.random().toString(36).substring(2, 9);
  private listeners: Map<string, Set<RealtimeCallback>> = new Map();
  private connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' = 'DISCONNECTED';
  private retryTimeout: any = null;
  private watchdogTimeout: any = null;
  private retryCount = 0;
  private lastEventTime: string | null = null;
  private subscriptionHistory: { timestamp: string; type: 'SUBSCRIBE' | 'UNSUBSCRIBE'; table: string }[] = [];
  private recentEvents: { timestamp: string; table: string; eventType: string; id: any }[] = [];
  private reconnectAttempts = 0;
  private droppedSubscriptions = 0;
  private onLogCallbacks: Set<(level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) => void> = new Set();
  private isNetworkListenersRegistered = false;
  private idlePauseTimeout: any = null;
  private isIdlePaused = false;
  private readonly IDLE_PAUSE_MS = 10 * 60 * 1000;
  private warnedUnlistedTables = new Set<string>();
  private deps: RealtimeBridgeDeps;

  constructor(deps: RealtimeBridgeDeps) {
    this.deps = deps;
  }

  public registerOnLog(callback: (level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) => void) {
    this.onLogCallbacks.add(callback);
    try {
      callback('INFO', `Websocket status initialized as ${this.connectionStatus}`);
    } catch {}
  }

  private triggerLog(level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) {
    this.onLogCallbacks.forEach((cb) => {
      try {
        cb(level, message);
      } catch {}
    });
  }

  public init(supabaseClient: any, isConfigured: boolean) {
    this.client = supabaseClient;
    this.isConfigured = isConfigured;
    this.cleanupAll();
    this.setupNetworkLifecycleListeners();
    this.setupTabBroadcastChannel();

    if (this.isConfigured && this.client) {
      this.connectionStatus = 'DISCONNECTED';
      this.establishGlobalChannel();
    }
  }

  private setupTabBroadcastChannel() {
    if (typeof window === 'undefined') return;

    // 1. Primary cross-tab bus via BroadcastChannel
    if (typeof BroadcastChannel !== 'undefined' && !this.tabBroadcastChannel) {
      try {
        this.tabBroadcastChannel = new BroadcastChannel('samara_stay_realtime_bus');
        this.tabBroadcastChannel.onmessage = (event) => {
          const msg = event?.data;
          if (msg && msg.table && msg.sourceTabId !== this.tabId) {
            invalidateMemoryCache(msg.table);
            this.dispatchLocalEvent(msg.table, {
              eventType: msg.eventType || 'UPDATE',
              new: msg.data,
              old: msg.data,
              fromTabBroadcast: true
            });
          }
        };
      } catch (e) {
        console.warn('[REALTIME MANAGER] BroadcastChannel initialization notice:', e);
      }
    }

    // 2. Secondary cross-tab storage event listener fallback
    if (!this.isStorageBridgeRegistered) {
      this.isStorageBridgeRegistered = true;
      window.addEventListener('storage', (event) => {
        if (event.key === 'samara_stay_realtime_storage_pulse' && event.newValue) {
          try {
            const msg = JSON.parse(event.newValue);
            if (msg && msg.table && msg.sourceTabId !== this.tabId) {
              invalidateMemoryCache(msg.table);
              this.dispatchLocalEvent(msg.table, {
                eventType: msg.eventType || 'UPDATE',
                new: msg.data,
                old: msg.data,
                fromTabBroadcast: true
              });
            }
          } catch {}
        }
      });
    }
  }

  public dispatchLocalEvent(tableName: string, payload: any) {
    this.lastEventTime = new Date().toLocaleTimeString();
    this.recentEvents.unshift({
      timestamp: new Date().toLocaleTimeString(),
      table: tableName,
      eventType: payload?.eventType || 'UPDATE',
      id: payload?.new?.id || payload?.old?.id || '-'
    });
    if (this.recentEvents.length > 50) this.recentEvents.pop();

    const tableListeners = this.listeners.get(tableName);
    if (tableListeners) {
      tableListeners.forEach((cb) => {
        try {
          cb(payload);
        } catch (e) {
          console.error('[REALTIME MANAGER] Listener callback error:', e);
        }
      });
    }
  }

  public broadcastMutation(tableName: string, eventType: 'INSERT' | 'UPDATE' | 'DELETE' = 'UPDATE', data?: any) {
    // 1. Immediately trigger all local listeners in this tab
    this.dispatchLocalEvent(tableName, { eventType, new: data, old: data });

    const messagePayload = {
      table: tableName,
      eventType,
      data,
      sourceTabId: this.tabId,
      ts: Date.now()
    };

    // 2. Broadcast to other open tabs via BroadcastChannel + localStorage pulse
    if (this.tabBroadcastChannel) {
      try {
        this.tabBroadcastChannel.postMessage(messagePayload);
      } catch {}
    }
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('samara_stay_realtime_storage_pulse', JSON.stringify(messagePayload));
      } catch {}
    }

    // 3. Broadcast across internet to other remote clients via Supabase Realtime WebSocket
    if (this.globalChannel && this.connectionStatus === 'CONNECTED') {
      try {
        this.globalChannel.send({
          type: 'broadcast',
          event: 'db_mutation',
          payload: messagePayload
        });
      } catch {}
    }
  }

  private setupNetworkLifecycleListeners() {
    if (this.isNetworkListenersRegistered || typeof window === 'undefined') return;
    this.isNetworkListenersRegistered = true;

    window.addEventListener('online', () => {
      this.triggerLog('INFO', 'Network came online. Re-checking realtime channel connection.');
      if (this.isConfigured && this.connectionStatus !== 'CONNECTED') {
        this.establishGlobalChannel(true);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (this.idlePauseTimeout) {
          clearTimeout(this.idlePauseTimeout);
          this.idlePauseTimeout = null;
        }
        this.isIdlePaused = false;
        if (this.isConfigured && (this.connectionStatus === 'DISCONNECTED' || !this.globalChannel)) {
          this.establishGlobalChannel(true);
        }
      } else if (document.visibilityState === 'hidden') {
        if (this.idlePauseTimeout) {
          clearTimeout(this.idlePauseTimeout);
        }
        this.idlePauseTimeout = setTimeout(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && this.globalChannel && this.client) {
            this.isIdlePaused = true;
            const ch = this.globalChannel;
            this.globalChannel = null;
            try {
              this.client.removeChannel(ch).catch(() => {});
            } catch {}
            this.handleRealtimeDisconnected();
            this.triggerLog('INFO', 'Realtime channel paused after 10m hidden tab inactivity.');
          }
        }, this.IDLE_PAUSE_MS);
      }
    });
  }

  private establishGlobalChannel(force = false) {
    if (!this.client || !this.isConfigured) return;

    if (this.deps.isQuotaRestrictionActive()) {
      if (this.connectionStatus !== 'DISCONNECTED') {
        this.connectionStatus = 'DISCONNECTED';
      }
      return;
    }

    if (!force && (this.connectionStatus === 'CONNECTED' || this.connectionStatus === 'CONNECTING')) {
      return;
    }

    this.connectionStatus = 'CONNECTING';
    this.triggerLog('INFO', 'Websocket status changed to CONNECTING');

    this.clearRetryTimeout();
    this.clearWatchdogTimeout();

    this.watchdogTimeout = setTimeout(() => {
      if (this.connectionStatus === 'CONNECTING') {
        this.handleRealtimeDisconnected();
        this.scheduleReconnect();
      }
    }, 15000);

    try {
      if (this.globalChannel) {
        const oldChannel = this.globalChannel;
        this.globalChannel = null;
        try {
          this.client.removeChannel(oldChannel).catch(() => {});
        } catch {}
      }

      const channel = this.client.channel('db-global-realtime');
      this.globalChannel = channel;

      // R20.3: Guard & warn if activeChannels > 1 per tab (Supabase Realtime Free tier max 200 connections)
      try {
        const activeChannelsList = typeof this.client.getChannels === 'function' ? this.client.getChannels() : [];
        const activeChannels = Array.isArray(activeChannelsList) ? activeChannelsList.length : (this.globalChannel ? 1 : 0);
        if (activeChannels > 1) {
          console.warn(
            `[REALTIME MANAGER - R20 WARNING] activeChannels > 1 terdeteksi pada tab ini (activeChannels=${activeChannels}). Satu tab wajib menggunakan tepat 1 koneksi channel global untuk menjaga kuota Supabase Realtime (maks 200 koneksi).`
          );
          this.triggerLog('WARNING', `activeChannels > 1 detected (${activeChannels} channels in single tab)`);
        }
      } catch {}

      const handlePgChange = (payload: any) => {
        if (payload && payload.table) {
          invalidateMemoryCache(payload.table);
          try {
            egressGuard.recordRealtimeEvent(payload.table, payload);
          } catch {}
          this.dispatchLocalEvent(payload.table, payload);
        }
      };

      for (const tbl of REALTIME_TABLES) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, handlePgChange);
      }

      channel
        .on('broadcast', { event: 'db_mutation' }, (payload: any) => {
          const msg = payload?.payload || payload;
          if (msg && msg.table && msg.sourceTabId !== this.tabId) {
            invalidateMemoryCache(msg.table);
            try {
              egressGuard.recordRealtimeEvent(msg.table, msg);
            } catch {}
            this.dispatchLocalEvent(msg.table, {
              eventType: msg.eventType || 'UPDATE',
              new: msg.data,
              old: msg.data,
              fromRealtimeBroadcast: true
            });
          }
        })
        .subscribe((status: string, err?: any) => {
          if (this.globalChannel !== channel) {
            return;
          }

          this.clearWatchdogTimeout();

          if (status === 'SUBSCRIBED') {
            this.retryCount = 0;
            this.handleRealtimeConnected();
          } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            const errStr = String(err?.message || err || '');
            if (errStr.includes('transport failure') || errStr.includes('quota') || errStr.includes('restricted')) {
              this.deps.markQuotaExceeded(errStr || 'transport failure');
            }

            if (this.connectionStatus === 'CONNECTED') {
              this.droppedSubscriptions++;
              this.triggerLog('WARNING', `Websocket channel dropped: ${status}.`);
            }
            this.handleRealtimeDisconnected();
            this.scheduleReconnect();
          }
        });
    } catch {
      this.clearWatchdogTimeout();
      this.handleRealtimeDisconnected();
      this.scheduleReconnect();
    }
  }

  private clearRetryTimeout() {
    if (this.retryTimeout) {
      clearTimeout(this.retryTimeout);
      this.retryTimeout = null;
    }
  }

  private clearWatchdogTimeout() {
    if (this.watchdogTimeout) {
      clearTimeout(this.watchdogTimeout);
      this.watchdogTimeout = null;
    }
  }

  private scheduleReconnect() {
    if (this.retryTimeout) return;
    if (this.connectionStatus === 'CONNECTING' || this.connectionStatus === 'CONNECTED') {
      return;
    }
    if (this.deps.isQuotaRestrictionActive()) {
      return;
    }

    if (this.retryCount >= 3) {
      this.triggerLog('WARNING', 'Realtime connection paused after 3 failed attempts. Inter-tab broadcast remains active.');
      this.retryTimeout = setTimeout(() => {
        this.retryTimeout = null;
        this.retryCount = 0;
        this.establishGlobalChannel(true);
      }, 60000);
      return;
    }

    this.reconnectAttempts++;
    this.triggerLog('INFO', `Websocket scheduling reconnect attempt #${this.reconnectAttempts}`);

    this.retryCount++;
    const baseDelay = Math.min(1000 * Math.pow(1.5, this.retryCount), 15000);
    const jitter = Math.floor(Math.random() * 500);
    const delay = baseDelay + jitter;

    this.retryTimeout = setTimeout(() => {
      this.retryTimeout = null;
      this.establishGlobalChannel(true);
    }, delay);
  }

  private handleRealtimeConnected() {
    if (this.connectionStatus === 'CONNECTED') return;
    this.connectionStatus = 'CONNECTED';
    try {
      egressGuard.setRealtimeStatus('CONNECTED');
    } catch {}
    this.triggerLog('INFO', 'Websocket status changed to CONNECTED');
  }

  private handleRealtimeDisconnected() {
    if (this.connectionStatus === 'DISCONNECTED') return;
    this.connectionStatus = 'DISCONNECTED';
    try {
      egressGuard.setRealtimeStatus('DISCONNECTED');
    } catch {}
    this.triggerLog('WARNING', 'Websocket status changed to DISCONNECTED');
  }

  public cleanupAll() {
    this.clearRetryTimeout();
    this.clearWatchdogTimeout();
    this.retryCount = 0;

    if (this.globalChannel && this.client) {
      try {
        this.client.removeChannel(this.globalChannel).catch(() => {});
      } catch {}
      this.globalChannel = null;
    }

    this.listeners.clear();
    try {
      egressGuard.setRealtimeStatus('DISCONNECTED');
    } catch {}
  }

  public getListenerCount(tableName?: string): number {
    if (tableName) {
      return this.listeners.get(tableName)?.size || 0;
    }
    let total = 0;
    this.listeners.forEach((set) => {
      total += set.size;
    });
    return total;
  }

  public subscribe(tableName: string, _criteria: any, callback: RealtimeCallback): () => void {
    if (!REALTIME_TABLES.includes(tableName) && !this.warnedUnlistedTables.has(tableName)) {
      this.warnedUnlistedTables.add(tableName);
      console.warn(`[REALTIME MANAGER] Table "${tableName}" is not in REALTIME_TABLES allowlist.`);
    }
    if (!this.listeners.has(tableName)) {
      this.listeners.set(tableName, new Set());
    }
    const tableListeners = this.listeners.get(tableName)!;

    if (!tableListeners.has(callback)) {
      tableListeners.add(callback);
      try {
        egressGuard.updateTableListenerCount(tableName, tableListeners.size);
      } catch {}

      this.subscriptionHistory.unshift({
        timestamp: new Date().toLocaleTimeString(),
        type: 'SUBSCRIBE',
        table: tableName
      });
      if (this.subscriptionHistory.length > 50) this.subscriptionHistory.pop();
      this.triggerLog('DEBUG', `Subscribed to table: ${tableName}. Total listeners: ${tableListeners.size}`);
    }

    return () => {
      const currentListeners = this.listeners.get(tableName);
      if (currentListeners) {
        currentListeners.delete(callback);
        try {
          egressGuard.updateTableListenerCount(tableName, currentListeners.size);
        } catch {}

        this.subscriptionHistory.unshift({
          timestamp: new Date().toLocaleTimeString(),
          type: 'UNSUBSCRIBE',
          table: tableName
        });
        if (this.subscriptionHistory.length > 50) this.subscriptionHistory.pop();
        this.triggerLog('DEBUG', `Unsubscribed from table: ${tableName}. Remaining listeners: ${currentListeners.size}`);

        if (currentListeners.size === 0) {
          this.listeners.delete(tableName);
        }
      }
    };
  }

  public getStatus() {
    const activeChannelsList = this.client && typeof this.client.getChannels === 'function' ? this.client.getChannels() : [];
    const activeChannels = Array.isArray(activeChannelsList) ? activeChannelsList.length : (this.globalChannel ? 1 : 0);
    if (activeChannels > 1) {
      console.warn(`[REALTIME MANAGER - R20 WARNING] activeChannels > 1 pada tab ini (${activeChannels}).`);
    }
    return {
      connectionStatus: this.connectionStatus,
      activeChannels,
      isIdlePaused: this.isIdlePaused,
      listenersCount: Array.from(this.listeners.entries()).map(([table, set]) => ({
        table,
        count: set.size
      })),
      lastEventTime: this.lastEventTime,
      history: this.subscriptionHistory,
      recentEvents: this.recentEvents,
      reconnectAttempts: this.reconnectAttempts,
      droppedSubscriptions: this.droppedSubscriptions
    };
  }
}
