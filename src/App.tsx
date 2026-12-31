import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  BookMarked,
  Download,
  Keyboard,
  Loader2,
  Plus,
  ScanLine,
  Search,
  Upload,
} from 'lucide-react';
import type { BookRecord, ReadingStatus } from './types/book';
import {
  deleteBook,
  exportBooksJson,
  getAllBooks,
  getBook,
  importBooksJson,
  putBook,
} from './lib/db';
import { normalizeIsbn } from './lib/isbn';
import { lookupBookByIsbn } from './lib/lookup';
import { playScanFeedback } from './lib/sound';
import { useHidScanner } from './hooks/useHidScanner';
import { ScannerModal } from './components/ScannerModal';
import { BookCard } from './components/BookCard';
import { BookFormModal } from './components/BookFormModal';

type FilterMode = 'all' | ReadingStatus | 'pending';

interface ToastState {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

const STATUS_CYCLE: Record<ReadingStatus, ReadingStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'unread',
};

export function App() {
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [lookingUpIsbn, setLookingUpIsbn] = useState<string | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchCount, setBatchCount] = useState(0);
  const [lastScannedLabel, setLastScannedLabel] = useState<string | null>(null);

  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [prefillIsbn, setPrefillIsbn] = useState<string | undefined>(undefined);

  const [quickIsbn, setQuickIsbn] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [toast, setToast] = useState<ToastState | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (
      kind: ToastState['kind'],
      message: string,
      action?: { label: string; onClick: () => void },
    ) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({
        id: Date.now(),
        kind,
        message,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
    },
    [],
  );

  const reloadBooks = useCallback(async () => {
    const list = await getAllBooks();
    setBooks(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    reloadBooks();
  }, [reloadBooks]);

  const handleIsbnDetected = useCallback(
    async (isbn: string, fromCamera = false) => {
      const existing = await getBook(isbn);
      if (existing) {
        playScanFeedback('duplicate');
        setLastScannedLabel(`已存在：${existing.title}`);
        showToast(
          'warn',
          `《${existing.title}》已在書庫中（${new Date(existing.scannedAt).toLocaleDateString('zh-TW')} 掃入）`,
          {
            label: '編輯',
            onClick: () => {
              setScannerOpen(false);
              setEditingBook(existing);
              setFormOpen(true);
            },
          },
        );
        if (fromCamera && !batchMode) {
          setScannerOpen(false);
        }
        return;
      }

      playScanFeedback('success');

      if (fromCamera) {
        if (batchMode) {
          setBatchCount((c) => c + 1);
          setLastScannedLabel(`查詢中 ${isbn}…`);
        } else {
          setScannerOpen(false);
        }
      }

      // Immediately insert a placeholder record so batch scanning never drops a book
      const now = new Date().toISOString();
      const placeholder: BookRecord = {
        isbn,
        title: `查詢中… (${isbn})`,
        authors: [],
        source: 'manual',
        lookupStatus: 'pending',
        status: 'unread',
        tags: [],
        scannedAt: now,
        updatedAt: now,
      };
      await putBook(placeholder);
      await reloadBooks();

      setLookingUpIsbn(isbn);
      try {
        const meta = await lookupBookByIsbn(isbn);
        const latest = await getBook(isbn);
        // Respect if the user already manually edited this book while lookup was in flight
        if (latest && latest.lookupStatus === 'manual') return;

        if (!meta.title) {
          const fallback: BookRecord = {
            ...(latest ?? placeholder),
            title: `待補件書籍 (${isbn})`,
            lookupStatus: 'pending',
            updatedAt: new Date().toISOString(),
          };
          await putBook(fallback);
          await reloadBooks();
          setLastScannedLabel(`查無資料：${isbn}`);

          showToast('warn', `API 查無 ${isbn}，已先存為「待補件」`, {
            label: '立即補填',
            onClick: () => {
              setScannerOpen(false);
              setEditingBook(fallback);
              setFormOpen(true);
            },
          });
          return;
        }

        const resolved: BookRecord = {
          ...(latest ?? placeholder),
          title: meta.title,
          authors: meta.authors,
          publisher: meta.publisher,
          publishedDate: meta.publishedDate,
          coverUrl: meta.coverUrl,
          source: meta.source,
          lookupStatus: meta.lookupStatus,
          updatedAt: new Date().toISOString(),
        };
        await putBook(resolved);
        await reloadBooks();
        setLastScannedLabel(resolved.title);

        const suffix = resolved.coverUrl ? '' : '（缺封面，已標記待補件）';
        showToast('success', `已記錄《${resolved.title}》${suffix}`);
      } finally {
        setLookingUpIsbn((curr) => (curr === isbn ? null : curr));
      }
    },
    [batchMode, reloadBooks, showToast],
  );

  // Global USB / Bluetooth HID barcode scanner listener
  useHidScanner({
    enabled: !formOpen,
    onDetect: (isbn) => {
      void handleIsbnDetected(isbn, false);
    },
    onInvalid: (raw) => {
      playScanFeedback('error');
      showToast('error', `忽略非書籍條碼：${raw}`);
    },
  });

  const handleQuickIsbnSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const isbn = normalizeIsbn(quickIsbn);
    if (!isbn) {
      playScanFeedback('error');
      showToast('error', 'ISBN 格式無效，請輸入 10 碼或 13 碼書籍條碼');
      return;
    }
    setQuickIsbn('');
    void handleIsbnDetected(isbn, false);
  };

  const handleCycleStatus = async (book: BookRecord) => {
    const updated: BookRecord = {
      ...book,
      status: STATUS_CYCLE[book.status],
      updatedAt: new Date().toISOString(),
    };
    await putBook(updated);
    await reloadBooks();
  };

  const handleExport = async () => {
    const json = await exportBooksJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `librarian-books-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('success', `已匯出 ${books.length} 本書單 JSON`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { added, updated } = await importBooksJson(text);
      await reloadBooks();
      showToast('success', `匯入完成：新增 ${added} 本、合併更新 ${updated} 本`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '匯入失敗');
    }
  };

  const pendingCount = useMemo(
    () => books.filter((b) => b.lookupStatus === 'pending' || b.lookupStatus === 'needs_agent').length,
    [books],
  );

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return books.filter((b) => {
      if (filter === 'pending') {
        if (b.lookupStatus !== 'pending' && b.lookupStatus !== 'needs_agent') return false;
      } else if (filter !== 'all' && b.status !== filter) {
        return false;
      }

      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.isbn.includes(q) ||
        b.authors.some((a) => a.toLowerCase().includes(q)) ||
        (b.publisher?.toLowerCase().includes(q) ?? false) ||
        b.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [books, filter, searchQuery]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-400/15 text-amber-400 ring-1 ring-amber-400/30">
              <BookMarked className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-50">Librarian</h1>
              <p className="text-[11px] text-slate-400">
                共 {books.length} 本{pendingCount > 0 ? ` · ${pendingCount} 本待補件` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* HID Scanner Ready Pill */}
            <div
              title="直接用 USB 或藍牙條碼掃描槍掃描即可，無需點選輸入框"
              className="hidden items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2.5 py-1 text-[11px] text-emerald-300 md:inline-flex"
            >
              <Keyboard className="h-3.5 w-3.5" />
              掃碼槍待命中
            </div>

            <button
              type="button"
              onClick={handleExport}
              disabled={books.length === 0}
              title="匯出 JSON"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">匯出</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="匯入 JSON"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">匯入</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportFile}
              className="hidden"
            />

            <button
              type="button"
              onClick={() => {
                setEditingBook(null);
                setPrefillIsbn(undefined);
                setFormOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-slate-700"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">手動</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBatchCount(0);
                setLastScannedLabel(null);
                setScannerOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-sm hover:bg-amber-300"
            >
              <ScanLine className="h-4 w-4" />
              掃描條碼
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5">
        {/* Quick ISBN Input + Search Row */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <form onSubmit={handleQuickIsbnSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Barcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                inputMode="numeric"
                value={quickIsbn}
                onChange={(e) => setQuickIsbn(e.target.value)}
                placeholder="快速輸入 ISBN 並按 Enter（或直接用掃碼槍掃）"
                className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!quickIsbn.trim()}
              className="rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-40"
            >
              新增
            </button>
          </form>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜尋書名、作者、ISBN、標籤…"
              className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>
        </div>

        {/* Filter Pills + Live Lookup Indicator */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', `全部 (${books.length})`],
                ['unread', '未讀'],
                ['reading', '閱讀中'],
                ['done', '已讀'],
                ['pending', `待補件 (${pendingCount})`],
              ] as Array<[FilterMode, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  filter === key
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-900 text-slate-400 ring-1 ring-slate-800 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {lookingUpIsbn && (
            <div className="inline-flex items-center gap-1.5 text-xs text-amber-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在查詢 {lookingUpIsbn}…
            </div>
          )}
        </div>

        {/* Books Grid */}
        {loading ? (
          <div className="flex items-center justify-center py-24 text-slate-500">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : filteredBooks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-20 text-center">
            <Barcode className="h-10 w-10 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              {books.length === 0 ? '書庫還是空的' : '沒有符合篩選條件的書籍'}
            </p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              {books.length === 0
                ? '點右上角「掃描條碼」開手機鏡頭，或直接拿起 USB / 藍牙掃碼槍對準書背條碼掃下去。'
                : '試著清除搜尋關鍵字或切換狀態篩選。'}
            </p>
            {books.length === 0 && (
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                >
                  <ScanLine className="h-4 w-4" />
                  立即開啟相機掃碼
                </button>
                <button
                  type="button"
                  onClick={() => void handleIsbnDetected('9780132350884', false)}
                  className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs text-slate-200 hover:bg-slate-700"
                >
                  測試匯入範例 ISBN（Clean Code）
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredBooks.map((book) => (
              <BookCard
                key={book.isbn}
                book={book}
                onSelect={(selected) => {
                  setEditingBook(selected);
                  setFormOpen(true);
                }}
                onCycleStatus={handleCycleStatus}
              />
            ))}
          </div>
        )}
      </main>

      {/* Modals */}
      <ScannerModal
        open={scannerOpen}
        batchMode={batchMode}
        onToggleBatchMode={() => setBatchMode((v) => !v)}
        batchCount={batchCount}
        lastScannedLabel={lastScannedLabel}
        onClose={() => setScannerOpen(false)}
        onDetect={(isbn) => void handleIsbnDetected(isbn, true)}
      />

      <BookFormModal
        open={formOpen}
        initialBook={editingBook}
        prefillIsbn={prefillIsbn}
        onClose={() => {
          setFormOpen(false);
          setEditingBook(null);
        }}
        onSave={async (book) => {
          await putBook(book);
          await reloadBooks();
          showToast('success', `已儲存《${book.title}》`);
        }}
        onDelete={async (isbn) => {
          await deleteBook(isbn);
          await reloadBooks();
          showToast('info', '已刪除書籍');
        }}
        onRefetch={async (isbn) => {
          const meta = await lookupBookByIsbn(isbn);
          if (!meta.title) return null;
          return {
            title: meta.title,
            authors: meta.authors,
            publisher: meta.publisher,
            publishedDate: meta.publishedDate,
            coverUrl: meta.coverUrl,
            source: meta.source,
            lookupStatus: meta.lookupStatus,
          };
        }}
      />

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-slate-700 bg-slate-900/95 px-4 py-2.5 text-xs text-slate-100 shadow-2xl backdrop-blur-md">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              toast.kind === 'success'
                ? 'bg-emerald-400'
                : toast.kind === 'warn'
                  ? 'bg-amber-400'
                  : toast.kind === 'error'
                    ? 'bg-rose-400'
                    : 'bg-sky-400'
            }`}
          />
          <span className="leading-relaxed">{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={toast.onAction}
              className="shrink-0 rounded-lg bg-amber-400/20 px-2.5 py-1 font-semibold text-amber-300 hover:bg-amber-400/30"
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
