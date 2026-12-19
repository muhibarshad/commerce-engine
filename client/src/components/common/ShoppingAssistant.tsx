'use client';

import { useEffect, useRef, useState, FormEvent } from 'react';
import Link from 'next/link';
import { Sparkles, X, Send, Star, RotateCcw } from 'lucide-react';
import {
  askAssistant,
  AssistantProduct,
  AssistantTurn,
} from '@/services/assistant.service';
import { resolveImageUrl } from '@/lib/utils/imageUtils';

const STORAGE_KEY = 'shopping-assistant-chat';
const MAX_INPUT = 500;

const SUGGESTIONS = [
  "What's on sale right now?",
  'Gift ideas under $50',
  'Show me your best rated products',
];

const WELCOME: AssistantTurn = {
  role: 'assistant',
  content:
    "Hi! I'm your shopping assistant. Tell me what you're looking for, your budget, or who it's for, and I'll find it.",
};

function ProductTile({ product, onOpen }: { product: AssistantProduct; onOpen: () => void }) {
  const image = resolveImageUrl(product.image);
  const onSale = product.discountPercent > 0 && product.discountedPrice < product.price;

  return (
    <Link
      href={`/product/${product.id}`}
      onClick={onOpen}
      className="flex w-36 shrink-0 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white transition hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800"
    >
      <div className="relative h-28 w-full bg-zinc-100 dark:bg-zinc-700">
        {image ? (
          // Product images come from several hosts, so a plain img keeps this simple
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt={product.name} loading="lazy" className="h-full w-full object-cover" />
        ) : null}
        {onSale && (
          <span className="absolute left-1.5 top-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            -{Math.round(product.discountPercent)}%
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-0.5 p-2">
        <p className="line-clamp-2 text-xs font-semibold text-zinc-900 dark:text-white">{product.name}</p>
        {product.reviewCount > 0 && (
          <p className="flex items-center gap-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
            <Star size={10} className="fill-amber-400 text-amber-400" />
            {product.averageRating} ({product.reviewCount})
          </p>
        )}
        <p className="mt-auto text-sm font-black text-zinc-900 dark:text-white">
          ${product.discountedPrice.toFixed(2)}
          {onSale && (
            <span className="ml-1 text-[10px] font-normal text-zinc-400 line-through">
              ${product.price.toFixed(2)}
            </span>
          )}
        </p>
      </div>
    </Link>
  );
}

export function ShoppingAssistant() {
  const [mounted, setMounted] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Restore this tab's conversation after hydration
  useEffect(() => {
    setMounted(true);
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) setTurns(JSON.parse(saved));
    } catch {
      // ignore broken storage
    }
  }, []);

  useEffect(() => {
    if (!mounted) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(turns.slice(-30)));
    } catch {
      // storage full or blocked; the chat still works
    }
  }, [turns, mounted]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, loading, isOpen]);

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  const send = async (text: string) => {
    const message = text.trim().slice(0, MAX_INPUT);
    if (!message || loading) return;

    const next: AssistantTurn[] = [...turns, { role: 'user', content: message }];
    setTurns(next);
    setInput('');
    setError(null);
    setLoading(true);
    try {
      const res = await askAssistant(next);
      setTurns([...next, { role: 'assistant', content: res.reply, products: res.products }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  const reset = () => {
    setTurns([]);
    setError(null);
  };

  if (!mounted) return null;

  const shown = [WELCOME, ...turns];

  return (
    <>
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          className="fixed bottom-6 left-6 z-50 flex h-12 items-center gap-2 rounded-full bg-black px-4 text-sm font-semibold text-white shadow-lg transition hover:scale-105 hover:bg-zinc-800 dark:bg-white dark:text-black dark:hover:bg-zinc-200"
          aria-label="Open shopping assistant"
        >
          <Sparkles size={18} />
          Ask AI
        </button>
      )}

      {isOpen && (
        <div
          role="dialog"
          aria-label="Shopping assistant"
          className="fixed inset-x-3 bottom-3 z-50 flex h-[70vh] max-h-[600px] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl sm:inset-x-auto sm:bottom-6 sm:left-6 sm:w-[400px] dark:border-zinc-800 dark:bg-zinc-900"
        >
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Sparkles size={18} className="text-zinc-900 dark:text-white" />
              <span className="font-semibold text-zinc-900 dark:text-white">Shopping assistant</span>
            </div>
            <div className="flex items-center gap-1">
              {turns.length > 0 && (
                <button
                  onClick={reset}
                  className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  title="Start over"
                  aria-label="Start a new conversation"
                >
                  <RotateCcw size={16} />
                </button>
              )}
              <button
                onClick={() => setIsOpen(false)}
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                aria-label="Close shopping assistant"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {shown.map((turn, i) => (
              <div key={i} className={turn.role === 'user' ? 'flex justify-end' : 'flex flex-col items-start'}>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${
                    turn.role === 'user'
                      ? 'bg-black text-white dark:bg-white dark:text-black'
                      : 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                  }`}
                >
                  {turn.content}
                </div>
                {turn.products && turn.products.length > 0 && (
                  <div className="mt-2 flex w-full gap-2 overflow-x-auto pb-1">
                    {turn.products.map((p) => (
                      <ProductTile key={p.id} product={p} onOpen={() => setIsOpen(false)} />
                    ))}
                  </div>
                )}
              </div>
            ))}

            {turns.length === 0 && (
              <div className="flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => send(s)}
                    className="rounded-full border border-zinc-300 px-3 py-1 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}

            {loading && (
              <div className="flex items-center gap-1 px-1 text-zinc-400" aria-label="Assistant is typing">
                <span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-current" />
              </div>
            )}

            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>

          <form onSubmit={onSubmit} className="flex items-center gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={MAX_INPUT}
              placeholder="Ask about products, sizes, budget..."
              className="flex-1 rounded-full border border-zinc-300 bg-transparent px-4 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:text-white"
              aria-label="Your message"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black text-white disabled:opacity-40 dark:bg-white dark:text-black"
              aria-label="Send"
            >
              <Send size={16} />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
