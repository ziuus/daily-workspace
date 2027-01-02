import React, { useState, useEffect } from 'react';
import { Search, Flame, Cpu, Newspaper, Sparkles, Terminal, X, ArrowRight } from 'lucide-react';

const RESULT_LIMIT = 5;
const initialSearch = () => ({ term: null, status: 'loading', items: [] });

export default function CommandPalette({ isOpen, onOpen, onClose, tasks, onSelectUpdate, onSelectTaskTab }) {
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(initialSearch);
  const term = query.trim();

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setResult(initialSearch());
      return;
    }
    let active = true;
    const controller = new AbortController();
    setResult({ term, status: 'loading', items: [] });
    const timeout = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ limit: String(RESULT_LIMIT) });
        if (term) params.set('search', term);
        const response = await fetch('/api/updates?' + params, {
          signal: controller.signal, cache: 'no-store', redirect: 'error',
        });
        if (!response.ok) throw new Error('Search request failed');
        const items = await response.json();
        if (!Array.isArray(items) || items.length > RESULT_LIMIT || !items.every(item =>
          item && Number.isSafeInteger(item.id) && item.id > 0 &&
          typeof item.title === 'string' && typeof item.category === 'string' &&
          typeof item.markdown_content === 'string' && Array.isArray(item.tags) &&
          item.tags.every(tag => typeof tag === 'string'))) {
          throw new Error('Invalid search result');
        }
        if (active) setResult({ term, status: 'success', items });
      } catch {
        if (active) setResult({ term, status: 'error', items: [] });
      }
    }, term ? 150 : 0);
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [isOpen, term, attempt]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        if (isOpen) onClose();
        else { setQuery(''); onOpen(); }
      }
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onOpen, onClose]);

  if (!isOpen) return null;

  // A result from a different input is never displayed while a new query loads.
  const status = result.term === term ? result.status : 'loading';
  const filteredUpdates = status === 'success' ? result.items : [];

  const filteredTasks = tasks.filter(t =>
    t.name.toLowerCase().includes(query.toLowerCase()) ||
    t.id.toLowerCase().includes(query.toLowerCase())
  ).slice(0, 3);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-start justify-center pt-24 px-4">
      <div 
        className="w-full max-w-xl bg-[#0F1623] border border-white/10 rounded-2xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Input Bar */}
        <div className="p-4 border-b border-white/10 flex items-center space-x-3 bg-slate-900/50">
          <Search className="w-5 h-5 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type to search updates, OS repos, tasks..."
            className="w-full bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <button onClick={onClose} className="p-1 rounded text-slate-400 hover:text-slate-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results Body */}
        <div className="p-3 max-h-96 overflow-y-auto space-y-4 divide-y divide-white/5">
          {/* Feed Updates */}
          <div>
            <span className="text-[10px] font-bold font-mono tracking-wider text-slate-500 uppercase px-2 mb-2 block">
              Intelligence Feed{status === 'success' ? ' (' + filteredUpdates.length + ')' : ''}
            </span>
            <div className="space-y-1">
              {status === 'loading' ? (
                <div role="status" className="px-2 py-2 text-xs text-slate-400">Searching saved updates…</div>
              ) : status === 'error' ? (
                <div role="alert" className="px-2 py-2 text-xs text-amber-200">
                  Could not search saved updates. <button type="button" onClick={() => setAttempt(n => n + 1)} className="underline">Retry search</button>
                </div>
              ) : filteredUpdates.length === 0 ? (
                <div className="px-2 py-2 text-xs text-slate-500 italic">No matching feed entries</div>
              ) : (
                filteredUpdates.map(u => (
                  <div
                    key={u.id}
                    onClick={() => {
                      onSelectUpdate(u);
                      onClose();
                    }}
                    className="p-2.5 rounded-xl hover:bg-slate-800/80 cursor-pointer flex items-center justify-between group transition-colors"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="flex items-center space-x-2 mb-1">
                        <span className="text-[9px] font-bold font-mono px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                          {u.category.toUpperCase()}
                        </span>
                        <span className="text-xs text-slate-200 font-medium truncate">{u.title}</span>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all shrink-0" />
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Saved Tasks */}
          <div className="pt-3">
            <span className="text-[10px] font-bold font-mono tracking-wider text-slate-500 uppercase px-2 mb-2 block">
              Saved Tasks ({filteredTasks.length})
            </span>
            <div className="space-y-1">
              {filteredTasks.length === 0 ? (
                <div className="px-2 py-2 text-xs text-slate-500 italic">No matching tasks</div>
              ) : (
                filteredTasks.map(t => (
                  <div
                    key={t.id}
                    onClick={() => {
                      onSelectTaskTab();
                      onClose();
                    }}
                    className="p-2.5 rounded-xl hover:bg-slate-800/80 cursor-pointer flex items-center justify-between group transition-colors"
                  >
                    <div className="flex items-center space-x-2">
                      <Terminal className="w-4 h-4 text-sky-400" />
                      <span className="text-xs font-mono text-sky-300 font-bold">{t.id}</span>
                      <span className="text-xs text-slate-300">{t.name}</span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">{t.schedule}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Footer shortcuts */}
        <div className="p-3 border-t border-white/10 bg-slate-950/80 text-[11px] font-mono text-slate-500 flex items-center justify-between">
          <span>Press ESC to close</span>
          <span>Daily Workspace Search</span>
        </div>
      </div>
    </div>
  );
}
