import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudSun,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { api } from '../api';
import type {
  ChatMessage,
  Order,
  SuggestionsResponse,
  ToolTraceEntry,
  UserProfile,
} from '../types';
import { isSpeechRecognitionSupported, speakText, startVoiceRecognition } from '../utils/voice';
import { SimpleMarkdown } from './Badges';

function ToolTraceAccordion({ traces }: { traces: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!traces || traces.length === 0) return null;

  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/90">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-3 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100/70"
      >
        <span className="inline-flex items-center gap-1.5">
          <Wrench className="h-3 w-3 text-orange-500" />
          {traces.length} MCP tool call{traces.length > 1 ? 's' : ''}
          {traces.some((t) => t.status === 'blocked') && (
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
              GUARDRAIL
            </span>
          )}
        </span>
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="divide-y divide-slate-200/70 border-t border-slate-200/70 px-3 py-1.5">
          {traces.map((t, i) => (
            <div key={i} className="py-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800">
                  {t.status === 'blocked' ? (
                    <ShieldAlert className="h-3 w-3 text-amber-600" />
                  ) : t.status === 'error' ? (
                    <AlertTriangle className="h-3 w-3 text-rose-600" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                  )}
                  {t.tool}
                </span>
                <span className="text-[10px] text-slate-400">{t.duration_ms}ms</span>
              </div>
              <div className="mt-0.5 text-slate-600">{t.result_summary}</div>
              {Object.keys(t.args ?? {}).length > 0 && (
                <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                  args: {JSON.stringify(t.args)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function GenieChat({
  user,
  liveOrderEvent,
  onCartRefresh,
  onOrderPlaced,
}: {
  user: UserProfile;
  liveOrderEvent: Order | null;
  onCartRefresh: () => void;
  onOrderPlaced: (order: Order) => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveTools, setLiveTools] = useState<ToolTraceEntry[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [suggestions, setSuggestions] = useState<SuggestionsResponse | null>(null);
  const [agentInfo, setAgentInfo] = useState<{ provider: string; model: string } | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceReply, setVoiceReply] = useState(false);
  const stopVoiceRef = useRef<(() => void) | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.getSuggestions().then(setSuggestions).catch(() => {});
    api
      .getConversations()
      .then((res) => setAgentInfo(res.agent_info))
      .catch(() => {});
  }, [user.id, user.city, user.diet]);

  // G3: Push live order status updates directly into the chat!
  useEffect(() => {
    if (!liveOrderEvent) return;
    setMessages((prev) => [
      ...prev,
      {
        id: `sse_${liveOrderEvent.id}_${liveOrderEvent.status}_${Date.now()}`,
        role: 'assistant',
        content: `📦 Live update for **${liveOrderEvent.id}** (${liveOrderEvent.restaurant_name}): status is now **${liveOrderEvent.status.replace(/_/g, ' ')}**.`,
        order: liveOrderEvent,
        created_at: new Date().toISOString(),
      },
    ]);
  }, [liveOrderEvent?.id, liveOrderEvent?.status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, liveTools]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;

    setInput('');
    setSending(true);
    setLiveTools([]);
    setStreamingText('');

    const userMsg: ChatMessage = {
      id: `local_u_${Date.now()}`,
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);

    let finalTools: ToolTraceEntry[] = [];
    await api.streamChat(text, conversationId, {
      onTool: (entry) => {
        finalTools = [...finalTools, entry];
        setLiveTools((prev) => [...prev, entry]);
      },
      onToken: (delta) => {
        setStreamingText((prev) => prev + delta);
      },
      onDone: (payload) => {
        setConversationId(payload.conversation_id);
        setAgentInfo({ provider: payload.provider, model: payload.model });
        const assistantMsg: ChatMessage = {
          id: `local_a_${Date.now()}`,
          role: 'assistant',
          content: payload.reply,
          tool_trace: payload.tool_trace ?? finalTools,
          preview: payload.preview,
          order: payload.order,
          created_at: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, assistantMsg]);
        setStreamingText('');
        setLiveTools([]);
        setSending(false);
        onCartRefresh();
        if (payload.order) {
          onOrderPlaced(payload.order);
        }
        if (voiceReply && payload.reply) {
          speakText(payload.reply);
        }
      },
      onError: (err) => {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            content: `Oops, something went wrong: ${err}`,
            created_at: new Date().toISOString(),
          },
        ]);
        setStreamingText('');
        setLiveTools([]);
        setSending(false);
      },
    });
  };

  const handleToggleVoice = () => {
    if (listening) {
      stopVoiceRef.current?.();
      setListening(false);
      return;
    }
    setListening(true);
    stopVoiceRef.current = startVoiceRecognition(
      (transcript) => {
        setInput(transcript);
        sendMessage(transcript);
      },
      () => setListening(false),
      () => setListening(false)
    );
  };

  const handleReset = () => {
    setMessages([]);
    setConversationId(undefined);
    setLiveTools([]);
    setStreamingText('');
  };

  return (
    <section className="flex h-full flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      {/* Chat header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-sm">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">Genie AI</h2>
              {agentInfo && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                  {agentInfo.provider} · MCP
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              English &amp; Hinglish · Always previews before ordering
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setVoiceReply((v) => !v)}
            title={voiceReply ? 'Mute spoken replies' : 'Enable spoken replies'}
            className={`rounded-lg p-2 transition ${
              voiceReply ? 'bg-orange-50 text-orange-600' : 'text-slate-400 hover:bg-slate-100'
            }`}
          >
            {voiceReply ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={handleReset}
            title="New conversation"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {messages.length === 0 && (
          <div className="mx-auto max-w-lg py-6 text-center">
            <div className="mx-auto mb-3 inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-3 py-1 text-xs font-medium text-orange-700 ring-1 ring-orange-200">
              <CloudSun className="h-3.5 w-3.5" />
              {suggestions ? `${suggestions.city} · ${suggestions.weather}, ${suggestions.temp_c}°C` : user.city}
            </div>
            <h3 className="font-display text-xl font-bold text-slate-900">
              {suggestions?.greeting ?? `What are we ordering today, ${user.name.split(' ')[0]}?`}
            </h3>
            <p className="mt-1.5 text-xs text-slate-500">
              I connect directly to Twiggy&apos;s MCP server with your <strong>{user.diet}</strong> diet &amp;{' '}
              {user.allergens.length > 0 ? <>no <strong>{user.allergens.join(', ')}</strong></> : 'no allergen'} guardrails locked in code.
            </p>

            {/* G2 Usual suggestion */}
            {suggestions?.usuals && suggestions.usuals.length > 0 && (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => sendMessage('Order my usual')}
                  className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-amber-50 to-orange-50 px-4 py-2 text-xs font-semibold text-orange-800 ring-1 ring-orange-200 transition hover:shadow-sm"
                >
                  <Sparkles className="h-3.5 w-3.5 text-orange-500" />
                  Your usual: {suggestions.usuals[0].dish_name} from {suggestions.usuals[0].restaurant_name}?
                </button>
              </div>
            )}

            {/* Time/weather contextual prompts */}
            <div className="mt-5 grid gap-2 text-left sm:grid-cols-2">
              {(suggestions?.prompts ?? [
                'Order something spicy under ₹300 that arrives in 30 minutes',
                'Light lunch under ₹350',
              ]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => sendMessage(p)}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-medium text-slate-700 transition hover:border-orange-300 hover:bg-orange-50/50"
                >
                  &ldquo;{p}&rdquo;
                </button>
              ))}
              <button
                type="button"
                onClick={() => sendMessage('Order 10 paneer biryanis for the office')}
                className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-medium text-slate-700 transition hover:border-orange-300 hover:bg-orange-50/50"
              >
                &ldquo;Order 10 paneer biryanis for the office&rdquo;
              </button>
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div className={`max-w-[85%] ${msg.role === 'user' ? '' : 'w-full max-w-[88%]'}`}>
              {msg.role === 'assistant' && msg.tool_trace && (
                <ToolTraceAccordion traces={msg.tool_trace} />
              )}
              <div
                className={`rounded-2xl px-4 py-3 ${
                  msg.role === 'user'
                    ? 'bg-slate-900 text-white text-sm'
                    : 'bg-orange-50/50 text-slate-800 ring-1 ring-orange-100'
                }`}
              >
                {msg.role === 'user' ? (
                  <p className="leading-relaxed">{msg.content}</p>
                ) : (
                  <SimpleMarkdown text={msg.content} />
                )}

                {msg.preview && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-orange-200/70 pt-2.5">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessage('yes')}
                      className="rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-orange-600"
                    >
                      Yes, confirm (₹{msg.preview.total})
                    </button>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessage('make it two')}
                      className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
                    >
                      Make it two
                    </button>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessage('swap for something less spicy')}
                      className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
                    >
                      Less spicy
                    </button>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessage('no')}
                      className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}

        {/* Live streaming assistant turn */}
        {sending && (
          <div className="flex justify-start">
            <div className="w-full max-w-[88%]">
              {liveTools.length > 0 && <ToolTraceAccordion traces={liveTools} />}
              <div className="rounded-2xl bg-orange-50/50 px-4 py-3 text-slate-800 ring-1 ring-orange-100">
                {streamingText ? (
                  <SimpleMarkdown text={streamingText} />
                ) : (
                  <div className="flex items-center gap-2 text-xs text-slate-500 animate-pulse-soft">
                    <Sparkles className="h-3.5 w-3.5 text-orange-500" />
                    Genie is calling Twiggy MCP tools...
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input composer */}
      <div className="border-t border-slate-100 p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="flex items-center gap-2"
        >
          {isSpeechRecognitionSupported() && (
            <button
              type="button"
              onClick={handleToggleVoice}
              title={listening ? 'Stop listening' : 'Voice order (English / Hinglish)'}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                listening
                  ? 'bg-rose-500 text-white animate-pulse'
                  : 'bg-slate-100 text-slate-600 hover:bg-orange-50 hover:text-orange-600'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder='Try: "spicy veg under ₹300 in 30 mins" or "kuch teekha 300 ke andar"'
            disabled={sending}
            className="flex-1 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-2.5 text-sm outline-none transition focus:border-orange-400 focus:bg-white focus:ring-2 focus:ring-orange-100"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-500 text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </section>
  );
}
