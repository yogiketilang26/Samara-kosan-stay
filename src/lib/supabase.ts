/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createClient } from '@supabase/supabase-js';
import { 
  Property, Room, Tenant, ContractExtension, Booking, PaymentInvoice, Maintenance, 
  UserSystem, ActivityLog, Survey, AccountCOA, FinancialTransaction, 
  JournalEntry, SystemSettings, Coupon, PettyCashRequest, FixedAsset,
  Budget, Vendor, PurchaseOrder, InventoryItem, BankStatementItem, Facility,
  MidtransClearingTransaction, BankReconciliationMatch, NearbyAmenity, StandardFacility
} from '../types';
import { sanitizePropertyCoordinates } from '../utils/mapCoordinates';
import { 
  DEFAULT_PROPERTIES, 
  DEFAULT_ROOMS, 
  DEFAULT_COUPONS, 
  DEFAULT_SETTINGS, 
  DEFAULT_TENANTS, 
  DEFAULT_SURVEYS, 
  DEFAULT_CONTRACT_EXTENSIONS, 
  DEFAULT_FACILITIES, 
  getTableDefaultSeeds 
} from '../data/fallbackData';
import { egressGuard, inspectPayloadForBase64 } from './egressGuard';
import {
  REALTIME_TABLES,
  resolveLimit,
  resolveOffset,
  sanitizeColumns,
  dedupeInflight,
  queryBudget,
  getScopedCacheKey,
  getLastKnownMemoryCache,
  invalidateMemoryCache
} from './queryBudget';
import { todayJakarta } from './dateUtils';

// Detect credentials from Vite environment variables (VITE_ prefixed tags are safe for browser use)
let activeSupabaseUrl = (import.meta as any).env?.VITE_SUPABASE_URL || (import.meta as any).env?.SUPABASE_URL || '';
let activeSupabaseAnonKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || (import.meta as any).env?.SUPABASE_ANON_KEY || '';

export let isSupabaseConfigured = Boolean(activeSupabaseUrl && activeSupabaseAnonKey && activeSupabaseUrl !== 'undefined' && activeSupabaseAnonKey !== 'undefined');

export const DEFAULT_OWNER_SIGNATURE = 'https://eniwbzpfvwtbsonmnzzr.supabase.co/storage/v1/object/public/signatures/owner_official_signature.png';

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  try {
    let token: string | null = null;
    let refreshToken: string | null = null;

    // 1. Try active Supabase client session
    try {
      const sessionRes = await supabase.auth.getSession();
      token = sessionRes.data.session?.access_token || null;
      refreshToken = sessionRes.data.session?.refresh_token || null;
    } catch (e) {}

    // 2. Comprehensive client localStorage fallback
    if (!token && typeof window !== 'undefined') {
      token = localStorage.getItem('samara_access_token') || 
              localStorage.getItem('sb-access-token') || 
              localStorage.getItem('access_token');
      refreshToken = localStorage.getItem('samara_refresh_token') || 
                     localStorage.getItem('sb-refresh-token');

      if (!token) {
        // Scan standard Supabase storage keys (sb-*-auth-token)
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (key.includes('-auth-token') || key.includes('supabase.auth.token'))) {
            try {
              const raw = localStorage.getItem(key);
              if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed?.access_token) {
                  token = parsed.access_token;
                  refreshToken = parsed.refresh_token || null;
                  break;
                } else if (parsed?.currentSession?.access_token) {
                  token = parsed.currentSession.access_token;
                  refreshToken = parsed.currentSession.refresh_token || null;
                  break;
                }
              }
            } catch (e) {}
          }
        }
      }
    }

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
      headers['x-access-token'] = token;
    }
    if (refreshToken) {
      headers['x-refresh-token'] = refreshToken;
    }
  } catch (e) {}
  return headers;
}

// Circuit breaker state for Supabase quota/rate-limits/restrictions
const SESSION_QUOTA_KEY = 'samara_quota_exceeded_timestamp';
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes cooldown before retrying live Supabase calls

// Purge any stale quota flags or cached dummy data from previous browser sessions on boot
if (typeof window !== 'undefined') {
  try {
    sessionStorage.removeItem(SESSION_QUOTA_KEY);
    localStorage.removeItem(SESSION_QUOTA_KEY);
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith('samara_cache_') || k === 'kamar_tenants_cache') {
        localStorage.removeItem(k);
      }
    });
  } catch (e) {}
}

export let isSupabaseQuotaExceeded = false;
let quotaExceededDetectedAt = 0;

export function isQuotaRestrictionActive(): boolean {
  if (!isSupabaseQuotaExceeded) {
    return false;
  }
  if (Date.now() - quotaExceededDetectedAt > QUOTA_COOLDOWN_MS) {
    isSupabaseQuotaExceeded = false;
    return false;
  }
  return true;
}

export function markQuotaExceeded(reason?: string) {
  isSupabaseQuotaExceeded = true;
  quotaExceededDetectedAt = Date.now();
  try {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(SESSION_QUOTA_KEY, String(Date.now()));
      localStorage.setItem(SESSION_QUOTA_KEY, String(Date.now()));
    }
  } catch (e) {}
  console.log(`[SUPABASE NOTICE] Egress quota exceeded or service restricted (${reason || 'quota'}). Resilient offline cache & seed fallback activated.`);
}

/**
 * Resilient fetch proxy for Supabase client:
 * 1. Intercepts placeholder domain calls before network transmission.
 * 2. Catches network/CORS/quota 'Failed to fetch' errors gracefully without throwing uncaught exceptions.
 * 3. Automatically activates the circuit breaker so fallback APIs take over smoothly.
 */
