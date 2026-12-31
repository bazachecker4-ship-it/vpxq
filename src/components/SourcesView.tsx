import React, { useState } from 'react';
import {
  AlertTriangle,
  Download,
  Globe,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from './ToastContext';
import {
  deleteQuarantineItem,
  deleteQuarantineItemsBatch,
  recordAuditLog,
  recordMonitoringEvent,
  removeSource,
  saveQuarantineBatch,
  saveSource,
  saveSourceRun,
  updateSourceFields,
  upsertNodesDeduplicated,
} from '../lib/firestoreStore';
import {
  ALL_REAL_SOURCES,
  catalogEntryToSource,
  GLOBAL_GITHUB_SOURCES,
  RUSSIA_WHITELIST_SOURCES,
  type CatalogSourceEntry,
} from '../data/realSourcesCatalog';
import type { QuarantineItem, Source, SourceRun, SourceType, VpnNode } from '../types';

interface Props {
  sources: Source[];
  sourceRuns: SourceRun[];
  nodes: VpnNode[];
  quarantineItems: QuarantineItem[];
  isAdmin: boolean;
  actorEmail: string;
  actorUid: string;
  onDataChanged: () => Promise<void>;
}

interface DiscoveredRepo {
  name: string;
  url: string;
  description: string;
  stars: number;
  updatedAt: string;
}

export const SourcesView: React.FC<Props> = ({
  sources,
  sourceRuns,
  nodes,
  quarantineItems,
  isAdmin,
  actorEmail,
  actorUid,
  onDataChanged,
}) => {
  const { pushToast } = useToast();
  const [subTab, setSubTab] = useState<'list' | 'catalog' | 'import' | 'discover' | 'quarantine' | 'runs'>('list');
  const [catalogCategory, setCatalogCategory] = useState<'all' | 'russia_whitelist' | 'global'>('all');
  const [batchOffset, setBatchOffset] = useState(0);
  const [sourceStatusFilter, setSourceStatusFilter] = useState<'all' | 'active' | 'error' | 'pending'>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add source form
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [sourceType, setSourceType] = useState<SourceType>('raw_url');
  const [notes, setNotes] = useState('');

  // Manual import form
  const [importName, setImportName] = useState('');
  const [rawContent, setRawContent] = useState('');

  // Discovery form
  const [discoverQuery, setDiscoverQuery] = useState('v2ray subscription free');
  const [discovered, setDiscovered] = useState<DiscoveredRepo[]>([]);

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setFeedback(null);
    if (!name.trim() || !url.trim()) {
      setFeedback({ type: 'err', text: 'Укажите название и корректный URL (http/https).' });
      return;
    }
    if (!/^https?:\/\/.+/i.test(url.trim())) {
      setFeedback({ type: 'err', text: 'Разрешены только URL со схемой http:// или https://.' });
      return;
    }
    setBusy('add');
    try {
      const now = new Date().toISOString();
      const newSrc: Source = {
        id: `src_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: name.trim().slice(0, 128),
        url: url.trim().slice(0, 1024),
        type: sourceType,
        status: 'pending',
        totalNodes: 0,
        workingNodes: 0,
        quarantinedNodes: 0,
        duplicateNodes: 0,
        lastCheckedAt: now,
        reputationScore: 50,
        updateFrequencyHours: 12,
        notes: notes.trim().slice(0, 512) || undefined,
        createdAt: now,
      };
      await saveSource(newSrc);
      await recordMonitoringEvent({
        type: 'source',
        severity: 'info',
        message: `Добавлен новый источник (pending): ${newSrc.name}`,
        details: newSrc.url,
      });
      await recordAuditLog(actorEmail, actorUid, 'CREATE_SOURCE', newSrc.name, newSrc.url);
      setName('');
      setUrl('');
      setNotes('');
      await onDataChanged();
      setFeedback({ type: 'ok', text: `Источник "${newSrc.name}" сохранён в Firestore со статусом pending.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка сохранения источника.' });
    } finally {
      setBusy(null);
    }
  };

  const handleFetchAndParse = async (src: Source) => {
    if (!isAdmin) return;
    setBusy(src.id);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        run: SourceRun;
        nodes: VpnNode[];
        quarantineItems: QuarantineItem[];
      }>('/api/sources/fetch-parse', {
        method: 'POST',
        body: JSON.stringify({ id: src.id, name: src.name, url: src.url }),
      });

      await saveSourceRun(res.run);
      const { created, merged } = await upsertNodesDeduplicated(res.nodes, nodes, src.name);
      await saveQuarantineBatch(res.quarantineItems);

      await updateSourceFields(src, {
        status: res.run.status === 'error' ? 'error' : 'active',
        totalNodes: res.run.importedCount,
        quarantinedNodes: res.run.quarantinedCount,
        duplicateNodes: res.run.duplicateCount + merged,
        lastCheckedAt: res.run.timestamp,
        lastError: res.run.errorMessage,
      });

      await recordMonitoringEvent({
        type: 'source',
        severity: res.run.status === 'error' ? 'error' : 'info',
        message: `Сбор "${src.name}": +${created} новых, ${merged} объединённых дублей, ${res.run.quarantinedCount} в карантин.`,
        details: res.run.errorMessage || `Format: ${res.run.detectedFormat}, HTTP ${res.run.httpStatus ?? '—'}`,
      });
      await recordAuditLog(actorEmail, actorUid, 'FETCH_PARSE_SOURCE', src.name, `created=${created}, merged=${merged}, q=${res.run.quarantinedCount}`);

      await onDataChanged();
      if (res.run.status === 'error') {
        setFeedback({ type: 'err', text: `Ошибка загрузки "${src.name}": ${res.run.errorMessage}` });
      } else {
        setFeedback({
          type: 'ok',
          text: `Готово (${res.run.detectedFormat}): создано ${created}, объединено дубликатов ${merged}, карантин ${res.run.quarantinedCount}.`,
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка сбора данных.' });
    } finally {
      setBusy(null);
    }
  };

  const handleImportCatalogToFirestore = async (category: 'all' | 'russia_whitelist' | 'global') => {
    if (!isAdmin) return;
    setBusy('catalog_import');
    setFeedback(null);
    try {
      const entries = category === 'global'
        ? GLOBAL_GITHUB_SOURCES
        : category === 'russia_whitelist'
        ? RUSSIA_WHITELIST_SOURCES
        : ALL_REAL_SOURCES;
      const existingUrls = new Set(sources.map((s) => s.url));
      const toCreate = entries.filter((e) => !existingUrls.has(e.url));
      for (const entry of toCreate) {
        await saveSource(catalogEntryToSource(entry));
      }
      await recordAuditLog(
        actorEmail,
        actorUid,
        'IMPORT_CATALOG_SOURCES',
        category,
        `added=${toCreate.length}, skipped=${entries.length - toCreate.length}`
      );
      await onDataChanged();
      setFeedback({
        type: 'ok',
        text: `Импортировано в Firestore: ${toCreate.length} новых источников (уже были: ${entries.length - toCreate.length}).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка импорта каталога.' });
    } finally {
      setBusy(null);
    }
  };

  const currentPool =
    catalogCategory === 'global'
      ? GLOBAL_GITHUB_SOURCES
      : catalogCategory === 'russia_whitelist'
      ? RUSSIA_WHITELIST_SOURCES
      : ALL_REAL_SOURCES;

  const handleCollectBatch = async (category: 'all' | 'russia_whitelist' | 'global', offsetOverride?: number) => {
    if (!isAdmin) return;
    const poolLen =
      category === 'global'
        ? GLOBAL_GITHUB_SOURCES.length
        : category === 'russia_whitelist'
        ? RUSSIA_WHITELIST_SOURCES.length
        : ALL_REAL_SOURCES.length;
    const effectiveOffset = typeof offsetOverride === 'number' ? offsetOverride : batchOffset;

    setBusy('batch_collect');
    setFeedback(null);
    try {
      const res = await apiFetch<{
        processed: number;
        runs: SourceRun[];
        nodes: VpnNode[];
        quarantineItems: QuarantineItem[];
        totalPoolNodes: number;
      }>('/api/sources/collect-batch', {
        method: 'POST',
        body: JSON.stringify({ category, limit: 6, offset: effectiveOffset }),
      });

      for (const r of res.runs) {
        await saveSourceRun(r);
      }
      const { created, merged } = await upsertNodesDeduplicated(res.nodes, nodes, `Batch (${category})`);
      await saveQuarantineBatch(res.quarantineItems);
      await onDataChanged();

      const nextOffset = effectiveOffset + res.processed >= poolLen ? 0 : effectiveOffset + res.processed;
      setBatchOffset(nextOffset);

      const msg = `Собрана партия [${effectiveOffset + 1}–${Math.min(effectiveOffset + res.processed, poolLen)} / ${poolLen}]: +${created} новых узлов, объединено ${merged}, всего в серверном пуле ${res.totalPoolNodes}.`;
      setFeedback({ type: 'ok', text: msg });
      pushToast(`Партия собрана: +${created} новых узлов (${res.processed} списков)`, 'ok');
    } catch (err: any) {
      const msg = err?.message || 'Ошибка пакетного сбора.';
      setFeedback({ type: 'err', text: msg });
      pushToast(msg, 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleRetryErrorSources = async () => {
    if (!isAdmin) return;
    const errSources = sources.filter(
      (s) => s.status === 'error' && s.url.startsWith('http') && !s.url.includes('nexus.local')
    );
    if (errSources.length === 0) {
      pushToast('Среди источников нет записей со статусом error.', 'info');
      return;
    }
    setBusy('retry_errors');
    setFeedback(null);
    let retried = 0;
    try {
      for (const src of errSources.slice(0, 5)) {
        await handleFetchAndParse(src);
        retried++;
      }
      pushToast(`Перепроверено источников с ошибками: ${retried}`, 'ok');
    } finally {
      setBusy(null);
    }
  };

  const handleClearQuarantine = async () => {
    if (!isAdmin || quarantineItems.length === 0) return;
    setBusy('clear_quarantine');
    try {
      await deleteQuarantineItemsBatch(quarantineItems.map((q) => q.id));
      await recordAuditLog(actorEmail, actorUid, 'CLEAR_QUARANTINE', `count=${quarantineItems.length}`);
      await onDataChanged();
      pushToast(`Карантин очищен (${Math.min(quarantineItems.length, 100)} записей)`, 'ok');
    } catch (err: any) {
      pushToast(err?.message || 'Не удалось очистить карантин', 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleFetchCatalogEntry = async (entry: CatalogSourceEntry) => {
    if (!isAdmin) return;
    const src = catalogEntryToSource(entry);
    await handleFetchAndParse(src);
  };

  const handleToggleStatus = async (src: Source) => {
    if (!isAdmin) return;
    setBusy(src.id);
    try {
      const next = src.status === 'active' ? 'inactive' : 'active';
      await updateSourceFields(src, { status: next });
      await recordAuditLog(actorEmail, actorUid, 'TOGGLE_SOURCE', src.name, `status=${next}`);
      await onDataChanged();
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSource = async (src: Source) => {
    if (!isAdmin) return;
    setBusy(src.id);
    try {
      await removeSource(src.id);
      await recordAuditLog(actorEmail, actorUid, 'DELETE_SOURCE', src.name);
      await onDataChanged();
      setFeedback({ type: 'ok', text: `Источник "${src.name}" удалён.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка удаления.' });
    } finally {
      setBusy(null);
    }
  };

  const handleManualImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !rawContent.trim()) return;
    setBusy('import');
    setFeedback(null);
    try {
      const srcName = importName.trim() || `Manual Import ${new Date().toISOString().slice(0, 10)}`;
      const srcId = `src_manual_${Date.now()}`;
      const res = await apiFetch<{
        run: SourceRun;
        nodes: VpnNode[];
        quarantineItems: QuarantineItem[];
      }>('/api/sources/import', {
        method: 'POST',
        body: JSON.stringify({ sourceId: srcId, sourceName: srcName, rawContent }),
      });

      await saveSource({
        id: srcId,
        name: srcName.slice(0, 128),
        url: 'https://nexus.local/manual-import',
        type: 'raw_url',
        status: 'active',
        totalNodes: res.run.importedCount,
        workingNodes: 0,
        quarantinedNodes: res.run.quarantinedCount,
        duplicateNodes: res.run.duplicateCount,
        lastCheckedAt: res.run.timestamp,
        reputationScore: 60,
        updateFrequencyHours: 0,
        notes: `Manual paste (${res.run.detectedFormat})`,
        createdAt: res.run.timestamp,
      });

      await saveSourceRun(res.run);
      const { created, merged } = await upsertNodesDeduplicated(res.nodes, nodes, srcName);
      await saveQuarantineBatch(res.quarantineItems);

      await recordMonitoringEvent({
        type: 'source',
        severity: 'info',
        message: `Ручной импорт "${srcName}" (${res.run.detectedFormat}): +${created} новых, ${merged} дублей, ${res.run.quarantinedCount} в карантин.`,
      });
      await recordAuditLog(actorEmail, actorUid, 'MANUAL_IMPORT', srcName, `created=${created}, merged=${merged}, q=${res.run.quarantinedCount}`);

      setImportName('');
      setRawContent('');
      await onDataChanged();
      setFeedback({
        type: 'ok',
        text: `Импорт завершён (${res.run.detectedFormat}): новых узлов ${created}, дубликатов ${merged}, в карантине ${res.run.quarantinedCount}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка разбора конфигураций.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDiscover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusy('discover');
    setFeedback(null);
    try {
      const res = await apiFetch<{ discovered: DiscoveredRepo[] }>('/api/sources/discover', {
        method: 'POST',
        body: JSON.stringify({ query: discoverQuery }),
      });
      setDiscovered(res.discovered || []);
      setFeedback({ type: 'ok', text: `GitHub API вернул ${res.discovered.length} открытых репозиториев.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка поиска через GitHub API.' });
    } finally {
      setBusy(null);
    }
  };

  const handleAddDiscovered = async (repo: DiscoveredRepo) => {
    if (!isAdmin) return;
    setBusy(repo.url);
    try {
      const now = new Date().toISOString();
      const newSrc: Source = {
        id: `src_gh_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        name: repo.name.slice(0, 128),
        url: repo.url,
        type: 'git_repo',
        status: 'pending',
        totalNodes: 0,
        workingNodes: 0,
        quarantinedNodes: 0,
        duplicateNodes: 0,
        lastCheckedAt: now,
        reputationScore: 50,
        updateFrequencyHours: 24,
        notes: repo.description || 'Discovered via GitHub public search API',
        createdAt: now,
      };
      await saveSource(newSrc);
      await onDataChanged();
      setFeedback({ type: 'ok', text: `Репозиторий "${repo.name}" добавлен со статусом pending (не активирован автоматически).` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Ошибка добавления.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4">
        <p className="font-script text-sm text-[#174A83]">Лист 02 · PHASE 2 · Source Engine</p>
        <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">
          Source Manager & Multi-Protocol Parser
        </h2>
        <p className="font-notes text-sm text-[#252525]/80 mt-1">
          Добавление источников, реальный поиск через GitHub API, защищённая загрузка с проверкой адреса, дедупликация с сохранением происхождения и карантин.
        </p>
      </div>

      {/* Sub-navigation segmented buttons */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'list', label: `Sources (${sources.length})` },
          { id: 'catalog', label: `Catalog (${ALL_REAL_SOURCES.length})` },
          { id: 'import', label: 'Manual Import' },
          { id: 'discover', label: 'Source Hunter (GitHub)' },
          { id: 'quarantine', label: `Quarantine (${quarantineItems.length})` },
          { id: 'runs', label: `Run History (${sourceRuns.length})` },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id as any)}
            className={`px-3.5 py-1.5 text-xs font-mono rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === t.id
                ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                : 'bg-[#F8F3E9] text-[#174A83] border-[#174A83]/40 hover:bg-[#174A83]/10'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!isAdmin && (
        <div className="notebook-card-dashed p-3 font-mono text-xs text-[#C34438]">
          Режим просмотра (Viewer): добавление, загрузка и удаление источников доступны только администратору.
        </div>
      )}

      {feedback && (
        <div
          className={`notebook-card p-3 font-mono text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'err' ? 'border-[#C34438] text-[#C34438]' : 'border-[#397A55] text-[#397A55]'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="underline cursor-pointer">OK</button>
        </div>
      )}

      {subTab === 'list' && (
        <div className="space-y-6">
          {isAdmin && (
            <form onSubmit={handleAddSource} className="notebook-card p-5 space-y-4">
              <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">Добавить источник</h3>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Название источника"
                  maxLength={128}
                  className="md:col-span-1 px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
                />
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://raw.githubusercontent.com/..."
                  maxLength={1024}
                  className="md:col-span-2 px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
                />
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value as SourceType)}
                  className="px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
                >
                  <option value="raw_url">raw_url</option>
                  <option value="github">github</option>
                  <option value="subscription">subscription</option>
                  <option value="git_repo">git_repo</option>
                  <option value="rss">rss</option>
                </select>
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Примечание инженера (опционально)"
                  maxLength={512}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
                />
                <button
                  type="submit"
                  disabled={busy === 'add'}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save Source (pending)
                </button>
              </div>
            </form>
          )}

          <div className="notebook-card overflow-hidden">
            {sources.length > 0 && (
              <div className="px-4 py-3 border-b border-[#174A83]/20 bg-[#F4EBD8]/60 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                  {(
                    [
                      { id: 'all', label: `Все (${sources.length})` },
                      { id: 'active', label: `Active (${sources.filter((s) => s.status === 'active').length})` },
                      { id: 'error', label: `Error (${sources.filter((s) => s.status === 'error').length})` },
                      { id: 'pending', label: `Pending (${sources.filter((s) => s.status === 'pending').length})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setSourceStatusFilter(f.id)}
                      className={`px-2.5 py-1 rounded border cursor-pointer transition-colors ${
                        sourceStatusFilter === f.id
                          ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                          : 'border-[#174A83]/30 text-[#174A83] hover:bg-[#174A83]/10'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                {isAdmin && sources.some((s) => s.status === 'error') && (
                  <button
                    onClick={() => void handleRetryErrorSources()}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-mono border border-[#C34438] text-[#C34438] rounded hover:bg-[#C34438]/10 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3 h-3 ${busy === 'retry_errors' ? 'animate-spin' : ''}`} />
                    Повторить ошибочные (до 5)
                  </button>
                )}
              </div>
            )}

            {sources.length === 0 ? (
              <div className="p-10 text-center">
                <Globe className="w-8 h-8 text-[#174A83]/50 mx-auto mb-2" />
                <p className="font-notes text-base text-[#174A83]">Источники ещё не добавлены</p>
                <p className="font-mono text-xs text-[#252525]/60 mt-1">
                  Добавьте открытый URL выше, используйте ручной импорт или запустите Source Hunter.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr className="border-b border-[#174A83]/30 bg-[#174A83]/5 text-[#174A83]">
                      <th className="py-2.5 px-3 font-semibold">Source</th>
                      <th className="py-2.5 px-3 font-semibold">Type</th>
                      <th className="py-2.5 px-3 font-semibold">Status</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Parsed</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Quarantine</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Rep</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#174A83]/15">
                    {sources
                      .filter((src) => sourceStatusFilter === 'all' || src.status === sourceStatusFilter)
                      .map((src) => (
                      <tr key={src.id} className="hover:bg-[#E89A36]/10">
                        <td className="py-2.5 px-3 max-w-[260px]">
                          <div className="font-semibold text-[#252525] truncate">{src.name}</div>
                          <div className="text-[11px] text-[#252525]/60 truncate">{src.url}</div>
                          {src.lastError && (
                            <div className="text-[10px] text-[#C34438] truncate mt-0.5">{src.lastError}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-[#252525]/80">{src.type}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`font-semibold ${
                              src.status === 'active'
                                ? 'text-[#397A55]'
                                : src.status === 'error'
                                ? 'text-[#C34438]'
                                : 'text-[#E89A36]'
                            }`}
                          >
                            {src.status.toUpperCase()}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{src.totalNodes}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{src.quarantinedNodes ?? 0}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{src.reputationScore}</td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {isAdmin && (
                            <div className="inline-flex items-center gap-1.5">
                              {src.url.startsWith('http') && !src.url.includes('nexus.local') && (
                                <button
                                  onClick={() => handleFetchAndParse(src)}
                                  disabled={busy === src.id}
                                  title="Fetch & Parse"
                                  className="px-2 py-1 border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83] hover:text-[#F4EBD8] transition-colors cursor-pointer disabled:opacity-40"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                onClick={() => handleToggleStatus(src)}
                                disabled={busy === src.id}
                                className="px-2 py-1 border border-[#174A83]/50 text-[#252525] rounded hover:bg-[#174A83]/10 cursor-pointer disabled:opacity-40"
                              >
                                {src.status === 'active' ? 'Disable' : 'Enable'}
                              </button>
                              <button
                                onClick={() => handleDeleteSource(src)}
                                disabled={busy === src.id}
                                title="Delete"
                                className="px-2 py-1 border border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438] hover:text-[#F4EBD8] cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'import' && (
        <form onSubmit={handleManualImport} className="notebook-card p-5 space-y-4">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
            Ручной импорт конфигураций
          </h3>
          <p className="font-notes text-sm text-[#252525]/80">
            Поддерживаемые форматы: VLESS, VMess, Trojan, Shadowsocks, Hysteria2, SOCKS5, HTTP, WireGuard INI, Clash YAML, sing-box JSON и Base64-подписки. Секреты маскируются перед сохранением в базу.
          </p>
          <input
            value={importName}
            onChange={(e) => setImportName(e.target.value)}
            placeholder="Метка партии импорта (например: Test Batch 01)"
            maxLength={128}
            className="w-full px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
          />
          <textarea
            value={rawContent}
            onChange={(e) => setRawContent(e.target.value)}
            rows={9}
            placeholder="Вставьте URI-строки (vless://, trojan://, ss://...), Base64, Clash YAML или sing-box JSON..."
            className="w-full px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
          />
          <button
            type="submit"
            disabled={!isAdmin || busy === 'import' || !rawContent.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer"
          >
            {busy === 'import' ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            Parse, Deduplicate & Save
          </button>
        </form>
      )}

      {subTab === 'discover' && (
        <div className="space-y-4">
          <form onSubmit={handleDiscover} className="notebook-card p-5 flex flex-col sm:flex-row gap-3">
            <input
              value={discoverQuery}
              onChange={(e) => setDiscoverQuery(e.target.value)}
              placeholder="Поисковый запрос для GitHub API"
              className="flex-1 px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
            />
            <button
              type="submit"
              disabled={!isAdmin || busy === 'discover'}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              Search Public GitHub
            </button>
          </form>

          {discovered.length === 0 ? (
            <div className="notebook-card-dashed p-8 text-center font-notes text-sm text-[#174A83]">
              Нажмите Search Public GitHub, чтобы получить реальный список открытых репозиториев. Найденные ссылки добавляются только в статус pending.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {discovered.map((repo) => (
                <div key={repo.url} className="notebook-card p-4 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-mono text-xs font-semibold text-[#174A83] truncate">{repo.name}</div>
                    <p className="font-notes text-sm text-[#252525]/80 mt-1 line-clamp-2">{repo.description || 'No description'}</p>
                    <div className="font-mono text-[11px] text-[#252525]/60 mt-2">
                      Stars: {repo.stars} · Updated: {repo.updatedAt.slice(0, 10)}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#174A83]/15">
                    <a
                      href={repo.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-xs font-mono text-[#174A83] underline"
                    >
                      Open Repo
                    </a>
                    <button
                      onClick={() => handleAddDiscovered(repo)}
                      disabled={!isAdmin || busy === repo.url}
                      className="px-3 py-1 text-xs font-mono border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83] hover:text-[#F4EBD8] cursor-pointer disabled:opacity-40"
                    >
                      Add as pending
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'quarantine' && (
        <div className="notebook-card overflow-hidden">
          {quarantineItems.length > 0 && isAdmin && (
            <div className="px-4 py-3 border-b border-[#C34438]/25 bg-[#F4EBD8]/60 flex items-center justify-between gap-3">
              <span className="font-mono text-xs text-[#252525]/75">
                Записей в карантине: <strong className="text-[#C34438] tabular-nums">{quarantineItems.length}</strong>
              </span>
              <button
                onClick={() => void handleClearQuarantine()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#C34438] text-[#C34438] rounded hover:bg-[#C34438] hover:text-[#F4EBD8] disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Очистить карантин
              </button>
            </div>
          )}
          {quarantineItems.length === 0 ? (
            <div className="p-8 text-center font-notes text-sm text-[#174A83]">
              Карантин пуст — некорректные или неподдерживаемые записи не обнаружены.
            </div>
          ) : (
            <div className="divide-y divide-[#C34438]/20">
              {quarantineItems.map((item) => (
                <div key={item.id} className="p-4 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-mono text-xs text-[#C34438]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-semibold">{item.reason}</span>
                    </div>
                    <div className="font-mono text-[11px] text-[#252525]/70 mt-1 break-all">
                      {item.rawPreview}
                    </div>
                    <div className="font-mono text-[10px] text-[#252525]/55 mt-1">
                      {item.sourceName || item.sourceId} · scheme: {item.detectedScheme || 'unknown'} · {new Date(item.timestamp).toLocaleString()}
                    </div>
                  </div>
                  {isAdmin && (
                    <button
                      onClick={async () => {
                        await deleteQuarantineItem(item.id);
                        await onDataChanged();
                      }}
                      className="px-2 py-1 text-xs font-mono border border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438] hover:text-[#F4EBD8] shrink-0 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'runs' && (
        <div className="notebook-card overflow-hidden">
          {sourceRuns.length === 0 ? (
            <div className="p-8 text-center font-notes text-sm text-[#174A83]">
              История запусков пуста.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead>
                  <tr className="border-b border-[#174A83]/30 bg-[#174A83]/5 text-[#174A83]">
                    <th className="py-2.5 px-3">Timestamp</th>
                    <th className="py-2.5 px-3">Source</th>
                    <th className="py-2.5 px-3">Format</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Imported</th>
                    <th className="py-2.5 px-3 text-right">Dup</th>
                    <th className="py-2.5 px-3 text-right">Quarantine</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#174A83]/15">
                  {sourceRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 px-3 tabular-nums whitespace-nowrap">{new Date(r.timestamp).toLocaleString()}</td>
                      <td className="py-2 px-3 max-w-[200px] truncate">{r.sourceName || r.sourceId}</td>
                      <td className="py-2 px-3">{r.detectedFormat || '—'}</td>
                      <td className={`py-2 px-3 font-semibold ${r.status === 'error' ? 'text-[#C34438]' : r.status === 'partial' ? 'text-[#E89A36]' : 'text-[#397A55]'}`}>
                        {r.status.toUpperCase()}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">{r.importedCount}</td>
                      <td className="py-2 px-3 text-right tabular-nums">{r.duplicateCount}</td>
                      <td className="py-2 px-3 text-right tabular-nums">{r.quarantinedCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'catalog' && (
        <div className="space-y-4">
          <div className="notebook-card p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
                  Проверенный каталог GitHub ({ALL_REAL_SOURCES.length} источников)
                </h3>
                <p className="font-mono text-xs text-[#252525]/70">
                  {RUSSIA_WHITELIST_SOURCES.length} для РФ и обхода белых списков + {GLOBAL_GITHUB_SOURCES.length} глобальных агрегаторов. Все URL проверены на HTTP 200.
                </p>
              </div>
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => void handleImportCatalogToFirestore(catalogCategory)}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {busy === 'catalog_import' ? 'Сохраняю…' : 'Сохранить в Firestore'}
                  </button>
                  <button
                    onClick={() => void handleCollectBatch(catalogCategory)}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy === 'batch_collect' ? 'animate-spin' : ''}`} />
                    {busy === 'batch_collect'
                      ? 'Собираю…'
                      : batchOffset === 0
                      ? 'Собрать партию (6)'
                      : `Следующие 6 (${batchOffset + 1}–${Math.min(batchOffset + 6, currentPool.length)})`}
                  </button>
                  {batchOffset > 0 && (
                    <button
                      onClick={() => setBatchOffset(0)}
                      disabled={busy !== null}
                      title="Сбросить прогресс партии"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono border border-[#174A83]/35 text-[#174A83] rounded hover:bg-[#174A83]/10 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Сбросить
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[11px] text-[#252525]/70">
                <span>Прогресс обхода каталога</span>
                <span className="tabular-nums font-semibold text-[#174A83]">
                  Позиция: {batchOffset} / {currentPool.length}
                </span>
              </div>
              <div className="h-1.5 w-full bg-[#174A83]/15 rounded overflow-hidden">
                <div
                  className="h-full bg-[#174A83] transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.round((batchOffset / Math.max(1, currentPool.length)) * 100))}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2 font-mono text-xs">
              {[
                { id: 'all', label: `Все (${ALL_REAL_SOURCES.length})` },
                { id: 'russia_whitelist', label: `РФ и белые списки (${RUSSIA_WHITELIST_SOURCES.length})` },
                { id: 'global', label: `Global GitHub (${GLOBAL_GITHUB_SOURCES.length})` },
              ].map((cat) => (
                <button
                  key={cat.id}
                  onClick={() => {
                    setCatalogCategory(cat.id as any);
                    setBatchOffset(0);
                  }}
                  className={`px-3 py-1 rounded border cursor-pointer ${
                    catalogCategory === cat.id
                      ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                      : 'border-[#174A83]/30 text-[#174A83] hover:bg-[#174A83]/10'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          <div className="notebook-card overflow-x-auto">
            <table className="w-full text-left border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-[#174A83]/30 text-[#174A83]">
                  <th className="py-2 px-3">Категория</th>
                  <th className="py-2 px-3">Источник</th>
                  <th className="py-2 px-3">Описание</th>
                  <th className="py-2 px-3 text-right">Действие</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#174A83]/15">
                {(catalogCategory === 'global'
                  ? GLOBAL_GITHUB_SOURCES
                  : catalogCategory === 'russia_whitelist'
                  ? RUSSIA_WHITELIST_SOURCES
                  : ALL_REAL_SOURCES
                ).map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span className={entry.category === 'russia_whitelist' ? 'text-[#C34438] font-semibold' : 'text-[#174A83]'}>
                        {entry.category === 'russia_whitelist' ? 'RU / WL' : 'GLOBAL'}
                      </span>
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-[#174A83]">{entry.name}</div>
                      <a
                        href={entry.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[10px] text-[#252525]/55 hover:underline break-all"
                      >
                        {entry.repo}
                      </a>
                    </td>
                    <td className="py-2 px-3 font-notes text-sm text-[#252525]/80 max-w-sm">
                      {entry.description}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => void handleFetchCatalogEntry(entry)}
                        disabled={!isAdmin || busy !== null}
                        className="px-2.5 py-1 text-[11px] border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83] hover:text-[#F4EBD8] disabled:opacity-40 cursor-pointer"
                      >
                        {busy === entry.id ? 'Сбор…' : 'Собрать'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
