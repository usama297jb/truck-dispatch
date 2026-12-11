import { useCallback, useEffect, useRef, useState } from 'react';
import { getToken, setToken as setSharedToken } from "./session.js";
import {
  Mic,
  MicOff,
  Copy,
  Save,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Square,
  Send,
  Sparkles,
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL ?? '';

const MODES = [
  { id: 'answer', label: 'Answer' },
  { id: 'objection', label: 'Objection' },
  { id: 'rate', label: 'Quote rate' },
  { id: 'next_question', label: 'Next question' },
  { id: 'summary', label: 'Summarize' },
];

function LoginScreen({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch(`${API}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        setError('Login failed. Check credentials.');
        return;
      }
      const data = await res.json();
      if (!data?.token) {
        setError('No token returned.');
        return;
      }
      onLogin(data.token, username);
    } catch (err) {
      setError(err?.message || 'Login failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <form
        onSubmit={submit}
        className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-xl p-6 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-amber-500" />
          <h1 className="text-lg font-semibold">Dispatch Desk — Sales Assist</h1>
        </div>
        <div>
          <label className="block text-xs text-neutral-400 mb-1">Username</label>
          <input
            className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
        </div>
        <div>
          <label className="block text-xs text-neutral-400 mb-1">Password</label>
          <input
            type="password"
            className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 outline-none focus:border-amber-500"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        {error && <div className="text-sm text-red-400">{error}</div>}
        <button
          type="submit"
          disabled={busy}
          className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-semibold rounded-lg py-2"
        >
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

export default function SalesPanel() {
  const [token, setTokenState] = useState(() => getToken());
  const setToken = (t) => {
    setSharedToken(t);
    setTokenState(t);
  };
  const [userName, setUserName] = useState('');

  const [context, setContext] = useState(null);
  const [contextError, setContextError] = useState('');

  const [callerType, setCallerType] = useState('broker');
  const [company, setCompany] = useState('');

  const [transcript, setTranscript] = useState('');
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);

  const [answer, setAnswer] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [latency, setLatency] = useState(null);
  const [error, setError] = useState('');
  const [keyMissing, setKeyMissing] = useState(false);
  const [question, setQuestion] = useState('');

  const [answers, setAnswers] = useState([]);
  const [history, setHistory] = useState([]);
  const [autoSuggest, setAutoSuggest] = useState(false);

  const [notes, setNotes] = useState([]);
  const [notesOpen, setNotesOpen] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  const recRef = useRef(null);
  const abortRef = useRef(null);
  const autoTimer = useRef(null);
  const listeningRef = useRef(false);
  const streamingRef = useRef(false);
  const autoRef = useRef(false);
  const runAssistRef = useRef(null);
  const maybeRef = useRef(null);
  const transcriptRef = useRef('');

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    autoRef.current = autoSuggest;
  }, [autoSuggest]);

  useEffect(() => {
    const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    setSupported(!!SR);
  }, []);

  const clearAll = useCallback(() => {
    setToken(null);
    setContext(null);
    setContextError('');
    setTranscript('');
    setInterim('');
    setListening(false);
    listeningRef.current = false;
    setAnswer('');
    setStreaming(false);
    streamingRef.current = false;
    setLatency(null);
    setError('');
    setKeyMissing(false);
    setAnswers([]);
    setHistory([]);
    setNotes([]);
    setSaveMsg('');
  }, []);

  const handleUnauthorized = useCallback(() => {
    clearAll();
  }, [clearAll]);

  const loadContext = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/api/sales/context`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        setContextError('Failed to load capacity & rates.');
        return;
      }
      setContext(await res.json());
      setContextError('');
    } catch (err) {
      setContextError(err?.message || 'Failed to load context.');
    }
  }, [token, handleUnauthorized]);

  const loadNotes = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/api/sales/notes`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      setNotes(Array.isArray(data) ? data : data?.notes || []);
    } catch {
      /* ignore */
    }
  }, [token, handleUnauthorized]);

  useEffect(() => {
    if (!token) return;
    loadContext();
    loadNotes();
    const id = setInterval(loadContext, 60000);
    return () => clearInterval(id);
  }, [token, loadContext, loadNotes]);

  const runAssist = useCallback(
    async (mode, opts = {}) => {
      if (!token) return undefined;
      if (streamingRef.current) return undefined;

      const tr = (opts.transcriptOverride ?? transcriptRef.current) || '';
      const q = opts.questionOverride ?? question;
      const body = {
        transcript: tr,
        mode,
        caller_type: callerType,
        company: company || null,
        question: q && q.trim() ? q.trim() : null,
        history: opts.skipHistory ? [] : history.slice(-10),
      };

      if (autoTimer.current) {
        clearTimeout(autoTimer.current);
        autoTimer.current = null;
      }

      setAnswer('');
      setError('');
      setLatency(null);
      setStreaming(true);
      streamingRef.current = true;
      setKeyMissing(false);

      const start = performance.now();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let acc = '';
      let firstDelta = true;

      try {
        const res = await fetch(`${API}/api/sales/assist`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });

        if (res.status === 401) {
          handleUnauthorized();
          return undefined;
        }
        if (res.status === 503) {
          setKeyMissing(true);
          return undefined;
        }
        if (!res.ok || !res.body) {
          setError(`Request failed (${res.status}).`);
          return undefined;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let doneFlag = false;

        while (!doneFlag) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx).replace(/\r$/, '');
            buf = buf.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data) continue;
            if (data === '[DONE]') {
              doneFlag = true;
              break;
            }
            let obj;
            try {
              obj = JSON.parse(data);
            } catch {
              continue;
            }
            if (obj.error) {
              setError(String(obj.error));
            }
            if (obj.delta) {
              acc += obj.delta;
              setAnswer(acc);
              if (firstDelta) {
                firstDelta = false;
                setLatency(Math.round(performance.now() - start));
              }
            }
          }
        }

        if (firstDelta) {
          setLatency(Math.round(performance.now() - start));
        }

        if (acc) {
          setAnswers((prev) =>
            [{ id: Date.now(), mode, text: acc }, ...prev].slice(0, 10)
          );
          setHistory((prev) => {
            const next = [
              ...prev,
              { role: 'user', content: (tr || `mode:${mode}`).slice(-2000) },
              { role: 'assistant', content: acc.slice(-2000) },
            ];
            return next.slice(-10);
          });
          return acc;
        }
        return undefined;
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setError(err?.message || 'Stream failed.');
        }
        return undefined;
      } finally {
        setStreaming(false);
        streamingRef.current = false;
        abortRef.current = null;
      }
    },
    [token, callerType, company, history, question, handleUnauthorized]
  );

  useEffect(() => {
    runAssistRef.current = runAssist;
  }, [runAssist]);

  const maybeAutoSuggest = useCallback((text) => {
    if (!autoRef.current) return;
    if (streamingRef.current) return;
    const t = (text || '').trim();
    if (!t) return;
    const lower = t.toLowerCase();
    if (t.endsWith('?') || /rate|price|how much/.test(lower)) {
      if (autoTimer.current) clearTimeout(autoTimer.current);
      autoTimer.current = setTimeout(() => {
        autoTimer.current = null;
        if (streamingRef.current) return;
        runAssistRef.current?.('answer');
      }, 1200);
    }
  }, []);

  useEffect(() => {
    maybeRef.current = maybeAutoSuggest;
  }, [maybeAutoSuggest]);

  const stopStream = useCallback(() => {
    if (abortRef.current) {
      try {
        abortRef.current.abort();
      } catch {
        /* ignore */
      }
    }
  }, []);

  const buildRecognition = useCallback(() => {
    const SR =
      typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SR) return null;
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    rec.onresult = (event) => {
      let interimTxt = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const text = (res[0]?.transcript || '').trim();
        if (res.isFinal) {
          if (!text) continue;
          const ts = new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          });
          setTranscript((prev) => {
            const sep = prev && !prev.endsWith('\n') ? '\n' : '';
            return `${prev}${sep}[${ts}] ${text}\n`;
          });
          if (maybeRef.current) maybeRef.current(text);
        } else {
          interimTxt += res[0]?.transcript || '';
        }
      }
      setInterim(interimTxt);
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission denied. Type the transcript instead.');
        listeningRef.current = false;
        setListening(false);
        setInterim('');
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    };

    rec.onend = () => {
      setInterim('');
      if (listeningRef.current) {
        try {
          rec.start();
        } catch {
          /* ignore */
        }
      }
    };

    return rec;
  }, []);

  const startListening = () => {
    const rec = buildRecognition();
    if (!rec) {
      setSupported(false);
      return;
    }
    recRef.current = rec;
    listeningRef.current = true;
    setListening(true);
    setError('');
    try {
      rec.start();
    } catch {
      listeningRef.current = false;
      setListening(false);
    }
  };

  const stopListening = () => {
    listeningRef.current = false;
    setListening(false);
    setInterim('');
    if (recRef.current) {
      try {
        recRef.current.stop();
      } catch {
        /* ignore */
      }
      recRef.current = null;
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey && e.key === 'Enter') {
        e.preventDefault();
        runAssistRef.current?.('answer');
      } else if (e.key === 'Escape') {
        stopStream();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stopStream]);

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text || '');
    } catch {
      /* ignore */
    }
  };

  const sendQuestion = () => {
    if (!question.trim()) {
      runAssist('answer');
      return;
    }
    const q = question;
    setQuestion('');
    runAssist('answer', { questionOverride: q });
  };

  const saveCall = async () => {
    setSaveMsg('');
    const summary = await runAssist('summary');
    if (!summary) {
      setSaveMsg('Summary failed — not saved.');
      return;
    }
    try {
      const res = await fetch(`${API}/api/sales/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          company: company || null,
          caller_type: callerType,
          transcript: transcriptRef.current.slice(-6000),
          summary: summary.slice(0, 4000),
        }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        setSaveMsg('Save failed.');
        return;
      }
      setSaveMsg('Call saved.');
      loadNotes();
    } catch (err) {
      setSaveMsg(err?.message || 'Save failed.');
    }
  };

  if (!token) {
    return (
      <LoginScreen
        onLogin={(tok, uname) => {
          setToken(tok);
          setUserName(uname);
        }}
      />
    );
  }

  const aiConfigured = !!context?.ai_configured;
  const model = context?.model || 'unknown';

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4 lg:p-6">
      <header className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-amber-500" />
          <h1 className="text-lg font-semibold">Live Sales Call Assist</h1>
          <span className="text-xs text-neutral-500 ml-2">{userName}</span>
        </div>
        <button
          onClick={clearAll}
          className="text-xs text-neutral-400 hover:text-neutral-100 border border-neutral-800 rounded-lg px-3 py-1.5"
        >
          Sign out
        </button>
      </header>

      {keyMissing && (
        <div className="mb-4 bg-yellow-500/10 border border-yellow-500/40 text-yellow-200 rounded-lg px-4 py-3 text-sm">
          AI key is missing on the server. Set <span className="font-mono">DEEPSEEK_API_KEY</span> or{' '}
          <span className="font-mono">AI_API_KEY</span> to enable live answers.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* LEFT — Live call */}
        <section className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Live call</h2>
            {listening && (
              <span className="text-xs text-amber-500 flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" /> live
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-neutral-400 mb-1">Caller type</label>
              <select
                value={callerType}
                onChange={(e) => setCallerType(e.target.value)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-2 text-sm outline-none focus:border-amber-500"
              >
                <option value="broker">Broker</option>
                <option value="shipper">Shipper</option>
                <option value="carrier">Carrier</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-neutral-400 mb-1">Company</label>
              <input
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Acme Logistics"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div className="flex gap-2">
            {!listening ? (
              <button
                onClick={startListening}
                className="flex-1 flex items-center justify-center gap-2 bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold rounded-lg py-2.5"
              >
                <Mic className="w-4 h-4" /> Start listening
              </button>
            ) : (
              <button
                onClick={stopListening}
                className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-500 text-white font-semibold rounded-lg py-2.5"
              >
                <MicOff className="w-4 h-4" /> Stop listening
              </button>
            )}
            <button
              onClick={() => {
                setTranscript('');
                setInterim('');
              }}
              className="px-3 rounded-lg border border-neutral-800 text-sm text-neutral-300 hover:text-neutral-100"
            >
              Clear
            </button>
          </div>

          {!supported && (
            <div className="text-xs text-neutral-500">
              Speech recognition isn’t available in this browser — type the transcript below.
            </div>
          )}

          {interim && (
            <div className="text-sm text-neutral-500 italic border border-dashed border-neutral-800 rounded-lg px-2 py-1.5">
              {interim}
            </div>
          )}

          <textarea
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Live transcript appears here… you can edit it."
            className="flex-1 min-h-[220px] bg-neutral-950 border border-neutral-800 rounded-lg p-3 text-sm outline-none focus:border-amber-500 resize-none"
          />

          <div className="flex items-center justify-between text-xs text-neutral-500">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoSuggest}
                onChange={(e) => setAutoSuggest(e.target.checked)}
                className="accent-amber-500"
              />
              Auto-suggest
            </label>
            <span>{transcript.length} chars</span>
          </div>
        </section>

        {/* CENTER — AI answer */}
        <section className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">AI answer</h2>
            <div className="flex items-center gap-2 text-xs">
              {latency != null && <span className="text-neutral-500">{latency} ms</span>}
              {streaming && <span className="text-amber-500">streaming…</span>}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => runAssist(m.id)}
                className="text-sm bg-neutral-950 border border-neutral-800 hover:border-amber-500 rounded-lg py-2"
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendQuestion();
                }
              }}
              placeholder="Ask something… (Enter to send)"
              className="flex-1 bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm outline-none focus:border-amber-500"
            />
            <button
              onClick={sendQuestion}
              className="px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950"
              title="Send"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={stopStream}
              disabled={!streaming}
              className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border border-neutral-800 disabled:opacity-40"
            >
              <Square className="w-3.5 h-3.5" /> Stop
            </button>
            <button
              onClick={() => copyText(answer)}
              disabled={!answer}
              className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border border-neutral-800 disabled:opacity-40"
            >
              <Copy className="w-3.5 h-3.5" /> Copy
            </button>
            <button
              onClick={saveCall}
              disabled={streaming}
              className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5" /> Save call
            </button>
            {saveMsg && <span className="text-xs text-neutral-400">{saveMsg}</span>}
          </div>

          {error && (
            <div className="text-xs text-red-400 border border-red-900/50 bg-red-950/30 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="min-h-[160px] bg-neutral-950 border border-neutral-800 rounded-lg p-3">
            {answer ? (
              <p className="text-xl leading-snug whitespace-pre-wrap">{answer}</p>
            ) : (
              <p className="text-sm text-neutral-500">
                Answers stream here. Press a quick button or Ctrl+Enter to answer.
              </p>
            )}
          </div>

          {answers.length > 0 && (
            <div>
              <div className="text-xs text-neutral-500 mb-1">Previous answers</div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {answers.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => copyText(a.text)}
                    className="w-full text-left text-xs bg-neutral-950 border border-neutral-800 hover:border-amber-500 rounded-lg px-2 py-1.5"
                    title="Click to copy"
                  >
                    <span className="text-amber-500 uppercase tracking-wide mr-2">{a.mode}</span>
                    <span className="text-neutral-300 line-clamp-2">{a.text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <button
              onClick={() => setNotesOpen((v) => !v)}
              className="flex items-center gap-1 text-xs text-neutral-400 hover:text-neutral-100"
            >
              {notesOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Recent notes ({notes.length})
            </button>
            {notesOpen && (
              <div className="mt-2 space-y-1 max-h-56 overflow-y-auto">
                {notes.length === 0 && (
                  <div className="text-xs text-neutral-500">No saved calls yet.</div>
                )}
                {notes.map((n) => (
                  <div key={n.id} className="text-xs bg-neutral-950 border border-neutral-800 rounded-lg p-2">
                    <div className="text-neutral-500 mb-1">
                      {n.created_at} · {n.caller_type} {n.company ? `· ${n.company}` : ''}
                    </div>
                    <div className="text-neutral-300 whitespace-pre-wrap line-clamp-3">{n.summary}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT — Capacity & rates */}
        <section className="bg-neutral-900 border border-neutral-800 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Capacity & rates</h2>
            <button
              onClick={loadContext}
              className="text-xs flex items-center gap-1 text-neutral-400 hover:text-neutral-100"
              title="Refresh"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>

          <div>
            {aiConfigured ? (
              <span className="inline-flex items-center gap-1 text-xs bg-amber-500/10 text-amber-300 border border-amber-500/30 rounded-full px-2 py-0.5">
                AI: {model}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs bg-yellow-500/10 text-yellow-300 border border-yellow-500/30 rounded-full px-2 py-0.5">
                AI: not configured
              </span>
            )}
          </div>

          {contextError && <div className="text-xs text-red-400">{contextError}</div>}

          <div>
            <div className="text-xs text-neutral-500 uppercase tracking-wide mb-1">
              Empty trucks ({context?.trucks?.length ?? 0})
            </div>
            <div className="space-y-1 max-h-56 overflow-y-auto">
              {(context?.trucks || []).map((t) => (
                <div
                  key={t.unit}
                  className="text-xs bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1.5 flex items-center justify-between"
                >
                  <span className="font-mono text-neutral-200">{t.unit}</span>
                  <span className="text-neutral-400">
                    {t.city}/{t.state} · {t.equipment || 'Van'}
                  </span>
                  <span className={t.status === 'empty' ? 'text-amber-400' : 'text-neutral-500'}>
                    {t.status}
                  </span>
                </div>
              ))}
              {(!context || (context.trucks || []).length === 0) && (
                <div className="text-xs text-neutral-500">No empty trucks in the next 3 days.</div>
              )}
            </div>
          </div>

          <div>
            <div className="text-xs text-neutral-500 uppercase tracking-wide mb-1">
              Lane rates (RPM)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-neutral-500">
                    <th className="text-left font-normal py-1">Dest</th>
                    <th className="text-right font-normal py-1">Loads</th>
                    <th className="text-right font-normal py-1">Avg</th>
                    <th className="text-right font-normal py-1">Min–Max</th>
                  </tr>
                </thead>
                <tbody>
                  {(context?.lanes || []).map((l) => (
                    <tr key={l.dest_state} className="border-t border-neutral-800">
                      <td className="py-1 font-mono text-neutral-200">{l.dest_state}</td>
                      <td className="py-1 text-right text-neutral-400">{l.loads}</td>
                      <td className="py-1 text-right text-amber-400">{l.avg_rpm.toFixed(2)}</td>
                      <td className="py-1 text-right text-neutral-400">
                        {l.min_rpm.toFixed(2)}–{l.max_rpm.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                  {(!context || (context.lanes || []).length === 0) && (
                    <tr>
                      <td colSpan={4} className="py-2 text-neutral-500">
                        No lane history yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="text-[11px] text-neutral-600 mt-auto">
            Ctrl+Enter = Answer · Esc = Stop · context refreshes every 60s
          </div>
        </section>
      </div>
    </div>
  );
}