export const safeSupabaseFetch: typeof fetch = async (input, init) => {
  const urlStr = typeof input === 'string' ? input : (input instanceof Request ? input.url : String(input));
  
  if (urlStr.includes('placeholder-project.supabase.co')) {
    return new Response(JSON.stringify({ error: 'Supabase credentials not yet configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Extract table name from PostgREST URL path (e.g., /rest/v1/properties)
  let extractedTable = 'supabase_rest';
  try {
    const urlObj = new URL(urlStr, 'https://supabase.internal');
    const pathParts = urlObj.pathname.split('/');
    const restIdx = pathParts.indexOf('v1');
    if (restIdx !== -1 && pathParts[restIdx + 1]) {
      extractedTable = pathParts[restIdx + 1].split('?')[0];
    }
  } catch (e) {}

  try {
    let res: Response | null = null;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      res = await fetch(input, init);
      const isTransientGateway =
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504 ||
        (res.status >= 520 && res.status <= 530);
      if (!isTransientGateway || attempt === maxAttempts) {
        break;
      }
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }

    if (!res) {
      throw new Error('Failed to fetch');
    }

    if (res.status === 402 || res.status === 429) {
      markQuotaExceeded(`HTTP ${res.status}: Egress quota exceeded or spend cap active`);
    }

    // If Cloudflare returned an HTML 5xx page (e.g. Error 526 hibernation pool), convert it into clean JSON
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status >= 500 && contentType.includes('text/html')) {
      return new Response(
        JSON.stringify({
          message: `Supabase cloud instance sedang bangun dari mode hibernasi Cloudflare (HTTP ${res.status}).`,
          code: `SUPABASE_CF_${res.status}`,
          details: 'Cloudflare hibernation pool transient wake-up'
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        }
      );
    }

    // Telemetry: measure clone response body bytes for egressGuard
    try {
      const cloned = res.clone();
      cloned.text().then((text) => {
        if (text) {
          const byteLen = new TextEncoder().encode(text).length;
          // Row estimate based on JSON array length
          let rowCount = 1;
          try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) rowCount = parsed.length;
          } catch (pe) {}
          egressGuard.recordTableEgress(extractedTable, byteLen, rowCount, 'supabase');
        }
      }).catch(() => {});
    } catch (telemetryErr) {}

    return res;
  } catch (err: any) {
    const msg = (err?.message || String(err || '')).toLowerCase();
    const isNetworkOrQuota = 
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('load failed') ||
      msg.includes('fetch failed');

    if (isNetworkOrQuota) {
      markQuotaExceeded('Network error / Failed to fetch on Supabase domain');
      return new Response(JSON.stringify({ error: 'Supabase endpoint unreachable or quota exceeded', code: 'PGRST_NET_ERR' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw err;
  }
};

// Standardize Auth Client: Always initialize one client instance using safe placeholders to prevent GoTrue/client creation crashes
const SUPABASE_CLIENT_OPTIONS = {
  auth: {
    persistSession: true,
    autoRefreshToken: Boolean(isSupabaseConfigured),
    detectSessionInUrl: true
  },
  global: {
    fetch: safeSupabaseFetch
  },
  realtime: {
    params: {
      eventsPerSecond: 10
    },
    timeout: 20000,
    heartbeatIntervalMs: 15000
  }
};

export let supabase = createClient(
  activeSupabaseUrl || 'https://placeholder-project.supabase.co',
  activeSupabaseAnonKey || 'placeholder-anon-key',
  SUPABASE_CLIENT_OPTIONS
);

// Realtime listeners state to avoid duplicate subscriptions
export type RealtimeCallback = (payload: any) => void;

class SupabaseRealtimeManager {
  private client: any = null;
  private isConfigured = false;
  private globalChannel: any = null;
  private tabBroadcastChannel: BroadcastChannel | null = null;
  private tabId: string = Math.random().toString(36).substring(2, 9);
  private listeners: Map<string, Set<RealtimeCallback>> = new Map();
  private connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' = 'DISCONNECTED';
  private retryTimeout: any = null;
  private watchdogTimeout: any = null;
  private retryCount = 0;
  private lastEventTime: string | null = null;
  private subscriptionHistory: { timestamp: string, type: 'SUBSCRIBE' | 'UNSUBSCRIBE', table: string }[] = [];
  private recentEvents: { timestamp: string, table: string, eventType: string, id: any }[] = [];
  private reconnectAttempts = 0;
  private droppedSubscriptions = 0;
  private onLogCallbacks: Set<(level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) => void> = new Set();
  private isNetworkListenersRegistered = false;
  private idlePauseTimeout: any = null;
  private isIdlePaused = false;
  private readonly IDLE_PAUSE_MS = 10 * 60 * 1000; // 10 minutes hidden tab auto-pause (E1)

  public registerOnLog(callback: (level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) => void) {
    this.onLogCallbacks.add(callback);
    try {
      callback('INFO', `Websocket status initialized as ${this.connectionStatus}`);
    } catch (e) {}
  }

  private triggerLog(level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', message: string) {
    this.onLogCallbacks.forEach((cb) => {
      try { cb(level, message); } catch (e) {}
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
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      try {
        if (!this.tabBroadcastChannel) {
          this.tabBroadcastChannel = new BroadcastChannel('samara_stay_realtime_bus');
          this.tabBroadcastChannel.onmessage = (event) => {
            const msg = event?.data;
            if (msg && msg.table && msg.sourceTabId !== this.tabId) {
              console.log(`[REALTIME MANAGER] Inter-tab sync received for table ${msg.table}:`, msg);
              this.dispatchLocalEvent(msg.table, {
                eventType: msg.eventType || 'UPDATE',
                new: msg.data,
                old: msg.data,
                fromTabBroadcast: true
              });
            }
          };
        }
      } catch (e) {
        console.warn('[REALTIME MANAGER] BroadcastChannel initialization notice:', e);
      }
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
        try { cb(payload); } catch (e) { console.error('[REALTIME MANAGER] Listener callback error:', e); }
      });
    }
  }

  public broadcastMutation(tableName: string, eventType: 'INSERT' | 'UPDATE' | 'DELETE' = 'UPDATE', data?: any) {
    console.log(`[REALTIME MANAGER] Proactively broadcasting mutation for table '${tableName}' (${eventType})`);
    
    // 1. Immediately trigger all local listeners in this tab
    this.dispatchLocalEvent(tableName, { eventType, new: data, old: data });

    // 2. Broadcast to other open tabs on this browser instance (0ms latency)
    if (this.tabBroadcastChannel) {
      try {
        this.tabBroadcastChannel.postMessage({
          table: tableName,
          eventType,
          data,
          sourceTabId: this.tabId
        });
      } catch (e) {
        console.warn('[REALTIME MANAGER] Inter-tab broadcast failed:', e);
      }
    }

    // 3. Broadcast across internet to other remote clients via Supabase Realtime WebSocket
    if (this.globalChannel && this.connectionStatus === 'CONNECTED') {
      try {
        this.globalChannel.send({
          type: 'broadcast',
          event: 'db_mutation',
          payload: {
            table: tableName,
            eventType,
            data,
            sourceTabId: this.tabId
          }
        });
      } catch (e) {
        console.warn('[REALTIME MANAGER] WebSocket remote broadcast failed:', e);
      }
    }
  }

  private setupNetworkLifecycleListeners() {
    if (this.isNetworkListenersRegistered || typeof window === 'undefined') return;
    this.isNetworkListenersRegistered = true;

    window.addEventListener('online', () => {
      console.log('[REALTIME MANAGER] Network came online. Verifying websocket channel...');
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
        console.log('[REALTIME MANAGER] App tab regained visibility. Verifying channel health...');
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
            } catch (e) {}
            this.handleRealtimeDisconnected();
            this.triggerLog('INFO', 'Realtime channel paused after 10m hidden tab inactivity.');
          }
        }, this.IDLE_PAUSE_MS);
      }
    });
  }

  private establishGlobalChannel(force = false) {
    if (!this.client || !this.isConfigured) return;

    // If Supabase project is restricted (e.g. exceed_egress_quota), WebSocket handshake will fail with transport failure
    if (isQuotaRestrictionActive()) {
      if (this.connectionStatus !== 'DISCONNECTED') {
        this.connectionStatus = 'DISCONNECTED';
      }
      return;
    }

    if (!force && (this.connectionStatus === 'CONNECTED' || this.connectionStatus === 'CONNECTING')) {
      return; // DO NOTHING IF ALREADY CONNECTED OR CONNECTING
    }

    this.connectionStatus = 'CONNECTING';
    this.triggerLog('INFO', 'Websocket status changed to CONNECTING');

    this.clearRetryTimeout();
    this.clearWatchdogTimeout();

    // Watchdog: If subscription gets stuck in CONNECTING state for > 15s, reset and retry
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
        } catch (e) {}
      }

      const channel = this.client.channel('db-global-realtime');
      this.globalChannel = channel;

      // R20.4: Guard & warn if activeChannels > 1 per tab (Supabase Realtime Free tier max 200 connections)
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
          } catch (egressErr) {}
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
            } catch (egressErr) {}
            this.dispatchLocalEvent(msg.table, {
              eventType: msg.eventType || 'UPDATE',
              new: msg.data,
              old: msg.data,
              fromRealtimeBroadcast: true
            });
          }
        })
        .subscribe((status: string, err?: any) => {
          // Ignore status events for stale or replaced channels to prevent race conditions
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
              markQuotaExceeded(errStr || 'transport failure');
            }

            if (this.connectionStatus === 'CONNECTED') {
              this.droppedSubscriptions++;
              this.triggerLog('WARNING', `Websocket channel dropped: ${status}.`);
            }
            this.handleRealtimeDisconnected();
            this.scheduleReconnect();
          }
        });
    } catch (err: any) {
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
      return; // DO NOTHING
    }
    if (isQuotaRestrictionActive()) {
      return; // Stop reconnect loop if Supabase egress quota is restricted
    }
    
    if (this.retryCount >= 3) {
      // Pause aggressive retries to prevent console spam when remote WebSocket transport is down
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
    // Exponential backoff with jitter (1s, 1.5s, 2.25s, ... capped at 15s)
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
    console.log('[REALTIME MANAGER] Realtime connection fully established.');
    this.connectionStatus = 'CONNECTED';
    try {
      egressGuard.setRealtimeStatus('CONNECTED');
    } catch (e) {}
    this.triggerLog('INFO', 'Websocket status changed to CONNECTED');
  }

  private handleRealtimeDisconnected() {
    if (this.connectionStatus === 'DISCONNECTED') return;
    console.warn('[REALTIME MANAGER] Realtime connection lost.');
    this.connectionStatus = 'DISCONNECTED';
    try {
      egressGuard.setRealtimeStatus('DISCONNECTED');
    } catch (e) {}
    this.triggerLog('WARNING', 'Websocket status changed to DISCONNECTED');
  }

  public cleanupAll() {
    this.clearRetryTimeout();
    this.clearWatchdogTimeout();
    this.retryCount = 0;

    if (this.globalChannel && this.client) {
      try {
        this.client.removeChannel(this.globalChannel).catch((err: any) => {
          console.warn('[REALTIME MANAGER] Safe channel remove warning:', err);
        });
      } catch (e) {
        console.warn('[REALTIME MANAGER] Error cleaning up global channel:', e);
      }
      this.globalChannel = null;
    }
    
    this.listeners.clear();
    try {
      egressGuard.setRealtimeStatus('DISCONNECTED');
    } catch (e) {}
  }

  private warnedUnlistedTables = new Set<string>();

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

  public subscribe(tableName: string, criteria: any, callback: RealtimeCallback): () => void {
    if (!REALTIME_TABLES.includes(tableName) && !this.warnedUnlistedTables.has(tableName)) {
      this.warnedUnlistedTables.add(tableName);
      console.warn(`[REALTIME MANAGER] Table "${tableName}" is not in REALTIME_TABLES allowlist.`);
    }
    if (!this.listeners.has(tableName)) {
      this.listeners.set(tableName, new Set());
    }
    const tableListeners = this.listeners.get(tableName)!;
    
    if (tableListeners.has(callback)) {
      console.log(`[REALTIME MANAGER] Callback already registered for table: ${tableName}. Reusing.`);
      return () => {
        const currentListeners = this.listeners.get(tableName);
        if (currentListeners) {
          currentListeners.delete(callback);
          try {
            egressGuard.updateTableListenerCount(tableName, currentListeners.size);
          } catch (e) {}
          if (currentListeners.size === 0) {
            this.listeners.delete(tableName);
          }
        }
      };
    }

    tableListeners.add(callback);
    try {
      egressGuard.updateTableListenerCount(tableName, tableListeners.size);
    } catch (e) {}

    console.log(`[REALTIME MANAGER] Centralized subscription registered for table: ${tableName}. Total listeners: ${tableListeners.size}`);

    this.subscriptionHistory.unshift({
      timestamp: new Date().toLocaleTimeString(),
      type: 'SUBSCRIBE',
      table: tableName
    });
    if (this.subscriptionHistory.length > 50) this.subscriptionHistory.pop();

    this.triggerLog('DEBUG', `Subscribed to table: ${tableName}. Total listeners: ${tableListeners.size}`);

    return () => {
      const currentListeners = this.listeners.get(tableName);
      if (currentListeners) {
        currentListeners.delete(callback);
        try {
          egressGuard.updateTableListenerCount(tableName, currentListeners.size);
        } catch (e) {}
        console.log(`[REALTIME MANAGER] Centralized subscription unregistered for table: ${tableName}. Remaining listeners: ${currentListeners.size}`);
        
        this.subscriptionHistory.unshift({
          timestamp: new Date().toLocaleTimeString(),
          type: 'UNSUBSCRIBE',
          table: tableName
        });
        if (this.subscriptionHistory.length > 50) this.subscriptionHistory.pop();

        this.triggerLog('DEBUG', `Unsubscribed from table: ${tableName}. Remaining listeners: ${currentListeners?.size || 0}`);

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

export const realtimeManager = new SupabaseRealtimeManager();

export function notifyRealtimeMutation(table: string, eventType: 'INSERT' | 'UPDATE' | 'DELETE' = 'UPDATE', data?: any) {
  try {
    invalidateMemoryCache(table);
    realtimeManager.broadcastMutation(table, eventType, data);
  } catch (e) {
    console.warn('[RealtimeMutation] Broadcast failed:', e);
  }
}

export function initializeSupabaseRealtime() {
  realtimeManager.init(supabase, isSupabaseConfigured);
}

// Call on startup if configured
if (isSupabaseConfigured) {
  initializeSupabaseRealtime();
}

export function getIsSupabaseConfigured(): boolean {
  return isSupabaseConfigured;
}

export function getSupabaseClient() {
  return supabase;
}

const normalizeUrl = (u: string) => (u || '').trim().replace(/\/$/, '').toLowerCase();
const normalizeKey = (k: string) => (k || '').trim();

export function configureSupabaseDynamically(url: string, key: string) {
  if (url && key && url !== 'undefined' && key !== 'undefined') {
    const normUrl = normalizeUrl(url);
    const normKey = normalizeKey(key);
    const normActiveUrl = normalizeUrl(activeSupabaseUrl);
    const normActiveKey = normalizeKey(activeSupabaseAnonKey);

    if (supabase && normUrl === normActiveUrl && normKey === normActiveKey) {
      console.log('[SUPABASE] Already configured with identical credentials. Reusing singleton client to prevent multiple GoTrueClient warnings.');
      return true;
    }

    activeSupabaseUrl = url;
    activeSupabaseAnonKey = key;
    isSupabaseConfigured = true;
    supabase = createClient(url, key, {
      ...SUPABASE_CLIENT_OPTIONS,
      auth: {
        ...SUPABASE_CLIENT_OPTIONS.auth,
        autoRefreshToken: true
      }
    });
    console.log('[SUPABASE] Configured dynamically from server runtime environment!');
    
    // Re-initialize realtime subscriptions with the new client
    initializeSupabaseRealtime();
    return true;
  }
  return false;
}

const tableSchemas: Record<string, string[]> = {
  profiles: [
    'id', 'full_name', 'whatsapp', 'role', 'created_at'
  ],
  properties: [
    'id', 'name', 'address', 'price', 'type', 'total_rooms', 'available_rooms',
    'facilities', 'image_url', 'images', 'lat', 'lng', 'created_at', 'description',
    'additional_rules', 'policies', 'terms', 'regulations'
  ],
  rooms: [
    'id', 'property_id', 'room_number', 'room_type', 'price', 'size_sqm', 'floor',
    'status', 'current_tenant_name', 'facilities', 'image_url', 'images',
    'discount_percent', 'discount_until', 'is_daily_enabled', 'daily_price',
    'hold_expires_at', 'hold_by_booking_id', 'is_airbnb_enabled', 'airbnb_url', 'created_at'
  ],
  tenants: [
    'id', 'user_id', 'full_name', 'phone', 'email', 'job', 'avatar_initials',
    'avatar_color', 'property_id', 'room_number', 'start_date', 'duration_months',
    'payment_status', 'emergency_contact', 'created_at', 'status', 'nik',
    'identity_type', 'identity_number', 'ktp_image', 'birth_place', 'birth_date',
    'religion', 'religion_other', 'origin_city', 'work_or_study_place',
    'parent_guardian_name', 'parent_guardian_phone', 'vehicle_plate_number',
    'is_married', 'marriage_certificate_url', 'spouse_name', 'spouse_nik', 'spouse_phone', 'spouse_relation'
  ],
  bookings: [
    'id', 'tenant_name', 'phone', 'email', 'property_id', 'room_number', 'duration_months',
    'total_price', 'rent_price', 'pbjt', 'deposit_amount', 'payment_method', 'status',
    'booking_date', 'user_id', 'room_id', 'midtrans_order_id', 'booking_type',
    'duration_days', 'check_in_date', 'check_out_date', 'nik', 'ktp_image', 'is_dp',
    'dp_amount', 'coupon_code', 'discount_amount', 'is_for_other', 'occupant_name',
    'occupant_phone', 'occupant_email', 'occupant_nik', 'occupant_ktp_image',
    'occupant_identity_type', 'occupant_identity_number', 'occupant_birth_place',
    'occupant_birth_date', 'occupant_religion', 'occupant_religion_other',
    'occupant_origin_city', 'occupant_job', 'occupant_work_or_study_place',
    'occupant_parent_guardian_name', 'occupant_parent_guardian_phone', 'occupant_vehicle_plate_number',
    'is_occupant_verified', 'occupant_arrival_status', 'signature_url',
    'hold_expires_at', 'owner_signature_url', 'owner_signed_at', 'owner_signer_name', 'owner_notes', 'created_at',
    'is_married', 'marriage_certificate_url', 'spouse_name', 'spouse_nik', 'spouse_phone', 'spouse_relation'
  ],
  payments: [
    'id', 'tenant_name', 'property_id', 'amount', 'method', 'status', 'payment_date',
    'midtrans_order_id', 'transaction_id', 'settlement_time', 'created_at'
  ],
  maintenance: [
    'id', 'title', 'property_id', 'room', 'priority', 'cost', 'tech', 'desc_field',
    'status', 'date', 'reported_by', 'created_at'
  ],
  users: [
    'id', 'full_name', 'email', 'role', 'role_id', 'access', 'last_login', 'active', 'created_at', 'property_id'
  ],
  activity_logs: [
    'id', 'time', 'admin_name', 'action', 'detail', 'ip_address', 'created_at'
  ],
  sent_emails: [
    'id', 'to', 'subject', 'body', 'sent_at', 'created_at', 'recipient', 'status', 'error_message'
  ],
  surveys: [
    'id', 'reservation_number', 'tenant_name', 'nik', 'email', 'phone', 'address', 'job',
    'ktp_url', 'selfie_url', 'planned_move_in_date', 'property_id', 'room_number',
    'survey_date', 'survey_time_slot', 'status', 'dp_amount', 'invoice_id', 'payment_method',
    'pelunasan_deadline_days', 'pelunasan_deadline_date', 'signature_url', 'created_at'
  ],
  accounts: [
    'id', 'name', 'type', 'balance', 'created_at', 'category'
  ],
  financial_transactions: [
    'id', 'transaction_no', 'transaction_date', 'date', 'category', 'description', 'amount',
    'type', 'status', 'debit_account_id', 'credit_account_id', 'reference_type', 'reference_id',
    'created_by', 'created_at', 'property_id'
  ],
  journal_entries: [
    'id', 'journal_no', 'transaction_id', 'account_id', 'debit', 'credit', 'created_at'
  ],
  ledger_entries: [
    'id', 'account_id', 'journal_id', 'debit', 'credit', 'balance', 'created_at'
  ],
  financial_audit_logs: [
    'id', 'user_id', 'action', 'old_value', 'new_value', 'created_at'
  ],
  settings: [
    'id', 'booking_rules', 'survey_rules', 'standard_facilities', 'why_choose_us', 'faqs', 'owner_signature_url', 'updated_at'
  ],
  coupons: [
    'id', 'code', 'discount_type', 'discount_value', 'min_duration_months', 'min_duration_days',
    'max_discount_amount', 'is_active', 'description', 'created_at'
  ],
  petty_cash_requests: [
    'id', 'applicant', 'amount', 'purpose', 'status', 'date', 'created_at', 'property_id'
  ],
  fixed_assets: [
    'id', 'name', 'cost', 'life_years', 'residual', 'depr_rate', 'accum_depr',
    'maintenance_interval_months', 'last_maintenance_date', 'next_maintenance_date',
    'maintenance_notes', 'condition', 'category', 'location', 'created_at', 'property_id',
    'last_repair_cost'
  ],
  budgets: [
    'id', 'category', 'limit_amount', 'spent', 'created_at', 'property_id'
  ],
  vendors: [
    'id', 'name', 'phone', 'category', 'created_at'
  ],
  purchase_orders: [
    'id', 'vendor', 'items', 'amount', 'status', 'date', 'created_at', 'property_id'
  ],
  inventory_items: [
    'id', 'name', 'stock', 'unit', 'min_stock', 'category', 'created_at', 'property_id'
  ],
  bank_statement_items: [
    'id', 'date', 'desc', 'amount', 'type', 'matched', 'matched_ref', 'created_at'
  ],
  facilities: [
    'id', 'name', 'icon', 'category', 'description', 'created_at'
  ],
  property_facilities: [
    'property_id', 'facility_id', 'created_at'
  ],
  room_facilities: [
    'room_id', 'facility_id', 'created_at'
  ],
  webhook_events: [
    'id', 'provider', 'event_id', 'order_id', 'transaction_id', 'status', 'payload', 'processed_at', 'created_at'
  ],
  contract_extensions: [
    'id', 'tenant_id', 'tenant_name', 'property_id', 'property_name', 'room_number',
    'old_start_date', 'old_duration_months', 'extension_months', 'monthly_rate',
    'total_amount', 'payment_method', 'status', 'midtrans_order_id', 'invoice_id', 'notes',
    'created_at', 'paid_at'
  ],
  midtrans_clearing_transactions: [
    'id', 'payment_id', 'booking_id', 'survey_id', 'contract_extension_id', 'midtrans_order_id',
    'midtrans_transaction_id', 'gross_amount', 'fee_amount', 'net_amount', 'reconciled_amount',
    'outstanding_amount', 'clearing_status', 'property_id', 'tenant_name', 'settled_at', 'created_at'
  ],
  bank_reconciliation_matches: [
    'id', 'bank_statement_id', 'clearing_transaction_id', 'matched_amount', 'fee_amount',
    'difference_amount', 'adjustment_category', 'status', 'notes', 'created_by', 'property_id', 'created_at'
  ],
  nearby_amenities: [
    'id', 'property_id', 'name', 'category', 'distance_meters',
    'walking_minutes', 'driving_minutes', 'lat', 'lng', 'address',
    'icon_name', 'description', 'is_active', 'created_at', 'updated_at'
  ],
  failed_ledger_postings: [
    'id', 'transaction_no', 'reference_type', 'reference_id', 'amount', 'debit_account_id',
    'credit_account_id', 'property_id', 'created_by', 'error_message', 'status', 'resolved_at',
    'resolved_by', 'created_at', 'updated_at'
  ]
};

export async function safeSupabaseUpsert(table: string, payload: any, id?: any) {
  if (!isSupabaseConfigured) return { error: new Error('Supabase not configured') };
  let activePayload = { ...payload };

  // Database Constraint Shield: Enforce remote DB CHECK constraints strictly to prevent SQL errors
  if (table === 'rooms') {
    const roomMetaTags: string[] = [];
    if (activePayload.room_type) {
      const rawRoomType = String(activePayload.room_type).trim();
      if (rawRoomType === 'Premium Plus' || rawRoomType === 'Premium+' || rawRoomType === 'VVIPSuite' || rawRoomType === 'VVIP Suite') {
        activePayload.room_type = 'Premium';
        roomMetaTags.push('__ROOM_TYPE:Premium Plus__');
      } else {
        const allowedRoomTypes = ['Standard', 'Deluxe', 'Premium'];
        activePayload.room_type = allowedRoomTypes.includes(rawRoomType) ? rawRoomType : 'Premium';
      }
    }
    if (activePayload.is_airbnb_enabled) {
      roomMetaTags.push('__AIRBNB_ENABLED:true__');
    }
    if (activePayload.airbnb_url && String(activePayload.airbnb_url).trim()) {
      roomMetaTags.push(`__AIRBNB_URL:${String(activePayload.airbnb_url).trim()}__`);
    }
    if (activePayload.room_type || activePayload.is_airbnb_enabled !== undefined || activePayload.airbnb_url !== undefined) {
      activePayload.facilities = roomMetaTags;
    }
    delete activePayload.is_airbnb_enabled;
    delete activePayload.airbnb_url;

    if (activePayload.status) {
      const allowedStatuses = ['available', 'occupied', 'maintenance', 'reserved'];
      if (!allowedStatuses.includes(activePayload.status)) {
        activePayload.status = 'available';
      }
    }
  }

  if (table === 'properties') {
    if (activePayload.type) {
      const allowedTypes = ['putra', 'putri', 'campur'];
      if (!allowedTypes.includes(activePayload.type)) {
        activePayload.type = 'campur';
      }
    }
    // Handle deposit_amount & Airbnb metadata: preserve in terms and remove columns to avoid schema mismatch
    let termsStr = activePayload.terms || '';
    if (activePayload.deposit_amount !== undefined) {
      if (activePayload.deposit_amount !== null) {
        if (termsStr.includes('[DEPOSIT:')) {
          termsStr = termsStr.replace(/\[DEPOSIT:\d+\]/, `[DEPOSIT:${activePayload.deposit_amount}]`);
        } else {
          termsStr = termsStr ? `${termsStr}\n[DEPOSIT:${activePayload.deposit_amount}]` : `[DEPOSIT:${activePayload.deposit_amount}]`;
        }
      }
      delete activePayload.deposit_amount;
    }
    if (activePayload.is_airbnb_enabled !== undefined) {
      const enabledVal = activePayload.is_airbnb_enabled ? 'true' : 'false';
      if (termsStr.includes('[AIRBNB_ENABLED:')) {
        termsStr = termsStr.replace(/\[AIRBNB_ENABLED:(true|false)\]/, `[AIRBNB_ENABLED:${enabledVal}]`);
      } else if (activePayload.is_airbnb_enabled) {
        termsStr = termsStr ? `${termsStr}\n[AIRBNB_ENABLED:true]` : `[AIRBNB_ENABLED:true]`;
      }
      delete activePayload.is_airbnb_enabled;
    }
    if (activePayload.airbnb_url !== undefined) {
      const cleanUrl = String(activePayload.airbnb_url || '').trim();
      if (termsStr.includes('[AIRBNB_URL:')) {
        if (cleanUrl) {
          termsStr = termsStr.replace(/\[AIRBNB_URL:[^\]]*\]/, `[AIRBNB_URL:${cleanUrl}]`);
        } else {
          termsStr = termsStr.replace(/\n?\[AIRBNB_URL:[^\]]*\]/g, '');
        }
      } else if (cleanUrl) {
        termsStr = termsStr ? `${termsStr}\n[AIRBNB_URL:${cleanUrl}]` : `[AIRBNB_URL:${cleanUrl}]`;
      }
      delete activePayload.airbnb_url;
    }
    if (termsStr !== (activePayload.terms || '')) {
      activePayload.terms = termsStr;
    }
  }

  if (table === 'tenants' && activePayload.payment_status) {
    const allowed = ['paid', 'pending', 'overdue'];
    if (!allowed.includes(activePayload.payment_status)) {
      activePayload.payment_status = 'pending';
    }
  }

  if (table === 'bookings') {
    if (activePayload.status) {
      const allowed = ['pending', 'approved', 'rejected', 'checkout'];
      if (!allowed.includes(activePayload.status)) {
        activePayload.status = 'pending';
      }
    }
    if (activePayload.booking_type) {
      const allowed = ['monthly', 'daily'];
      if (!allowed.includes(activePayload.booking_type)) {
        activePayload.booking_type = 'monthly';
      }
    }
  }

  if (table === 'payments' && activePayload.status) {
    const allowed = ['paid', 'pending', 'overdue'];
    if (!allowed.includes(activePayload.status)) {
      activePayload.status = 'pending';
    }
  }

  if (table === 'maintenance') {
    if (activePayload.priority) {
      const allowed = ['Normal', 'High', 'Critical'];
      if (!allowed.includes(activePayload.priority)) {
        activePayload.priority = 'Normal';
      }
    }
    if (activePayload.status) {
      const allowed = ['open', 'in-progress', 'completed'];
      if (!allowed.includes(activePayload.status)) {
        activePayload.status = 'open';
      }
    }
  }

  if (table === 'users' && activePayload.role) {
    if (activePayload.role === 'anak owner') {
      activePayload.role = 'anak_owner';
    }
    const allowed = ['super', 'admin', 'staff', 'finance', 'owner', 'super_admin', 'anak_owner', 'user'];
    if (!allowed.includes(activePayload.role)) {
      activePayload.role = 'user';
    }
  }

  if (table === 'profiles' && activePayload.role) {
    if (activePayload.role === 'anak owner') {
      activePayload.role = 'anak_owner';
    }
    const allowed = ['user', 'admin', 'super_admin', 'owner', 'anak_owner', 'finance', 'staff'];
    if (!allowed.includes(activePayload.role)) {
      activePayload.role = 'user';
    }
  }

  if (table === 'surveys' && activePayload.status) {
    const allowed = ['pending_payment', 'survey_confirmed', 'no_show', 'survey_completed', 'paid_full', 'expired'];
    if (!allowed.includes(activePayload.status)) {
      activePayload.status = 'pending_payment';
    }
  }

  if (table === 'accounts' && activePayload.type) {
    const allowed = ['asset', 'liability', 'equity', 'revenue', 'expense'];
    if (!allowed.includes(activePayload.type)) {
      activePayload.type = 'asset';
    }
  }

  if (table === 'financial_transactions' && activePayload.type) {
    const allowed = ['income', 'expense', 'dp_booking', 'reclassification', 'transfer', 'liability_refund', 'expense_reversal', 'deposit'];
    if (!allowed.includes(activePayload.type)) {
      activePayload.type = 'expense';
    }
  }

  if (table === 'coupons' && activePayload.discount_type) {
    const allowed = ['percentage', 'fixed'];
    if (!allowed.includes(activePayload.discount_type)) {
      activePayload.discount_type = 'percentage';
    }
  }

  if (table === 'nearby_amenities' && activePayload.category) {
    const allowed = ['transit', 'education', 'healthcare', 'shopping', 'dining', 'worship', 'lifestyle'];
    const cat = String(activePayload.category).toLowerCase().trim();
    activePayload.category = allowed.includes(cat) ? cat : 'transit';
  }

  // Inspect payload size to alert against base64 bloating
  const inspection = inspectPayloadForBase64(activePayload);
  if (inspection.isBloated) {
    console.warn(`[EGRESS GUARD] Large payload warning on table '${table}':`, inspection.warnings.join(' | '));
  }

  // Early Schema Validation
  const allowedCols = tableSchemas[table];
  if (allowedCols) {
    const payloadKeys = Object.keys(activePayload);
    const invalidKeys = payloadKeys.filter(k => !allowedCols.includes(k));
    if (invalidKeys.length > 0) {
      invalidKeys.forEach(k => delete activePayload[k]);
    }
  }

  // Route admin/operational tables through secure server-side CRUD endpoint first so RLS never silently drops updates
  const SERVER_CRUD_TABLES = [
    'tenants', 'maintenance', 'petty_cash_requests', 'fixed_assets', 'coupons',
    'facilities', 'budgets', 'vendors', 'purchase_orders', 'inventory_items',
    'bank_statement_items', 'activity_logs', 'payments', 'accounts'
  ];

  if (SERVER_CRUD_TABLES.includes(table)) {
    const srvRes = await serverCrudSave(table, activePayload, id);
    if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
      return srvRes;
    }
  }

  try {
    let result: any;
    if (id !== undefined && id !== null) {
      result = await supabase.from(table).update(activePayload).eq('id', id).select();
      let updateRetries = 0;
      while (result.error && result.error.message?.includes('Could not find the') && updateRetries < 10) {
        const match = result.error.message.match(/Could not find the '([^']+)' column/);
        if (match && match[1]) {
          const badCol = match[1];
          console.warn(`[SUPABASE SHIELD] Column '${badCol}' missing in remote '${table}' table. Stripping and retrying update...`);
          delete activePayload[badCol];
          result = await supabase.from(table).update(activePayload).eq('id', id).select();
          updateRetries++;
        } else {
          break;
        }
      }
      if (!result.data || result.data.length === 0) {
        // Fallback: if update affected 0 rows, the row with this ID doesn't exist yet (e.g. settings ID 1). Insert it.
        result = await supabase.from(table).insert({ ...activePayload, id }).select();
        let fallbackInsertRetries = 0;
        while (result.error && result.error.message?.includes('Could not find the') && fallbackInsertRetries < 10) {
          const match = result.error.message.match(/Could not find the '([^']+)' column/);
          if (match && match[1]) {
            const badCol = match[1];
            console.warn(`[SUPABASE SHIELD] Column '${badCol}' missing in remote '${table}' table. Stripping and retrying insert...`);
            delete activePayload[badCol];
            result = await supabase.from(table).insert({ ...activePayload, id }).select();
            fallbackInsertRetries++;
          } else {
            break;
          }
        }
      }
      // If RLS blocked client-side anon update on admin tables, proxy through secure server admin endpoint
      if (result.error && (result.error.code === '42501' || result.error.message?.includes('row-level security') || result.error.code === '23505')) {
        if (table === 'rooms') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/rooms/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('rooms', id ? 'UPDATE' : 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for rooms update:', serverErr);
          }
        } else if (table === 'properties') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/properties/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('properties', id ? 'UPDATE' : 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for properties update:', serverErr);
          }
        } else if (table === 'settings') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/settings/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('settings', id ? 'UPDATE' : 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for settings update:', serverErr);
          }
        } else if (table === 'users') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/users/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('users', 'UPDATE', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for users update:', serverErr);
          }
        } else if (table === 'bookings' || table === 'surveys') {
          try {
            const headers = await getAuthHeaders();
            const endpoint = table === 'bookings' ? '/api/bookings/save' : '/api/surveys/save';
            const apiRes = await fetch(endpoint, {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation(table, 'UPDATE', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn(`[safeSupabaseUpsert] Server fallback notice for ${table} update:`, serverErr);
          }
        } else {
          const srvRes = await serverCrudSave(table, activePayload, id);
          if (!srvRes.error && srvRes.data) return srvRes;
        }
      }
      if (result && !result.error && result.data && result.data.length > 0) {
        notifyRealtimeMutation(table, 'UPDATE', result.data[0]);
      }
      return result;
    } else {
      // Database Constraint Guard: users table id cannot be null
      if (table === 'users' && !activePayload.id) {
        if (typeof crypto !== 'undefined' && crypto.randomUUID) {
          activePayload.id = crypto.randomUUID();
        } else {
          activePayload.id = `usr-${Date.now()}`;
        }
      }
      result = await supabase.from(table).insert(activePayload).select();
      let insertRetries = 0;
      while (result.error && result.error.message?.includes('Could not find the') && insertRetries < 10) {
        const match = result.error.message.match(/Could not find the '([^']+)' column/);
        if (match && match[1]) {
          const badCol = match[1];
          console.warn(`[SUPABASE SHIELD] Column '${badCol}' missing in remote '${table}' table. Stripping and retrying insert...`);
          delete activePayload[badCol];
          result = await supabase.from(table).insert(activePayload).select();
          insertRetries++;
        } else {
          break;
        }
      }
      if (
        (result.error && (result.error.code === '42501' || result.error.message?.includes('row-level security'))) ||
        ((table === 'bookings' || table === 'surveys') && (!result.data || result.data.length === 0))
      ) {
        if (table === 'rooms') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/rooms/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('rooms', 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for rooms:', serverErr);
          }
        } else if (table === 'properties') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/properties/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('properties', 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for properties:', serverErr);
          }
        } else if (table === 'settings') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/settings/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('settings', 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for settings:', serverErr);
          }
        } else if (table === 'users') {
          try {
            const headers = await getAuthHeaders();
            const apiRes = await fetch('/api/admin/users/save', {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify({ ...activePayload, id: activePayload.id })
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation('users', 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn('[safeSupabaseUpsert] Server fallback notice for users insert:', serverErr);
          }
        } else if (table === 'bookings' || table === 'surveys') {
          try {
            const headers = await getAuthHeaders();
            const endpoint = table === 'bookings' ? '/api/bookings/save' : '/api/surveys/save';
            const apiRes = await fetch(endpoint, {
              method: 'POST',
              headers,
              credentials: 'include',
              body: JSON.stringify(activePayload)
            });
            if (apiRes.ok) {
              const json = await apiRes.json();
              if (json.success && json.data) {
                notifyRealtimeMutation(table, 'INSERT', json.data);
                return { data: [json.data], error: null };
              }
            }
          } catch (serverErr) {
            console.warn(`[safeSupabaseUpsert] Server fallback notice for ${table} insert:`, serverErr);
          }
        } else {
          const srvRes = await serverCrudSave(table, activePayload, id);
          if (!srvRes.error && srvRes.data) return srvRes;
        }
      }
      if (result && !result.error && result.data && result.data.length > 0) {
        notifyRealtimeMutation(table, 'INSERT', result.data[0]);
      }
      return result;
    }
  } catch (err: any) {
    console.error(`safeSupabaseUpsert exception in ${table}:`, err);
    return { error: err };
  }
}

