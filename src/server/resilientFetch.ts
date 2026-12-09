/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Resilient Supabase network wrapper, Cloudflare 5xx HTML sanitizer,
 * and last-known-good table cache for server.ts.
 */

export const serverLastKnownTableCache = new Map<string, any[]>();

/**
 * Invalidates all cached snapshots for a specific table (across all roles/property scopes)
 * whenever a mutation occurs on the server so subsequent reads reflect fresh real-time state.
 */
export function invalidateServerTableCache(tableName?: string) {
  if (!tableName) {
    serverLastKnownTableCache.clear();
    return;
  }
  const prefix = `${tableName}:`;
  for (const key of Array.from(serverLastKnownTableCache.keys())) {
    if (key === tableName || key.startsWith(prefix)) {
      serverLastKnownTableCache.delete(key);
    }
  }
}

/**
 * Sanitizes raw Cloudflare/HTML 5xx error pages (e.g. Error 526 hibernation pool wake-up)
 * into a clean single-line message.
 */
export function sanitizeSupabaseErrorMessage(rawErr: any): { message: string; isTransient5xx: boolean } {
  const raw = typeof rawErr === 'string' ? rawErr : (rawErr?.message || String(rawErr || ''));
  const lower = raw.toLowerCase();
  const isHtmlOrCloudflare =
    lower.includes('<!doctype html') ||
    lower.includes('<html') ||
    lower.includes('cloudflare') ||
    lower.includes('hibernation-pool') ||
    lower.includes('error code 52') ||
    lower.includes('5xx-error-landing');

  if (isHtmlOrCloudflare) {
    const codeMatch = raw.match(/Error code\s+(\d{3})/i) || raw.match(/errorcode_(\d{3})/i);
    const code = codeMatch ? codeMatch[1] : '526';
    const isHibernation = lower.includes('hibernation-pool');
    return {
      message: isHibernation
        ? `Supabase instance sedang bangun dari mode hibernasi Cloudflare (HTTP ${code}). Koneksi otomatis disinkronkan ulang.`
        : `Transisi jaringan sementara pada gateway Cloudflare Supabase (HTTP ${code}). Otomatis mencoba ulang.`,
      isTransient5xx: true
    };
  }
  return {
    message: raw.replace(/\s+/g, ' ').trim(),
    isTransient5xx: /502|503|504|520|521|522|523|524|525|526|530|fetch failed|econnreset|etimedout/i.test(raw)
  };
}

/**
 * Normalizes room rows returned by the server, automatically releasing expired 15-minute booking holds (R18.2).
 */
export function normalizeServerRoomRecords(rows: any[]): any[] {
  if (!Array.isArray(rows)) return [];
  const nowMs = Date.now();
  return rows.map((r: any) => {
    const rawFacs = Array.isArray(r.facilities) ? r.facilities : [];
    const isPremPlus = rawFacs.some((item: any) => typeof item === 'string' && item === '__ROOM_TYPE:Premium Plus__');
    const isExpiredHold =
      r.status === 'reserved' &&
      r.hold_expires_at &&
      new Date(r.hold_expires_at).getTime() <= nowMs;
    return {
      ...r,
      status: isExpiredHold ? 'available' : r.status,
      current_tenant_name: isExpiredHold ? null : r.current_tenant_name,
      room_type: isPremPlus ? 'Premium Plus' : r.room_type,
      facilities: rawFacs.filter((item: any) => !(typeof item === 'string' && item.startsWith('__ROOM_TYPE:')))
    };
  });
}

let isResilientFetchInstalled = false;

/**
 * Installs a global resilient fetch wrapper for *.supabase.co to transparently retry
 * Cloudflare hibernation (520-530 / 502-504) and convert any remaining HTML 5xx pages into clean JSON.
 */
export function installGlobalResilientSupabaseFetch() {
  if (isResilientFetchInstalled) return;
  const originalGlobalFetch = globalThis.fetch;
  if (typeof originalGlobalFetch !== 'function') return;
  isResilientFetchInstalled = true;

  globalThis.fetch = (async (input: any, init?: any) => {
    const urlStr = typeof input === 'string' ? input : (input?.url || String(input || ''));
    const isSupabaseCall = urlStr.includes('.supabase.co') || urlStr.includes('.supabase.in');
    if (!isSupabaseCall) {
      return originalGlobalFetch(input, init);
    }

    const maxAttempts = 3;
    let lastRes: Response | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await originalGlobalFetch(input, init);
        const isTransientGatewayStatus =
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504 ||
          (res.status >= 520 && res.status <= 530);

        if (!isTransientGatewayStatus) {
          return res;
        }

        lastRes = res;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900 * attempt));
          continue;
        }
      } catch (netErr: any) {
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900 * attempt));
          continue;
        }
        const clean = sanitizeSupabaseErrorMessage(netErr);
        return new Response(
          JSON.stringify({
            message: clean.message,
            code: 'SUPABASE_TRANSIENT_NET_ERR',
            details: clean.message,
            hint: 'Automatic retry exhausted'
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    if (lastRes) {
      const contentType = (lastRes.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        const htmlBody = await lastRes.text().catch(() => '');
        const clean = sanitizeSupabaseErrorMessage(htmlBody || `HTTP ${lastRes.status}`);
        return new Response(
          JSON.stringify({
            message: clean.message,
            code: `SUPABASE_CF_${lastRes.status}`,
            details: clean.message,
            hint: 'Supabase hibernation pool wake-up in progress'
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return lastRes;
    }

    return originalGlobalFetch(input, init);
  }) as typeof fetch;
}
