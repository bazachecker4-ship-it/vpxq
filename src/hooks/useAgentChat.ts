import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentChatMessage,
  AiNodeRecommendation,
  ChatTrialAction,
  PublicServerItem,
} from '../types';

const CHAT_MESSAGES_KEY = 'nexus_public_ai_chat_v2';
const CHAT_SESSION_ID_KEY = 'nexus_web_ai_session_id_v1';

function createSessionId(): string {
  return `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function loadSessionId(): string {
  try {
    const existing = sessionStorage.getItem(CHAT_SESSION_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const fresh = createSessionId();
    sessionStorage.setItem(CHAT_SESSION_ID_KEY, fresh);
    return fresh;
  } catch {
    return createSessionId();
  }
}

function loadMessages(): AgentChatMessage[] {
  try {
    const raw = sessionStorage.getItem(CHAT_MESSAGES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

interface UseAgentChatOptions {
  authorName: string;
  getContext: () => Record<string, unknown>;
  onServersUpdated?: (servers: PublicServerItem[]) => void;
  onRecommendationUpdated?: (rec: AiNodeRecommendation) => void;
  onTrialActionReceived?: (action: ChatTrialAction) => void;
  onHaptic?: (kind?: 'light' | 'medium' | 'success' | 'error') => void;
}

export function useAgentChat(options: UseAgentChatOptions) {
  const [sessionId, setSessionId] = useState<string>(() => loadSessionId());
  const [messages, setMessages] = useState<AgentChatMessage[]>(() => loadMessages());
  const [busy, setBusy] = useState(false);

  const optsRef = useRef(options);
  optsRef.current = options;

  const resetNextRef = useRef(false);

  useEffect(() => {
    try {
      sessionStorage.setItem(CHAT_MESSAGES_KEY, JSON.stringify(messages.slice(-24)));
    } catch {
      // ignore storage quota
    }
  }, [messages]);

  const resetConversation = useCallback(() => {
    const nextId = createSessionId();
    setSessionId(nextId);
    setMessages([]);
    resetNextRef.current = true;
    try {
      sessionStorage.setItem(CHAT_SESSION_ID_KEY, nextId);
      sessionStorage.removeItem(CHAT_MESSAGES_KEY);
    } catch {
      // ignore storage errors
    }
    optsRef.current.onHaptic?.('light');
  }, []);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const q = rawText.trim();
      if (!q || busy) return;

      optsRef.current.onHaptic?.('light');
      setBusy(true);

      const userMsgId = `u_${Date.now()}`;
      const aiMsgId = `a_${Date.now() + 1}`;
      const nowIso = new Date().toISOString();

      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: 'user', text: q, createdAt: nowIso },
        {
          id: aiMsgId,
          role: 'assistant',
          text: '',
          thought: '',
          progress: 8,
          progressStage: 'Передаю запрос ИИ-инженеру…',
          tools: [],
          createdAt: nowIso,
        },
      ]);

      try {
        const shouldReset = resetNextRef.current;
        resetNextRef.current = false;

        const response = await fetch('/api/public/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: q,
            sessionId,
            resetSession: shouldReset,
            authorName: optsRef.current.authorName,
            context: optsRef.current.getContext(),
          }),
        });

        if (!response.ok || !response.body) {
          let errMsg = `HTTP ${response.status}: не удалось подключиться к ИИ-агенту.`;
          try {
            const errJson = await response.json();
            if (errJson?.error) errMsg = String(errJson.error);
          } catch {
            // keep fallback error
          }
          throw new Error(errMsg);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';

          for (const chunk of parts) {
            const line = chunk.trim();
            if (!line.startsWith('data:')) continue;
            let payload: any;
            try {
              payload = JSON.parse(line.slice(5).trim());
            } catch {
              continue;
            }

            if (payload.type === 'session' && typeof payload.sessionId === 'string') {
              setSessionId(payload.sessionId);
              try {
                sessionStorage.setItem(CHAT_SESSION_ID_KEY, payload.sessionId);
              } catch {
                // ignore
              }
            } else if (payload.type === 'progress') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiMsgId
                    ? {
                        ...m,
                        progress: Number(payload.percent ?? m.progress ?? 0),
                        progressStage: String(payload.stage || m.progressStage || ''),
                      }
                    : m
                )
              );
            } else if (payload.type === 'tool' && payload.name) {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== aiMsgId) return m;
                  const existing = m.tools || [];
                  const idx = existing.findIndex((t) => t.name === payload.name);
                  const nextItem = {
                    name: String(payload.name),
                    label: String(payload.label || payload.name),
                    status: payload.status as 'running' | 'done' | 'error',
                  };
                  const nextTools =
                    idx >= 0
                      ? existing.map((t, i) => (i === idx ? nextItem : t))
                      : [...existing, nextItem];
                  return { ...m, tools: nextTools };
                })
              );
            } else if (payload.type === 'thought' && payload.text) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiMsgId
                    ? { ...m, thought: (m.thought ? `${m.thought}\n` : '') + String(payload.text) }
                    : m
                )
              );
            } else if (payload.type === 'ui_sync') {
              if (Array.isArray(payload.servers)) {
                optsRef.current.onServersUpdated?.(payload.servers as PublicServerItem[]);
              }
              if (payload.recommendation) {
                optsRef.current.onRecommendationUpdated?.(payload.recommendation as AiNodeRecommendation);
              }
              if (payload.trialAction) {
                optsRef.current.onTrialActionReceived?.(payload.trialAction as ChatTrialAction);
              }
            } else if (payload.type === 'delta' && payload.text) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiMsgId ? { ...m, text: m.text + String(payload.text) } : m
                )
              );
            } else if (payload.type === 'done') {
              optsRef.current.onHaptic?.('success');
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiMsgId
                    ? {
                        ...m,
                        text: m.text || String(payload.text || ''),
                        progress: 100,
                        progressStage: undefined,
                        trialAction: payload.trialAction || m.trialAction,
                        recommendation: payload.recommendation || m.recommendation,
                        suggestions: Array.isArray(payload.suggestions) ? payload.suggestions : undefined,
                      }
                    : m
                )
              );
            } else if (payload.type === 'error' && payload.text) {
              optsRef.current.onHaptic?.('error');
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiMsgId
                    ? {
                        ...m,
                        role: 'error',
                        text: String(payload.text),
                        progress: undefined,
                        progressStage: undefined,
                      }
                    : m
                )
              );
            }
          }
        }
      } catch (err: any) {
        optsRef.current.onHaptic?.('error');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiMsgId
              ? {
                  ...m,
                  role: 'error',
                  text: err?.message || 'Ошибка соединения с Gemini API.',
                  progress: undefined,
                  progressStage: undefined,
                }
              : m
          )
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, sessionId]
  );

  return {
    sessionId,
    messages,
    busy,
    sendMessage,
    resetConversation,
  };
}
