/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-side Real-Time Mutation Hub:
 * Tracks per-table mutation versions and coordinates cache invalidation
 * so every backend mutation immediately invalidates stale snapshots.
 */

import { invalidateServerTableCache } from './resilientFetch';

const tableVersionMap = new Map<string, number>();

export function bumpServerTableVersion(tableName: string): number {
  const nextVersion = Date.now();
  tableVersionMap.set(tableName, nextVersion);
  invalidateServerTableCache(tableName);
  return nextVersion;
}

export function getServerTableVersions(): Record<string, number> {
  const snapshot: Record<string, number> = {};
  tableVersionMap.forEach((ver, tbl) => {
    snapshot[tbl] = ver;
  });
  return snapshot;
}