export async function serverCrudSave(table: string, payload: any, id?: any): Promise<{ data: any[] | null; error: any }> {
  try {
    const headers = await getAuthHeaders();
    const bodyObj = id !== undefined && id !== null ? { ...payload, id } : { ...payload };
    const apiRes = await fetch(`/api/admin/crud/${table}`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(bodyObj)
    });
    if (apiRes.ok) {
      const json = await apiRes.json();
      if (json.success && json.data) {
        const rows = Array.isArray(json.data) ? json.data : [json.data];
        notifyRealtimeMutation(table, id ? 'UPDATE' : 'INSERT', rows[0]);
        return { data: rows, error: null };
      }
    }
  } catch (err) {
    // Fallback to client
  }
  return { data: null, error: new Error('Server CRUD fallback') };
}

export async function serverCrudDelete(table: string, id: string | number): Promise<boolean> {
  try {
    const headers = await getAuthHeaders();
    const apiRes = await fetch(`/api/admin/crud/${table}/${encodeURIComponent(String(id))}`, {
      method: 'DELETE',
      headers,
      credentials: 'include'
    });
    if (apiRes.ok) {
      const json = await apiRes.json();
      if (json.success) {
        notifyRealtimeMutation(table, 'DELETE', { id });
        return true;
      }
    } else if (apiRes.status === 403) {
      const errJson = await apiRes.json().catch(() => ({}));
      throw new Error(errJson.error || 'Akses ditolak untuk menghapus data ini.');
    }
  } catch (err: any) {
    if (err?.message?.includes('Akses ditolak')) throw err;
  }
  return false;
}

export function logSupabaseError(context: string, error: any, isException = false) {
  const rawMsg = typeof error === 'string' ? error : (error?.message || error?.details || error?.error_description || JSON.stringify(error || ''));
  const errMsg = rawMsg.toLowerCase();

  const isQuotaOrRestricted = 
    errMsg.includes('exceed_egress_quota') ||
    errMsg.includes('egress_quota') ||
    errMsg.includes('egress') ||
    errMsg.includes('restricted due to') ||
    errMsg.includes('restricted') ||
    errMsg.includes('spend caps') ||
    errMsg.includes('upgrade their plan') ||
    errMsg.includes('violat') ||
    errMsg.includes('quota') ||
    errMsg.includes('429') ||
    errMsg.includes('too many requests') ||
    errMsg.includes('failed to fetch') ||
    errMsg.includes('networkerror') ||
    errMsg.includes('load failed') ||
    errMsg.includes('fetch failed');

  if (isQuotaOrRestricted) {
    markQuotaExceeded(rawMsg);
    console.log(`[SUPABASE NOTICE] [${context}] Egress quota exceeded / service restricted / network offline. Resilient recovery active.`);
    return;
  }

  if (
    error?.code === 'PGRST205' || 
    error?.code === '42501' || 
    errMsg.includes('could not find the table') || 
    errMsg.includes('schema cache') ||
    errMsg.includes('permission denied') ||
    errMsg.includes('failed to fetch') ||
    errMsg.includes('networkerror') ||
    errMsg.includes('load failed') ||
    errMsg.includes('aborterror') ||
    errMsg.includes('fetch failed')
  ) {
    console.log(`[SUPABASE NOTICE] [${context}] Resilient recovery active (Network/CORS/Permission): ${rawMsg}`);
    return;
  }
  console.warn(`[SUPABASE NOTICE] [${context}] Database query notice:`, rawMsg);
}

export async function fetchTableWithFallback<T>(
  tableName: string,
  options?: { limit?: number; offset?: number; orderCol?: string; orderAsc?: boolean; columns?: string | readonly string[]; isManual?: boolean }
): Promise<T[]> {
  const limit = resolveLimit(tableName, options?.limit);
  const offset = resolveOffset(options?.offset);
  const orderCol = options?.orderCol || (tableName === 'bookings' || tableName === 'surveys' ? 'created_at' : 'id');
  const orderAsc = options?.orderAsc ?? false;
  const { selectExpr, columnsParam } = sanitizeColumns(tableName, options?.columns, tableSchemas);
  const cacheKey = getScopedCacheKey(tableName);
  const dedupeKey = `${tableName}:${limit}:${offset}:${orderCol}:${orderAsc}:${columnsParam || '*'}`;

  return dedupeInflight<T[]>(dedupeKey, async () => {
    const getCachedData = (): T[] => {
      const mem = getLastKnownMemoryCache<T[]>(dedupeKey);
      if (Array.isArray(mem) && mem.length > 0) return mem;
      try {
        if (typeof window !== 'undefined') {
          const raw = localStorage.getItem(cacheKey);
          if (raw) return JSON.parse(raw);
        }
      } catch (e) {}
      return [];
    };

    const budgetStatus = queryBudget.check(tableName, { isManual: Boolean(options?.isManual) });
    if (!budgetStatus.allowed) {
      console.warn(`[QUERY BUDGET] Fetch rate limit active for table "${tableName}": ${budgetStatus.reason}. Returning cached snapshot.`);
      return getCachedData();
    }

    const setCachedData = (items: T[]) => {
      try {
        if (typeof window !== 'undefined' && items && items.length > 0 && !columnsParam) {
          localStorage.setItem(cacheKey, JSON.stringify(items));
        }
      } catch (e) {}
    };

    // 1. Direct Supabase query if configured and not under quota restriction
    if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select(selectExpr)
          .order(orderCol, { ascending: orderAsc })
          .range(offset, offset + limit - 1);

        if (!error && data) {
          queryBudget.recordRequest(tableName, data.length);
          egressGuard.measureAndRecord(tableName, data, 'supabase');
          setCachedData(data as unknown as T[]);
          return data as unknown as T[];
        }
        if (error) {
          logSupabaseError(`fetchTableWithFallback:${tableName}`, error);
        }
      } catch (err: any) {
        logSupabaseError(`fetchTableWithFallback:${tableName}`, err, true);
      }
    }

    // 2. Server API fallback (/api/bookings or /api/data/:table)
    try {
      const colQuery = columnsParam ? `&columns=${encodeURIComponent(columnsParam)}` : '';
      const headers = await getAuthHeaders();
      const endpoint = tableName === 'bookings' 
        ? `/api/bookings?limit=${limit}&offset=${offset}${colQuery}`
        : `/api/data/${tableName}?limit=${limit}&offset=${offset}&order_col=${orderCol}&order_asc=${orderAsc}${colQuery}`;
      const resp = await fetch(endpoint, { headers, credentials: 'include' });
      if (resp.ok) {
        const json = await resp.json();
        if (json.success && Array.isArray(json.data)) {
          queryBudget.recordRequest(tableName, json.data.length);
          egressGuard.measureAndRecord(tableName, json.data, 'rest-fallback');
          return json.data as T[];
        }
      }
    } catch (apiErr: any) {
      console.warn(`[DATA FALLBACK] /api/data/${tableName} failed:`, apiErr?.message || apiErr);
    }

    return [];
  });
}

// =========================================================================
// PRODUCTION-GRADE SUPABASE DATA REPOSITORY INTERFACE
// =========================================================================

export function inferFacilityIcon(name: string, providedIcon?: string): string {
  if (providedIcon && typeof providedIcon === 'string' && providedIcon.trim() !== '' && providedIcon !== 'Sparkles') {
    return providedIcon.trim();
  }
  const lower = (name || '').toLowerCase();
  if (lower.includes('wifi') || lower.includes('wi-fi') || lower.includes('internet') || lower.includes('biznet')) return 'Wifi';
  if (lower.includes('ac') || lower.includes('pendingin') || lower.includes('air cond')) return 'Wind';
  if (lower.includes('water heater') || lower.includes('pemanas') || lower.includes('air hangat') || lower.includes('listrik') || lower.includes('token')) return 'Zap';
  if (lower.includes('kamar mandi') || lower.includes('shower') || lower.includes('toilet') || lower.includes('wastafel') || lower.includes('air')) return 'Droplet';
  if (lower.includes('cctv') || lower.includes('keamanan') || lower.includes('security') || lower.includes('akses') || lower.includes('24 jam')) return 'Shield';
  if (lower.includes('dapur') || lower.includes('kulkas') || lower.includes('pantry') || lower.includes('dispenser') || lower.includes('makan')) return 'Utensils';
  if (lower.includes('parkir') || lower.includes('motor') || lower.includes('mobil') || lower.includes('garasi')) return 'Car';
  if (lower.includes('tv') || lower.includes('meja') || lower.includes('lemari') || lower.includes('kasur') || lower.includes('springbed')) return 'Tv';
  if (lower.includes('jemur') || lower.includes('laundry') || lower.includes('cuci') || lower.includes('balkon') || lower.includes('rooftop')) return 'Sun';
  return providedIcon || 'Sparkles';
}

export function normalizeFacilityList(rawInput: any, fallbackList: Facility[] = []): Facility[] {
  let rawArray: any[] = [];
  if (Array.isArray(rawInput)) {
    rawArray = rawInput;
  } else if (typeof rawInput === 'string' && rawInput.trim() !== '') {
    try {
      const parsed = JSON.parse(rawInput);
      if (Array.isArray(parsed)) rawArray = parsed;
      else rawArray = rawInput.split(',').map(s => s.trim()).filter(Boolean);
    } catch {
      rawArray = rawInput.split(',').map(s => s.trim()).filter(Boolean);
    }
  }

  const normalized: Facility[] = [];
  const seenNames = new Set<string>();

  rawArray.forEach((item: any, idx: number) => {
    if (item === null || item === undefined) return;
    if (typeof item === 'string' && (item.startsWith('__ROOM_TYPE:') || item.startsWith('__AIRBNB_'))) return;

    if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item.trim()))) {
      const idNum = Number(item);
      const found = DEFAULT_FACILITIES.find(df => df.id === idNum);
      if (found && !seenNames.has(found.name.toLowerCase())) {
        seenNames.add(found.name.toLowerCase());
        normalized.push({ ...found });
      }
      return;
    }

    if (typeof item === 'string') {
      const cleanName = item.trim();
      if (!cleanName) return;
      const lowerName = cleanName.toLowerCase();
      if (seenNames.has(lowerName)) return;
      seenNames.add(lowerName);

      const matchedDefault = DEFAULT_FACILITIES.find(
        df => df.name.toLowerCase() === lowerName || df.name.toLowerCase().includes(lowerName)
      );
      normalized.push({
        id: matchedDefault?.id || 100 + idx,
        name: cleanName,
        icon: inferFacilityIcon(cleanName, matchedDefault?.icon),
        category: matchedDefault?.category || 'general',
        description: matchedDefault?.description || ''
      });
      return;
    }

    if (typeof item === 'object') {
      const target = item.facilities ? item.facilities : item;
      if (!target || typeof target !== 'object') return;
      const rawName = String(target.name || target.title || target.label || '').trim();
      if (!rawName && target.id !== undefined) {
        const foundById = DEFAULT_FACILITIES.find(df => df.id === Number(target.id));
        if (foundById && !seenNames.has(foundById.name.toLowerCase())) {
          seenNames.add(foundById.name.toLowerCase());
          normalized.push({ ...foundById });
        }
        return;
      }
      if (!rawName) return;
      const lowerName = rawName.toLowerCase();
      if (seenNames.has(lowerName)) return;
      seenNames.add(lowerName);

      const matchedDefault = DEFAULT_FACILITIES.find(
        df => df.name.toLowerCase() === lowerName
      );
      normalized.push({
        id: target.id ?? matchedDefault?.id ?? (200 + idx),
        name: rawName,
        icon: inferFacilityIcon(rawName, target.icon || matchedDefault?.icon),
        category: target.category || matchedDefault?.category || 'general',
        description: target.description || target.subtitle || matchedDefault?.description || ''
      });
    }
  });

  if (normalized.length > 0) {
    return normalized;
  }
  return fallbackList;
}

