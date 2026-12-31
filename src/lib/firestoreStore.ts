import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  AuditLog,
  MonitoringEvent,
  QuarantineItem,
  Source,
  SourceRun,
  SystemSettings,
  VpnNode,
} from '../types';

export const ADMIN_EMAIL = 'bazachecker@gmail.com';

export function isVerifiedAdmin(user: User | null): boolean {
  return Boolean(user && user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL);
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function isValidFirestoreId(id: string): boolean {
  return /^[a-zA-Z0-9_\-]{1,128}$/.test(id);
}

// Keep keys strictly synchronized with firestore.rules
function clampStr(v: string | undefined, max: number): string {
  return (v || '').slice(0, max);
}

export async function ensureUserRecord(user: User): Promise<'admin' | 'operator' | 'viewer'> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return (data.role as 'admin' | 'operator' | 'viewer') || 'viewer';
    }
    const role: 'admin' | 'viewer' = isVerifiedAdmin(user) ? 'admin' : 'viewer';
    const now = new Date().toISOString();
    await setDoc(ref, {
      id: user.uid,
      email: clampStr(user.email || 'unknown@local', 256),
      role,
      displayName: clampStr(user.displayName || user.email || 'User', 128),
      createdAt: now,
      updatedAt: now,
    });
    return role;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchSources(): Promise<Source[]> {
  try {
    const q = query(collection(db, 'sources'), orderBy('createdAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Source);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'sources');
  }
}

export async function saveSource(source: Source): Promise<void> {
  const id = isValidFirestoreId(source.id) ? source.id : makeId('src');
  const payload = {
    id,
    name: clampStr(source.name, 128),
    url: clampStr(source.url, 1024),
    type: source.type,
    status: source.status,
    totalNodes: Math.max(0, Math.min(100000, Number(source.totalNodes) || 0)),
    workingNodes: Math.max(0, Math.min(100000, Number(source.workingNodes) || 0)),
    quarantinedNodes: Math.max(0, Math.min(100000, Number(source.quarantinedNodes) || 0)),
    duplicateNodes: Math.max(0, Math.min(100000, Number(source.duplicateNodes) || 0)),
    lastCheckedAt: clampStr(source.lastCheckedAt || new Date().toISOString(), 64),
    reputationScore: Math.max(0, Math.min(100, Number(source.reputationScore) || 50)),
    updateFrequencyHours: Math.max(0, Math.min(720, Number(source.updateFrequencyHours) || 12)),
    ...(source.lastError ? { lastError: clampStr(source.lastError, 512) } : {}),
    ...(source.notes ? { notes: clampStr(source.notes, 512) } : {}),
    createdAt: clampStr(source.createdAt || new Date().toISOString(), 64),
  };
  try {
    await setDoc(doc(db, 'sources', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `sources/${id}`);
  }
}

export async function updateSourceFields(source: Source, patch: Partial<Source>): Promise<void> {
  const merged: Source = { ...source, ...patch };
  await saveSource(merged);
}

export async function removeSource(sourceId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'sources', sourceId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `sources/${sourceId}`);
  }
}

export async function fetchSourceRuns(): Promise<SourceRun[]> {
  try {
    const q = query(collection(db, 'sourceRuns'), orderBy('timestamp', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as SourceRun);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'sourceRuns');
  }
}

export async function saveSourceRun(run: SourceRun): Promise<void> {
  const id = isValidFirestoreId(run.id) ? run.id : makeId('run');
  const payload = {
    id,
    sourceId: isValidFirestoreId(run.sourceId) ? run.sourceId : makeId('src'),
    ...(run.sourceName ? { sourceName: clampStr(run.sourceName, 128) } : {}),
    status: run.status,
    ...(run.detectedFormat ? { detectedFormat: clampStr(run.detectedFormat, 64) } : {}),
    ...(typeof run.bytesFetched === 'number' ? { bytesFetched: Math.max(0, run.bytesFetched) } : {}),
    ...(typeof run.httpStatus === 'number' ? { httpStatus: Math.max(0, Math.min(599, run.httpStatus)) } : {}),
    totalFound: Math.max(0, run.totalFound),
    importedCount: Math.max(0, run.importedCount),
    duplicateCount: Math.max(0, run.duplicateCount),
    quarantinedCount: Math.max(0, run.quarantinedCount),
    ...(run.errorMessage ? { errorMessage: clampStr(run.errorMessage, 512) } : {}),
    timestamp: clampStr(run.timestamp || new Date().toISOString(), 64),
  };
  try {
    await setDoc(doc(db, 'sourceRuns', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `sourceRuns/${id}`);
  }
}

export async function fetchNodes(): Promise<VpnNode[]> {
  try {
    const q = query(collection(db, 'nodes'), orderBy('firstSeen', 'desc'), limit(200));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as VpnNode);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'nodes');
  }
}

