import { GoogleGenAI } from '@google/genai';
import {
  ALL_REAL_SOURCES,
  GLOBAL_GITHUB_SOURCES,
  RUSSIA_WHITELIST_SOURCES,
} from '../data/realSourcesCatalog.ts';
import type { QuarantineItem, Source, SourceRun } from '../types/index.ts';
import { isBlockedHostname, safeFetchText } from './netGuard.ts';
import { parseRawSubscriptionContent, parseRawSubscriptionContentAsync } from './parsers.ts';
import { probeNode, updateNodeWithProbe } from './probers.ts';
import { calculateNodeScore } from './ranking.ts';
import { realtimeHub } from './realtime.ts';
import { storage } from './storage.ts';
import { getCurrentTrialInfo, isRuWhitelistNode } from './trial.ts';
import { workerPool } from './workerPool.ts';

export interface DiscoveredRepo {
  name: string;
  url: string;
  description: string;
  stars: number;
  updatedAt: string;
}

export type WebAgentStreamEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'thought'; text: string }
  | { type: 'progress'; stage: string; percent: number }
  | { type: 'tool'; name: string; label: string; status: 'running' | 'done' | 'error' }
  | {
      type: 'ui_sync';
      servers?: unknown[];
      trialAction?: {
        format: string;
        pool: string;
        proto: string;
        client: string;
        url: string;
        shortCode: string;
      };
      recommendation?: Awaited<ReturnType<typeof AgentOrchestrator.recommendBestNodes>>;
    }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      text: string;
      usedTools?: string[];
      suggestions?: string[];
      trialAction?: {
        format: string;
        pool: string;
        proto: string;
        client: string;
        url: string;
        shortCode: string;
      };
      recommendation?: Awaited<ReturnType<typeof AgentOrchestrator.recommendBestNodes>>;
    }
  | { type: 'error'; text: string };

interface WebChatSession {
  previousInteractionId?: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  updatedAt: number;
  busy?: boolean;
}

const webChatSessions = new Map<string, WebChatSession>();
const WEB_CHAT_TTL_MS = 30 * 60_000;

function getOrCreateWebSession(sessionId: string, reset?: boolean): WebChatSession {
  const now = Date.now();
  for (const [k, s] of webChatSessions.entries()) {
    if (now - s.updatedAt > WEB_CHAT_TTL_MS && !s.busy) {
      webChatSessions.delete(k);
    }
  }
  if (reset) {
    const fresh: WebChatSession = { history: [], updatedAt: now };
    webChatSessions.set(sessionId, fresh);
    return fresh;
  }
  let session = webChatSessions.get(sessionId);
  if (!session) {
    if (webChatSessions.size >= 500) {
      const oldestKey = webChatSessions.keys().next().value;
      if (oldestKey) webChatSessions.delete(oldestKey);
    }
    session = { history: [], updatedAt: now };
    webChatSessions.set(sessionId, session);
  }
  session.updatedAt = now;
  return session;
}

function buildFollowUpSuggestions(answer: string, usedTools: string[]): string[] {
  const lower = answer.toLowerCase();
  if (
    usedTools.length === 0 &&
    /уточн|какое устройство|какое приложение|android|iphone|v2rayng|shadowrocket|clash|цел/.test(lower)
  ) {
    return [
      'Android (v2rayNG), нужен обход белых списков РФ',
      'iPhone (Shadowrocket), минимальный пинг',
      'ПК (Clash Meta / Hiddify), стабильный YouTube 4K',
    ];
  }
  if (usedTools.includes('collect_sources')) {
    return [
      'Проверь 5 свежих серверов по TCP/TLS',
      'Подбери топ-3 узла ИИ из собранного пула',
      'Собери 30-мин ссылку под РФ и v2rayNG',
    ];
  }
  if (usedTools.includes('probe_nodes')) {
    return [
      'Подбери лучший узел из проверенных',
      'Сделай 30-мин ссылку под RU-пул (VLESS)',
      'Собери ещё 3 списка для РФ из GitHub',
    ];
  }
  if (usedTools.includes('get_trial_subscription')) {
    return [
      'Переключи подписку в формат Clash Meta',
      'Проверь задержки 5 серверов прямо сейчас',
      'Подбери 3 самых стабильных узла через ИИ',
    ];
  }
  if (usedTools.includes('recommend_best_nodes')) {
    return [
      'Собери мне 30-мин ссылку с фильтром РФ',
      'Проверь ещё 5 узлов для точности',
      'Покажи общий статус системы и планировщика',
    ];
  }
  return [
    'Проверь 5 узлов и покажи реальный пинг',
    'Подбери топ-3 стабильных сервера для РФ',
    'Собери 30-мин подписку под моё устройство',
  ];
}

export class AgentOrchestrator {
  /**
   * Real GitHub public search API discovery — zero hardcoded fallback lists.
   */
  public static async discoverPublicSources(query: string = 'v2ray subscription free'): Promise<{
    discovered: DiscoveredRepo[];
    error?: string;
  }> {
    const encoded = encodeURIComponent(`${query} in:name,description`);
    const apiUrl = `https://api.github.com/search/repositories?q=${encoded}&sort=updated&order=desc&per_page=8`;

    const { text } = await safeFetchText(apiUrl, {
      maxBytes: 512 * 1024,
      timeoutMs: 8000,
      headers: {
        Accept: 'application/vnd.github+json',
      },
    });

    const payload = JSON.parse(text) as { items?: Array<Record<string, any>> };
    const items = Array.isArray(payload.items) ? payload.items : [];
    const discovered: DiscoveredRepo[] = items.map((repo) => ({
      name: String(repo.full_name || repo.name || 'unknown'),
      url: String(repo.html_url || ''),
      description: String(repo.description || '').slice(0, 200),
      stars: Number(repo.stargazers_count || 0),
      updatedAt: String(repo.updated_at || ''),
    })).filter((r) => r.url.startsWith('https://'));

    return { discovered };
  }