export const database = {
  // --- PROPERTIES ---
  async fetchProperties(options?: { limit?: number; offset?: number }): Promise<Property[]> {
    const limit = resolveLimit('properties', options?.limit);
    const offset = resolveOffset(options?.offset);
    const cacheKey = getScopedCacheKey('properties');
    const dedupeKey = `properties:${limit}:${offset}`;
    const defaultPropertyFacilities = DEFAULT_FACILITIES.slice(0, 8);

    return dedupeInflight<Property[]>(dedupeKey, async () => {
      const getCached = (): Property[] => {
        const mem = getLastKnownMemoryCache<Property[]>(dedupeKey);
        if (Array.isArray(mem) && mem.length > 0) return mem;
        try {
          if (typeof window !== 'undefined') {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed.map((p: any) => ({
                  ...p,
                  facilities: normalizeFacilityList(p.facilities, defaultPropertyFacilities)
                }));
              }
            }
          }
        } catch (e) {}
        return [];
      };

      const setCached = (items: Property[]) => {
        try {
          if (typeof window !== 'undefined' && items && items.length > 0) {
            localStorage.setItem(cacheKey, JSON.stringify(items));
          }
        } catch (e) {}
      };

      const budgetStatus = queryBudget.check('properties');
      if (!budgetStatus.allowed) {
        console.warn(`[QUERY BUDGET] Fetch rate limit active for "properties": ${budgetStatus.reason}. Returning cached snapshot.`);
        return getCached();
      }

      // 1. Direct Supabase query if configured and not under quota restriction
      if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
        try {
          let { data, error } = await supabase
            .from('properties')
            .select(`
              *,
              property_facilities (
                facility_id,
                facilities (
                  id,
                  name,
                  icon,
                  category,
                  description
                )
              )
            `)
            .order('id', { ascending: true })
            .range(offset, offset + limit - 1);

          if (error) {
            console.warn('[fetchProperties] Relational select failed, attempting fallback select:', error.message);
            const fallback = await supabase
              .from('properties')
              .select('*')
              .order('id', { ascending: true })
              .range(offset, offset + limit - 1);
            if (fallback.error) {
              logSupabaseError('fetchProperties', fallback.error);
            } else {
              data = fallback.data;
            }
          }
          
          if (Array.isArray(data)) {
            queryBudget.recordRequest('properties', data.length);
            const mapped = data.map((p: any) => {
              const relationalFacs = normalizeFacilityList(p.property_facilities, []);
              const columnFacs = normalizeFacilityList(p.facilities, []);
              const finalFacilities = relationalFacs.length > 0
                ? relationalFacs
                : (columnFacs.length > 0 ? columnFacs : defaultPropertyFacilities);
              
              let depositVal = p.deposit_amount;
              let isAirbnbEnabled = Boolean(p.is_airbnb_enabled);
              let airbnbUrl: string | null = p.airbnb_url || null;
              let cleanTerms = typeof p.terms === 'string' ? p.terms : '';

              if (cleanTerms) {
                const depMatch = cleanTerms.match(/\[DEPOSIT:(\d+)\]/);
                if ((depositVal === undefined || depositVal === null) && depMatch) {
                  depositVal = Number(depMatch[1]);
                }
                const airbnbEnabledMatch = cleanTerms.match(/\[AIRBNB_ENABLED:(true|false)\]/);
                const airbnbUrlMatch = cleanTerms.match(/\[AIRBNB_URL:([^\]]+)\]/);
                if (airbnbEnabledMatch) {
                  isAirbnbEnabled = airbnbEnabledMatch[1] === 'true';
                } else if (airbnbUrlMatch) {
                  isAirbnbEnabled = true;
                }
                if (airbnbUrlMatch) {
                  airbnbUrl = airbnbUrlMatch[1].trim();
                }
                cleanTerms = cleanTerms
                  .replace(/\n?\[DEPOSIT:\d+\]/g, '')
                  .replace(/\n?\[AIRBNB_ENABLED:(true|false)\]/g, '')
                  .replace(/\n?\[AIRBNB_URL:[^\]]*\]/g, '')
                  .trim();
              }

              const coords = sanitizePropertyCoordinates(p);

              const cleanProperty = { 
                ...p, 
                lat: coords.lat,
                lng: coords.lng,
                terms: cleanTerms,
                facilities: finalFacilities,
                deposit_amount: depositVal ?? 500000,
                is_airbnb_enabled: isAirbnbEnabled,
                airbnb_url: airbnbUrl
              };
              delete cleanProperty.property_facilities;
              return cleanProperty;
            });
            setCached(mapped as Property[]);
            return mapped as Property[];
          }
        } catch (err) {
          logSupabaseError('fetchProperties', err, true);
        }
      }

      // 2. Server API fallback (queries Supabase with Service Role Key)
      try {
        const resp = await fetch(`/api/data/properties?limit=${limit}&offset=${offset}`);
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && Array.isArray(json.data)) {
            const normalizedProps = json.data.map((p: any) => {
              let cleanTerms = typeof p.terms === 'string' ? p.terms : '';
              const airbnbEnabledMatch = cleanTerms.match(/\[AIRBNB_ENABLED:(true|false)\]/);
              const airbnbUrlMatch = cleanTerms.match(/\[AIRBNB_URL:([^\]]+)\]/);
              cleanTerms = cleanTerms
                .replace(/\n?\[DEPOSIT:\d+\]/g, '')
                .replace(/\n?\[AIRBNB_ENABLED:(true|false)\]/g, '')
                .replace(/\n?\[AIRBNB_URL:[^\]]*\]/g, '')
                .trim();
              return {
                ...p,
                terms: cleanTerms,
                is_airbnb_enabled: p.is_airbnb_enabled ?? (airbnbEnabledMatch ? airbnbEnabledMatch[1] === 'true' : Boolean(airbnbUrlMatch)),
                airbnb_url: p.airbnb_url ?? (airbnbUrlMatch ? airbnbUrlMatch[1].trim() : null),
                facilities: normalizeFacilityList(p.facilities || p.property_facilities, defaultPropertyFacilities)
              };
            });
            queryBudget.recordRequest('properties', normalizedProps.length);
            return normalizedProps as Property[];
          }
        }
      } catch (e) {}

      return [];
    });
  },

  async saveProperty(prop: Partial<Property> & { facilities?: Facility[] | number[] | any[] }): Promise<Property> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      // Primary Route: Use the secure server-side endpoint with Service Role Key
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/properties/save', {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify(prop)
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success && json.data) {
            return json.data as Property;
          }
        } else {
          const errJson = await res.json().catch(() => ({}));
          if (res.status === 400 || res.status === 403) {
            throw new Error(errJson.error || `Gagal menyimpan properti: Status ${res.status}`);
          }
          console.warn('[saveProperty] Server API returned non-200, attempting client fallback:', res.status, errJson);
        }
      } catch (apiErr: any) {
        if (apiErr.message && !apiErr.message.includes('attempting client fallback') && !apiErr.message.includes('fetch')) {
          throw apiErr;
        }
        console.warn('[saveProperty] Server endpoint unreachable, falling back to direct safeSupabaseUpsert:', apiErr.message);
      }

      // Secondary Route: Client fallback
      const id = prop.id;
      const payload = { ...prop };
      
      // Ensure coordinates are clean numbers
      const coords = sanitizePropertyCoordinates(payload);
      payload.lat = coords.lat;
      payload.lng = coords.lng;

      // Extract facilities from payload so they are not written to properties table
      const facilitiesToSync = payload.facilities;
      delete (payload as any).facilities;
      delete (payload as any).id;

      if (payload.deposit_amount !== undefined && payload.deposit_amount !== null) {
        let termsStr = payload.terms || '';
        if (termsStr.includes('[DEPOSIT:')) {
          termsStr = termsStr.replace(/\[DEPOSIT:\d+\]/, `[DEPOSIT:${payload.deposit_amount}]`);
        } else {
          termsStr = termsStr ? `${termsStr}\n[DEPOSIT:${payload.deposit_amount}]` : `[DEPOSIT:${payload.deposit_amount}]`;
        }
        payload.terms = termsStr;
      }

      // Save/Update the main property record
      const { data, error } = await safeSupabaseUpsert('properties', payload, id);
      if (error) {
        logSupabaseError('saveProperty', error);
        throw new Error(`Gagal menyimpan properti: ${error.message}`);
      }
      const updated = (data && data.length > 0 ? data[0] : prop) as Property;
      const propertyId = updated.id;

      // Synchronize join table
      if (facilitiesToSync !== undefined) {
        const targetFacilityIds: number[] = [];
        for (const item of facilitiesToSync) {
          if (typeof item === 'number') {
            targetFacilityIds.push(item);
          } else if (item && typeof item === 'object') {
            const fid = item.id || item.facility_id;
            if (fid) targetFacilityIds.push(Number(fid));
          }
        }

        if (id) {
          // UPDATE MODE: Compare old facility IDs vs new facility IDs
          const { data: currentAssociations, error: assocErr } = await supabase
            .from('property_facilities')
            .select('facility_id')
            .eq('property_id', propertyId);
          
          if (assocErr) {
            console.error('Error fetching current property facilities associations:', assocErr);
          } else {
            const currentFacilityIds = (currentAssociations || []).map(a => Number(a.facility_id));
            const toDelete = currentFacilityIds.filter(fid => !targetFacilityIds.includes(fid));
            const toInsert = targetFacilityIds.filter(fid => !currentFacilityIds.includes(fid));

            for (const fid of toDelete) {
              await this.removeFacilityFromProperty(propertyId, fid);
            }

            for (const fid of toInsert) {
              await this.assignFacilityToProperty(propertyId, fid);
            }
          }
        } else {
          // CREATE MODE: Insert associations directly
          for (const fid of targetFacilityIds) {
            await this.assignFacilityToProperty(propertyId, fid);
          }
        }
      }

      await this.logActivity("System", prop.id ? "UPDATE_PROPERTY" : "CREATE_PROPERTY", `Properti ${updated.name} berhasil disimpan.`);
      
      // Return fully populated property
      const refreshedProps = await this.fetchProperties();
      const refreshedProp = refreshedProps.find(p => p.id === propertyId);
      return refreshedProp || updated;
    } catch (err: any) {
      console.error('saveProperty failed:', err);
      throw err;
    }
  },

  async deleteProperty(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      // Primary: Secure server-side endpoint
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(`/api/admin/properties/${id}`, {
          method: 'DELETE',
          headers,
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success) return true;
        } else {
          const errJson = await res.json().catch(() => ({}));
          if (res.status === 403 || res.status === 400 || res.status === 401) {
            throw new Error(errJson.error || `Gagal menghapus properti: Status ${res.status}`);
          }
        }
      } catch (apiErr: any) {
        if (apiErr.message && !apiErr.message.includes('fetch')) throw apiErr;
      }

      // Secondary: Client fallback
      const { error } = await supabase.from('properties').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteProperty', error);
        throw new Error(`Gagal menghapus properti: ${error.message}`);
      }
      await this.logActivity("System", "DELETE_PROPERTY", `Menghapus properti ID: ${id}`);
      notifyRealtimeMutation('properties', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteProperty failed:', err);
      throw err;
    }
  },

  // --- NEARBY AMENITIES & GPS COORDINATES ---
  async fetchNearbyAmenities(propertyId?: number): Promise<NearbyAmenity[]> {
    if (!isSupabaseConfigured) {
      return [];
    }
    const dedupeKey = `nearby_amenities:${propertyId ?? 'all'}`;
    return dedupeInflight<NearbyAmenity[]>(dedupeKey, async () => {
      const budgetStatus = queryBudget.check('nearby_amenities');
      if (!budgetStatus.allowed) {
        return getLastKnownMemoryCache<NearbyAmenity[]>(dedupeKey) || [];
      }
      try {
        let query = supabase
          .from('nearby_amenities')
          .select('*')
          .order('distance_meters', { ascending: true });

        if (propertyId) {
          query = query.eq('property_id', propertyId);
        }

        const { data, error } = await query;

        if (error) {
          console.warn('[fetchNearbyAmenities] Query error:', error.message);
          return [];
        }

        if (!data || data.length === 0) {
          return [];
        }

        queryBudget.recordRequest('nearby_amenities', data.length);
        return (data || []).map((row: any) => ({
          id: String(row.id),
          propertyId: Number(row.property_id),
          name: String(row.name || ''),
          category: row.category as any,
          distanceMeters: Number(row.distance_meters || 0),
          walkingTimeMinutes: Number(row.walking_minutes ?? row.walking_time_minutes ?? 0),
          drivingTimeMinutes: row.driving_minutes !== undefined && row.driving_minutes !== null 
            ? Number(row.driving_minutes) 
            : (row.driving_time_minutes !== undefined && row.driving_time_minutes !== null ? Number(row.driving_time_minutes) : undefined),
          lat: Number(row.lat || 0),
          lng: Number(row.lng || 0),
          description: row.description || '',
          address: row.address || '',
          icon: row.icon_name || row.icon || undefined
        }));
      } catch (err) {
        console.warn('[fetchNearbyAmenities] Network/exception:', err);
        return [];
      }
    }, 5000);
  },

  async saveNearbyAmenity(amenity: Partial<NearbyAmenity>): Promise<NearbyAmenity> {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase belum terkonfigurasi. Pastikan VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY sudah terisi.');
    }

    const payload: any = {
      property_id: Number(amenity.propertyId),
      name: String(amenity.name || '').trim(),
      category: amenity.category,
      distance_meters: Math.round(Number(amenity.distanceMeters ?? 0)),
      walking_minutes: Math.max(1, Math.round(Number(amenity.walkingTimeMinutes ?? 1))),
      driving_minutes: Math.max(1, Math.round(Number(amenity.drivingTimeMinutes ?? 1))),
      lat: Number(amenity.lat),
      lng: Number(amenity.lng),
      description: amenity.description || '',
      address: amenity.address || '',
      icon_name: amenity.icon || null,
      is_active: true,
      updated_at: new Date().toISOString()
    };

    if (amenity.id && !amenity.id.startsWith('temp-') && !amenity.id.startsWith('new-')) {
      payload.id = amenity.id;
    }

    // 1. Try secure Server API endpoint with service role first
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/amenities/save', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          notifyRealtimeMutation('nearby_amenities', amenity.id ? 'UPDATE' : 'INSERT', json.data);
          return json.data as NearbyAmenity;
        }
      } else {
        const errJson = await res.json().catch(() => ({}));
        console.warn('[saveNearbyAmenity] Server API non-200, attempting client fallback:', res.status, errJson);
      }
    } catch (apiErr) {
      console.warn('[saveNearbyAmenity] Server API error, attempting direct client fallback:', apiErr);
    }

    // 2. Direct client fallback
    try {
      const { data, error } = await supabase
        .from('nearby_amenities')
        .upsert(payload)
        .select()
        .single();

      if (error) {
        logSupabaseError('saveNearbyAmenity', error);
        throw new Error(`Gagal menyimpan titik fasilitas: ${error.message}`);
      }

      await this.logActivity(
        "Admin",
        amenity.id ? "UPDATE_AMENITY" : "CREATE_AMENITY",
        `Fasilitas sekitar ${amenity.name} (${amenity.category}) berhasil disimpan.`
      );

      const savedResult: NearbyAmenity = {
        id: String(data.id),
        propertyId: Number(data.property_id),
        name: String(data.name),
        category: data.category,
        distanceMeters: Number(data.distance_meters),
        walkingTimeMinutes: Number(data.walking_minutes ?? data.walking_time_minutes ?? 1),
        drivingTimeMinutes: Number(data.driving_minutes ?? data.driving_time_minutes ?? 1),
        lat: Number(data.lat),
        lng: Number(data.lng),
        description: data.description || '',
        address: data.address || '',
        icon: data.icon_name || data.icon || undefined
      };

      notifyRealtimeMutation('nearby_amenities', amenity.id ? 'UPDATE' : 'INSERT', savedResult);
      return savedResult;
    } catch (err: any) {
      console.error('[saveNearbyAmenity] Error:', err);
      throw err;
    }
  },

  async deleteNearbyAmenity(id: string): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    
    // 1. Try server endpoint first
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/amenities/delete', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ id })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          notifyRealtimeMutation('nearby_amenities', 'DELETE', { id });
          return true;
        }
      }
    } catch (apiErr) {
      console.warn('[deleteNearbyAmenity] Server API error, attempting client fallback:', apiErr);
    }

    // 2. Direct client fallback
    try {
      const { error } = await supabase.from('nearby_amenities').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteNearbyAmenity', error);
        throw new Error(`Gagal menghapus fasilitas: ${error.message}`);
      }
      await this.logActivity("Admin", "DELETE_AMENITY", `Menghapus fasilitas sekitar ID: ${id}`);
      notifyRealtimeMutation('nearby_amenities', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteNearbyAmenity failed:', err);
      throw err;
    }
  },

  async batchSeedNearbyAmenities(amenities: NearbyAmenity[], propertyId?: number): Promise<number> {
    if (!isSupabaseConfigured) return 0;

    // 1. Try server endpoint first
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/amenities/batch', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ amenities, property_id: propertyId })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          notifyRealtimeMutation('nearby_amenities', 'INSERT', amenities);
          return json.count || amenities.length;
        }
      }
    } catch (apiErr) {
      console.warn('[batchSeedNearbyAmenities] Server API error, attempting client fallback:', apiErr);
    }

    // 2. Direct client fallback
    try {
      const payloads = amenities.map(a => ({
        id: a.id && !a.id.startsWith('temp-') ? a.id : undefined,
        property_id: Number(propertyId || a.propertyId),
        name: String(a.name).trim(),
        category: a.category,
        distance_meters: Math.round(Number(a.distanceMeters ?? 0)),
        walking_minutes: Math.max(1, Math.round(Number(a.walkingTimeMinutes ?? 1))),
        driving_minutes: Math.max(1, Math.round(Number(a.drivingTimeMinutes ?? 1))),
        lat: Number(a.lat),
        lng: Number(a.lng),
        description: a.description || '',
        address: a.address || '',
        icon_name: a.icon || null,
        is_active: true
      }));

      const { data, error } = await supabase
        .from('nearby_amenities')
        .upsert(payloads, { onConflict: 'id' })
        .select();

      if (error) {
        logSupabaseError('batchSeedNearbyAmenities', error);
        throw new Error(`Gagal seeding fasilitas ke database: ${error.message}`);
      }

      await this.logActivity("Admin", "SEED_AMENITIES", `Sinkronisasi ${payloads.length} titik fasilitas sekitar ke Supabase.`);
      notifyRealtimeMutation('nearby_amenities', 'INSERT', data || payloads);
      return data?.length || payloads.length;
    } catch (err: any) {
      console.error('batchSeedNearbyAmenities failed:', err);
      throw err;
    }
  },

  // --- ROOMS ---
  async fetchRooms(options?: { limit?: number; offset?: number }): Promise<Room[]> {
    const limit = resolveLimit('rooms', options?.limit);
    const offset = resolveOffset(options?.offset);
    const cacheKey = getScopedCacheKey('rooms');
    const dedupeKey = `rooms:${limit}:${offset}`;
    const defaultRoomFacilities = [
      DEFAULT_FACILITIES[0],
      DEFAULT_FACILITIES[1],
      DEFAULT_FACILITIES[2],
      DEFAULT_FACILITIES[3],
      DEFAULT_FACILITIES[7]
    ].filter(Boolean);

    return dedupeInflight<Room[]>(dedupeKey, async () => {
      const getCached = (): Room[] => {
        const mem = getLastKnownMemoryCache<Room[]>(dedupeKey);
        if (Array.isArray(mem) && mem.length > 0) return mem;
        try {
          if (typeof window !== 'undefined') {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed.map((r: any) => ({
                  ...r,
                  facilities: normalizeFacilityList(r.facilities, defaultRoomFacilities)
                }));
              }
            }
          }
        } catch (e) {}
        return [];
      };

      const setCached = (items: Room[]) => {
        try {
          if (typeof window !== 'undefined' && items && items.length > 0) {
            localStorage.setItem(cacheKey, JSON.stringify(items));
          }
        } catch (e) {}
      };

      const budgetStatus = queryBudget.check('rooms');
      if (!budgetStatus.allowed) {
        console.warn(`[QUERY BUDGET] Fetch rate limit active for "rooms": ${budgetStatus.reason}. Returning cached snapshot.`);
        return getCached();
      }

      // 1. Direct Supabase query if configured and not under quota restriction
      if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
        try {
          let { data, error } = await supabase
            .from('rooms')
            .select(`
              *,
              room_facilities (
                facility_id,
                facilities (
                  id,
                  name,
                  icon,
                  category,
                  description
                )
              )
            `)
            .order('room_number', { ascending: true })
            .range(offset, offset + limit - 1);

          if (error) {
            console.warn('[fetchRooms] Relational select failed, attempting fallback select:', error.message);
            const fallback = await supabase
              .from('rooms')
              .select('*')
              .order('room_number', { ascending: true })
              .range(offset, offset + limit - 1);
            if (fallback.error) {
              logSupabaseError('fetchRooms', fallback.error);
            } else {
              data = fallback.data;
            }
          }
          
          if (Array.isArray(data)) {
            queryBudget.recordRequest('rooms', data.length);
            const mapped = data.map((r: any) => {
              const rawFacsArray = Array.isArray(r.facilities) ? r.facilities : [];
              const hasPremiumPlusTag = rawFacsArray.some(
                (item: any) => typeof item === 'string' && item === '__ROOM_TYPE:Premium Plus__'
              );
              const resolvedRoomType = hasPremiumPlusTag
                ? 'Premium Plus'
                : (r.room_type === 'VVIPSuite' || r.room_type === 'VVIP Suite' ? 'Premium Plus' : (r.room_type || 'Standard'));

              const hasAirbnbEnabledTag = rawFacsArray.some(
                (item: any) => typeof item === 'string' && item === '__AIRBNB_ENABLED:true__'
              );
              const airbnbUrlTag = rawFacsArray.find(
                (item: any) => typeof item === 'string' && item.startsWith('__AIRBNB_URL:') && item.endsWith('__')
              );
              const resolvedAirbnbUrl = r.airbnb_url || (airbnbUrlTag ? airbnbUrlTag.slice('__AIRBNB_URL:'.length, -2) : null);
              const resolvedAirbnbEnabled = Boolean(r.is_airbnb_enabled || hasAirbnbEnabledTag || resolvedAirbnbUrl);

              const relationalFacs = normalizeFacilityList(r.room_facilities, []);
              const columnFacs = normalizeFacilityList(rawFacsArray, []);
              const finalFacilities = relationalFacs.length > 0
                ? relationalFacs
                : (columnFacs.length > 0 ? columnFacs : defaultRoomFacilities);

              // R18: A 'reserved' room is held while hold_expires_at > NOW(), and automatically treated as 'available' once hold_expires_at <= NOW()
              // Pure read normalization (never mutate database inside fetchRooms to prevent realtime read-write loops)
              const isExpiredHold =
                r.status === 'reserved' &&
                (!r.hold_expires_at || new Date(r.hold_expires_at).getTime() <= Date.now());
              const normalizedStatus = (!r.status || isExpiredHold) ? 'available' : r.status;

              const cleanRoom = { 
                ...r, 
                room_type: resolvedRoomType,
                status: normalizedStatus,
                current_tenant_name: isExpiredHold ? null : r.current_tenant_name,
                is_airbnb_enabled: resolvedAirbnbEnabled,
                airbnb_url: resolvedAirbnbUrl,
                facilities: finalFacilities
              };
              delete cleanRoom.room_facilities;
              return cleanRoom;
            });
            setCached(mapped as Room[]);
            return mapped as Room[];
          }
        } catch (err) {
          logSupabaseError('fetchRooms', err, true);
        }
      }

      // 2. Server API fallback (queries Supabase with Service Role Key)
      try {
        const resp = await fetch(`/api/data/rooms?limit=${limit}&offset=${offset}&order_col=room_number&order_asc=true`);
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && Array.isArray(json.data)) {
            const nowMs = Date.now();
            const normalizedRooms = json.data.map((r: any) => {
              const rawFacs = Array.isArray(r.facilities) ? r.facilities : [];
              const isPremPlus = rawFacs.some((item: any) => typeof item === 'string' && item === '__ROOM_TYPE:Premium Plus__');
              const hasAirbnbEnabledTag = rawFacs.some((item: any) => typeof item === 'string' && item === '__AIRBNB_ENABLED:true__');
              const airbnbUrlTag = rawFacs.find((item: any) => typeof item === 'string' && item.startsWith('__AIRBNB_URL:') && item.endsWith('__'));
              const resolvedAirbnbUrl = r.airbnb_url || (airbnbUrlTag ? airbnbUrlTag.slice('__AIRBNB_URL:'.length, -2) : null);
              const isExpiredHold =
                r.status === 'reserved' &&
                (!r.hold_expires_at || new Date(r.hold_expires_at).getTime() <= nowMs);
              return {
                ...r,
                status: (!r.status || isExpiredHold) ? 'available' : r.status,
                current_tenant_name: isExpiredHold ? null : r.current_tenant_name,
                room_type: isPremPlus ? 'Premium Plus' : (r.room_type || 'Standard'),
                is_airbnb_enabled: Boolean(r.is_airbnb_enabled || hasAirbnbEnabledTag || resolvedAirbnbUrl),
                airbnb_url: resolvedAirbnbUrl,
                facilities: normalizeFacilityList(rawFacs, defaultRoomFacilities)
              };
            });
            queryBudget.recordRequest('rooms', normalizedRooms.length);
            return normalizedRooms as Room[];
          }
        }
      } catch (e) {}

      return [];
    });
  },

  async saveRoom(room: Partial<Room> & { facilities?: Facility[] | number[] | any[] }): Promise<Room> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');

    // 0. Status-Only Shortcut: If only changing status/tenant_name (e.g. from customer booking flow or occupant arrival),
    // route directly to the secure /api/rooms/lock endpoint which bypasses RLS and does not require admin authentication.
    const isStatusOnly = Boolean(
      room.id &&
      room.status &&
      !room.price &&
      !room.room_type &&
      !room.floor &&
      !room.size_sqm &&
      (!room.facilities || room.facilities.length === 0)
    );

    if (isStatusOnly && room.id) {
      try {
        const lockRes = await fetch('/api/rooms/lock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            room_id: room.id,
            status: room.status,
            tenant_name: room.current_tenant_name || null
          })
        });
        if (lockRes.ok) {
          const lockJson = await lockRes.json();
          if (lockJson.success && lockJson.room) {
            notifyRealtimeMutation('rooms', 'UPDATE', lockJson.room);
            return lockJson.room as Room;
          }
        }
      } catch (lockErr) {
        console.warn('[saveRoom] Status lock endpoint notice:', lockErr);
      }
    }

    try {
      // Primary Route: Use the secure server-side endpoint with Service Role Key (bypasses RLS)
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/rooms/save', {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify(room)
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success && json.data) {
            return json.data as Room;
          }
        } else {
          const errJson = await res.json().catch(() => ({}));
          // Only throw if 400 (bad user payload) or 403 (explicit permission denied by property access)
          if (res.status === 400 || res.status === 403) {
            throw new Error(errJson.error || `Gagal menyimpan kamar: Status ${res.status}`);
          }
          console.warn('[saveRoom] Server API returned non-200 status, attempting client fallback:', res.status, errJson);
        }
      } catch (apiErr: any) {
        if (apiErr.message && !apiErr.message.includes('attempting client fallback') && !apiErr.message.includes('fetch') && !apiErr.message.includes('Status 401') && !apiErr.message.includes('Akses ditolak')) {
          throw apiErr;
        }
        console.warn('[saveRoom] Server endpoint unreachable or unauthenticated, falling back to direct safeSupabaseUpsert:', apiErr.message);
      }

      // If room status update and server admin API was 401, also attempt /api/rooms/lock before client upsert
      if (room.id && room.status) {
        try {
          const lockRes = await fetch('/api/rooms/lock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              room_id: room.id,
              status: room.status,
              tenant_name: room.current_tenant_name || null
            })
          });
          if (lockRes.ok) {
            const lockJson = await lockRes.json();
            if (lockJson.success && lockJson.room) {
              notifyRealtimeMutation('rooms', 'UPDATE', lockJson.room);
              return lockJson.room as Room;
            }
          }
        } catch (e) {}
      }

      // Secondary Route: Fallback to direct client upsert
      const id = room.id;
      const payload = { ...room };
      
      // Extract facilities
      const facilitiesToSync = payload.facilities;
      delete (payload as any).facilities;
      delete (payload as any).id;

      // Save/Update main room record
      const { data, error } = await safeSupabaseUpsert('rooms', payload, id);
      if (error) {
        logSupabaseError('saveRoom', error);
        throw new Error(`Gagal menyimpan kamar: ${error.message}`);
      }
      const updated = (data && data.length > 0 ? data[0] : room) as Room;
      const roomId = updated.id;

      // Sync join table
      if (facilitiesToSync !== undefined) {
        const targetFacilityIds: number[] = [];
        for (const item of facilitiesToSync) {
          if (typeof item === 'number') {
            targetFacilityIds.push(item);
          } else if (item && typeof item === 'object') {
            const fid = item.id || item.facility_id;
            if (fid) targetFacilityIds.push(Number(fid));
          }
        }

        if (id) {
          // UPDATE MODE: Compare old facility IDs vs new facility IDs
          const { data: currentAssociations, error: assocErr } = await supabase
            .from('room_facilities')
            .select('facility_id')
            .eq('room_id', roomId);
          
          if (assocErr) {
            console.error('Error fetching current room facilities associations:', assocErr);
          } else {
            const currentFacilityIds = (currentAssociations || []).map(a => Number(a.facility_id));
            const toDelete = currentFacilityIds.filter(fid => !targetFacilityIds.includes(fid));
            const toInsert = targetFacilityIds.filter(fid => !currentFacilityIds.includes(fid));

            for (const fid of toDelete) {
              await this.removeFacilityFromRoom(roomId, fid);
            }

            for (const fid of toInsert) {
              await this.assignFacilityToRoom(roomId, fid);
            }
          }
        } else {
          // CREATE MODE: Insert directly
          for (const fid of targetFacilityIds) {
            await this.assignFacilityToRoom(roomId, fid);
          }
        }
      }

      await this.syncPropertyRoomCount(updated.property_id);
      await this.logActivity("System", room.id ? "UPDATE_ROOM" : "CREATE_ROOM", `Unit ${updated.room_number} disimpan.`);
      
      // Return fully populated room
      const refreshedRooms = await this.fetchRooms();
      const refreshedRoom = refreshedRooms.find(r => r.id === roomId);
      return refreshedRoom || updated;
    } catch (err: any) {
      console.error('saveRoom failed:', err);
      throw err;
    }
  },

  async deleteRoom(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      // Primary: Secure server-side endpoint
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(`/api/admin/rooms/${id}`, {
          method: 'DELETE',
          headers,
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success) return true;
        } else {
          const errJson = await res.json().catch(() => ({}));
          if (res.status === 403 || res.status === 400 || res.status === 401) {
            throw new Error(errJson.error || `Gagal menghapus kamar: Status ${res.status}`);
          }
        }
      } catch (apiErr: any) {
        if (apiErr.message && !apiErr.message.includes('fetch')) throw apiErr;
      }

      // Secondary: Client fallback
      const { data: targeted } = await supabase.from('rooms').select('property_id').eq('id', id).maybeSingle();
      const { error } = await supabase.from('rooms').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteRoom', error);
        throw new Error(`Gagal menghapus kamar: ${error.message}`);
      }
      if (targeted?.property_id) {
        await this.syncPropertyRoomCount(targeted.property_id);
      }
      await this.logActivity("System", "DELETE_ROOM", `Menghapus unit ID: ${id}`);
      notifyRealtimeMutation('rooms', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteRoom failed:', err);
      throw err;
    }
  },

  // --- BOOKINGS ---
  async fetchBookings(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<Booking[]> {
    return fetchTableWithFallback<Booking>('bookings', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'created_at',
      orderAsc: false
    });
  },

  async saveBooking(booking: Partial<Booking>): Promise<Booking> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      let existingBooking: Booking | null = null;
      if (booking.id) {
        const { data } = await supabase.from('bookings').select('*').eq('id', booking.id).maybeSingle();
        existingBooking = data as Booking;
      } else if (booking.midtrans_order_id) {
        const { data } = await supabase.from('bookings').select('*').eq('midtrans_order_id', booking.midtrans_order_id).maybeSingle();
        existingBooking = data as Booking;
      }

      const id = booking.id || existingBooking?.id;
      const payload = { ...booking };
      delete (payload as any).id;

      // Check if this operation is an approval transition
      const isApprovalTransition = payload.status === 'approved' || booking.status === 'approved';

      if (isApprovalTransition && id) {
        // --- 1. IDEMPOTENCY GUARD VIA SECURE ADMIN API & SERVICE ROLE RPC ---
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/booking/approve', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            booking_id: id,
            payment_method: payload.payment_method || existingBooking?.payment_method || 'Transfer Manual'
          })
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error || 'Gagal memproses approval booking di server.');
        }

        const approveResult = await res.json();
        if (approveResult.already_approved) {
          console.log(`[SUPABASE IDEMPOTENCY] Booking ID ${id} is ALREADY approved. Skipping duplicate side-effects.`);
          return (approveResult.booking || { ...existingBooking, ...booking, status: 'approved' }) as Booking;
        }

        const updated = (approveResult.booking || { ...existingBooking, ...booking, status: 'approved' }) as Booking;
        return updated;
      }

      // Non-approval standard save/update
      if (!id && !payload.status) payload.status = 'pending';
      if (!id && !payload.booking_date) payload.booking_date = todayJakarta();

      const { data, error } = await safeSupabaseUpsert('bookings', payload, id);
      if (error) {
        logSupabaseError('saveBooking', error);
        throw new Error(`Gagal menyimpan booking: ${error.message}`);
      }

      const updated = (data && data.length > 0 ? data[0] : { ...existingBooking, ...booking }) as Booking;

      if (updated.status === 'rejected' && updated.room_id) {
        if (existingBooking && existingBooking.status === 'approved') {
          await safeSupabaseUpsert('rooms', { status: 'available', current_tenant_name: null }, updated.room_id);
          await this.syncPropertyRoomCount(updated.property_id);
        }
      }

      return updated;
    } catch (err: any) {
      console.error('saveBooking failed:', err);
      throw err;
    }
  },

  // Atomic Room Hold for Concurrency & Anti-Double Booking (Invokes service_role RPC via backend)
  async holdRoomAtomic(roomId: number, bookingId: number, holdMinutes: number = 15): Promise<{ success: boolean; message: string; hold_expires_at?: string }> {
    if (!isSupabaseConfigured) {
      return { success: false, message: 'Database belum terkonfigurasi untuk mengunci kamar.' };
    }
    try {
      const apiRes = await fetch('/api/bookings/hold-room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_id: roomId,
          booking_id: bookingId,
          hold_minutes: holdMinutes
        })
      });
      const resJson = await apiRes.json().catch(() => null);
      if (resJson && typeof resJson.success === 'boolean') {
        return {
          success: resJson.success === true,
          message: resJson.message || (resJson.success ? 'Kamar berhasil dikunci sementara.' : 'Kamar sedang dikunci oleh pemesan lain atau sudah terisi.'),
          hold_expires_at: resJson.hold_expires_at
        };
      }

      const { data, error } = await supabase.rpc('hold_room_atomic', {
        p_room_id: roomId,
        p_booking_id: bookingId,
        p_hold_minutes: holdMinutes
      });

      if (error || !data || (data as any).success !== true) {
        return {
          success: false,
          message: (data as any)?.message || error?.message || 'Kamar sedang dikunci oleh pemesan lain atau sudah terisi.'
        };
      }

      return data as { success: boolean; message: string; hold_expires_at?: string };
    } catch (err: any) {
      console.error('[SUPABASE] holdRoomAtomic execution error:', err);
      return { success: false, message: err?.message || 'Gagal mengunci kamar secara atomik.' };
    }
  },

  // Cleanup expired room holds
  async cleanupExpiredRoomHolds(): Promise<number> {
    if (!isSupabaseConfigured) return 0;
    try {
      const nowIso = new Date().toISOString();
      const { data: expiredBookings } = await supabase
        .from('bookings')
        .select('id, room_id, status, hold_expires_at')
        .eq('status', 'pending')
        .lt('hold_expires_at', nowIso);

      if (expiredBookings && expiredBookings.length > 0) {
        console.log(`[CLEANUP] Found ${expiredBookings.length} expired room holds to release.`);
        for (const b of expiredBookings) {
          if (b.room_id) {
            await supabase
              .from('rooms')
              .update({ status: 'available', current_tenant_name: null })
              .eq('id', b.room_id)
              .eq('status', 'reserved');
          }
        }
        return expiredBookings.length;
      }
      return 0;
    } catch (err) {
      console.warn('[CLEANUP] Expired room hold cleanup error:', err);
      return 0;
    }
  },

  // Otomatisasi Pelepasan Kamar (Auto-Release Expired Leases):
  // Memastikan data kamar yang tersedia di tampilan end-user sinkron dengan Supabase.
  // Setiap kamar yang sudah habis kontrak tanpa ada perpanjangan kontrak otomatis berstatus available.
  async autoReleaseExpiredLeases(): Promise<{ releasedRooms: number; checkedOutTenants: number }> {
    try {
      const resp = await fetch('/api/system/sync-expired-leases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (resp.ok) {
        const json = await resp.json();
        if (json.success) {
          return {
            releasedRooms: json.releasedRooms ?? 0,
            checkedOutTenants: json.checkedOutTenants ?? 0
          };
        }
      }
    } catch (apiErr) {
      console.warn('[autoReleaseExpiredLeases] Server endpoint call error:', apiErr);
    }
    return { releasedRooms: 0, checkedOutTenants: 0 };
  },

  // --- SURVEYS ---
  async fetchSurveys(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<Survey[]> {
    return fetchTableWithFallback<Survey>('surveys', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'id',
      orderAsc: false
    });
  },

  async saveSurvey(survey: Partial<Survey>): Promise<Survey> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      let existing: Survey | null = null;
      if (survey.id) {
        const { data } = await supabase.from('surveys').select('*').eq('id', survey.id).maybeSingle();
        existing = data as Survey;
      } else if (survey.reservation_number) {
        const { data } = await supabase.from('surveys').select('*').eq('reservation_number', survey.reservation_number).maybeSingle();
        existing = data as Survey;
      }

      const id = survey.id || existing?.id;
      const payload = { ...survey };
      delete (payload as any).id;

      if (!id && !payload.reservation_number) {
        payload.reservation_number = `SRV-${todayJakarta().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
      }
      if (!id && !payload.status) payload.status = 'pending_payment';
      if (!id && !payload.dp_amount) payload.dp_amount = 500000;
      if (!id && !payload.pelunasan_deadline_days) payload.pelunasan_deadline_days = 3;
      if (!id && !payload.pelunasan_deadline_date) {
        payload.pelunasan_deadline_date = todayJakarta(new Date(Date.now() + 3 * 24 * 3600 * 1000));
      }
      if (!id && !payload.created_at) payload.created_at = todayJakarta();

      const { data, error } = await safeSupabaseUpsert('surveys', payload, id);
      if (error) {
        logSupabaseError('saveSurvey', error);
        throw new Error(`Gagal menyimpan survey: ${error.message}`);
      }

      const updated = (data && data.length > 0 ? data[0] : { ...existing, ...survey }) as Survey;
      // R6: Survey DP recognition (Dr 1200 / Cr 1300) and forfeit/refund (Dr 1300 / Cr 4200 or Cr 1010)
      // are strictly handled on the server via atomic RPCs (settle_survey_dp_payment / forfeit_or_refund_survey_dp).
      // Client-side saveSurvey never posts financial transactions directly.
      return updated;
    } catch (err: any) {
      console.error('saveSurvey failed:', err);
      throw err;
    }
  },

  async forfeitOrRefundSurvey(
    surveyId: number,
    action: 'forfeit' | 'no_show' | 'refund',
    options?: { bank_account_id?: number; notes?: string }
  ): Promise<{ success: boolean; action?: string; journal?: any; message?: string }> {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/surveys/forfeit-or-refund', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        survey_id: surveyId,
        action,
        bank_account_id: options?.bank_account_id || 1010,
        notes: options?.notes || null
      })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.success === false) {
      throw new Error(json?.error || json?.message || 'Gagal memproses status DP survei di server.');
    }
    notifyRealtimeMutation('surveys', 'UPDATE', { id: surveyId });
    notifyRealtimeMutation('financial_transactions', 'INSERT');
    notifyRealtimeMutation('journal_entries', 'INSERT');
    notifyRealtimeMutation('accounts', 'UPDATE');
    return json;
  },

  async validateCouponCode(
    code: string,
    options?: { property_id?: number; duration_months?: number; duration_days?: number; base_amount?: number }
  ): Promise<{ valid: boolean; coupon?: Partial<Coupon>; discount_amount?: number; message?: string }> {
    const res = await fetch('/api/coupons/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        property_id: options?.property_id,
        duration_months: options?.duration_months,
        duration_days: options?.duration_days,
        base_amount: options?.base_amount
      })
    });
    const json = await res.json().catch(() => ({ valid: false, message: 'Gagal memvalidasi kupon.' }));
    return json;
  },

  // --- COUPONS ---
  async fetchCoupons(options?: { limit?: number; offset?: number }): Promise<Coupon[]> {
    const limit = resolveLimit('coupons', options?.limit);
    const offset = resolveOffset(options?.offset);
    const cacheKey = getScopedCacheKey('coupons');
    const dedupeKey = `coupons:${limit}:${offset}`;

    return dedupeInflight<Coupon[]>(dedupeKey, async () => {
      const getCached = (): Coupon[] => {
        try {
          if (typeof window !== 'undefined') {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
          }
        } catch (e) {}
        return [];
      };

      const setCached = (items: Coupon[]) => {
        try {
          if (typeof window !== 'undefined' && items && items.length > 0) {
            localStorage.setItem(cacheKey, JSON.stringify(items));
          }
        } catch (e) {}
      };

      // 1. Direct Supabase query if configured and not under quota restriction
      if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
        try {
          const { data, error } = await supabase
            .from('coupons')
            .select('*')
            .order('id', { ascending: true })
            .range(offset, offset + limit - 1);
          if (!error && data) {
            queryBudget.recordRequest('coupons', data.length);
            setCached(data as Coupon[]);
            return data as Coupon[];
          }
          if (error) {
            logSupabaseError('fetchCoupons', error);
          }
        } catch (err) {
          logSupabaseError('fetchCoupons', err, true);
        }
      }

      // 2. Server API fallback
      try {
        const headers = await getAuthHeaders();
        const resp = await fetch(`/api/data/coupons?limit=${limit}&offset=${offset}&order_col=id&order_asc=true`, { headers, credentials: 'include' });
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && Array.isArray(json.data)) {
            queryBudget.recordRequest('coupons', json.data.length);
            return json.data as Coupon[];
          }
        }
      } catch (e) {}

      return [];
    });
  },

  async saveCoupon(coupon: Partial<Coupon>): Promise<Coupon> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = coupon.id;
      const payload = { ...coupon };
      delete (payload as any).id;

      const { data, error } = await safeSupabaseUpsert('coupons', payload, id);
      if (error) {
        logSupabaseError('saveCoupon', error);
        throw new Error(`Gagal menyimpan kupon: ${error.message}`);
      }
      const updated = (data && data.length > 0 ? data[0] : coupon) as Coupon;
      return updated;
    } catch (err: any) {
      console.error('saveCoupon failed:', err);
      throw err;
    }
  },

  async deleteCoupon(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('coupons', id);
      if (srvDel) return true;
      const { error } = await supabase.from('coupons').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteCoupon', error);
        throw new Error(`Gagal menghapus kupon: ${error.message}`);
      }
      notifyRealtimeMutation('coupons', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteCoupon failed:', err);
      throw err;
    }
  },

  // --- FINANCIAL ACCOUNTING SYSTEMS ---
  async fetchAccounts(options?: { limit?: number; offset?: number }): Promise<AccountCOA[]> {
    return fetchTableWithFallback<AccountCOA>('accounts', {
      limit: options?.limit,
      offset: options?.offset,
      orderCol: 'id',
      orderAsc: true
    });
  },

  async fetchFinancialTransactions(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<FinancialTransaction[]> {
    return fetchTableWithFallback<FinancialTransaction>('financial_transactions', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'id',
      orderAsc: false
    });
  },

  async fetchJournalEntries(options?: { limit?: number; offset?: number }): Promise<JournalEntry[]> {
    return fetchTableWithFallback<JournalEntry>('journal_entries', {
      limit: options?.limit,
      offset: options?.offset,
      orderCol: 'id',
      orderAsc: false
    });
  },

  async postFinancialTransaction(payload: {
    category: string;
    description: string;
    amount: number;
    type: string;
    reference_type: string | null;
    reference_id: string | null;
    created_by: string;
    debit_account_id: number;
    credit_account_id: number;
    property_id?: number | null;
  }): Promise<void> {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/admin/financial-transaction/post', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload)
    });

    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.success !== true) {
      throw new Error(json?.error || json?.message || `Gagal memposting jurnal buku besar (HTTP ${res.status}).`);
    }

    notifyRealtimeMutation('financial_transactions', 'INSERT');
    notifyRealtimeMutation('journal_entries', 'INSERT');
    notifyRealtimeMutation('accounts', 'UPDATE');
  },

  async fetchDashboardSummary(options?: {
    property_id?: string | number | null;
    from?: string;
    to?: string;
    months?: number;
  }): Promise<{
    success: boolean;
    summary?: {
      total_rooms: number;
      occupied_rooms: number;
      available_rooms: number;
      occupancy_rate: number;
      total_inflow: number;
      total_expenses: number;
      noi: number;
      gross_pipeline: number;
      total_gross_settled: number;
      total_mdr_fee: number;
      unreconciled_escrow: number;
      expense_by_category: Record<string, number>;
    };
    monthly_cashflow?: Array<{
      month: string;
      inflow: number;
      outflow: number;
      noi: number;
    }>;
  }> {
    const propParam = options?.property_id && options.property_id !== 'all' ? String(options.property_id) : '';
    const fromParam = options?.from || '';
    const toParam = options?.to || '';
    const monthsParam = options?.months || 6;
    const dedupeKey = `dashboard_summary:${propParam}:${fromParam}:${toParam}:${monthsParam}`;

    return dedupeInflight(dedupeKey, async () => {
      try {
        const headers = await getAuthHeaders();
        const qs = new URLSearchParams();
        if (propParam) qs.set('property_id', propParam);
        if (fromParam) qs.set('from', fromParam);
        if (toParam) qs.set('to', toParam);
        qs.set('months', String(monthsParam));
        const res = await fetch(`/api/analytics/dashboard-summary?${qs.toString()}`, {
          headers,
          credentials: 'include'
        });
        if (res.ok) {
          const json = await res.json();
          if (json && json.success) {
            return json;
          }
        }
      } catch (err) {
        // Fallback handled by caller
      }
      return { success: false };
    });
  },

  async recordFinancialRevenue(invoiceId: string, creditAccountId: number, amount: number, description: string) {
    // R3: Never credit 1010 (Bank) on a revenue entry where debit is 1010; map 1010 -> 4000 (Pendapatan Sewa)
    const resolvedCreditAccount = creditAccountId === 1010 ? 4000 : creditAccountId;
    await this.postFinancialTransaction({
      category: resolvedCreditAccount === 1300 ? "DP Survey" : "Penerimaan Sewa",
      description,
      amount,
      type: resolvedCreditAccount === 1300 ? "dp_booking" : "income",
      reference_type: "payment",
      reference_id: invoiceId,
      created_by: "System Webhook",
      debit_account_id: 1010, // Kas dan Bank Mandiri
      credit_account_id: resolvedCreditAccount
    });
  },

  async recordFinancialReclassification(debitAccountId: number, creditAccountId: number, amount: number, description: string) {
    await this.postFinancialTransaction({
      category: "Reklasifikasi Akun",
      description,
      amount,
      type: "reclassification",
      reference_type: "reclassification",
      reference_id: null,
      created_by: "System Finance",
      debit_account_id: debitAccountId,
      credit_account_id: creditAccountId
    });
  },

  async recordFinancialExpense(
    debitAccountId: number,
    creditAccountId: number,
    amount: number,
    description: string,
    category: string = "Biaya Operasional",
    propertyId?: number | null,
    referenceType: string = "expense",
    referenceId?: string | null,
    createdBy?: string
  ) {
    await this.postFinancialTransaction({
      category,
      description,
      amount,
      type: "expense",
      reference_type: referenceType,
      reference_id: referenceId || null,
      created_by: createdBy || "System Finance",
      debit_account_id: debitAccountId,
      credit_account_id: creditAccountId,
      property_id: propertyId ?? null
    });
  },

  async recordAssetMaintenanceWithExpense(params: {
    asset: FixedAsset;
    serviceDate: string;
    nextServiceDate: string;
    condition?: 'Baik' | 'Perlu Servis' | 'Rusak Ringan' | 'Rusak Berat';
    notes: string;
    repairCost?: number;
    postToFinance?: boolean;
    debitAccountId?: number; // default: 5100 Beban Pemeliharaan & Perbaikan Gedung
    creditAccountId?: number; // default: 1010 Kas Utama Bank Mandiri Operasional
    vendorName?: string;
    propertyId?: number;
    recordedBy?: string;
  }): Promise<{ asset: FixedAsset; transactionPosted: boolean }> {
    const {
      asset,
      serviceDate,
      nextServiceDate,
      condition = 'Baik',
      notes,
      repairCost = 0,
      postToFinance = true,
      debitAccountId = 5100,
      creditAccountId = 1010,
      vendorName,
      propertyId = asset.property_id,
      recordedBy = 'Admin Operasional'
    } = params;

    // 1. Update Asset Record in Database
    const updatedAsset = await this.saveFixedAsset({
      ...asset,
      last_maintenance_date: serviceDate,
      next_maintenance_date: nextServiceDate,
      condition,
      maintenance_notes: notes.trim(),
      last_repair_cost: repairCost > 0 ? repairCost : (asset.last_repair_cost ?? 0)
    });

    let transactionPosted = false;

    // 2. Automatically Post Expense to Financial Ledger if cost > 0 and option enabled
    if (postToFinance && repairCost > 0) {
      const vendorStr = vendorName ? ` - Vendor/Teknisi: ${vendorName.trim()}` : '';
      const notesStr = notes ? ` (${notes.trim()})` : '';
      const finDesc = `[BIAYA SERVIS ASET] ${asset.name} di ${asset.location || 'Area Properti'}${vendorStr}${notesStr}`;

      try {
        await this.recordFinancialExpense(
          debitAccountId,
          creditAccountId,
          repairCost,
          finDesc,
          'Pemeliharaan & Perbaikan Gedung',
          propertyId,
          'fixed_assets',
          String(asset.id),
          recordedBy
        );
        transactionPosted = true;
      } catch (finErr) {
        console.warn('[FINANCE WARNING] Automatic financial posting for asset maintenance failed:', finErr);
      }
    }

    return { asset: updatedAsset, transactionPosted };
  },

  async checkCoaDiagnostics(options?: { repair?: boolean; force?: boolean }): Promise<{
    success: boolean;
    diagnostic?: {
      healthy: boolean;
      totalChecked: number;
      existingCount: number;
      missingCount: number;
      missingAccounts: Array<{ id: number; name: string; type: string; category?: string }>;
      repairedCount: number;
      repairedAccounts: Array<{ id: number; name: string }>;
      accountsStatus: Array<{ id: number; name: string; type: string; category?: string; exists: boolean; balance?: number }>;
      timestamp: string;
      error?: string;
    };
    error?: string;
  }> {
    try {
      const headers = await getAuthHeaders();
      const repairParam = options?.repair ? 'repair=true' : 'repair=false';
      const forceParam = options?.force ? 'force=true' : 'force=false';
      const res = await fetch(`/api/admin/accounting/diagnostic-coa?${repairParam}&${forceParam}`, {
        method: 'GET',
        headers
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        return { success: false, error: errBody.error || 'Gagal memeriksa diagnostik COA.' };
      }
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err.message || 'Koneksi ke endpoint diagnostik gagal.' };
    }
  },

  async repairCriticalCOA(): Promise<{
    success: boolean;
    repaired?: any;
    error?: string;
  }> {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/accounting/diagnostic-coa/repair', {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        return { success: false, error: errBody.error || 'Gagal memperbaiki bagan akun.' };
      }
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err.message || 'Koneksi perbaikan gagal.' };
    }
  },

  // --- RULES SETTINGS ---
  async fetchSettings(): Promise<SystemSettings> {
    const cacheKey = getScopedCacheKey('settings');

    return dedupeInflight<SystemSettings>('settings:1:0', async () => {
      const getCached = (): SystemSettings | null => {
        try {
          if (typeof window !== 'undefined') {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed === 'object') return parsed as SystemSettings;
            }
          }
        } catch (e) {}
        return null;
      };

      const setCached = (item: SystemSettings) => {
        try {
          if (typeof window !== 'undefined' && item) {
            localStorage.setItem(cacheKey, JSON.stringify(item));
          }
        } catch (e) {}
      };

      // 1. Direct Supabase query if configured and not under quota restriction
      if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
        try {
          const { data, error } = await supabase.from('settings').select('*').limit(1).maybeSingle();
          if (error) {
            logSupabaseError('fetchSettings', error);
          } else if (data) {
            queryBudget.recordRequest('settings', 1);
            let settingsObj = { ...DEFAULT_SETTINGS, ...(data as SystemSettings) };
            if (!settingsObj.owner_signature_url) {
              settingsObj.owner_signature_url = DEFAULT_OWNER_SIGNATURE;
            }

            // Check if Admin has configured front-end facilities in settings
            let hasValidStandard = false;
            if (settingsObj.standard_facilities) {
              try {
                const parsed = JSON.parse(settingsObj.standard_facilities);
                if (Array.isArray(parsed) && parsed.length > 0) {
                  hasValidStandard = true;
                }
              } catch (e) {}
            }

            // If Admin hasn't customized standard_facilities yet, fallback to seed from facilities table
            if (!hasValidStandard) {
              try {
                const { data: facData, error: facError } = await supabase
                  .from('facilities')
                  .select('*')
                  .order('id', { ascending: true });

                if (!facError && facData && facData.length > 0) {
                  const mappedFacilities = facData.map(f => ({
                    id: f.id,
                    icon: f.icon || 'Sparkles',
                    title: f.name,
                    subtitle: f.description || '',
                    category: f.category || 'general'
                  }));
                  settingsObj.standard_facilities = JSON.stringify(mappedFacilities);
                }
              } catch (facErr) {}
            }
            setCached(settingsObj);
            return settingsObj;
          }
        } catch (err) {
          logSupabaseError('fetchSettings', err, true);
        }
      }

      // 2. Server API fallback
      try {
        const resp = await fetch('/api/data/settings?limit=1');
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && Array.isArray(json.data) && json.data.length > 0) {
            queryBudget.recordRequest('settings', 1);
            const item = { ...DEFAULT_SETTINGS, ...json.data[0] };
            setCached(item);
            return item;
          }
        }
      } catch (e) {}

      // 3. Local offline cache fallback
      const cached = getCached();
      if (cached) {
        return cached;
      }

      // 4. Default seed settings fallback
      return DEFAULT_SETTINGS;
    });
  },

  async saveSettings(settings: SystemSettings): Promise<SystemSettings> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    
    // Primary: Secure server-side endpoint
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/settings/save', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          booking_rules: settings.booking_rules,
          survey_rules: settings.survey_rules,
          why_choose_us: settings.why_choose_us,
          faqs: settings.faqs,
          standard_facilities: settings.standard_facilities,
          owner_signature_url: settings.owner_signature_url || DEFAULT_OWNER_SIGNATURE
        })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          await this.logActivity("System", "UPDATE_SETTINGS", "Perubahan tata tertib survey, sewa, why-choose-us, fasilitas beranda, dan FAQ berhasil disimpan.");
          return { ...settings, ...json.data };
        }
      }
    } catch (apiErr: any) {
      if (apiErr.message && !apiErr.message.includes('fetch')) throw apiErr;
    }

    // Secondary: Direct safe Supabase Upsert
    const { error: upsertErr } = await safeSupabaseUpsert('settings', {
      booking_rules: settings.booking_rules,
      survey_rules: settings.survey_rules,
      why_choose_us: settings.why_choose_us,
      faqs: settings.faqs,
      standard_facilities: settings.standard_facilities,
      owner_signature_url: settings.owner_signature_url || DEFAULT_OWNER_SIGNATURE
    }, 1);

    if (upsertErr) {
      logSupabaseError('saveSettings', upsertErr, true);
      throw new Error(`Gagal menyimpan pengaturan sistem: ${upsertErr.message || JSON.stringify(upsertErr)}`);
    }

    await this.logActivity("System", "UPDATE_SETTINGS", "Perubahan tata tertib survey, sewa, why-choose-us, fasilitas beranda, dan FAQ berhasil disimpan.");
    
    return settings;
  },

  async saveStandardFacilities(facilities: StandardFacility[]): Promise<boolean> {
    if (!isSupabaseConfigured) return false;
    const jsonStr = JSON.stringify(facilities);
    try {
      // Primary: Server-side dedicated endpoint
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/settings/facilities', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ standard_facilities: jsonStr })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          await this.logActivity("System", "UPDATE_HOMEPAGE_FACILITIES", `Memperbarui ${facilities.length} fasilitas tampilan beranda.`);
          return true;
        }
      }
    } catch (apiErr: any) {
      if (apiErr.message && !apiErr.message.includes('fetch')) throw apiErr;
    }

    // Secondary: Update through saveSettings
    const current = await this.fetchSettings();
    await this.saveSettings({ ...current, standard_facilities: jsonStr });
    return true;
  },

  // --- FACILITIES & ASSIGNMENTS (ID-BASED CRUD) ---
  async fetchFacilities(): Promise<Facility[]> {
    if (!isSupabaseConfigured) return DEFAULT_FACILITIES;
    return dedupeInflight<Facility[]>('facilities:all', async () => {
      const budgetStatus = queryBudget.check('facilities');
      if (!budgetStatus.allowed) {
        return getLastKnownMemoryCache<Facility[]>('facilities:all') || DEFAULT_FACILITIES;
      }
      try {
        const { data, error } = await supabase
          .from('facilities')
          .select('*')
          .order('id', { ascending: true });
        if (error) {
          logSupabaseError('fetchFacilities', error);
          return DEFAULT_FACILITIES;
        }
        if (data && data.length > 0) {
          queryBudget.recordRequest('facilities', data.length);
          return data as Facility[];
        }
        return DEFAULT_FACILITIES;
      } catch (err) {
        logSupabaseError('fetchFacilities', err, true);
        return DEFAULT_FACILITIES;
      }
    }, 10000);
  },

  async createFacility(name: string, icon: string, category: string, description?: string): Promise<Facility> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const payload = {
        name: name.trim(),
        icon: icon || 'Sparkles',
        category: category || 'general',
        description: description ? description.trim() : ''
      };
      const srvRes = await serverCrudSave('facilities', payload);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const created = srvRes.data[0];
        await this.logActivity("System", "CREATE_FACILITY", `Membuat fasilitas ID ${created?.id}: ${name}`);
        return created as Facility;
      }
      const { data, error } = await supabase
        .from('facilities')
        .insert(payload)
        .select('*');
      if (error) {
        logSupabaseError('createFacility', error);
        throw new Error(`Gagal membuat fasilitas: ${error.message}`);
      }
      const created = data && data.length > 0 ? data[0] : null;
      await this.logActivity("System", "CREATE_FACILITY", `Membuat fasilitas ID ${created?.id}: ${name}`);
      return created as Facility;
    } catch (err: any) {
      console.error('createFacility failed:', err);
      throw err;
    }
  },

  async updateFacility(id: number, data: Partial<Omit<Facility, 'id'>>): Promise<Facility> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const payload: any = {};
      if (data.name !== undefined) payload.name = data.name.trim();
      if (data.icon !== undefined) payload.icon = data.icon;
      if (data.category !== undefined) payload.category = data.category;
      if (data.description !== undefined) payload.description = data.description.trim();

      const srvRes = await serverCrudSave('facilities', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const updated = srvRes.data[0];
        await this.logActivity("System", "UPDATE_FACILITY", `Memperbarui fasilitas ID ${id}: ${updated?.name || ''}`);
        return updated as Facility;
      }

      const { data: updatedData, error } = await supabase
        .from('facilities')
        .update(payload)
        .eq('id', id)
        .select('*');
      if (error) {
        logSupabaseError('updateFacility', error);
        throw new Error(`Gagal memperbarui fasilitas: ${error.message}`);
      }
      const updated = updatedData && updatedData.length > 0 ? updatedData[0] : null;
      await this.logActivity("System", "UPDATE_FACILITY", `Memperbarui fasilitas ID ${id}: ${updated?.name || ''}`);
      return updated as Facility;
    } catch (err: any) {
      console.error('updateFacility failed:', err);
      throw err;
    }
  },

  async deleteFacility(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('facilities', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_FACILITY", `Menghapus fasilitas ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('facilities').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteFacility', error);
        throw new Error(`Gagal menghapus fasilitas: ${error.message}`);
      }
      await this.logActivity("System", "DELETE_FACILITY", `Menghapus fasilitas ID: ${id}`);
      return true;
    } catch (err: any) {
      console.error('deleteFacility failed:', err);
      throw err;
    }
  },

  async assignFacilityToProperty(propertyId: number, facilityId: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const { error } = await supabase
        .from('property_facilities')
        .upsert({ property_id: propertyId, facility_id: facilityId }, { onConflict: 'property_id,facility_id' });
      if (error) {
        logSupabaseError('assignFacilityToProperty', error);
        throw new Error(`Gagal menetapkan fasilitas ke properti: ${error.message}`);
      }
      return true;
    } catch (err: any) {
      console.error('assignFacilityToProperty failed:', err);
      throw err;
    }
  },

  async removeFacilityFromProperty(propertyId: number, facilityId: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const { error } = await supabase
        .from('property_facilities')
        .delete()
        .eq('property_id', propertyId)
        .eq('facility_id', facilityId);
      if (error) {
        logSupabaseError('removeFacilityFromProperty', error);
        throw new Error(`Gagal menghapus fasilitas dari properti: ${error.message}`);
      }
      return true;
    } catch (err: any) {
      console.error('removeFacilityFromProperty failed:', err);
      throw err;
    }
  },

  async assignFacilityToRoom(roomId: number, facilityId: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const { error } = await supabase
        .from('room_facilities')
        .upsert({ room_id: roomId, facility_id: facilityId }, { onConflict: 'room_id,facility_id' });
      if (error) {
        logSupabaseError('assignFacilityToRoom', error);
        throw new Error(`Gagal menetapkan fasilitas ke kamar: ${error.message}`);
      }
      return true;
    } catch (err: any) {
      console.error('assignFacilityToRoom failed:', err);
      throw err;
    }
  },

  async removeFacilityFromRoom(roomId: number, facilityId: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const { error } = await supabase
        .from('room_facilities')
        .delete()
        .eq('room_id', roomId)
        .eq('facility_id', facilityId);
      if (error) {
        logSupabaseError('removeFacilityFromRoom', error);
        throw new Error(`Gagal menghapus fasilitas dari kamar: ${error.message}`);
      }
      return true;
    } catch (err: any) {
      console.error('removeFacilityFromRoom failed:', err);
      throw err;
    }
  },

  async fetchFacilitiesForProperty(propertyId: number): Promise<Facility[]> {
    if (!isSupabaseConfigured) return [];
    try {
      const { data, error } = await supabase
        .from('property_facilities')
        .select(`
          facility_id,
          facilities (
            id,
            name,
            icon,
            category,
            description
          )
        `)
        .eq('property_id', propertyId);
      if (error) {
        logSupabaseError('fetchFacilitiesForProperty', error);
        return [];
      }
      return (data || [])
        .map((pf: any) => pf.facilities)
        .filter((f: any) => f !== null) as Facility[];
    } catch (err) {
      logSupabaseError('fetchFacilitiesForProperty', err, true);
      return [];
    }
  },

  async fetchFacilitiesForRoom(roomId: number): Promise<Facility[]> {
    if (!isSupabaseConfigured) return [];
    try {
      const { data, error } = await supabase
        .from('room_facilities')
        .select(`
          facility_id,
          facilities (
            id,
            name,
            icon,
            category,
            description
          )
        `)
        .eq('room_id', roomId);
      if (error) {
        logSupabaseError('fetchFacilitiesForRoom', error);
        return [];
      }
      return (data || [])
        .map((rf: any) => rf.facilities)
        .filter((f: any) => f !== null) as Facility[];
    } catch (err) {
      logSupabaseError('fetchFacilitiesForRoom', err, true);
      return [];
    }
  },

  async fetchMasterFacilities(): Promise<Facility[]> {
    return this.fetchFacilities();
  },

  async saveMasterFacility(fac: Partial<Facility>): Promise<Facility> {
    if (fac.id) {
      return this.updateFacility(fac.id, fac);
    } else {
      return this.createFacility(fac.name || '', fac.icon || 'Sparkles', fac.category || 'general', fac.description);
    }
  },

  async deleteMasterFacility(id: number): Promise<boolean> {
    return this.deleteFacility(id);
  },

  // --- SYSTEM LOGGERS ---
  async logActivity(adminName: string, action: string, detail: string) {
    console.log(`[ACTIVITY LOG] [${adminName}] ${action}: ${detail}`);
    
    if (isSupabaseConfigured) {
      try {
        await safeSupabaseUpsert('activity_logs', {
          admin_name: adminName,
          action: action,
          detail: detail,
          ip_address: "127.0.0.1"
        });
      } catch (err) {
        console.error('Failed to log activity to Supabase:', err);
      }
    }
  },

  async fetchActivityLogs(options?: { limit?: number; offset?: number }): Promise<ActivityLog[]> {
    return fetchTableWithFallback<ActivityLog>('activity_logs', {
      limit: options?.limit ?? 50,
      offset: options?.offset,
      orderCol: 'id',
      orderAsc: false
    });
  },

  async clearActivityLogs(): Promise<boolean> {
    if (!isSupabaseConfigured) return true;
    try {
      const srvDel = await serverCrudDelete('activity_logs', 'all');
      if (srvDel) return true;
      const { error } = await supabase.from('activity_logs').delete().neq('id', 0);
      if (error) {
        logSupabaseError('clearActivityLogs', error);
        throw error;
      }
      return true;
    } catch (err) {
      console.error('Failed to clear activity logs:', err);
      return false;
    }
  },

  async deleteActivityLog(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) return true;
    try {
      const srvDel = await serverCrudDelete('activity_logs', id);
      if (srvDel) return true;
      const { error } = await supabase.from('activity_logs').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteActivityLog', error);
        throw error;
      }
      notifyRealtimeMutation('activity_logs', 'DELETE', { id });
      return true;
    } catch (err) {
      console.error('Failed to delete activity log:', err);
      return false;
    }
  },

  // --- TENANTS ---
  async fetchTenants(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<Tenant[]> {
    return fetchTableWithFallback<Tenant>('tenants', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'id',
      orderAsc: false
    });
  },

  async saveTenant(tenant: Partial<Tenant>): Promise<Tenant> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = tenant.id;
      const payload = { ...tenant };
      delete (payload as any).id;

      const { data, error } = await safeSupabaseUpsert('tenants', payload, id);
      if (error) {
        logSupabaseError('saveTenant', error);
        throw new Error(`Gagal menyimpan tenant: ${error.message}`);
      }
      const remoteData = data && data.length > 0 ? data[0] : {};
      const finalTenant = { ...tenant, ...remoteData } as Tenant;

      try {
        const cached = localStorage.getItem('kamar_tenants_cache');
        const list: Tenant[] = cached ? JSON.parse(cached) : [];
        const idx = list.findIndex(t => t.id === finalTenant.id);
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...finalTenant };
        } else {
          list.push(finalTenant);
        }
        localStorage.setItem('kamar_tenants_cache', JSON.stringify(list));
      } catch (e) {
        // ignore localStorage errors
      }

      await this.logActivity("System", id ? "UPDATE_TENANT" : "CREATE_TENANT", `Menyimpan data penghuni: ${finalTenant.full_name} (Kamar ${finalTenant.room_number})`);
      notifyRealtimeMutation('tenants', id ? 'UPDATE' : 'INSERT', finalTenant);
      return finalTenant;
    } catch (err: any) {
      console.error('saveTenant failed:', err);
      throw err;
    }
  },

  async deleteTenant(id: string | number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('tenants', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_TENANT", `Menghapus data tenant ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('tenants').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteTenant', error);
        throw new Error(`Gagal menghapus tenant: ${error.message}`);
      }
      await this.logActivity("System", "DELETE_TENANT", `Menghapus data tenant ID: ${id}`);
      notifyRealtimeMutation('tenants', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteTenant failed:', err);
      throw err;
    }
  },

  // --- CONTRACT EXTENSIONS ---
  async fetchContractExtensions(options?: { limit?: number; offset?: number; status?: string; tenant_id?: string | number; columns?: string | readonly string[] }): Promise<ContractExtension[]> {
    const limit = resolveLimit('contract_extensions', options?.limit);
    const offset = resolveOffset(options?.offset);
    const statusParam = options?.status ? `&status=${encodeURIComponent(options.status)}` : '';
    const tenantParam = options?.tenant_id !== undefined && options?.tenant_id !== null ? `&tenant_id=${encodeURIComponent(String(options.tenant_id))}` : '';
    const { selectExpr, columnsParam } = sanitizeColumns('contract_extensions', options?.columns, tableSchemas);
    const colQuery = columnsParam ? `&columns=${encodeURIComponent(columnsParam)}` : '';
    const cacheKey = getScopedCacheKey('contract_extensions');
    const dedupeKey = `contract_extensions:${limit}:${offset}:${options?.status || ''}:${options?.tenant_id ?? ''}:${columnsParam || '*'}`;

    return dedupeInflight<ContractExtension[]>(dedupeKey, async () => {
      const getCached = (): ContractExtension[] => {
        try {
          if (typeof window !== 'undefined') {
            const raw = localStorage.getItem(cacheKey);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
          }
        } catch (e) {}
        return [];
      };

      const setCached = (items: ContractExtension[]) => {
        try {
          if (typeof window !== 'undefined' && items && items.length > 0 && !columnsParam) {
            localStorage.setItem(cacheKey, JSON.stringify(items));
          }
        } catch (e) {}
      };

      // 1. Prioritize Server-Side API endpoint
      try {
        const headers = await getAuthHeaders();
        const resp = await fetch(`/api/contract-extensions?limit=${limit}&offset=${offset}${statusParam}${tenantParam}${colQuery}`, {
          headers,
          signal: AbortSignal.timeout(5000)
        });
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && Array.isArray(json.data)) {
            queryBudget.recordRequest('contract_extensions', json.data.length);
            return json.data as ContractExtension[];
          }
        }
      } catch (apiErr) {
        // Fall through to direct Supabase client if server endpoint unavailable
      }

      // 2. Direct Supabase query if configured and not under quota restriction
      if (isSupabaseConfigured && !isQuotaRestrictionActive()) {
        try {
          let query = supabase
            .from('contract_extensions')
            .select(selectExpr)
            .order('id', { ascending: false })
            .range(offset, offset + limit - 1);

          if (options?.status) {
            query = query.eq('status', options.status);
          }
          if (options?.tenant_id) {
            query = query.eq('tenant_id', options.tenant_id);
          }

          const { data, error } = await query;
          if (!error && data) {
            queryBudget.recordRequest('contract_extensions', data.length);
            return data as unknown as ContractExtension[];
          }
          if (error) {
            logSupabaseError('fetchContractExtensions', error);
          }
        } catch (err) {
          logSupabaseError('fetchContractExtensions', err, true);
        }
      }

      return [];
    });
  },

  async saveContractExtension(ext: Partial<ContractExtension>): Promise<ContractExtension> {
    // 1. Try server-side endpoint first (Service role avoids permission denied)
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/contract-extensions', {
        method: 'POST',
        headers,
        body: JSON.stringify(ext),
        signal: AbortSignal.timeout(6000)
      });
      if (resp.ok) {
        const json = await resp.json();
        if (json.success && json.data) {
          notifyRealtimeMutation('contract_extensions', ext.id ? 'UPDATE' : 'INSERT', json.data);
          return json.data as ContractExtension;
        }
      }
    } catch (apiErr) {
      // Fall through to direct client
    }

    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = ext.id;
      const payload = { ...ext };
      delete (payload as any).id;

      const { data, error } = await safeSupabaseUpsert('contract_extensions', payload, id);
      if (error) {
        logSupabaseError('saveContractExtension', error);
        throw new Error(`Gagal menyimpan perpanjangan kontrak: ${error.message}`);
      }
      const updated = (data && data.length > 0 ? data[0] : ext) as ContractExtension;
      notifyRealtimeMutation('contract_extensions', id ? 'UPDATE' : 'INSERT', updated);
      return updated;
    } catch (err: any) {
      console.error('saveContractExtension failed:', err);
      throw err;
    }
  },

  async settleContractExtension(payload: {
    tenantId: number;
    extensionMonths: number;
    totalAmount: number;
    paymentMethod: string;
    midtransOrderId?: string;
    transactionId?: string;
    notes?: string;
  }): Promise<{ success: boolean; invoiceId: string; newDurationMonths: number; extension?: any; tenant?: any }> {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/admin/contract-extension/settle', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tenantId: payload.tenantId,
        extensionMonths: payload.extensionMonths,
        totalAmount: payload.totalAmount,
        paymentMethod: payload.paymentMethod,
        midtransOrderId: payload.midtransOrderId,
        transactionId: payload.transactionId,
        notes: payload.notes
      })
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || 'Gagal memproses perpanjangan kontrak di server.');
    }

    const result = await res.json();

    // Broadcast instant real-time mutations across local, inter-tab BroadcastChannel, and Supabase websocket
    if (result.extension) {
      notifyRealtimeMutation('contract_extensions', 'INSERT', result.extension);
    } else {
      notifyRealtimeMutation('contract_extensions', 'INSERT', {
        tenant_id: payload.tenantId,
        extension_months: payload.extensionMonths,
        total_amount: payload.totalAmount,
        payment_method: payload.paymentMethod,
        status: 'paid',
        midtrans_order_id: payload.midtransOrderId,
        invoice_id: result.invoiceId
      });
    }

    if (result.tenant) {
      notifyRealtimeMutation('tenants', 'UPDATE', result.tenant);
    } else {
      notifyRealtimeMutation('tenants', 'UPDATE', {
        id: payload.tenantId,
        duration_months: result.newDurationMonths,
        payment_status: 'paid',
        status: 'active'
      });
    }

    notifyRealtimeMutation('payments', 'INSERT');
    notifyRealtimeMutation('rooms', 'UPDATE');
    notifyRealtimeMutation('financial_transactions', 'INSERT');
    notifyRealtimeMutation('journal_entries', 'INSERT');
    notifyRealtimeMutation('accounts', 'UPDATE');

    await this.logActivity("Super Admin", "CONTRACT_EXTENSION", `Perpanjangan sewa ID tenant ${payload.tenantId} sebanyak ${payload.extensionMonths} bulan.`);

    return result;
  },

  async deleteContractExtension(id: number | string): Promise<boolean> {
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch(`/api/contract-extensions/${id}`, {
        method: 'DELETE',
        headers
      });
      if (resp.ok) {
        notifyRealtimeMutation('contract_extensions', 'DELETE', { id });
        return true;
      }
    } catch (e) {
      // Fallback
    }

    if (!isSupabaseConfigured) return false;
    try {
      const { error } = await supabase.from('contract_extensions').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteContractExtension', error);
        return false;
      }
      notifyRealtimeMutation('contract_extensions', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteContractExtension', err, true);
      return false;
    }
  },

  async deleteSurvey(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('surveys', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_SURVEY", `Menghapus data survey ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('surveys').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteSurvey', error);
        throw new Error(`Gagal menghapus survey: ${error.message}`);
      }
      await this.logActivity("System", "DELETE_SURVEY", `Menghapus data survey ID: ${id}`);
      notifyRealtimeMutation('surveys', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteSurvey failed:', err);
      throw err;
    }
  },

  async deleteBooking(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('bookings', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_BOOKING", `Menghapus data booking ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('bookings').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteBooking', error);
        throw new Error(`Gagal menghapus booking: ${error.message}`);
      }
      await this.logActivity("System", "DELETE_BOOKING", `Menghapus data booking ID: ${id}`);
      notifyRealtimeMutation('bookings', 'DELETE', { id });
      return true;
    } catch (err: any) {
      console.error('deleteBooking failed:', err);
      throw err;
    }
  },

  // --- PAYMENTS ---
  async fetchPayments(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<PaymentInvoice[]> {
    return fetchTableWithFallback<PaymentInvoice>('payments', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'payment_date',
      orderAsc: false
    });
  },

  async savePayment(payment: PaymentInvoice): Promise<PaymentInvoice> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = payment.id;
      const payload = { ...payment };
      delete (payload as any).id;

      const { error } = await safeSupabaseUpsert('payments', payload, id);
      if (error) {
        logSupabaseError('savePayment', error);
        throw new Error(`Gagal menyimpan pembayaran: ${error.message}`);
      }
      await this.logActivity("System", "UPDATE_PAYMENT", `Pembayaran ${payment.id} (${payment.tenant_name}) diupdate ke status: ${payment.status}.`);
      return payment;
    } catch (err: any) {
      console.error('savePayment failed:', err);
      throw err;
    }
  },

  // --- USERS ---
  async fetchUsers(options?: { limit?: number; offset?: number }): Promise<UserSystem[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('users', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<UserSystem[]>(`users:${limit}:${offset}`, async () => {
      // 1. Try secure server-side endpoint first (bypasses anon RLS restrictions)
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/admin/users', {
          headers,
          credentials: 'include',
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const json = await res.json();
          if (json.success && Array.isArray(json.users)) {
            queryBudget.recordRequest('users', json.users.length);
            return json.users as UserSystem[];
          }
        }
      } catch (apiErr) {
        console.warn('[Supabase API] fetchUsers fallback to client query:', apiErr);
      }

      try {
        const { data, error } = await supabase
          .from('users')
          .select('*')
          .order('id', { ascending: false })
          .range(offset, offset + limit - 1);
        if (error) {
          logSupabaseError('fetchUsers', error);
          return [];
        }
        queryBudget.recordRequest('users', (data || []).length);
        return ((data || []) as UserSystem[]).map((u: any) => {
          const normRole = u.role === 'anak owner' ? 'anak_owner' : u.role;
          return {
            ...u,
            role: normRole
          };
        }) as UserSystem[];
      } catch (err) {
        logSupabaseError('fetchUsers', err, true);
        return [];
      }
    });
  },

  async saveUser(user: Partial<UserSystem>): Promise<UserSystem> {
    // 1. Prioritize secure server-side endpoint with elevated service_role privileges
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/users/save', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify(user),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          notifyRealtimeMutation('users', user.id ? 'UPDATE' : 'INSERT', json.data);
          await this.logActivity("System", user.id ? "UPDATE_USER" : "CREATE_USER", `User ${json.data.full_name || user.full_name} (${json.data.role || user.role}) disimpan.`);
          return json.data as UserSystem;
        }
      } else {
        const errJson = await res.json().catch(() => ({}));
        if (errJson.error) {
          throw new Error(errJson.error);
        }
      }
    } catch (serverErr: any) {
      if (serverErr.message && !serverErr.message.includes('fetch') && !serverErr.message.includes('Failed to fetch') && !serverErr.message.includes('timeout')) {
        throw serverErr;
      }
      console.warn('[saveUser] Server endpoint notice, falling back to direct client save:', serverErr);
    }

    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = user.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `usr-${Date.now()}`);
      const payload = { ...user, id };
      delete (payload as any).password;

      const { data, error } = await safeSupabaseUpsert('users', payload, user.id);
      if (error) {
        logSupabaseError('saveUser', error);
        throw new Error(`Gagal menyimpan user: ${error.message}`);
      }
      const updated = (data && data.length > 0 ? data[0] : payload) as UserSystem;
      notifyRealtimeMutation('users', user.id ? 'UPDATE' : 'INSERT', updated);
      await this.logActivity("System", user.id ? "UPDATE_USER" : "CREATE_USER", `User ${updated.full_name} (${updated.role}) disimpan.`);
      
      return updated;
    } catch (err: any) {
      console.error('saveUser failed:', err);
      throw err;
    }
  },

  async assignUserProperty(userId: string, propertyId: number | null): Promise<any> {
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/admin/users/${userId}/assign-property`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ property_id: propertyId })
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || 'Gagal menugaskan properti untuk pengguna.');
    }
    return await res.json();
  },

  async deleteUser(id: string): Promise<boolean> {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/admin/users/${id}`, {
        method: 'DELETE',
        headers,
        credentials: 'include',
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        notifyRealtimeMutation('users', 'DELETE', { id });
        await this.logActivity("System", "DELETE_USER", `Menghapus user ID: ${id}`);
        return true;
      }
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || 'Gagal menghapus pengguna melalui server.');
    } catch (serverErr: any) {
      // If server responded with an error message (e.g. 403/400/RBAC rejection), never bypass to direct client delete
      if (serverErr.message && !serverErr.message.includes('fetch') && !serverErr.message.includes('Failed to fetch') && !serverErr.message.includes('timeout')) {
        throw serverErr;
      }
      console.warn('[deleteUser] Server endpoint notice, falling back to direct client deletion:', serverErr);

      if (!isSupabaseConfigured) throw new Error('Supabase not configured');
      try {
        const { error } = await supabase.from('users').delete().eq('id', id);
        if (error) {
          logSupabaseError('deleteUser', error);
          throw new Error(`Gagal menghapus user: ${error.message}`);
        }
        notifyRealtimeMutation('users', 'DELETE', { id });
        await this.logActivity("System", "DELETE_USER", `Menghapus user ID: ${id}`);

        return true;
      } catch (err: any) {
        console.error('deleteUser failed:', err);
        throw err;
      }
    }
  },

  // --- SYNC HELPERS ---
  async syncPropertyRoomCount(propertyId: number) {
    if (!isSupabaseConfigured) return;
    try {
      const { data: rooms, error: roomErr } = await supabase.from('rooms').select('*').eq('property_id', propertyId);
      if (roomErr) throw roomErr;

      const totalRooms = rooms ? rooms.length : 0;
      const availableRooms = rooms ? rooms.filter(r => r.status === 'available' || r.status === 'reserved' || !r.status).length : 0;

      const { error: propErr } = await safeSupabaseUpsert('properties', {
        total_rooms: totalRooms,
        available_rooms: availableRooms
      }, propertyId);

      if (propErr) {
        console.error('[SUPABASE SYNC Property Count Error]', propErr.message);
      } else {
        console.log('[SUPABASE SYNC Property Count Success] Prop ID:', propertyId, 'Total Rooms:', totalRooms, 'Available:', availableRooms);
      }
    } catch (err) {
      console.error('Error syncing property room count in Supabase:', err);
    }
  },

  // --- MAINTENANCE ---
  async fetchMaintenance(options?: { limit?: number; offset?: number }): Promise<Maintenance[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('maintenance', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<Maintenance[]>(`maintenance:${limit}:${offset}`, async () => {
      try {
        let { data, error } = await supabase
          .from('maintenance')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: false });

        if (error && (error.code === '42P01' || error.message?.includes('does not exist'))) {
          const fallbackRes = await supabase
            .from('maintenances')
            .select('*')
            .range(offset, offset + limit - 1)
            .order('id', { ascending: false });
          data = fallbackRes.data;
          error = fallbackRes.error;
        }

        if (error) {
          logSupabaseError('fetchMaintenance', error);
          const srvFallback = await fetchTableWithFallback<any>('maintenance', {
            limit,
            offset,
            orderCol: 'id',
            orderAsc: false
          });
          data = srvFallback;
        }
        queryBudget.recordRequest('maintenance', (data || []).length);
        return (data || []).map((m: any) => ({
          id: m.id,
          title: m.title || m.issue || 'Pemeliharaan Fasilitas',
          property_id: m.property_id || 1,
          room: m.room || m.room_number || 'Umum',
          priority: m.priority || 'Normal',
          cost: Number(m.cost || 0),
          tech: m.tech || m.technician || m.technician_name || 'Teknisi In-House',
          desc_field: m.desc_field || m.description || '',
          reported_by: m.reported_by || m.reporter || m.pelapor || 'Staf Lapangan',
          status: m.status || 'open',
          date: m.date || m.created_at?.split('T')[0] || todayJakarta(),
          created_at: m.created_at
        })) as Maintenance[];
      } catch (err) {
        logSupabaseError('fetchMaintenance', err, true);
        return [];
      }
    });
  },

  async saveMaintenance(maint: Partial<Maintenance> & {
    post_to_finance?: boolean;
    debit_account_id?: number;
    credit_account_id?: number;
    financial_category?: string;
  }): Promise<Maintenance> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = maint.id;
      const costAmount = Number(maint.cost ?? 0);
      const payload: any = {
        title: maint.title,
        property_id: maint.property_id,
        room: maint.room,
        priority: maint.priority,
        cost: costAmount,
        tech: maint.tech || 'Teknisi In-House',
        desc_field: maint.desc_field || '',
        status: maint.status || 'open',
        date: maint.date || todayJakarta()
      };
      if (maint.reported_by) {
        payload.reported_by = maint.reported_by;
      }

      let data: any = null;
      let error: any = null;

      // Primary: Secure server-side CRUD
      const srvRes = await serverCrudSave('maintenance', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        data = srvRes.data[0];
      } else {
        const clientRes = id
          ? await supabase.from('maintenance').update(payload).eq('id', id).select().single()
          : await supabase.from('maintenance').insert(payload).select().single();
        data = clientRes.data;
        error = clientRes.error;

        if (error && error.message?.includes('reported_by')) {
          delete payload.reported_by;
          const retryRes = id
            ? await supabase.from('maintenance').update(payload).eq('id', id).select().single()
            : await supabase.from('maintenance').insert(payload).select().single();
          data = retryRes.data;
          error = retryRes.error;
        }

        if (error && (error.code === '42P01' || error.message?.includes('does not exist'))) {
          const fallbackRes = id
            ? await supabase.from('maintenances').update(payload).eq('id', id).select().single()
            : await supabase.from('maintenances').insert(payload).select().single();
          data = fallbackRes.data;
          error = fallbackRes.error;
        }

        if (error) {
          logSupabaseError('saveMaintenance', error);
          throw error;
        }
      }

      const finalRecord = {
        ...payload,
        id: data?.id || id,
        reported_by: maint.reported_by || 'Staf Lapangan',
        tech: maint.tech || 'Teknisi In-House'
      };

      // Automatic Financial Integration (Opsional: langsung masuk ke laporan keuangan)
      if (maint.post_to_finance && costAmount > 0) {
        try {
          const debitAcc = maint.debit_account_id || 5100; // 5100: Beban Pemeliharaan & Perbaikan Gedung/Fasilitas
          const creditAcc = maint.credit_account_id || 1010; // 1010: Kas Utama / Bank Operasional
          const category = maint.financial_category || 'Pemeliharaan & Perbaikan';
          const roomLabel = maint.room ? `Kamar ${maint.room}` : 'Area Umum';
          const desc = `[BIAYA PERBAIKAN] ${roomLabel} - ${maint.title || 'Perbaikan Fasilitas'} (Teknisi: ${maint.tech || 'In-House'})`;

          await this.recordFinancialExpense(
            debitAcc,
            creditAcc,
            costAmount,
            desc,
            category,
            maint.property_id || null,
            'maintenance',
            String(finalRecord.id || ''),
            maint.reported_by || 'Staff Maintenance'
          );
          console.log(`[saveMaintenance] Successfully posted financial transaction: ${desc}, amount: Rp ${costAmount}`);
        } catch (finErr) {
          console.warn('[saveMaintenance] Optional financial transaction auto-post warning:', finErr);
        }
      }

      notifyRealtimeMutation('maintenance', id ? 'UPDATE' : 'INSERT', finalRecord);
      return finalRecord as Maintenance;
    } catch (err) {
      logSupabaseError('saveMaintenance', err, true);
      throw err;
    }
  },

  async deleteMaintenance(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('maintenance', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_MAINTENANCE", `Menghapus tiket maintenance ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('maintenance').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteMaintenance', error);
        throw error;
      }
      notifyRealtimeMutation('maintenance', 'DELETE', { id });
      await this.logActivity("System", "DELETE_MAINTENANCE", `Menghapus tiket maintenance ID: ${id}`);
      return true;
    } catch (err) {
      logSupabaseError('deleteMaintenance', err, true);
      throw err;
    }
  },

  // --- PETTY CASH REQUESTS ---
  async fetchPettyCashRequests(options?: { limit?: number; offset?: number }): Promise<PettyCashRequest[]> {
    return fetchTableWithFallback<PettyCashRequest>('petty_cash_requests', {
      limit: options?.limit,
      offset: options?.offset,
      orderCol: 'id',
      orderAsc: true
    });
  },

  async savePettyCashRequest(request: Partial<PettyCashRequest>): Promise<PettyCashRequest> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = request.id;
      const payload: any = {
        applicant: request.applicant,
        amount: request.amount,
        purpose: request.purpose,
        status: request.status,
        date: request.date
      };
      if (request.property_id !== undefined) payload.property_id = request.property_id;

      const srvRes = await serverCrudSave('petty_cash_requests', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        return srvRes.data[0] as PettyCashRequest;
      }

      const { data, error } = id
        ? await supabase.from('petty_cash_requests').update(payload).eq('id', id).select().single()
        : await supabase.from('petty_cash_requests').insert(payload).select().single();
      if (error) {
        logSupabaseError('savePettyCashRequest', error);
        throw error;
      }
      notifyRealtimeMutation('petty_cash_requests', id ? 'UPDATE' : 'INSERT', data);
      return data as PettyCashRequest;
    } catch (err) {
      logSupabaseError('savePettyCashRequest', err, true);
      throw err;
    }
  },

  async deletePettyCashRequest(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('petty_cash_requests', id);
      if (srvDel) {
        await this.logActivity("System", "DELETE_PETTY_CASH", `Menghapus pengajuan kas kecil ID: ${id}`);
        return true;
      }
      const { error } = await supabase.from('petty_cash_requests').delete().eq('id', id);
      if (error) {
        logSupabaseError('deletePettyCashRequest', error);
        throw error;
      }
      notifyRealtimeMutation('petty_cash_requests', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deletePettyCashRequest', err, true);
      throw err;
    }
  },

  // --- FIXED ASSETS ---
  async fetchFixedAssets(options?: { limit?: number; offset?: number }): Promise<FixedAsset[]> {
    if (!isSupabaseConfigured) {
      return [];
    }
    const limit = resolveLimit('fixed_assets', options?.limit);
    const offset = resolveOffset(options?.offset);

    return dedupeInflight<FixedAsset[]>(`fixed_assets:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('fixed_assets')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: true });
        
        let rows = data;
        if (error) {
          logSupabaseError('fetchFixedAssets', error);
          rows = await fetchTableWithFallback<any>('fixed_assets', {
            limit,
            offset,
            orderCol: 'id',
            orderAsc: true
          });
        }

        if (!rows || rows.length === 0) {
          return [];
        }

        queryBudget.recordRequest('fixed_assets', rows.length);
        return rows.map((item: any) => ({
          id: item.id,
          name: item.name,
          property_id: item.property_id ? Number(item.property_id) : undefined,
          location: item.location || '',
          category: item.category || 'Elektronik & AC',
          cost: Number(item.cost || 0),
          lifeYears: Number(item.life_years || item.lifeYears || 1),
          residual: Number(item.residual || 0),
          deprRate: Number(item.depr_rate || item.deprRate || 0),
          accumDepr: Number(item.accum_depr || item.accumDepr || 0),
          maintenance_interval_months: item.maintenance_interval_months ? Number(item.maintenance_interval_months) : 3,
          last_maintenance_date: item.last_maintenance_date || '',
          next_maintenance_date: item.next_maintenance_date || '',
          maintenance_notes: item.maintenance_notes || '',
          last_repair_cost: item.last_repair_cost ? Number(item.last_repair_cost) : undefined,
          condition: item.condition || 'Baik',
          created_at: item.created_at
        }));
      } catch (err) {
        logSupabaseError('fetchFixedAssets', err, true);
        return [];
      }
    });
  },

  async saveFixedAsset(asset: Partial<FixedAsset>): Promise<FixedAsset> {
    const id = asset.id;
    const finalRecord: FixedAsset = {
      id: id || Date.now(),
      name: asset.name || '',
      property_id: asset.property_id,
      location: asset.location || '',
      category: asset.category || 'Elektronik & AC',
      cost: Number(asset.cost ?? 0),
      lifeYears: Number(asset.lifeYears ?? 1),
      residual: Number(asset.residual ?? 0),
      deprRate: Number(asset.deprRate ?? 0),
      accumDepr: Number(asset.accumDepr ?? 0),
      maintenance_interval_months: asset.maintenance_interval_months ?? 3,
      last_maintenance_date: asset.last_maintenance_date || '',
      next_maintenance_date: asset.next_maintenance_date || '',
      maintenance_notes: asset.maintenance_notes || '',
      last_repair_cost: asset.last_repair_cost !== undefined ? Number(asset.last_repair_cost) : undefined,
      condition: asset.condition || 'Baik',
      created_at: new Date().toISOString()
    };

    if (!isSupabaseConfigured) {
      throw new Error('Supabase not configured');
    }

    try {
      const payload: any = {
        name: asset.name,
        cost: asset.cost ?? 0,
        life_years: asset.lifeYears ?? 1,
        residual: asset.residual ?? 0,
        depr_rate: asset.deprRate ?? 0,
        accum_depr: asset.accumDepr ?? 0
      };

      if (asset.property_id !== undefined) payload.property_id = asset.property_id;
      if (asset.location !== undefined) payload.location = asset.location;
      if (asset.category !== undefined) payload.category = asset.category;
      if (asset.maintenance_interval_months !== undefined) payload.maintenance_interval_months = asset.maintenance_interval_months;
      if (asset.last_maintenance_date !== undefined) payload.last_maintenance_date = asset.last_maintenance_date;
      if (asset.next_maintenance_date !== undefined) payload.next_maintenance_date = asset.next_maintenance_date;
      if (asset.maintenance_notes !== undefined) payload.maintenance_notes = asset.maintenance_notes;
      if (asset.condition !== undefined) payload.condition = asset.condition;
      if (asset.last_repair_cost !== undefined) payload.last_repair_cost = Number(asset.last_repair_cost);

      // Primary: Secure server-side CRUD
      const srvRes = await serverCrudSave('fixed_assets', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const srvRow = srvRes.data[0];
        finalRecord.id = srvRow.id;
        finalRecord.created_at = srvRow.created_at || finalRecord.created_at;
        notifyRealtimeMutation('fixed_assets', id ? 'UPDATE' : 'INSERT', finalRecord);
        return finalRecord;
      }

      let { data, error } = id
        ? await supabase.from('fixed_assets').update(payload).eq('id', id).select().single()
        : await supabase.from('fixed_assets').insert(payload).select().single();

      // Safe fallback if optional maintenance or property columns don't exist yet on user's remote table
      if (error && (
        error.message?.includes('property_id') ||
        error.message?.includes('maintenance_interval_months') ||
        error.message?.includes('last_maintenance_date') ||
        error.message?.includes('next_maintenance_date') ||
        error.message?.includes('maintenance_notes') ||
        error.message?.includes('condition') ||
        error.message?.includes('category') ||
        error.message?.includes('location') ||
        error.message?.includes('last_repair_cost')
      )) {
        if (error.message?.includes('property_id')) delete payload.property_id;
        delete payload.maintenance_interval_months;
        delete payload.last_maintenance_date;
        delete payload.next_maintenance_date;
        delete payload.maintenance_notes;
        delete payload.condition;
        delete payload.category;
        delete payload.location;
        delete payload.last_repair_cost;

        const retryRes = id
          ? await supabase.from('fixed_assets').update(payload).eq('id', id).select().single()
          : await supabase.from('fixed_assets').insert(payload).select().single();
        data = retryRes.data;
        error = retryRes.error;
      }

      if (error) {
        logSupabaseError('saveFixedAsset', error);
        throw error;
      } else if (data) {
        finalRecord.id = data.id;
        finalRecord.created_at = data.created_at;
      }

      notifyRealtimeMutation('fixed_assets', id ? 'UPDATE' : 'INSERT', finalRecord);
      return finalRecord;
    } catch (err) {
      logSupabaseError('saveFixedAsset', err, true);
      throw err;
    }
  },

  async deleteFixedAsset(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase not configured');
    }

    try {
      const srvDel = await serverCrudDelete('fixed_assets', id);
      if (srvDel) return true;
      const { error } = await supabase.from('fixed_assets').delete().eq('id', id);
      if (error) {
        logSupabaseError('deleteFixedAsset', error);
        throw error;
      }
      notifyRealtimeMutation('fixed_assets', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteFixedAsset', err, true);
      throw err;
    }
  },

  // --- BUDGETS ---
  async fetchBudgets(options?: { limit?: number; offset?: number }): Promise<Budget[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('budgets', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<Budget[]>(`budgets:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('budgets')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: true });
        if (error) {
          logSupabaseError('fetchBudgets', error);
          return [];
        }
        queryBudget.recordRequest('budgets', (data || []).length);
        return (data || []).map((item: any) => ({
          id: item.id,
          category: item.category,
          limit: Number(item.limit_amount || 0),
          spent: Number(item.spent || 0),
          created_at: item.created_at
        }));
      } catch (err) {
        logSupabaseError('fetchBudgets', err, true);
        return [];
      }
    });
  },

  async saveBudget(budget: Partial<Budget>): Promise<Budget> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = budget.id;
      const payload = {
        category: budget.category,
        limit_amount: budget.limit,
        spent: budget.spent
      };
      const srvRes = await serverCrudSave('budgets', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const d = srvRes.data[0];
        return {
          id: d.id,
          category: d.category,
          limit: Number(d.limit_amount || 0),
          spent: Number(d.spent || 0),
          created_at: d.created_at
        };
      }
      const { data, error } = id
        ? await supabase.from('budgets').update(payload).eq('id', id).select().single()
        : await supabase.from('budgets').insert(payload).select().single();
      if (error) {
        logSupabaseError('saveBudget', error);
        throw error;
      }
      notifyRealtimeMutation('budgets', id ? 'UPDATE' : 'INSERT', data);
      return {
        id: data.id,
        category: data.category,
        limit: Number(data.limit_amount || 0),
        spent: Number(data.spent || 0),
        created_at: data.created_at
      };
    } catch (err) {
      logSupabaseError('saveBudget', err, true);
      throw err;
    }
  },

  async deleteBudget(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('budgets', id);
      if (srvDel) return true;
      const { error } = await supabase.from('budgets').delete().eq('id', id);
      if (error) throw error;
      notifyRealtimeMutation('budgets', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteBudget', err, true);
      throw err;
    }
  },

  // --- VENDORS ---
  async fetchVendors(options?: { limit?: number; offset?: number }): Promise<Vendor[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('vendors', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<Vendor[]>(`vendors:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('vendors')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: true });
        if (error) {
          logSupabaseError('fetchVendors', error);
          return [];
        }
        queryBudget.recordRequest('vendors', (data || []).length);
        return data as Vendor[];
      } catch (err) {
        logSupabaseError('fetchVendors', err, true);
        return [];
      }
    });
  },

  async saveVendor(vendor: Partial<Vendor>): Promise<Vendor> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = vendor.id;
      const payload = {
        name: vendor.name,
        phone: vendor.phone,
        category: vendor.category
      };
      const srvRes = await serverCrudSave('vendors', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        return srvRes.data[0] as Vendor;
      }
      const { data, error } = id
        ? await supabase.from('vendors').update(payload).eq('id', id).select().single()
        : await supabase.from('vendors').insert(payload).select().single();
      if (error) {
        logSupabaseError('saveVendor', error);
        throw error;
      }
      notifyRealtimeMutation('vendors', id ? 'UPDATE' : 'INSERT', data);
      return data as Vendor;
    } catch (err) {
      logSupabaseError('saveVendor', err, true);
      throw err;
    }
  },

  async deleteVendor(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('vendors', id);
      if (srvDel) return true;
      const { error } = await supabase.from('vendors').delete().eq('id', id);
      if (error) throw error;
      notifyRealtimeMutation('vendors', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteVendor', err, true);
      throw err;
    }
  },

  // --- PURCHASE ORDERS ---
  async fetchPurchaseOrders(options?: { limit?: number; offset?: number }): Promise<PurchaseOrder[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('purchase_orders', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<PurchaseOrder[]>(`purchase_orders:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('purchase_orders')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: false });
        if (error) {
          logSupabaseError('fetchPurchaseOrders', error);
          return [];
        }
        queryBudget.recordRequest('purchase_orders', (data || []).length);
        return data as PurchaseOrder[];
      } catch (err) {
        logSupabaseError('fetchPurchaseOrders', err, true);
        return [];
      }
    });
  },

  async savePurchaseOrder(po: Partial<PurchaseOrder>): Promise<PurchaseOrder> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = po.id;
      const payload = {
        vendor: po.vendor,
        items: po.items,
        amount: po.amount,
        status: po.status,
        date: po.date
      };
      const srvRes = await serverCrudSave('purchase_orders', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        return srvRes.data[0] as PurchaseOrder;
      }
      const { data, error } = id
        ? await supabase.from('purchase_orders').update(payload).eq('id', id).select().single()
        : await supabase.from('purchase_orders').insert(payload).select().single();
      if (error) {
        logSupabaseError('savePurchaseOrder', error);
        throw error;
      }
      notifyRealtimeMutation('purchase_orders', id ? 'UPDATE' : 'INSERT', data);
      return data as PurchaseOrder;
    } catch (err) {
      logSupabaseError('savePurchaseOrder', err, true);
      throw err;
    }
  },

  async deletePurchaseOrder(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('purchase_orders', id);
      if (srvDel) return true;
      const { error } = await supabase.from('purchase_orders').delete().eq('id', id);
      if (error) throw error;
      notifyRealtimeMutation('purchase_orders', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deletePurchaseOrder', err, true);
      throw err;
    }
  },

  // --- INVENTORY ITEMS ---
  async fetchInventoryItems(options?: { limit?: number; offset?: number }): Promise<InventoryItem[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('inventory_items', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<InventoryItem[]>(`inventory_items:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('inventory_items')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: true });
        if (error) {
          logSupabaseError('fetchInventoryItems', error);
          return [];
        }
        queryBudget.recordRequest('inventory_items', (data || []).length);
        return (data || []).map((item: any) => ({
          id: item.id,
          name: item.name,
          stock: Number(item.stock),
          unit: item.unit,
          minStock: Number(item.min_stock),
          category: item.category,
          created_at: item.created_at
        }));
      } catch (err) {
        logSupabaseError('fetchInventoryItems', err, true);
        return [];
      }
    });
  },

  async saveInventoryItem(item: Partial<InventoryItem>): Promise<InventoryItem> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = item.id;
      const payload = {
        name: item.name,
        stock: item.stock,
        unit: item.unit,
        min_stock: item.minStock,
        category: item.category
      };
      const srvRes = await serverCrudSave('inventory_items', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const d = srvRes.data[0];
        return {
          id: d.id,
          name: d.name,
          stock: Number(d.stock),
          unit: d.unit,
          minStock: Number(d.min_stock),
          category: d.category,
          created_at: d.created_at
        };
      }
      const { data, error } = id
        ? await supabase.from('inventory_items').update(payload).eq('id', id).select().single()
        : await supabase.from('inventory_items').insert(payload).select().single();
      if (error) {
        logSupabaseError('saveInventoryItem', error);
        throw error;
      }
      notifyRealtimeMutation('inventory_items', id ? 'UPDATE' : 'INSERT', data);
      return {
        id: data.id,
        name: data.name,
        stock: Number(data.stock),
        unit: data.unit,
        minStock: Number(data.min_stock),
        category: data.category,
        created_at: data.created_at
      };
    } catch (err) {
      logSupabaseError('saveInventoryItem', err, true);
      throw err;
    }
  },

  async deleteInventoryItem(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('inventory_items', id);
      if (srvDel) return true;
      const { error } = await supabase.from('inventory_items').delete().eq('id', id);
      if (error) throw error;
      notifyRealtimeMutation('inventory_items', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteInventoryItem', err, true);
      throw err;
    }
  },

  // --- BANK STATEMENT ITEMS ---
  async fetchBankStatementItems(options?: { limit?: number; offset?: number }): Promise<BankStatementItem[]> {
    if (!isSupabaseConfigured) return [];
    const limit = resolveLimit('bank_statement_items', options?.limit);
    const offset = resolveOffset(options?.offset);
    return dedupeInflight<BankStatementItem[]>(`bank_statement_items:${limit}:${offset}`, async () => {
      try {
        const { data, error } = await supabase
          .from('bank_statement_items')
          .select('*')
          .range(offset, offset + limit - 1)
          .order('id', { ascending: true });
        if (error) {
          logSupabaseError('fetchBankStatementItems', error);
          return [];
        }
        queryBudget.recordRequest('bank_statement_items', (data || []).length);
        return (data || []).map((item: any) => ({
          id: item.id,
          date: item.date,
          desc: item.desc,
          amount: Number(item.amount),
          type: item.type,
          matched: item.matched,
          matchedRef: item.matched_ref,
          created_at: item.created_at
        }));
      } catch (err) {
        logSupabaseError('fetchBankStatementItems', err, true);
        return [];
      }
    });
  },

  async saveBankStatementItem(stmt: Partial<BankStatementItem>): Promise<BankStatementItem> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const id = stmt.id;
      const payload = {
        date: stmt.date,
        desc: stmt.desc,
        amount: stmt.amount,
        type: stmt.type,
        matched: stmt.matched,
        matched_ref: stmt.matchedRef
      };
      const srvRes = await serverCrudSave('bank_statement_items', payload, id);
      if (!srvRes.error && srvRes.data && srvRes.data.length > 0) {
        const d = srvRes.data[0];
        return {
          id: d.id,
          date: d.date,
          desc: d.desc,
          amount: Number(d.amount),
          type: d.type,
          matched: d.matched,
          matchedRef: d.matched_ref,
          created_at: d.created_at
        };
      }
      const { data, error } = id
        ? await supabase.from('bank_statement_items').update(payload).eq('id', id).select().single()
        : await supabase.from('bank_statement_items').insert(payload).select().single();
      if (error) {
        logSupabaseError('saveBankStatementItem', error);
        throw error;
      }
      notifyRealtimeMutation('bank_statement_items', id ? 'UPDATE' : 'INSERT', data);
      return {
        id: data.id,
        date: data.date,
        desc: data.desc,
        amount: Number(data.amount),
        type: data.type,
        matched: data.matched,
        matchedRef: data.matched_ref,
        created_at: data.created_at
      };
    } catch (err) {
      logSupabaseError('saveBankStatementItem', err, true);
      throw err;
    }
  },

  async deleteBankStatementItem(id: number): Promise<boolean> {
    if (!isSupabaseConfigured) throw new Error('Supabase not configured');
    try {
      const srvDel = await serverCrudDelete('bank_statement_items', id);
      if (srvDel) return true;
      const { error } = await supabase.from('bank_statement_items').delete().eq('id', id);
      if (error) throw error;
      notifyRealtimeMutation('bank_statement_items', 'DELETE', { id });
      return true;
    } catch (err) {
      logSupabaseError('deleteBankStatementItem', err, true);
      throw err;
    }
  },

  // --- MIDTRANS CLEARING & RECONCILIATION ---
  async fetchMidtransClearingTransactions(options?: { limit?: number; offset?: number; columns?: string | readonly string[] }): Promise<MidtransClearingTransaction[]> {
    const raw = await fetchTableWithFallback<any>('midtrans_clearing_transactions', {
      limit: options?.limit,
      offset: options?.offset,
      columns: options?.columns,
      orderCol: 'id',
      orderAsc: false
    });
    return (raw || []).map((item: any) => ({
      id: item.id,
      payment_id: item.payment_id,
      booking_id: item.booking_id,
      survey_id: item.survey_id,
      contract_extension_id: item.contract_extension_id,
      midtrans_order_id: item.midtrans_order_id,
      midtrans_transaction_id: item.midtrans_transaction_id,
      gross_amount: Number(item.gross_amount || 0),
      fee_amount: Number(item.fee_amount || 0),
      net_amount: Number(item.net_amount || 0),
      reconciled_amount: Number(item.reconciled_amount || 0),
      outstanding_amount: Number(item.outstanding_amount || 0),
      clearing_status: item.clearing_status,
      property_id: item.property_id,
      tenant_name: item.tenant_name,
      created_at: item.created_at,
      settled_at: item.settled_at
    }));
  },

  async fetchBankReconciliationMatches(options?: { limit?: number; offset?: number }): Promise<BankReconciliationMatch[]> {
    const raw = await fetchTableWithFallback<any>('bank_reconciliation_matches', {
      limit: options?.limit,
      offset: options?.offset,
      orderCol: 'id',
      orderAsc: false
    });
    return (raw || []).map((item: any) => ({
      id: item.id,
      bank_statement_id: item.bank_statement_id,
      clearing_transaction_id: item.clearing_transaction_id,
      matched_amount: Number(item.matched_amount || 0),
      fee_amount: Number(item.fee_amount || 0),
      difference_amount: Number(item.difference_amount || 0),
      adjustment_category: item.adjustment_category,
      status: item.status,
      notes: item.notes,
      created_by: item.created_by,
      created_at: item.created_at,
      property_id: item.property_id
    }));
  },

  async resetPlayground() {
    window.location.reload();
  }
};

export { egressGuard, measureJsonSize, useEgressDiagnostics } from './egressGuard';