/**
 * Deduplicating upsert into Firestore `nodes` collection.
 * Preserves multi-source origin (`sourceIds[]`) when identical `configurationHash` nodes arrive from multiple feeds.
 */
export async function upsertNodesDeduplicated(
  incomingNodes: VpnNode[],
  existingNodes: VpnNode[],
  sourceName: string
): Promise<{ created: number; merged: number }> {
  const existingById = new Map(existingNodes.map((n) => [n.id, n]));
  const batch = writeBatch(db);
  let created = 0;
  let merged = 0;
  const now = new Date().toISOString();

  // Bound batch write to stay safely under Firestore's 500-op limit
  for (const node of incomingNodes.slice(0, 150)) {
    const id = isValidFirestoreId(node.id) ? node.id : makeId('node');
    const prev = existingById.get(id);

    if (prev) {
      merged++;
      const mergedSources = Array.from(new Set([...(prev.sourceIds || [prev.sourceId]), node.sourceId])).slice(0, 25);
      const docData = {
        id,
        sourceId: prev.sourceId,
        sourceIds: mergedSources,
        sourceName: clampStr(prev.sourceName || sourceName, 128),
        protocol: prev.protocol,
        hostname: clampStr(prev.hostname, 256),
        port: prev.port,
        label: clampStr(prev.label || node.label, 160),
        country: clampStr(prev.country || node.country, 64),
        countryCode: clampStr(prev.countryCode || node.countryCode, 16),
        geoConfidence: prev.geoConfidence || node.geoConfidence || 'unknown',
        configurationHash: clampStr(prev.configurationHash, 128),
        validationStatus: prev.validationStatus,
        probeStatus: prev.probeStatus,
        latencyMs: Math.max(0, Math.min(60000, Number(prev.latencyMs) || 0)),
        stabilityScore: Math.max(0, Math.min(100, Number(prev.stabilityScore) || 0)),
        overallScore: Math.max(0, Math.min(100, Number(prev.overallScore) || 0)),
        configPreview: clampStr(prev.configPreview || node.configPreview, 512),
        firstSeen: clampStr(prev.firstSeen, 64),
        lastSeen: now,
        lastChecked: clampStr(prev.lastChecked || '', 64),
      };
      batch.set(doc(db, 'nodes', id), docData);
    } else {
      created++;
      const docData = {
        id,
        sourceId: clampStr(node.sourceId, 128),
        sourceIds: [clampStr(node.sourceId, 128)],
        sourceName: clampStr(sourceName, 128),
        protocol: node.protocol,
        hostname: clampStr(node.hostname, 256),
        port: node.port,
        label: clampStr(node.label, 160),
        country: clampStr(node.country || 'Unknown', 64),
        countryCode: clampStr(node.countryCode || 'UNK', 16),
        geoConfidence: node.geoConfidence || 'unknown',
        configurationHash: clampStr(node.configurationHash, 128),
        validationStatus: node.validationStatus,
        probeStatus: node.probeStatus,
        latencyMs: 0,
        stabilityScore: 0,
        overallScore: 0,
        configPreview: clampStr(node.configPreview, 512),
        firstSeen: clampStr(node.firstSeen || now, 64),
        lastSeen: now,
        lastChecked: '',
      };
      batch.set(doc(db, 'nodes', id), docData);
    }
  }

  try {
    await batch.commit();
    return { created, merged };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'nodes');
  }
}

export async function updateNodeProbeResult(
  node: VpnNode,
  probeStatus: VpnNode['probeStatus'],
  latencyMs: number,
  checkedAt: string
): Promise<void> {
  const id = node.id;
  try {
    await updateDoc(doc(db, 'nodes', id), {
      probeStatus,
      latencyMs: Math.max(0, Math.min(60000, Math.round(latencyMs))),
      lastChecked: clampStr(checkedAt, 64),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `nodes/${id}`);
  }
}

export async function deleteNodeById(nodeId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'nodes', nodeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `nodes/${nodeId}`);
  }
}