  /**
   * Executes a real SSRF-safe conditional fetch (ETag / Last-Modified -> 304) + non-blocking async parse
   * + deduplication + adaptive backoff + quarantine run for a given URL.
   */
  public static async ingestFromUrl(source: { id: string; name: string; url: string }, maxBytes?: number): Promise<{
    run: SourceRun;
    nodes: Awaited<ReturnType<typeof parseRawSubscriptionContentAsync>>['nodes'];
    quarantineItems: QuarantineItem[];
  }> {
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    const prevMeta = storage.sourceFetchMeta.get(source.id) || {
      consecutiveErrors: 0,
      nextAllowedAt: 0,
    };

    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'COLLECTOR',
      title: `Загрузка источника: ${source.name}`,
      message: `Проверяю URL (ETag/SSRF-защита) и скачиваю данные: ${source.url}`,
    });

    try {
      const fetched = await safeFetchText(source.url, {
        maxBytes: maxBytes ?? storage.settings.maxFetchBytes,
        timeoutMs: 10000,
        ifNoneMatch: prevMeta.etag,
        ifModifiedSince: prevMeta.lastModified,
      });

      if (fetched.notModified) {
        workerPool.recordEtagHit();
        storage.sourceFetchMeta.set(source.id, {
          etag: fetched.etag || prevMeta.etag,
          lastModified: fetched.lastModified || prevMeta.lastModified,
          consecutiveErrors: 0,
          nextAllowedAt: 0,
          lastContentHash: prevMeta.lastContentHash,
        });

        const run: SourceRun = {
          id: runId,
          sourceId: source.id,
          sourceName: source.name,
          status: 'completed',
          detectedFormat: 'http-304-cached',
          bytesFetched: 0,
          httpStatus: 304,
          totalFound: 0,
          importedCount: 0,
          duplicateCount: 0,
          quarantinedCount: 0,
          timestamp: now,
        };
        storage.sourceRuns.unshift(run);
        if (storage.sourceRuns.length > 300) storage.sourceRuns = storage.sourceRuns.slice(0, 300);

        realtimeHub.pushAgentEntry({
          kind: 'result',
          agent: 'COLLECTOR',
          title: `304 Not Modified: ${source.name}`,
          message: 'Содержимое фида не изменилось по ETag/Last-Modified — парсинг пропущен (экономия CPU и трафика).',
        });

        return { run, nodes: [], quarantineItems: [] };
      }

      const parseResult = await parseRawSubscriptionContentAsync(fetched.text, source.id, 250);
      const qItems: QuarantineItem[] = parseResult.quarantined.slice(0, 50).map((q, idx) => ({
        id: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
        sourceId: source.id,
        sourceName: source.name,
        reason: q.reason.slice(0, 250),
        rawPreview: q.raw.slice(0, 240),
        detectedScheme: q.detectedScheme.slice(0, 60),
        timestamp: now,
      }));

      // Track into server runtime cache too
      for (const node of parseResult.nodes) {
        const existing = storage.nodes.get(node.id);
        if (existing) {
          const merged = Array.from(new Set([...(existing.sourceIds || [existing.sourceId]), source.id])).slice(0, 25);
          existing.sourceIds = merged;
          existing.lastSeen = now;
        } else {
          storage.nodes.set(node.id, node);
        }
      }
      if (parseResult.nodes.length > 0) {
        storage.markPoolMutated();
      }
      storage.quarantineItems.unshift(...qItems);
      if (storage.quarantineItems.length > 500) {
        storage.quarantineItems = storage.quarantineItems.slice(0, 500);
      }

      storage.sourceFetchMeta.set(source.id, {
        etag: fetched.etag || prevMeta.etag,
        lastModified: fetched.lastModified || prevMeta.lastModified,
        consecutiveErrors: 0,
        nextAllowedAt: 0,
      });

      const run: SourceRun = {
        id: runId,
        sourceId: source.id,
        sourceName: source.name,
        status: parseResult.quarantined.length > 0 && parseResult.nodes.length > 0 ? 'partial' : 'completed',
        detectedFormat: parseResult.detectedFormat,
        bytesFetched: fetched.bytesFetched,
        httpStatus: fetched.httpStatus,
        totalFound: parseResult.totalFound,
        importedCount: parseResult.nodes.length,
        duplicateCount: parseResult.duplicateCount,
        quarantinedCount: parseResult.quarantined.length,
        timestamp: now,
      };
      storage.sourceRuns.unshift(run);
      if (storage.sourceRuns.length > 300) storage.sourceRuns = storage.sourceRuns.slice(0, 300);

      storage.emitEvent({
        type: 'source',
        severity: 'info',
        message: `Collected ${run.importedCount} nodes from "${source.name}" (${run.duplicateCount} dup, ${run.quarantinedCount} quarantined).`,
        details: `Format: ${run.detectedFormat}, HTTP ${run.httpStatus}, ${run.bytesFetched} bytes`,
      });

      realtimeHub.pushAgentEntry({
        kind: 'result',
        agent: 'PARSER',
        title: `Парсинг завершён: ${source.name}`,
        message: `Формат ${run.detectedFormat}: импортировано ${run.importedCount}, дубликатов ${run.duplicateCount}, в карантине ${run.quarantinedCount}.`,
      });

      return { run, nodes: parseResult.nodes, quarantineItems: qItems };
    } catch (err: any) {
      const nextErrors = prevMeta.consecutiveErrors + 1;
      const backoffMins = Math.min(60, Math.pow(2, Math.min(nextErrors, 5)));
      storage.sourceFetchMeta.set(source.id, {
        ...prevMeta,
        consecutiveErrors: nextErrors,
        nextAllowedAt: Date.now() + backoffMins * 60_000,
      });

      const run: SourceRun = {
        id: runId,
        sourceId: source.id,
        sourceName: source.name,
        status: 'error',
        totalFound: 0,
        importedCount: 0,
        duplicateCount: 0,
        quarantinedCount: 0,
        errorMessage: String(err?.message || 'Fetch failed').slice(0, 500),
        timestamp: now,
      };
      storage.sourceRuns.unshift(run);
      if (storage.sourceRuns.length > 300) storage.sourceRuns = storage.sourceRuns.slice(0, 300);

      storage.emitEvent({
        type: 'source',
        severity: 'error',
        message: `Failed to collect "${source.name}" (backoff ${backoffMins}m): ${run.errorMessage}`,
      });
      realtimeHub.pushAgentEntry({
        kind: 'error',
        agent: 'COLLECTOR',
        title: `Ошибка загрузки (пауза ${backoffMins} мин): ${source.name}`,
        message: run.errorMessage || 'Fetch failed',
      });
      return { run, nodes: [], quarantineItems: [] };
    }
  }

  public static async runAgent(agentId: string): Promise<{ success: boolean; message: string; details?: any }> {
    const agent = storage.agents.get(agentId);
    if (!agent) {
      throw new Error(`Agent with ID ${agentId} not found.`);
    }

    if (agent.status === 'not_implemented') {
      return {
        success: false,
        message: `${agent.name} is NOT IMPLEMENTED yet (scheduled for ${agent.phase || 'future phase'}).`,
      };
    }

    agent.status = 'running';
    agent.lastRunAt = new Date().toISOString();

    const addLog = (level: 'info' | 'warn' | 'error', message: string) => {
      agent.logs.unshift({ timestamp: new Date().toISOString(), level, message });
      if (agent.logs.length > 50) agent.logs = agent.logs.slice(0, 50);
    };

    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: agent.code,
      title: `Запуск агента: ${agent.name}`,
      message: agent.task,
    });

    try {
      let resultMessage = '';

      switch (agent.code) {
        case 'SOURCE_HUNTER': {
          const { discovered } = await this.discoverPublicSources();
          let added = 0;
          for (const d of discovered) {
            const exists = Array.from(storage.sources.values()).some((s) => s.url === d.url);
            if (!exists) {
              const newSource: Source = {
                id: `src_gh_${Date.now()}_${added}`,
                name: d.name.slice(0, 128),
                url: d.url,
                type: 'git_repo',
                status: 'pending',
                totalNodes: 0,
                workingNodes: 0,
                lastCheckedAt: new Date().toISOString(),
                reputationScore: 50,
                updateFrequencyHours: 24,
                createdAt: new Date().toISOString(),
                notes: d.description || 'Discovered via GitHub public search API (pending operator review).',
              };
              storage.sources.set(newSource.id, newSource);
              added++;
            }
          }
          resultMessage = `GitHub API returned ${discovered.length} public repositories (${added} newly added as pending).`;
          break;
        }

        case 'COLLECTOR': {
          const activeSources = Array.from(storage.sources.values())
            .filter((s) => s.status === 'active')
            .slice(0, 12);
          if (activeSources.length === 0) {
            resultMessage = 'No active sources configured. Add and activate a source in Source Manager first.';
            break;
          }
          let totalImported = 0;
          let failures = 0;
          const results = await workerPool.mapConcurrent(
            activeSources,
            async (src) => {
              const { run } = await this.ingestFromUrl(src);
              src.lastCheckedAt = run.timestamp;
              if (run.status === 'error') {
                src.status = 'error';
                src.lastError = run.errorMessage;
              } else if (run.detectedFormat !== 'http-304-cached') {
                src.totalNodes = run.importedCount;
                src.quarantinedNodes = run.quarantinedCount;
                src.duplicateNodes = run.duplicateCount;
              }
              return run;
            },
            {
              priority: 'high',
              labelPrefix: 'agent-collect',
              getHostKey: (s) => {
                try {
                  return new URL(s.url).hostname;
                } catch {
                  return s.id;
                }
              },
            }
          );
          for (const r of results) {
            if (!r.ok || r.value.status === 'error') failures++;
            else totalImported += r.value.importedCount;
          }
          resultMessage = `Collected ${totalImported} nodes across ${activeSources.length} active sources in ${workerPool.getLimit()}-thread pool (${failures} failed).`;
          break;
        }

        case 'PARSER': {
          const totalNodes = storage.nodes.size;
          const quarantined = storage.quarantineItems.length;
          resultMessage = `Parser audit complete: ${totalNodes} valid normalized nodes, ${quarantined} quarantined entries.`;
          break;
        }

        case 'PROBE': {
          const candidateNodes = Array.from(storage.nodes.values())
            .sort((a, b) => {
              if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
              if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
              return (a.lastChecked || '').localeCompare(b.lastChecked || '');
            })
            .slice(0, 12);
          if (candidateNodes.length === 0) {
            resultMessage = 'No nodes in database to probe yet.';
            break;
          }
          let reachable = 0;
          let handshakeOk = 0;
          const probed = await workerPool.mapConcurrent(
            candidateNodes,
            async (node) => {
              const probeResult = await probeNode(node);
              const updated = updateNodeWithProbe(node, probeResult);
              storage.nodes.set(updated.id, updated);
              return updated;
            },
            {
              priority: 'high',
              labelPrefix: 'agent-probe',
              getHostKey: (n) => n.hostname,
            }
          );
          for (const r of probed) {
            if (!r.ok) continue;
            if (r.value.probeStatus === 'reachable') reachable++;
            if (r.value.probeStatus === 'handshake_ok' || r.value.probeStatus === 'tunnel_ok') handshakeOk++;
          }
          storage.markPoolMutated();
          resultMessage = `Probed ${candidateNodes.length} nodes via ${workerPool.getLimit()}-thread pool: ${handshakeOk} TLS handshake OK, ${reachable} TCP reachable only.`;
          break;
        }

        case 'RANKING_ENGINE': {
          const nodes = Array.from(storage.nodes.values());
          if (nodes.length === 0) {
            resultMessage = 'No nodes available to rank.';
            break;
          }
          for (const node of nodes) {
            const source = storage.sources.get(node.sourceId);
            const { overallScore } = calculateNodeScore(node, storage.settings.rankingWeights, source?.reputationScore ?? 50);
            node.overallScore = overallScore;
          }
          storage.markPoolMutated();
          const top30 = storage.getMaterializedTop30(true);
          resultMessage = `Recalculated scores for ${nodes.length} nodes & rebuilt Top-${top30.length} index.`;
          break;
        }

        case 'MONITORING': {
          const topCandidates = storage.getMaterializedTop30(true).slice(0, 12);
          if (topCandidates.length === 0) {
            resultMessage = 'Top-30 pool is empty; collect sources before continuous monitoring.';
            break;
          }
          const probed = await workerPool.mapConcurrent(
            topCandidates,
            async (node) => {
              const pr = await probeNode(node);
              const updated = updateNodeWithProbe(node, pr);
              storage.nodes.set(updated.id, updated);
              return updated;
            },
            {
              priority: 'high',
              labelPrefix: 'monitor-top',
              getHostKey: (n) => n.hostname,
            }
          );
          const alive = probed.filter((r) => r.ok && r.value.probeStatus !== 'offline').length;
          storage.markPoolMutated();
          resultMessage = `Re-probed ${topCandidates.length} Top-30 nodes (${alive} alive).`;
          break;
        }

        case 'SELF_HEALING': {
          const pruned = storage.pruneOfflineNodes(1200);
          storage.markPoolMutated();
          const top30 = storage.getMaterializedTop30(true);
          const tlsReady = top30.filter((n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok').length;
          resultMessage = `Self-healing rotated Top-${top30.length} (${tlsReady} TLS OK) and pruned ${pruned} stale offline nodes.`;
          break;
        }

        case 'AI_ASSISTANT': {
          resultMessage = 'AI Assistant is ready via POST /api/ai/ask.';
          break;
        }

        default:
          return {
            success: false,
            message: `${agent.name} is NOT IMPLEMENTED yet.`,
          };
      }

      agent.status = 'completed';
      agent.processedCount += 1;
      addLog('info', resultMessage);
      storage.emitEvent({
        type: 'agent',
        severity: 'info',
        message: `${agent.name}: ${resultMessage}`,
      });

      return { success: true, message: resultMessage };
    } catch (err: any) {
      agent.status = 'error';
      agent.errorCount += 1;
      const msg = String(err?.message || 'Execution failed');
      addLog('error', msg);
      storage.emitEvent({
        type: 'agent',
        severity: 'error',
        message: `${agent.name} failed: ${msg}`,
      });
      return { success: false, message: msg };
    }
  }

  /**
   * Server-side Gemini Interactions API integration (gemini-helium).
   * Explicitly propagates missing-key or upstream API errors without faking output.
   */
  public static async queryGeminiAi(prompt: string, contextOverride?: Record<string, unknown>): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const err = new Error('GEMINI_API_KEY is not configured in the server environment.');
      (err as any).statusCode = 503;
      throw err;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const metrics = storage.getDashboardMetrics();
    const systemInstruction = `You are the NEXUS VPN Intelligence staff network engineer.
Analyze only the real state provided below. Never invent node counts, IP addresses, latencies, or probe outcomes that are not present in the data. If data is empty or missing, state that directly.
Live server metrics: ${JSON.stringify(metrics)}
Client Firestore snapshot context: ${JSON.stringify(contextOverride || {})}
Respond concisely in clear Russian or matching the user's language, like an engineer's notebook entry.`;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      system_instruction: systemInstruction,
      store: false,
    });

    const thoughtText = (interaction.steps || [])
      .filter((step: any) => step.type === 'thought')
      .map((step: any) =>
        Array.isArray(step.summary)
          ? step.summary.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('')
          : ''
      )
      .filter(Boolean)
      .join('\n')
      .trim();

    if (thoughtText) {
      realtimeHub.pushAgentEntry({
        kind: 'thought',
        agent: 'GEMINI_AI',
        title: 'Размышление ИИ-агента',
        message: thoughtText.slice(0, 1200),
      });
    }

    const answer = interaction.output_text || 'Model returned an empty response.';
    realtimeHub.pushAgentEntry({
      kind: 'chat_ai',
      agent: 'GEMINI_AI',
      title: 'Ответ ИИ-агента',
      message: answer.slice(0, 1200),
    });
    return answer;
  }

  /**
   * Real streaming Gemini Interactions API chat for the public home page.
   * Broadcasts user prompt, real thought steps, and final response to realtimeHub
   * while streaming incremental text deltas back to the caller.
   */
  public static async streamGeminiChat(
    prompt: string,
    context: Record<string, unknown>,
    authorName: string,
    onEvent: (ev: { type: 'thought' | 'delta' | 'done' | 'error'; text?: string }) => void
  ): Promise<{ answer: string; thought: string }> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const err = new Error('GEMINI_API_KEY не настроен на сервере. Добавьте ключ в Settings > Secrets.');
      (err as any).statusCode = 503;
      realtimeHub.pushAgentEntry({
        kind: 'error',
        agent: 'GEMINI_AI',
        title: 'Gemini API не настроен',
        message: err.message,
      });
      throw err;
    }

    realtimeHub.pushAgentEntry({
      kind: 'chat_user',
      agent: authorName,
      title: `Вопрос от ${authorName}`,
      message: prompt.slice(0, 600),
    });

    const thoughtEntry = realtimeHub.pushAgentEntry({
      kind: 'thought',
      agent: 'GEMINI_AI',
      title: 'Анализ запроса и реального состояния платформы…',
      message: 'Сопоставляю данные пула серверов, статусы проверок и контекст онлайна.',
    });

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const metrics = storage.getDashboardMetrics();
    const onlineCount = realtimeHub.getOnlineCount();
    const recentActions = realtimeHub.getRecentAgentEntries(6).map((e) => `[${e.agent}] ${e.title}: ${e.message.slice(0, 120)}`);

    const systemInstruction = `Ты — автономный ИИ-инженер платформы NEXUS VPN Intelligence.
Отвечай понятно и по делу на русском языке (или на языке пользователя).
Используй ТОЛЬКО реальные данные ниже. Никогда не выдумывай серверы, IP-адреса, пинги или результаты проверок, которых нет в контексте. Если пул серверов пуст, честно скажи об этом.
Живая статистика сервера: ${JSON.stringify({ ...metrics, onlineVisitors: onlineCount })}
Последние действия агентов: ${JSON.stringify(recentActions)}
Контекст клиента: ${JSON.stringify(context)}`;

    const stream = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: { thinking_level: 'low' },
      stream: true,
      store: false,
    });

    let fullAnswer = '';
    let fullThought = '';
    let liveReplyEntryId: string | null = null;

    for await (const event of stream as any) {
      if (event.event_type === 'step.delta' && event.delta) {
        if (event.delta.type === 'thought_summary' && event.delta.content?.type === 'text' && event.delta.content.text) {
          fullThought += event.delta.content.text;
          realtimeHub.updateAgentEntryMessage(thoughtEntry.id, fullThought.slice(0, 1200));
          onEvent({ type: 'thought', text: event.delta.content.text });
        } else if (event.delta.type === 'text' && event.delta.text) {
          fullAnswer += event.delta.text;
          if (!liveReplyEntryId) {
            const created = realtimeHub.pushAgentEntry({
              kind: 'chat_ai',
              agent: 'GEMINI_AI',
              title: 'Ответ ИИ-агента',
              message: fullAnswer.slice(0, 1200),
            });
            liveReplyEntryId = created.id;
          } else {
            realtimeHub.updateAgentEntryMessage(liveReplyEntryId, fullAnswer.slice(0, 1200));
          }
          onEvent({ type: 'delta', text: event.delta.text });
        }
      }
    }

    if (!fullThought) {
      realtimeHub.updateAgentEntryMessage(
        thoughtEntry.id,
        `Проанализировано: узлов ${metrics.totalNodes}, проверено TLS ${metrics.onlineNodes}, онлайн ${onlineCount}. Ответ сформирован.`
      );
    }

    if (!fullAnswer) {
      fullAnswer = 'Модель вернула пустой ответ.';
      realtimeHub.pushAgentEntry({
        kind: 'result',
        agent: 'GEMINI_AI',
        title: 'Пустой ответ модели',
        message: fullAnswer,
      });
    }

    onEvent({ type: 'done', text: fullAnswer });
    return { answer: fullAnswer, thought: fullThought };
  }

  /**
   * Recommends up to 3 real nodes from storage.nodes using Gemini Interactions API
   * with structured JSON output (`response_format`), strictly refusing to invent IDs.
   */
  public static async recommendBestNodes(opts: {
    goal?: string;
    protocol?: string;
    russiaFocused?: boolean;
  }): Promise<{
    summary: string;
    caveat?: string;
    recommendations: Array<{ nodeId: string; reason: string; node: any }>;
    generatedAt: string;
    model: string;
  }> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const err = new Error('GEMINI_API_KEY не настроен на сервере. Добавьте ключ в Settings > Secrets.');
      (err as any).statusCode = 503;
      throw err;
    }

    const candidates = Array.from(storage.nodes.values())
      .filter((n) => {
        if (n.probeStatus === 'offline') return false;
        if (opts.protocol && opts.protocol !== 'all' && n.protocol !== opts.protocol) return false;
        return true;
      })
      .sort((a, b) => {
        const rank = (s: string) => (s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1);
        const diff = rank(b.probeStatus) - rank(a.probeStatus);
        if (diff !== 0) return diff;
        const la = a.latencyMs > 0 ? a.latencyMs : 99999;
        const lb = b.latencyMs > 0 ? b.latencyMs : 99999;
        return la - lb;
      })
      .slice(0, 25);

    if (candidates.length === 0) {
      return {
        summary: 'В пуле пока нет подходящих активных узлов по выбранным фильтрам.',
        caveat: 'Запустите сбор источников или снимите ограничение протокола.',
        recommendations: [],
        generatedAt: new Date().toISOString(),
        model: 'gemini-helium',
      };
    }

    realtimeHub.pushAgentEntry({
      kind: 'thought',
      agent: 'GEMINI_ADVISOR',
      title: 'Подбор оптимальных узлов из реального пула…',
      message: `Анализирую ${candidates.length} реальных кандидатов (цель: ${opts.goal || 'стабильность и низкий пинг'}).`,
    });

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const compactCandidates = candidates.map((n) => ({
      id: n.id,
      protocol: n.protocol,
      hostname: n.hostname,
      port: n.port,
      countryCode: n.countryCode,
      probeStatus: n.probeStatus,
      latencyMs: n.latencyMs,
      sourcesCount: n.sourceIds?.length || 1,
    }));

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: `Выбери до 3 лучших реальных узлов из списка кандидатов.\nЗадача пользователя: ${opts.goal || 'Общий стабильный доступ'}.\nФокус на РФ/белые списки: ${opts.russiaFocused ? 'да' : 'нет'}.\nКандидаты:\n${JSON.stringify(compactCandidates)}`,
      system_instruction: `Ты сетевой инженер NEXUS VPN Intelligence.
Отбирай ТОЛЬКО из переданных id. Никогда не придумывай свои id, IP или пинги.
Приоритет: handshake_ok > reachable > untested; чем меньше latencyMs (>0), тем лучше; для РФ/обхода белых списков предпочтительны vless/trojan/hysteria2 на 443/8443 порту.
Отвечай кратко на русском языке.`,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary: { type: 'string', description: 'Краткий инженерный вывод по выбранной тройке (1-2 предложения).' },
            caveat: { type: 'string', description: 'Честная оговорка, если часть узлов ещё не прошла TLS-пробу.' },
            picks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  nodeId: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: ['nodeId', 'reason'],
              },
            },
          },
          required: ['summary', 'picks'],
        },
      },
      store: false,
    });

    const rawJson = (interaction.output_text || '{}').trim();
    const parsed = JSON.parse(rawJson) as {
      summary?: string;
      caveat?: string;
      picks?: Array<{ nodeId: string; reason: string }>;
    };

    const byId = new Map(candidates.map((c) => [c.id, c]));
    const recs = (Array.isArray(parsed.picks) ? parsed.picks : [])
      .map((p) => {
        const node = byId.get(String(p.nodeId || ''));
        if (!node) return null;
        return {
          nodeId: node.id,
          reason: String(p.reason || '').slice(0, 260),
          node: {
            id: node.id,
            protocol: node.protocol,
            hostname: node.hostname,
            port: node.port,
            label: node.label,
            country: node.country,
            countryCode: node.countryCode,
            geoConfidence: node.geoConfidence,
            probeStatus: node.probeStatus,
            latencyMs: node.latencyMs,
            lastChecked: node.lastChecked,
          },
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .slice(0, 3);

    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'GEMINI_ADVISOR',
      title: `Подобрано узлов ИИ: ${recs.length}`,
      message: parsed.summary || 'Подбор завершён на основе реальных метрик пула.',
    });

    return {
      summary: String(parsed.summary || 'Подборка сформирована на базе реальных узлов пула.'),
      caveat: parsed.caveat ? String(parsed.caveat) : undefined,
      recommendations: recs,
      generatedAt: new Date().toISOString(),
      model: 'gemini-helium',
    };
  }

  /**
   * Human-like conversational Telegram AI Agent using Gemini Interactions API function calling.
   * Supports multi-turn context (`previousInteractionId` with automatic stateless fallback),
   * asking clarifying questions naturally, and executing real platform tasks with live progress callbacks.
   */
  public static async runTelegramAgentTurn(params: {
    chatId: string | number;
    userMessage: string;
    userName: string;
    previousInteractionId?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    baseUrl: string;
    onProgress?: (stageText: string, percent: number) => Promise<void> | void;
    onCreateLinkCode?: () => string;
    onSendQrPhoto?: (opts: { format: string; pool: string; proto: string }) => Promise<void>;
    getSchedulerStatus?: () => Record<string, unknown>;
  }): Promise<{
    reply: string;
    interactionId?: string;
    usedTools: string[];
    trialAction?: { format: string; pool: string; proto: string; url: string; shortCode: string };
    probedCount?: number;
    collectedCount?: number;
    recommendedCount?: number;
    linkCode?: string;
  }> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return {
        reply:
          'Сейчас Gemini API-ключ не задан на сервере, поэтому свободный ИИ-диалог временно отключён. Но я всё равно могу выдать пробную подписку, проверить серверы или показать источники — используйте кнопки ниже или команды /trial, /nodes, /ping.',
        usedTools: [],
      };
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    realtimeHub.pushAgentEntry({
      kind: 'chat_user',
      agent: `TG:${params.userName}`,
      title: `Telegram-сообщение от ${params.userName}`,
      message: params.userMessage.slice(0, 500),
    });

    const thoughtEntry = realtimeHub.pushAgentEntry({
      kind: 'thought',
      agent: 'TELEGRAM_AI',
      title: `Анализирую запрос в Telegram (${params.userName})…`,
      message: 'Оцениваю контекст беседы и выбираю, уточнить детали у пользователя или сразу выполнить задачу.',
    });

    const tools = [
      {
        type: 'function' as const,
        name: 'get_trial_subscription',
        description:
          'Получить актуальную 30-минутную пробную ссылку и код подписки. Можно указать формат (auto, base64, raw, clash, sing-box), пул (smart_ru по умолчанию — приоритет РФ+TLS OK, ru, tls_only, all), протокол (all, vless, trojan, hysteria2, vmess, shadowsocks), клиент (v2rayng, hiddify, clash, sing-box, shadowrocket) и sendQr=true чтобы сразу отправить QR-картинку в чат.',
        parameters: {
          type: 'object',
          properties: {
            format: { type: 'string', description: 'auto | base64 | raw | clash | sing-box' },
            pool: { type: 'string', description: 'smart_ru (по умолчанию) | ru | tls_only | all' },
            proto: { type: 'string', description: 'all | vless | trojan | hysteria2 | vmess | shadowsocks' },
            client: { type: 'string', description: 'auto | v2rayng | hiddify | clash | sing-box | shadowrocket' },
            sendQr: { type: 'boolean', description: 'Отправить ли дополнительно PNG QR-код в чат' },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'probe_nodes',
        description:
          'Запустить реальную DNS/TCP/TLS проверку нескольких серверов из текущего пула и получить свежие задержки (ms).',
        parameters: {
          type: 'object',
          properties: {
            count: { type: 'integer', description: 'Сколько узлов проверить (от 1 до 8, по умолчанию 5)' },
            protocol: { type: 'string', description: 'Фильтр протокола: all | vless | trojan | hysteria2 | vmess | shadowsocks' },
            ruOnly: { type: 'boolean', description: 'Проверять преимущественно узлы из RU/whitelist пула' },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'collect_sources',
        description:
          'Собрать свежие VPN-конфигурации из проверенного GitHub-каталога (33 списка для РФ/белых списков и 33 глобальных).',
        parameters: {
          type: 'object',
          properties: {
            category: { type: 'string', description: 'ru (для РФ и белых списков) или global' },
            count: { type: 'integer', description: 'Сколько списков собрать за шаг (от 1 до 4, по умолчанию 3)' },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'list_nodes',
        description: 'Показать реальные узлы из текущего пула без запуска сетевых проверок.',
        parameters: {
          type: 'object',
          properties: {
            filter: { type: 'string', description: 'all | verified | ru' },
            protocol: { type: 'string', description: 'all | vless | trojan | hysteria2 | vmess | shadowsocks' },
            limit: { type: 'integer', description: 'Максимум узлов (по умолчанию 6, максимум 10)' },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'recommend_best_nodes',
        description: 'Подобрать до 3 оптимальных узлов из пула под задачу пользователя.',
        parameters: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: 'Цель пользователя (игры, 4K видео, стабильный доступ, обход блокировок)' },
            protocol: { type: 'string', description: 'Предпочитаемый протокол или all' },
            russiaFocused: { type: 'boolean', description: 'Нужен ли фокус на РФ / обход белых списков' },
          },
        },
      },
      {
        type: 'function' as const,
        name: 'get_system_status',
        description: 'Получить реальные метрики системы: количество узлов, проверенных серверов, источников, онлайна и планировщика.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      {
        type: 'function' as const,
        name: 'generate_site_login_code',
        description: 'Сгенерировать одноразовый 6-значный код входа на веб-сайт NEXUS VPN (действует 10 минут).',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    ];

    const metrics = storage.getDashboardMetrics();
    const systemInstruction = `Ты — живой, дружелюбный и толковый сетевой инженер-помощник NEXUS VPN Intelligence в Telegram.
Общайся с пользователем (${params.userName}) естественно, как человек: коротко, ясно, по-русски, без канцелярита и без тяжёлых таблиц.
Правила поведения:
1. Если запрос понятен — СРАЗУ вызывай нужные инструменты (можно несколько подряд), не переспрашивай лишнего.
2. Если запрос слишком общий или неоднозначный (например: "не работает", "помоги настроить впн", "подбери что-нибудь") — сначала кратко ответь по сути и задай 1–2 конкретных уточняющих вопроса (какое приложение/устройство: Android/v2rayNG, iPhone/Shadowrocket, ПК/Clash/Hiddify; нужен ли обход белых списков в РФ; какой протокол ближе).
3. НИКОГДА не выдумывай ссылки, коды, IP-адреса, пинги или число узлов — опирайся только на реальные ответы инструментов. Если пул пуст, честно скажи и предложи (или сам вызови) collect_sources.
4. Отвечай обычным текстом с короткими абзацами или буллитами (без Markdown-разметки вроде ** или ### — в Telegram используется plain/HTML без звёздочек).
Текущая сводка сервера на момент обращения: узлов=${metrics.totalNodes}, TLS_OK=${metrics.onlineNodes}, TCP_OK=${metrics.reachableOnlyNodes}, источников=${ALL_REAL_SOURCES.length}, сайт=${params.baseUrl}.`;

    const usedTools: string[] = [];
    let trialAction: { format: string; pool: string; proto: string; url: string; shortCode: string } | undefined;
    let probedCount = 0;
    let collectedCount = 0;
    let recommendedCount = 0;
    let linkCode: string | undefined;

    const executeTool = async (name: string, rawArgs: Record<string, any>): Promise<Record<string, unknown>> => {
      usedTools.push(name);
      const args = rawArgs || {};

      if (name === 'get_trial_subscription') {
        const format = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(String(args.format))
          ? String(args.format)
          : 'auto';
        const pool = ['smart_ru', 'ru', 'tls_only', 'all'].includes(String(args.pool))
          ? String(args.pool)
          : 'smart_ru';
        const proto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(String(args.proto))
          ? String(args.proto)
          : 'all';
        const client = typeof args.client === 'string' && args.client !== 'auto' ? args.client : '';
        await params.onProgress?.('Собираю 30-минутную пробную подписку по фильтрам…', 55);

        const trial = await getCurrentTrialInfo(params.baseUrl);
        const qs = new URLSearchParams();
        if (format !== 'auto') qs.set('format', format);
        if (pool !== 'smart_ru') qs.set('pool', pool);
        if (proto !== 'all') qs.set('proto', proto);
        if (client) qs.set('client', client);
        const filteredUrl = qs.toString() ? `${trial.url}?${qs.toString()}` : trial.url;

        trialAction = { format, pool, proto, url: filteredUrl, shortCode: trial.shortCode };

        if (args.sendQr && params.onSendQrPhoto) {
          await params.onProgress?.('Генерирую и отправляю QR-код в чат…', 82);
          await params.onSendQrPhoto({ format, pool, proto }).catch(() => {});
        }

        return {
          shortCode: trial.shortCode,
          url: filteredUrl,
          format,
          pool,
          proto,
          secondsRemaining: trial.secondsRemaining,
          minutesRemaining: Math.floor(trial.secondsRemaining / 60),
          availableNodeCount: trial.availableNodeCount,
          verifiedNodeCount: trial.verifiedNodeCount,
          qrSent: Boolean(args.sendQr && params.onSendQrPhoto),
        };
      }

      if (name === 'probe_nodes') {
        const count = Math.min(Math.max(Number(args.count) || 5, 1), 8);
        const protoFilter = typeof args.protocol === 'string' ? args.protocol : 'all';
        const ruOnly = Boolean(args.ruOnly);

        let pool = Array.from(storage.nodes.values());
        if (protoFilter && protoFilter !== 'all') {
          pool = pool.filter((n) => n.protocol === protoFilter);
        }
        if (ruOnly) {
          const ruPool = pool.filter((n) => isRuWhitelistNode(n));
          if (ruPool.length > 0) pool = ruPool;
        }
        const candidates = pool
          .sort((a, b) => {
            if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
            if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
            return (a.lastChecked || '').localeCompare(b.lastChecked || '');
          })
          .slice(0, count);

        if (candidates.length === 0) {
          return { probed: 0, message: 'Подходящих узлов для проверки в пуле пока нет.' };
        }

        await params.onProgress?.(
          `Запускаю параллельную проверку ${candidates.length} узлов (${workerPool.getLimit()} потоков)…`,
          42
        );

        let completed = 0;
        const settled = await workerPool.mapConcurrent(
          candidates,
          async (node) => {
            const pr = await probeNode(node);
            const updated = updateNodeWithProbe(node, pr);
            storage.nodes.set(updated.id, updated);
            probedCount++;
            completed++;
            const pct = Math.min(88, 42 + Math.round((completed / candidates.length) * 44));
            await params.onProgress?.(`Проверено ${completed}/${candidates.length}: ${updated.hostname}`, pct);
            return {
              protocol: updated.protocol,
              hostname: updated.hostname,
              port: updated.port,
              countryCode: updated.countryCode,
              probeStatus: updated.probeStatus,
              latencyMs: updated.latencyMs,
            };
          },
          {
            priority: 'high',
            labelPrefix: 'tg-probe',
            getHostKey: (n) => n.hostname,
          }
        );

        const results = settled.filter((r): r is { ok: true; value: any } => r.ok).map((r) => r.value);
        storage.markPoolMutated();

        realtimeHub.pushAgentEntry({
          kind: 'result',
          agent: 'TELEGRAM_AI',
          title: `ИИ-агент проверил ${results.length} узлов по запросу ${params.userName}`,
          message: results.map((r) => `${r.hostname}:${r.port} → ${r.probeStatus} (${r.latencyMs}ms)`).join(' | ').slice(0, 500),
        });

        return { probed: results.length, results };
      }

      if (name === 'collect_sources') {
        const category = String(args.category) === 'global' ? 'global' : 'ru';
        const count = Math.min(Math.max(Number(args.count) || 3, 1), 4);
        const list = category === 'global' ? GLOBAL_GITHUB_SOURCES : RUSSIA_WHITELIST_SOURCES;
        const offset = Math.floor(Math.random() * Math.max(1, list.length - count));
        const targets = list.slice(offset, offset + count);

        await params.onProgress?.(`Параллельный сбор ${targets.length} списков GitHub…`, 45);

        let imported = 0;
        let duplicates = 0;
        let quarantined = 0;
        let errors = 0;

        const settled = await workerPool.mapConcurrent(
          targets,
          async (entry) => {
            const res = await AgentOrchestrator.ingestFromUrl(
              { id: entry.id, name: entry.name, url: entry.url },
              512 * 1024
            );
            collectedCount++;
            return res;
          },
          {
            priority: 'high',
            labelPrefix: 'tg-collect',
            getHostKey: (e) => {
              try {
                return new URL(e.url).hostname;
              } catch {
                return e.id;
              }
            },
          }
        );

        for (const s of settled) {
          if (!s.ok || s.value.run.status === 'error') {
            errors++;
          } else {
            imported += s.value.run.importedCount;
            duplicates += s.value.run.duplicateCount;
            quarantined += s.value.run.quarantinedCount;
          }
        }

        return {
          category,
          sourcesProcessed: targets.map((t) => t.name),
          imported,
          duplicates,
          quarantined,
          errors,
          totalNodesInPool: storage.nodes.size,
        };
      }

      if (name === 'list_nodes') {
        const filter = String(args.filter || 'all');
        const proto = String(args.protocol || 'all');
        const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 10);
        await params.onProgress?.('Читаю актуальный пул серверов…', 50);

        let pool = Array.from(storage.nodes.values());
        if (filter === 'verified') {
          pool = pool.filter(
            (n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable'
          );
        } else if (filter === 'ru') {
          pool = pool.filter((n) => isRuWhitelistNode(n));
        }
        if (proto !== 'all') {
          pool = pool.filter((n) => n.protocol === proto);
        }
        pool.sort((a, b) => {
          const rank = (s: string) => (s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1);
          const diff = rank(b.probeStatus) - rank(a.probeStatus);
          if (diff !== 0) return diff;
          return (a.latencyMs || 99999) - (b.latencyMs || 99999);
        });

        return {
          totalMatched: pool.length,
          nodes: pool.slice(0, limit).map((n) => ({
            protocol: n.protocol,
            hostname: n.hostname,
            port: n.port,
            countryCode: n.countryCode,
            probeStatus: n.probeStatus,
            latencyMs: n.latencyMs,
            isRuWhitelist: isRuWhitelistNode(n),
          })),
        };
      }

      if (name === 'recommend_best_nodes') {
        await params.onProgress?.('Подбираю лучшие узлы под твои требования…', 65);
        const rec = await AgentOrchestrator.recommendBestNodes({
          goal: typeof args.goal === 'string' ? args.goal : undefined,
          protocol: typeof args.protocol === 'string' ? args.protocol : undefined,
          russiaFocused: Boolean(args.russiaFocused),
        });
        recommendedCount = rec.recommendations.length;
        return {
          summary: rec.summary,
          caveat: rec.caveat,
          picks: rec.recommendations.map((r) => ({
            protocol: r.node.protocol,
            hostname: r.node.hostname,
            port: r.node.port,
            countryCode: r.node.countryCode,
            probeStatus: r.node.probeStatus,
            latencyMs: r.node.latencyMs,
            reason: r.reason,
          })),
        };
      }

      if (name === 'get_system_status') {
        await params.onProgress?.('Собираю живую телеметрию системы…', 55);
        return {
          metrics: storage.getDashboardMetrics(),
          onlineVisitors: realtimeHub.getOnlineCount(),
          catalogTotal: ALL_REAL_SOURCES.length,
          catalogRuWhitelist: RUSSIA_WHITELIST_SOURCES.length,
          catalogGlobal: GLOBAL_GITHUB_SOURCES.length,
          uptimeSeconds: Math.floor(process.uptime()),
          scheduler: params.getSchedulerStatus ? params.getSchedulerStatus() : null,
        };
      }

      if (name === 'generate_site_login_code') {
        if (!params.onCreateLinkCode) {
          return { error: 'Генерация кода недоступна в текущем контексте.' };
        }
        await params.onProgress?.('Создаю одноразовый код авторизации…', 70);
        linkCode = params.onCreateLinkCode();
        return { code: linkCode, validMinutes: 10 };
      }

      return { error: `Unknown tool: ${name}` };
    };

    const buildTranscriptInput = () => {
      const recent = (params.history || []).slice(-6);
      if (recent.length === 0) return params.userMessage;
      const lines = recent.map((m) => `${m.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${m.text}`);
      lines.push(`Пользователь: ${params.userMessage}`);
      return `Контекст недавней переписки:\n${lines.join('\n')}`;
    };

    await params.onProgress?.('Изучаю запрос…', 20);

    let interaction: any;
    try {
      interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: params.previousInteractionId ? params.userMessage : buildTranscriptInput(),
        ...(params.previousInteractionId ? { previous_interaction_id: params.previousInteractionId } : {}),
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        tools,
      });
    } catch (err: any) {
      // Fallback gracefully if previous_interaction_id expired (>1 day / invalid)
      if (params.previousInteractionId) {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: buildTranscriptInput(),
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          tools,
        });
      } else {
        throw err;
      }
    }

    // Support up to 3 tool-execution rounds per user message
    for (let round = 0; round < 3; round++) {
      const steps: any[] = Array.isArray(interaction.steps) ? interaction.steps : [];
      const calls = steps.filter((s) => s.type === 'function_call');
      if (calls.length === 0) break;

      const resultSteps: Array<{ type: 'function_result'; call_id: string; name: string; result: string }> = [];
      for (const call of calls) {
        try {
          const out = await executeTool(call.name, call.arguments || {});
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify(out),
          });
        } catch (toolErr: any) {
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({ error: toolErr?.message || 'Tool execution failed' }),
          });
        }
      }

      await params.onProgress?.('Формирую понятный ответ с результатами…', 92);

      interaction = await ai.interactions.create({
        model: 'gemini-helium',
        previous_interaction_id: interaction.id,
        input: resultSteps,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        tools,
      });
    }

    const thoughtText = (interaction.steps || [])
      .filter((step: any) => step.type === 'thought')
      .map((step: any) =>
        Array.isArray(step.summary)
          ? step.summary.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('')
          : ''
      )
      .filter(Boolean)
      .join('\n')
      .trim();

    realtimeHub.updateAgentEntryMessage(
      thoughtEntry.id,
      thoughtText
        ? thoughtText.slice(0, 1000)
        : usedTools.length > 0
        ? `Выполнены действия: ${usedTools.join(', ')}. Ответ отправлен ${params.userName}.`
        : `Диалог с ${params.userName} (уточнение/консультация без вызова инструментов).`
    );

    const reply = String(interaction.output_text || '').trim() || 'Готово, но ответ получился пустым — переформулируй, пожалуйста, задачу чуть точнее.';

    realtimeHub.pushAgentEntry({
      kind: 'chat_ai',
      agent: 'TELEGRAM_AI',
      title: `Ответ в Telegram (${params.userName})`,
      message: reply.slice(0, 900),
    });

    return {
      reply,
      interactionId: interaction.id,
      usedTools,
      trialAction,
      probedCount,
      collectedCount,
      recommendedCount,
      linkCode,
    };
  }

  /**
   * Interactive conversational AI agent stream for Web UI & Telegram Mini App.
   * Analyzes free-form user input without rigid commands, maintains per-session
   * multi-turn context (`previousInteractionId` + transcript fallback), runs real
   * platform tools with progress events, and emits `ui_sync` updates.
   */
  public static async streamWebAgentChat(params: {
    sessionId: string;
    prompt: string;
    resetSession?: boolean;
    authorName: string;
    baseUrl: string;
    context: Record<string, unknown>;
    getSchedulerStatus?: () => Record<string, unknown>;
    serializeServers?: (maxCount?: number) => unknown[];
    onEvent: (ev: WebAgentStreamEvent) => void;
  }): Promise<void> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const err = new Error('GEMINI_API_KEY не настроен на сервере. Добавьте ключ в Settings > Secrets.');
      (err as any).statusCode = 503;
      realtimeHub.pushAgentEntry({
        kind: 'error',
        agent: 'GEMINI_AI',
        title: 'Gemini API не настроен',
        message: err.message,
      });
      throw err;
    }

    const session = getOrCreateWebSession(params.sessionId, params.resetSession);
    if (session.busy) {
      params.onEvent({
        type: 'error',
        text: 'Предыдущий запрос ещё выполняется — подождите пару секунд.',
      });
      return;
    }
    session.busy = true;
    params.onEvent({ type: 'session', sessionId: params.sessionId });

    const isMiniApp = Boolean(params.context?.isMiniApp);
    const channelTag = isMiniApp ? 'MINIAPP' : 'WEB';

    realtimeHub.pushAgentEntry({
      kind: 'chat_user',
      agent: `${channelTag}:${params.authorName}`,
      title: `Запрос от ${params.authorName}`,
      message: params.prompt.slice(0, 600),
    });

    const thoughtEntry = realtimeHub.pushAgentEntry({
      kind: 'thought',
      agent: 'GEMINI_AI',
      title: `Анализ свободного ввода (${params.authorName})…`,
      message: 'Понимаю намерение без команд и решаю, уточнить детали или запустить инструменты.',
    });

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const tools = [
        {
          type: 'function' as const,
          name: 'get_trial_subscription',
          description:
            'Сформировать актуальную ссылку подписки (постоянную /sub/live и 30-минутную /sub/trial) под страну, устройство, протокол и пул.',
          parameters: {
            type: 'object',
            properties: {
              format: { type: 'string', description: 'auto | base64 | raw | clash | sing-box' },
              pool: { type: 'string', description: 'smart_country (по умолчанию) | smart_ru | ru | tls_only | all' },
              country: { type: 'string', description: 'ISO-код страны пользователя (RU, DE, NL, FI, KZ, TR, US, ALL)' },
              proto: { type: 'string', description: 'all | vless | trojan | hysteria2 | vmess | shadowsocks' },
              client: { type: 'string', description: 'auto | v2rayng | hiddify | clash | sing-box | shadowrocket' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'prune_bad_nodes',
          description:
            'Удалить из живого пула нерабочие (offline) и слишком медленные серверы (выше порога maxLatencyMs). Мгновенно обновляет /sub/live и подписки.',
          parameters: {
            type: 'object',
            properties: {
              removeOffline: { type: 'boolean', description: 'Удалять ли offline узлы (по умолчанию true)' },
              maxLatencyMs: { type: 'integer', description: 'Удалять проверенные узлы с задержкой выше этого порога (например 600 или 900 мс)' },
              countryCode: { type: 'string', description: 'Ограничить очистку страной (например RU, DE) или ALL для всего пула' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'add_custom_node',
          description:
            'Добавить рабочий VPN-конфиг (vless://, vmess://, trojan://, ss://, hysteria2://) в живой пул подписок с проверкой синтаксиса и SSRF.',
          parameters: {
            type: 'object',
            properties: {
              uri: { type: 'string', description: 'Полный URI конфигурации VPN (можно несколько строк)' },
              countryCode: { type: 'string', description: 'Необязательный 2-буквенный ISO-код страны (RU, DE, NL, US...)' },
              label: { type: 'string', description: 'Необязательная читаемая подпись узла' },
            },
            required: ['uri'],
          },
        },
        {
          type: 'function' as const,
          name: 'set_pool_policy',
          description:
            'Настроить политику авто-курирования живого пула: максимальный пинг, автоудаление мёртвых/медленных и приоритетные страны.',
          parameters: {
            type: 'object',
            properties: {
              maxLatencyMs: { type: 'integer', description: 'Максимально допустимый пинг в мс (100–5000)' },
              autoPruneOffline: { type: 'boolean', description: 'Автоматически удалять offline узлы в фоне' },
              autoPruneSlow: { type: 'boolean', description: 'Автоматически скрывать/удалять медленные узлы выше maxLatencyMs' },
              preferredCountries: {
                type: 'array',
                items: { type: 'string' },
                description: 'Список ISO-кодов стран для приоритета (например ["DE","NL","FI"])',
              },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'probe_nodes',
          description:
            'Выполнить реальную DNS/TCP/TLS проверку серверов в пуле и обновить пинги в интерфейсе.',
          parameters: {
            type: 'object',
            properties: {
              count: { type: 'integer', description: 'Сколько узлов проверить (1–8, по умолчанию 5)' },
              protocol: { type: 'string', description: 'all | vless | trojan | hysteria2 | vmess | shadowsocks' },
              ruOnly: { type: 'boolean', description: 'Проверять преимущественно узлы для РФ/белых списков' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'collect_sources',
          description:
            'Загрузить и распарсить свежие списки серверов из проверенного каталога GitHub (33 РФ/белые списки + 33 Global).',
          parameters: {
            type: 'object',
            properties: {
              category: { type: 'string', description: 'ru или global' },
              count: { type: 'integer', description: 'Сколько фидов собрать за шаг (1–4, по умолчанию 3)' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'list_nodes',
          description: 'Прочитать лучшие текущие узлы пула без запуска сетевых проверок.',
          parameters: {
            type: 'object',
            properties: {
              filter: { type: 'string', description: 'all | verified | ru' },
              protocol: { type: 'string', description: 'all | vless | trojan | hysteria2 | vmess | shadowsocks' },
              limit: { type: 'integer', description: 'Максимум узлов (по умолчанию 6, максимум 10)' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'recommend_best_nodes',
          description: 'Подобрать до 3 лучших реальных узлов из пула под задачу пользователя и показать карточки рекомендаций.',
          parameters: {
            type: 'object',
            properties: {
              goal: { type: 'string', description: 'Задача пользователя (игры, 4K видео, стабильный доступ, обход блокировок)' },
              protocol: { type: 'string', description: 'Предпочитаемый протокол или all' },
              russiaFocused: { type: 'boolean', description: 'Приоритет для РФ и обхода белых списков' },
            },
          },
        },
        {
          type: 'function' as const,
          name: 'get_system_status',
          description: 'Получить актуальную статистику узлов, проверок, онлайна, политики курирования и фонового планировщика.',
          parameters: {
            type: 'object',
            properties: {},
          },
        },
      ];

      const metrics = storage.getDashboardMetrics();
      const onlineCount = realtimeHub.getOnlineCount();
      const systemInstruction = `Ты — интерактивный ИИ-инженер и куратор пула NEXUS VPN Intelligence (${isMiniApp ? 'внутри Telegram Mini App' : 'на веб-странице'}).
Пользователь (${params.authorName}) пишет в свободном стиле БЕЗ команд. Твоя задача — понять намерение, ответить по-человечески на русском языке (или языке пользователя), при необходимости уточнить детали или сразу выполнить реальное действие на платформе с помощью инструментов.

Ты напрямую управляешь живой подпиской /sub/live и ротируемой /sub/trial:
- Можешь удалять нерабочие и медленные узлы (prune_bad_nodes).
- Можешь добавлять присланные пользователем конфиги vless://, vmess://, trojan://, ss://, hysteria2:// (add_custom_node).
- Можешь менять политику автоочистки, лимит задержки и приоритетные страны (set_pool_policy).
- Можешь собирать свежие списки GitHub (collect_sources) и проверять пинги (probe_nodes).

Правила:
1. Если запрос ясен — СРАЗУ вызывай нужные инструменты (можно несколько за ход). Например: "удали мертвые и медленнее 500мс" -> prune_bad_nodes(removeOffline=true, maxLatencyMs=500); "сделай подписку для Германии" -> get_trial_subscription(country="DE", pool="smart_country"); "добавь vless://..." -> add_custom_node(uri="...").
2. Если запрос расплывчатый ("не работает", "помоги настроить", "что выбрать?") — кратко объясни варианты и задай 1–2 конкретных уточняющих вопроса (страна/приложение, приоритет: скорость или стабильность).
3. НИКОГДА не выдумывай ссылки, коды, IP, пинги или число узлов — используй только реальные данные инструментов и сводки. Если пул пуст, вызови collect_sources.
4. Пиши компактно, понятно и без Markdown-заголовков ###; можно аккуратные короткие списки.
Текущий контекст: ${JSON.stringify({
        metrics,
        curationPolicy: storage.curationPolicy,
        onlineVisitors: onlineCount,
        catalogTotal: ALL_REAL_SOURCES.length,
        clientContext: params.context,
      })}`;

      const usedTools: string[] = [];
      let lastTrialAction:
        | { format: string; pool: string; proto: string; client: string; url: string; shortCode: string }
        | undefined;
      let lastRecommendation:
        | Awaited<ReturnType<typeof AgentOrchestrator.recommendBestNodes>>
        | undefined;

      const TOOL_LABELS: Record<string, string> = {
        get_trial_subscription: 'Сборка ссылки подписки',
        prune_bad_nodes: 'Удаление мёртвых/медленных узлов',
        add_custom_node: 'Добавление конфига в пул',
        set_pool_policy: 'Обновление политики курирования',
        probe_nodes: 'Проверка серверов (TCP/TLS)',
        collect_sources: 'Сбор списков GitHub',
        list_nodes: 'Чтение пула серверов',
        recommend_best_nodes: 'ИИ-подбор топ-3 узлов',
        get_system_status: 'Чтение телеметрии системы',
      };

      const executeTool = async (name: string, rawArgs: Record<string, any>): Promise<Record<string, unknown>> => {
        usedTools.push(name);
        const args = rawArgs || {};
        const label = TOOL_LABELS[name] || name;
        params.onEvent({ type: 'tool', name, label, status: 'running' });

        try {
          if (name === 'get_trial_subscription') {
            const format = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(String(args.format))
              ? String(args.format)
              : 'auto';
            const pool = ['smart_country', 'smart_ru', 'ru', 'tls_only', 'all'].includes(String(args.pool))
              ? String(args.pool)
              : 'smart_country';
            const country = typeof args.country === 'string' && /^[A-Za-z]{2,3}$/.test(args.country.trim())
              ? args.country.trim().toUpperCase()
              : '';
            const proto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(String(args.proto))
              ? String(args.proto)
              : 'all';
            const client = typeof args.client === 'string' && args.client.trim() ? String(args.client).trim() : 'auto';

            params.onEvent({ type: 'progress', stage: 'Собираю подписку по параметрам…', percent: 60 });
            const trial = await getCurrentTrialInfo(params.baseUrl);
            const qs = new URLSearchParams();
            if (format !== 'auto') qs.set('format', format);
            if (pool !== 'smart_country') qs.set('pool', pool);
            if (country && country !== 'ALL') qs.set('country', country);
            if (proto !== 'all') qs.set('proto', proto);
            if (client !== 'auto') qs.set('client', client);
            const queryStr = qs.toString();
            const filteredUrl = queryStr ? `${trial.url}?${queryStr}` : trial.url;
            const liveUrl = queryStr
              ? `${params.baseUrl.replace(/\/+$/, '')}/sub/live?${queryStr}`
              : `${params.baseUrl.replace(/\/+$/, '')}/sub/live`;

            lastTrialAction = { format, pool, proto, client, url: liveUrl, shortCode: trial.shortCode };
            params.onEvent({ type: 'ui_sync', trialAction: lastTrialAction });
            params.onEvent({ type: 'tool', name, label, status: 'done' });

            return {
              shortCode: trial.shortCode,
              liveUrl,
              trialUrl: filteredUrl,
              format,
              pool,
              country: country || 'AUTO',
              proto,
              client,
              secondsRemaining: trial.secondsRemaining,
              minutesRemaining: Math.floor(trial.secondsRemaining / 60),
              availableNodeCount: trial.availableNodeCount,
              verifiedNodeCount: trial.verifiedNodeCount,
            };
          }

          if (name === 'prune_bad_nodes') {
            params.onEvent({ type: 'progress', stage: 'Чищу пул от нерабочих и медленных узлов…', percent: 55 });
            const removeOffline = args.removeOffline !== false;
            const maxLatencyMs =
              typeof args.maxLatencyMs === 'number' && args.maxLatencyMs > 0
                ? Math.min(Math.max(Math.round(args.maxLatencyMs), 50), 10000)
                : undefined;
            const countryCode = typeof args.countryCode === 'string' ? args.countryCode.trim().toUpperCase() : undefined;

            const result = storage.pruneBadNodes({
              removeOffline,
              maxLatencyMs,
              countryCode,
              actor: `AI_AGENT(${params.authorName})`,
            });

            if (params.serializeServers) {
              params.onEvent({ type: 'ui_sync', servers: params.serializeServers(60) });
            }
            realtimeHub.pushAgentEntry({
              kind: 'result',
              agent: 'GEMINI_AI',
              title: `Очистка пула (${params.authorName})`,
              message: `Удалено ${result.totalRemoved} (offline: ${result.removedOffline}, медленных: ${result.removedSlow}). Осталось: ${result.remaining}.`,
            });
            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return {
              ...result,
              policy: storage.curationPolicy,
            };
          }

          if (name === 'add_custom_node') {
            const rawUri = String(args.uri || '').trim();
            if (!rawUri) {
              params.onEvent({ type: 'tool', name, label, status: 'error' });
              return { error: 'Передайте корректный URI конфигурации (vless://, vmess://, trojan://, ss://, hysteria2://).' };
            }
            params.onEvent({ type: 'progress', stage: 'Разбираю и добавляю конфигурацию в пул…', percent: 55 });
            const parsed = parseRawSubscriptionContent(rawUri, 'ai-agent-custom');
            const overrideCountry =
              typeof args.countryCode === 'string' && /^[A-Za-z]{2}$/.test(args.countryCode.trim())
                ? args.countryCode.trim().toUpperCase()
                : undefined;
            const overrideLabel = typeof args.label === 'string' ? args.label.trim().slice(0, 64) : undefined;

            let added = 0;
            let skipped = 0;
            const addedHosts: string[] = [];

            for (const n of parsed.nodes) {
              if (!n.hostname || !n.port || n.port < 1 || n.port > 65535 || isBlockedHostname(n.hostname)) {
                skipped++;
                continue;
              }
              if (overrideCountry) n.countryCode = overrideCountry;
              if (overrideLabel) n.label = overrideLabel;
              n.sourceIds = ['ai-agent-custom'];
              storage.nodes.set(n.id, n);
              added++;
              addedHosts.push(`${n.protocol}://${n.hostname}:${n.port} (${n.countryCode})`);
            }

            if (added > 0) {
              storage.curationPolicy.addedCountTotal += added;
              storage.curationPolicy.lastCuratedAt = new Date().toISOString();
              storage.curationPolicy.lastCuratedSummary = `AI_AGENT(${params.authorName}): добавлено ${added} узлов`;
              storage.markPoolMutated();
              if (params.serializeServers) {
                params.onEvent({ type: 'ui_sync', servers: params.serializeServers(60) });
              }
              realtimeHub.pushAgentEntry({
                kind: 'result',
                agent: 'GEMINI_AI',
                title: `Добавлено конфигов: ${added} (${params.authorName})`,
                message: addedHosts.slice(0, 5).join(', '),
              });
            }

            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return {
              added,
              skipped,
              quarantined: parsed.quarantined.length,
              addedNodes: addedHosts.slice(0, 10),
              totalNodesInPool: storage.nodes.size,
            };
          }

          if (name === 'set_pool_policy') {
            params.onEvent({ type: 'progress', stage: 'Обновляю политику курирования пула…', percent: 55 });
            const p = storage.curationPolicy;
            if (typeof args.maxLatencyMs === 'number' && Number.isFinite(args.maxLatencyMs)) {
              p.maxLatencyMs = Math.min(Math.max(Math.round(args.maxLatencyMs), 100), 5000);
            }
            if (typeof args.autoPruneOffline === 'boolean') p.autoPruneOffline = args.autoPruneOffline;
            if (typeof args.autoPruneSlow === 'boolean') p.autoPruneSlow = args.autoPruneSlow;
            if (Array.isArray(args.preferredCountries)) {
              p.preferredCountries = args.preferredCountries
                .map((c: unknown) => String(c || '').trim().toUpperCase())
                .filter((c: string) => /^[A-Z]{2}$/.test(c))
                .slice(0, 12);
            }
            p.lastCuratedAt = new Date().toISOString();
            p.lastCuratedSummary = `AI_AGENT(${params.authorName}): лимит ${p.maxLatencyMs ?? '—'}ms, автоочистка offline=${p.autoPruneOffline ? 'вкл' : 'выкл'}, slow=${p.autoPruneSlow ? 'вкл' : 'выкл'}`;
            storage.markPoolMutated();

            realtimeHub.pushAgentEntry({
              kind: 'action',
              agent: 'GEMINI_AI',
              title: 'Обновлена политика курирования /sub/live',
              message: p.lastCuratedSummary,
            });
            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return { policy: p };
          }

          if (name === 'probe_nodes') {
            const count = Math.min(Math.max(Number(args.count) || 5, 1), 8);
            const protoFilter = typeof args.protocol === 'string' ? args.protocol : 'all';
            const ruOnly = Boolean(args.ruOnly);

            let pool = Array.from(storage.nodes.values());
            if (protoFilter && protoFilter !== 'all') pool = pool.filter((n) => n.protocol === protoFilter);
            if (ruOnly) {
              const ruPool = pool.filter((n) => isRuWhitelistNode(n));
              if (ruPool.length > 0) pool = ruPool;
            }
            const candidates = pool
              .sort((a, b) => {
                if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
                if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
                return (a.lastChecked || '').localeCompare(b.lastChecked || '');
              })
              .slice(0, count);

            if (candidates.length === 0) {
              params.onEvent({ type: 'tool', name, label, status: 'done' });
              return { probed: 0, message: 'В пуле пока нет подходящих узлов для проверки.' };
            }

            params.onEvent({
              type: 'progress',
              stage: `Параллельно проверяю ${candidates.length} узлов (${workerPool.getLimit()} потоков)…`,
              percent: 42,
            });

            let completed = 0;
            const settled = await workerPool.mapConcurrent(
              candidates,
              async (node) => {
                const pr = await probeNode(node);
                const updated = updateNodeWithProbe(node, pr);
                storage.nodes.set(updated.id, updated);
                completed++;
                const pct = Math.min(86, 42 + Math.round((completed / candidates.length) * 44));
                params.onEvent({
                  type: 'progress',
                  stage: `Проверено ${completed}/${candidates.length}: ${updated.hostname}`,
                  percent: pct,
                });
                return {
                  protocol: updated.protocol,
                  hostname: updated.hostname,
                  port: updated.port,
                  countryCode: updated.countryCode,
                  probeStatus: updated.probeStatus,
                  latencyMs: updated.latencyMs,
                };
              },
              {
                priority: 'high',
                labelPrefix: 'web-probe',
                getHostKey: (n) => n.hostname,
              }
            );

            const results = settled.filter((r): r is { ok: true; value: any } => r.ok).map((r) => r.value);
            storage.markPoolMutated();

            if (params.serializeServers) {
              params.onEvent({ type: 'ui_sync', servers: params.serializeServers(60) });
            }
            params.onEvent({ type: 'tool', name, label, status: 'done' });

            realtimeHub.pushAgentEntry({
              kind: 'result',
              agent: 'GEMINI_AI',
              title: `ИИ-агент проверил ${results.length} узлов (${params.authorName})`,
              message: results.map((r) => `${r.hostname}:${r.port} → ${r.probeStatus} (${r.latencyMs}ms)`).join(' | ').slice(0, 500),
            });

            return { probed: results.length, results };
          }

          if (name === 'collect_sources') {
            const category = String(args.category) === 'global' ? 'global' : 'ru';
            const count = Math.min(Math.max(Number(args.count) || 3, 1), 4);
            const list = category === 'global' ? GLOBAL_GITHUB_SOURCES : RUSSIA_WHITELIST_SOURCES;
            const offset = Math.floor(Math.random() * Math.max(1, list.length - count));
            const targets = list.slice(offset, offset + count);

            params.onEvent({
              type: 'progress',
              stage: `Параллельно собираю ${targets.length} списков GitHub…`,
              percent: 45,
            });

            let imported = 0;
            let duplicates = 0;
            let quarantined = 0;
            let errors = 0;

            const settled = await workerPool.mapConcurrent(
              targets,
              async (entry) =>
                AgentOrchestrator.ingestFromUrl(
                  { id: entry.id, name: entry.name, url: entry.url },
                  512 * 1024
                ),
              {
                priority: 'high',
                labelPrefix: 'web-collect',
                getHostKey: (e) => {
                  try {
                    return new URL(e.url).hostname;
                  } catch {
                    return e.id;
                  }
                },
              }
            );

            for (const s of settled) {
              if (!s.ok || s.value.run.status === 'error') {
                errors++;
              } else {
                imported += s.value.run.importedCount;
                duplicates += s.value.run.duplicateCount;
                quarantined += s.value.run.quarantinedCount;
              }
            }

            if (params.serializeServers) {
              params.onEvent({ type: 'ui_sync', servers: params.serializeServers(60) });
            }
            params.onEvent({ type: 'tool', name, label, status: 'done' });

            return {
              category,
              sourcesProcessed: targets.map((t) => t.name),
              imported,
              duplicates,
              quarantined,
              errors,
              totalNodesInPool: storage.nodes.size,
            };
          }

          if (name === 'list_nodes') {
            const filter = String(args.filter || 'all');
            const proto = String(args.protocol || 'all');
            const limit = Math.min(Math.max(Number(args.limit) || 6, 1), 10);
            params.onEvent({ type: 'progress', stage: 'Читаю актуальный пул серверов…', percent: 55 });

            let pool = Array.from(storage.nodes.values());
            if (filter === 'verified') {
              pool = pool.filter(
                (n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable'
              );
            } else if (filter === 'ru') {
              pool = pool.filter((n) => isRuWhitelistNode(n));
            }
            if (proto !== 'all') pool = pool.filter((n) => n.protocol === proto);
            pool.sort((a, b) => {
              const rank = (s: string) => (s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1);
              const diff = rank(b.probeStatus) - rank(a.probeStatus);
              if (diff !== 0) return diff;
              return (a.latencyMs || 99999) - (b.latencyMs || 99999);
            });

            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return {
              totalMatched: pool.length,
              nodes: pool.slice(0, limit).map((n) => ({
                protocol: n.protocol,
                hostname: n.hostname,
                port: n.port,
                countryCode: n.countryCode,
                probeStatus: n.probeStatus,
                latencyMs: n.latencyMs,
                isRuWhitelist: isRuWhitelistNode(n),
              })),
            };
          }

          if (name === 'recommend_best_nodes') {
            params.onEvent({ type: 'progress', stage: 'Подбираю лучшие узлы под задачу…', percent: 68 });
            const rec = await AgentOrchestrator.recommendBestNodes({
              goal: typeof args.goal === 'string' ? args.goal : undefined,
              protocol: typeof args.protocol === 'string' ? args.protocol : undefined,
              russiaFocused: Boolean(args.russiaFocused),
            });
            lastRecommendation = rec;
            params.onEvent({ type: 'ui_sync', recommendation: rec });
            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return {
              summary: rec.summary,
              caveat: rec.caveat,
              picks: rec.recommendations.map((r) => ({
                protocol: r.node.protocol,
                hostname: r.node.hostname,
                port: r.node.port,
                countryCode: r.node.countryCode,
                probeStatus: r.node.probeStatus,
                latencyMs: r.node.latencyMs,
                reason: r.reason,
              })),
            };
          }

          if (name === 'get_system_status') {
            params.onEvent({ type: 'progress', stage: 'Собираю метрики системы…', percent: 55 });
            params.onEvent({ type: 'tool', name, label, status: 'done' });
            return {
              metrics: storage.getDashboardMetrics(),
              curationPolicy: storage.curationPolicy,
              onlineVisitors: realtimeHub.getOnlineCount(),
              catalogTotal: ALL_REAL_SOURCES.length,
              catalogRuWhitelist: RUSSIA_WHITELIST_SOURCES.length,
              catalogGlobal: GLOBAL_GITHUB_SOURCES.length,
              uptimeSeconds: Math.floor(process.uptime()),
              scheduler: params.getSchedulerStatus ? params.getSchedulerStatus() : null,
            };
          }

          params.onEvent({ type: 'tool', name, label, status: 'error' });
          return { error: `Unknown tool: ${name}` };
        } catch (err: any) {
          params.onEvent({ type: 'tool', name, label, status: 'error' });
          throw err;
        }
      };

      const buildTranscriptInput = () => {
        const recent = session.history.slice(-8);
        if (recent.length === 0) return params.prompt;
        const lines = recent.map((m) => `${m.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${m.text}`);
        lines.push(`Пользователь: ${params.prompt}`);
        return `Контекст предыдущего диалога:\n${lines.join('\n')}`;
      };

      params.onEvent({ type: 'progress', stage: 'Анализирую запрос без команд…', percent: 18 });

      let interaction: any;
      try {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: session.previousInteractionId ? params.prompt : buildTranscriptInput(),
          ...(session.previousInteractionId ? { previous_interaction_id: session.previousInteractionId } : {}),
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          tools,
        });
      } catch (err: any) {
        if (session.previousInteractionId) {
          session.previousInteractionId = undefined;
          interaction = await ai.interactions.create({
            model: 'gemini-helium',
            input: buildTranscriptInput(),
            system_instruction: systemInstruction,
            generation_config: { thinking_level: 'low' },
            tools,
          });
        } else {
          throw err;
        }
      }

      for (let round = 0; round < 3; round++) {
        const steps: any[] = Array.isArray(interaction.steps) ? interaction.steps : [];
        const calls = steps.filter((s) => s.type === 'function_call');
        if (calls.length === 0) break;

        const resultSteps: Array<{ type: 'function_result'; call_id: string; name: string; result: string }> = [];
        for (const call of calls) {
          try {
            const out = await executeTool(call.name, call.arguments || {});
            resultSteps.push({
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(out),
            });
          } catch (toolErr: any) {
            resultSteps.push({
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ error: toolErr?.message || 'Tool execution failed' }),
            });
          }
        }

        params.onEvent({ type: 'progress', stage: 'Формирую ответ с результатами…', percent: 90 });

        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          previous_interaction_id: interaction.id,
          input: resultSteps,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          tools,
        });
      }

      const thoughtText = (interaction.steps || [])
        .filter((step: any) => step.type === 'thought')
        .map((step: any) =>
          Array.isArray(step.summary)
            ? step.summary.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('')
            : ''
        )
        .filter(Boolean)
        .join('\n')
        .trim();

      if (thoughtText) {
        params.onEvent({ type: 'thought', text: thoughtText });
      }

      realtimeHub.updateAgentEntryMessage(
        thoughtEntry.id,
        thoughtText
          ? thoughtText.slice(0, 1000)
          : usedTools.length > 0
          ? `Выполнено: ${usedTools.join(', ')}. Контекст сохранён.`
          : `Диалог с ${params.authorName} (консультация / уточнение без вызова инструментов).`
      );

      const answer =
        String(interaction.output_text || '').trim() ||
        'Не удалось сформировать ответ — попробуйте сформулировать задачу чуть подробнее.';

      session.previousInteractionId = interaction.id;
      session.history.push({ role: 'user', text: params.prompt });
      session.history.push({ role: 'assistant', text: answer });
      if (session.history.length > 12) {
        session.history = session.history.slice(-12);
      }
      session.updatedAt = Date.now();

      realtimeHub.pushAgentEntry({
        kind: 'chat_ai',
        agent: 'GEMINI_AI',
        title: `Ответ ИИ (${params.authorName})`,
        message: answer.slice(0, 1200),
      });

      const suggestions = buildFollowUpSuggestions(answer, usedTools);

      params.onEvent({ type: 'progress', stage: 'Готово', percent: 100 });
      params.onEvent({ type: 'delta', text: answer });
      params.onEvent({
        type: 'done',
        text: answer,
        usedTools,
        suggestions,
        trialAction: lastTrialAction,
        recommendation: lastRecommendation,
      });
    } finally {
      session.busy = false;
    }
  }
}