export async function fetchQuarantineItems(): Promise<QuarantineItem[]> {
  try {
    const q = query(collection(db, 'quarantineItems'), orderBy('timestamp', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as QuarantineItem);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'quarantineItems');
  }
}

export async function saveQuarantineBatch(items: QuarantineItem[]): Promise<void> {
  if (items.length === 0) return;
  const batch = writeBatch(db);
  for (const item of items.slice(0, 50)) {
    const id = isValidFirestoreId(item.id) ? item.id : makeId('q');
    batch.set(doc(db, 'quarantineItems', id), {
      id,
      sourceId: clampStr(item.sourceId, 128),
      sourceName: clampStr(item.sourceName || 'Unknown', 128),
      reason: clampStr(item.reason, 256),
      rawPreview: clampStr(item.rawPreview, 256),
      detectedScheme: clampStr(item.detectedScheme || 'unknown', 64),
      timestamp: clampStr(item.timestamp || new Date().toISOString(), 64),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'quarantineItems');
  }
}

export async function deleteQuarantineItem(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'quarantineItems', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `quarantineItems/${id}`);
  }
}

export async function deleteQuarantineItemsBatch(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const batch = writeBatch(db);
  for (const id of ids.slice(0, 100)) {
    batch.delete(doc(db, 'quarantineItems', id));
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'quarantineItems/batch');
  }
}

export async function fetchMonitoringEvents(): Promise<MonitoringEvent[]> {
  try {
    const q = query(collection(db, 'monitoringEvents'), orderBy('timestamp', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as MonitoringEvent);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'monitoringEvents');
  }
}

export async function recordMonitoringEvent(
  event: Omit<MonitoringEvent, 'id' | 'timestamp'>
): Promise<void> {
  const id = makeId('ev');
  try {
    await setDoc(doc(db, 'monitoringEvents', id), {
      id,
      type: event.type,
      severity: event.severity,
      message: clampStr(event.message, 512),
      ...(event.details ? { details: clampStr(event.details, 1024) } : {}),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    // Do not crash UX if viewer cannot write admin-only event logs
    console.warn('Skipped monitoring event write:', err);
  }
}

export async function fetchAuditLogs(): Promise<AuditLog[]> {
  try {
    const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as AuditLog);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'auditLogs');
  }
}

export async function recordAuditLog(
  actor: string,
  actorUid: string,
  action: string,
  target: string,
  details?: string
): Promise<void> {
  const id = makeId('aud');
  try {
    await setDoc(doc(db, 'auditLogs', id), {
      id,
      actor: clampStr(actor, 128),
      actorUid: clampStr(actorUid, 128),
      action: clampStr(action, 128),
      target: clampStr(target, 256),
      ...(details ? { details: clampStr(details, 1024) } : {}),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn('Skipped audit log write:', err);
  }
}

export async function fetchGlobalSettings(): Promise<SystemSettings | null> {
  try {
    const snap = await getDoc(doc(db, 'systemSettings', 'global_settings'));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: data.id,
      autoHealEnabled: Boolean(data.autoHealEnabled),
      probeIntervalMinutes: Number(data.probeIntervalMinutes) || 15,
      maxNodesPerSubscription: Number(data.maxNodesPerSubscription) || 30,
      maxFetchBytes: Number(data.maxFetchBytes) || 2 * 1024 * 1024,
      rankingWeights: {
        connectionSuccess: 25,
        stability: 20,
        speed: 20,
        latency: 15,
        regionalAvailability: 10,
        freshness: 5,
        sourceReputation: 5,
      },
      updatedAt: String(data.updatedAt || new Date().toISOString()),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'systemSettings/global_settings');
  }
}

export async function saveGlobalSettings(settings: Pick<SystemSettings, 'autoHealEnabled' | 'probeIntervalMinutes' | 'maxNodesPerSubscription' | 'maxFetchBytes'>): Promise<void> {
  try {
    await setDoc(doc(db, 'systemSettings', 'global_settings'), {
      id: 'global_settings',
      autoHealEnabled: Boolean(settings.autoHealEnabled),
      probeIntervalMinutes: Math.max(1, Math.min(1440, Math.round(settings.probeIntervalMinutes))),
      maxNodesPerSubscription: Math.max(1, Math.min(200, Math.round(settings.maxNodesPerSubscription))),
      maxFetchBytes: Math.max(1024, Math.min(20000000, Math.round(settings.maxFetchBytes))),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'systemSettings/global_settings');
  }
}
