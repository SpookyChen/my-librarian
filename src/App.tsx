import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Barcode,
  Cloud,
  CloudDownload,
  CloudOff,
  Download,
  Keyboard,
  LayoutGrid,
  LayoutList,
  LibraryBig,
  List,
  Loader2,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Upload,
  WifiOff,
} from 'lucide-react';
import type { BookRecord, GitHubSyncConfig, ReadingStatus, WorkerConfig } from './types/book';
import {
  deleteBook,
  deleteCoverDataUrl,
  exportBooksJson,
  getAllBooks,
  getBook,
  getBookWithCover,
  importBooksJson,
  putBook,
  putCoverDataUrl,
} from './lib/db';
import { normalizeIsbn } from './lib/isbn';
import { lookupBookByIsbn, queryWorkerProxy } from './lib/lookup';
import { playScanFeedback } from './lib/sound';
import { loadSyncConfig, pollEnrichmentResults, saveSyncConfig, syncWithGitHub } from './lib/sync';
import { loadWorkerConfig, saveWorkerConfig } from './lib/workerConfig';
import { parsePairingBundle, type PairingBundle } from './lib/pairing';
import { retryPendingLookups } from './lib/offlineQueue';
import {
  DEFAULT_DIRECTION_BY_FIELD,
  DEFAULT_SORT_CONFIG,
  sortBooks,
  type SortConfig,
  type SortField,
} from './lib/sort';
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  paginateItems,
  type PageSizeOption,
} from './lib/pagination';
import { useHidScanner } from './hooks/useHidScanner';
import { usePageCovers } from './hooks/usePageCovers';
import { ScannerModal } from './components/ScannerModal';
import { QrPairScannerModal } from './components/QrPairScannerModal';
import { SeriesImportModal } from './components/SeriesImportModal';
import { BookCard } from './components/BookCard';
import { BookCompactRow } from './components/BookCompactRow';
import { PaginationBar } from './components/PaginationBar';
import { BookFormModal } from './components/BookFormModal';
import { SyncSettingsModal } from './components/SyncSettingsModal';

type FilterMode = 'all' | ReadingStatus | 'pending';
type ViewMode = 'grid' | 'compact' | 'list';

const VIEW_MODE_STORAGE_KEY = 'librarian.viewMode.v1';
const SORT_STORAGE_KEY = 'librarian.sort.v1';
const PAGE_SIZE_STORAGE_KEY = 'librarian.pageSize.v1';

function loadViewMode(): ViewMode {
  try {
    const raw = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (raw === 'list' || raw === 'compact' || raw === 'grid') return raw;
    return 'grid';
  } catch {
    return 'grid';
  }
}

function loadPageSize(): PageSizeOption {
  try {
    const num = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(num)) {
      return num as PageSizeOption;
    }
    return DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

function loadSortConfig(): SortConfig {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return DEFAULT_SORT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<SortConfig>;
    if (
      (parsed.field === 'scannedAt' ||
        parsed.field === 'title' ||
        parsed.field === 'publishedDate') &&
      (parsed.direction === 'asc' || parsed.direction === 'desc')
    ) {
      return { field: parsed.field, direction: parsed.direction };
    }
    return DEFAULT_SORT_CONFIG;
  } catch {
    return DEFAULT_SORT_CONFIG;
  }
}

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
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  // Sync & Worker state
  const [syncConfig, setSyncConfig] = useState<GitHubSyncConfig | null>(() => loadSyncConfig());
  const [workerConfig, setWorkerConfig] = useState<WorkerConfig | null>(() => loadWorkerConfig());
  const [syncSettingsOpen, setSyncSettingsOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [cloudEnriching, setCloudEnriching] = useState(false);
  const [retryingPending, setRetryingPending] = useState(false);
  const [pendingPairBundle, setPendingPairBundle] = useState<PairingBundle | null>(null);
  const [pairScannerOpen, setPairScannerOpen] = useState(false);
  const [seriesModalOpen, setSeriesModalOpen] = useState(false);

  // Scanner state
  const [scannerOpen, setScannerOpen] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchCount, setBatchCount] = useState(0);
  const [lastScannedLabel, setLastScannedLabel] = useState<string | null>(null);

  // Form modal state
  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [prefillIsbn, setPrefillIsbn] = useState<string | undefined>(undefined);

  // Filter / search / sort / view / pagination state
  const [quickIsbn, setQuickIsbn] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [viewMode, setViewMode] = useState<ViewMode>(() => loadViewMode());
  const [sortConfig, setSortConfig] = useState<SortConfig>(() => loadSortConfig());
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(() => loadPageSize());
  const [coverRevision, setCoverRevision] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoSyncTimerRef = useRef<number | null>(null);
  const syncingRef = useRef(false);
  const pendingSyncConfigRef = useRef<GitHubSyncConfig | null>(null);
  const inFlightIsbnsRef = useRef<Set<string>>(new Set());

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
    try {
      const list = await getAllBooks();
      setBooks(list);
      setCoverRevision((r) => r + 1);
    } catch (err) {
      showToast('error', err instanceof Error ? `讀取本機書庫失敗：${err.message}` : '讀取本機書庫失敗');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const openBookEditor = useCallback(async (book: BookRecord) => {
    const full = (await getBookWithCover(book.isbn)) ?? book;
    setEditingBook(full);
    setFormOpen(true);
  }, []);

  const runSync = useCallback(
    async (cfg: GitHubSyncConfig, silent = false) => {
      if (syncingRef.current) {
        // Queue a follow-up sync instead of dropping changes made while a sync is in flight
        pendingSyncConfigRef.current = cfg;
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!silent) showToast('warn', '目前處於離線狀態，恢復連線後將自動同步');
        return;
      }

      syncingRef.current = true;
      setSyncing(true);
      let shouldFollowUp = false;
      try {
        const result = await syncWithGitHub(cfg);
        await reloadBooks();
        if (result.hasUnpushedLocalChanges) {
          shouldFollowUp = true;
        }
        if (!silent) {
          const coverNote = result.coversSynced > 0 ? `，同步 ${result.coversSynced} 張封面` : '';
          showToast(
            'success',
            `GitHub 同步完成（共 ${result.totalBooks} 本${coverNote}）`,
          );
        }
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'GitHub 同步失敗');
      } finally {
        syncingRef.current = false;
        setSyncing(false);
        const queuedCfg = pendingSyncConfigRef.current ?? (shouldFollowUp ? cfg : null);
        pendingSyncConfigRef.current = null;
        if (queuedCfg) {
          if (autoSyncTimerRef.current) window.clearTimeout(autoSyncTimerRef.current);
          autoSyncTimerRef.current = window.setTimeout(() => {
            void runSync(queuedCfg, true);
          }, 800);
        }
      }
    },
    [reloadBooks, showToast],
  );

  const scheduleAutoSync = useCallback(
    (cfg: GitHubSyncConfig | null, pendingIsbnsToPoll?: string[]) => {
      if (!cfg?.autoSync) return;
      if (autoSyncTimerRef.current) window.clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = window.setTimeout(() => {
        void runSync(cfg, true).then(() => {
          if (!pendingIsbnsToPoll?.length) return;
          void pollEnrichmentResults(cfg, pendingIsbnsToPoll, {
            intervalMs: 12000,
            maxAttempts: 5,
          })
            .then(async ({ resolvedIsbns }) => {
              await reloadBooks();
              if (resolvedIsbns.length > 0) {
                showToast('success', `已從博客來／誠品自動補齊 ${resolvedIsbns.length} 本書目與封面`);
              }
            })
            .catch(() => {});
        });
      }, 2200);
    },
    [reloadBooks, runSync, showToast],
  );

  const handleCloudEnrichBook = useCallback(
    async (draft: BookRecord): Promise<BookRecord | null> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showToast('warn', '目前離線中，無法連線查詢博客來／誠品');
        return null;
      }

      // Fast path: if Cloudflare Worker is configured, query Eslite / Books.com.tw instantly (< 1s)
      if (workerConfig) {
        const hit = await queryWorkerProxy(draft.isbn, workerConfig);
        if (hit?.title) {
          const updated: BookRecord = {
            ...draft,
            title: hit.title,
            authors: hit.authors?.length ? hit.authors : draft.authors,
            publisher: hit.publisher || draft.publisher,
            publishedDate: hit.publishedDate || draft.publishedDate,
            coverUrl: hit.coverUrl || draft.coverUrl,
            coverDataUrl: hit.coverDataUrl || draft.coverDataUrl,
            // Clear coverPath if we got a fresh local WebP so next sync uploads covers/{isbn}.webp
            coverPath: hit.coverDataUrl ? undefined : draft.coverPath,
            source: 'worker',
            lookupStatus:
              hit.coverDataUrl || hit.coverUrl || draft.coverDataUrl ? 'resolved' : 'pending',
            updatedAt: new Date().toISOString(),
          };
          await putBook(updated);
          await reloadBooks();
          scheduleAutoSync(syncConfig);
          return updated;
        }
      }

      if (!syncConfig) {
        showToast(
          'warn',
          workerConfig
            ? 'Worker 查無此書，請點右側直接開博客來／誠品網頁'
            : '請先設定 Cloudflare Worker 或 GitHub 雲端同步',
        );
        if (!workerConfig) setSyncSettingsOpen(true);
        return null;
      }

      await putBook(draft);
      await reloadBooks();
      await syncWithGitHub(syncConfig);

      const { timedOut } = await pollEnrichmentResults(syncConfig, [draft.isbn], {
        intervalMs: 6000,
        maxAttempts: 12,
      });

      await reloadBooks();
      const latest = (await getBookWithCover(draft.isbn)) ?? draft;
      if (timedOut && latest.lookupStatus === 'pending') {
        showToast('info', 'GitHub Actions 仍在背景查詢博客來／誠品，稍後點「同步」即可拉回結果');
      }
      return latest;
    },
    [reloadBooks, scheduleAutoSync, showToast, syncConfig, workerConfig],
  );

  const handleCloudEnrichAllPending = useCallback(async () => {
    const targets = books.filter(
      (b) => b.lookupStatus === 'pending' || b.lookupStatus === 'needs_agent',
    );
    if (targets.length === 0) return;

    // Fast path: query all pending / needs_agent books immediately via Cloudflare Worker
    if (workerConfig) {
      setCloudEnriching(true);
      let resolvedCount = 0;
      try {
        for (const book of targets) {
          const hit = await queryWorkerProxy(book.isbn, workerConfig);
          if (!hit?.title) continue;
          const updated: BookRecord = {
            ...book,
            title: hit.title,
            authors: hit.authors?.length ? hit.authors : book.authors,
            publisher: hit.publisher || book.publisher,
            publishedDate: hit.publishedDate || book.publishedDate,
            coverUrl: hit.coverUrl || book.coverUrl,
            coverDataUrl: hit.coverDataUrl || book.coverDataUrl,
            coverPath: hit.coverDataUrl ? undefined : book.coverPath,
            source: 'worker',
            lookupStatus:
              hit.coverDataUrl || hit.coverUrl || book.coverDataUrl ? 'resolved' : 'pending',
            updatedAt: new Date().toISOString(),
          };
          await putBook(updated);
          if (updated.lookupStatus === 'resolved') resolvedCount++;
        }
        await reloadBooks();
        scheduleAutoSync(syncConfig);
        if (resolvedCount > 0) {
          showToast('success', `已透過 Worker 即時從誠品／博客來補齊 ${resolvedCount} 本書！`);
        } else {
          showToast('warn', 'Worker 未找到符合書目，可點開書本直接開博客來／誠品網頁');
        }
      } finally {
        setCloudEnriching(false);
      }
      return;
    }

    if (!syncConfig) {
      showToast('warn', '請先設定 Cloudflare Worker 或 GitHub 雲端同步');
      setSyncSettingsOpen(true);
      return;
    }

    const pendingIsbns = books
      .filter((b) => b.lookupStatus === 'pending')
      .map((b) => b.isbn);
    if (pendingIsbns.length === 0) {
      showToast('info', '待補件項目皆為 needs_agent，建議設定 Cloudflare Worker 即時補查');
      setSyncSettingsOpen(true);
      return;
    }

    setCloudEnriching(true);
    showToast(
      'info',
      `已送出 ${pendingIsbns.length} 本至 GitHub Actions 查詢誠品／博客來（約 25–45 秒）…`,
    );
    try {
      await syncWithGitHub(syncConfig);
      const { resolvedIsbns, timedOut } = await pollEnrichmentResults(syncConfig, pendingIsbns, {
        intervalMs: 6000,
        maxAttempts: 12,
      });
      await reloadBooks();
      if (resolvedIsbns.length > 0) {
        showToast('success', `已從博客來／誠品補齊 ${resolvedIsbns.length} 本書目與封面`);
      } else if (timedOut) {
        showToast('info', '雲端仍在處理中，稍後按右上「同步」即可拉回結果');
      } else {
        showToast('warn', '部分冷門書未查到，已轉為「待 Agent」或可點開書本手動開博客來／誠品網頁');
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : '雲端補件失敗');
    } finally {
      setCloudEnriching(false);
    }
  }, [books, reloadBooks, scheduleAutoSync, showToast, syncConfig, workerConfig]);

  const runOfflineQueueRetry = useCallback(
    async (silent = false) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      setRetryingPending(true);
      try {
        const { checked, resolved } = await retryPendingLookups();
        if (checked > 0) {
          await reloadBooks();
          if (resolved > 0) {
            showToast('success', `已自動補抓 ${resolved} 本待查書目`);
            scheduleAutoSync(syncConfig);
          } else if (!silent) {
            showToast('info', `已重試 ${checked} 本待補件書目，公開 API 暫無新資料`);
          }
        }
      } finally {
        setRetryingPending(false);
      }
    },
    [reloadBooks, scheduleAutoSync, showToast, syncConfig],
  );

  // Initial load + pairing URL detection
  useEffect(() => {
    void reloadBooks();

    const paired = parsePairingBundle(window.location.hash);
    if (paired) {
      // Immediately scrub tokens from URL hash / history
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      setPendingPairBundle(paired);
    }
  }, [reloadBooks]);

  // Startup auto-sync when configured
  useEffect(() => {
    if (!syncConfig?.autoSync) return;
    void runSync(syncConfig, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Track online/offline transitions and auto-flush pending queue + sync on reconnect
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast('info', '已恢復連線，正在補抓離線書目並同步…');
      void runOfflineQueueRetry(true).then(() => {
        if (syncConfig?.autoSync) void runSync(syncConfig, true);
      });
    };
    const handleOffline = () => {
      setIsOnline(false);
      showToast('warn', '已進入離線模式：仍可掃碼記錄，恢復連線後自動補抓書名封面');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [runOfflineQueueRetry, runSync, showToast, syncConfig]);

  const handleIsbnDetected = useCallback(
    async (isbn: string, fromCamera = false) => {
      // Prevent duplicate concurrent processing when scanner emits the same ISBN within milliseconds
      if (inFlightIsbnsRef.current.has(isbn)) return;
      inFlightIsbnsRef.current.add(isbn);

      try {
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
                void openBookEditor(existing);
              },
            },
          );
          if (fromCamera && !batchMode) {
            setScannerOpen(false);
          }
          return;
        }

        // Defer pending auto-sync timer while a new scan burst is actively writing/looking up
        if (autoSyncTimerRef.current) {
          window.clearTimeout(autoSyncTimerRef.current);
          autoSyncTimerRef.current = null;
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

        const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
        const now = new Date().toISOString();
        const placeholder: BookRecord = {
          isbn,
          title: offlineNow ? `離線待查 (${isbn})` : `查詢中… (${isbn})`,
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

        if (offlineNow) {
          setLastScannedLabel(`已離線暫存：${isbn}`);
          showToast('info', `離線已暫存 ${isbn}，連網後會自動補抓書名與封面`);
          return;
        }

        setLookingUpIsbn(isbn);
        try {
          const meta = await lookupBookByIsbn(isbn);
          const latest = await getBook(isbn);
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
            scheduleAutoSync(syncConfig, [isbn]);
            setLastScannedLabel(`查無資料：${isbn}`);

            showToast(
              'warn',
              syncConfig
                ? `公開 API 查無 ${isbn}，將自動透過 GitHub Actions 查博客來／誠品`
                : `API 查無 ${isbn}，已標記「待補件」`,
              {
                label: '檢視／查書店',
                onClick: () => {
                  setScannerOpen(false);
                  setEditingBook(fallback);
                  setFormOpen(true);
                },
              },
            );
            return;
          }

          const resolved: BookRecord = {
            ...(latest ?? placeholder),
            title: meta.title,
            authors: meta.authors,
            publisher: meta.publisher,
            publishedDate: meta.publishedDate,
            coverUrl: meta.coverUrl,
            coverDataUrl: meta.coverDataUrl,
            source: meta.source,
            lookupStatus: meta.lookupStatus,
            updatedAt: new Date().toISOString(),
          };
          await putBook(resolved);
          await reloadBooks();
          scheduleAutoSync(
            syncConfig,
            resolved.lookupStatus === 'pending' ? [isbn] : undefined,
          );
          setLastScannedLabel(resolved.title);

          const suffix = resolved.coverDataUrl || resolved.coverUrl ? '' : '（缺封面，已標記待補件）';
          showToast('success', `已記錄《${resolved.title}》${suffix}`);
        } finally {
          setLookingUpIsbn((curr) => (curr === isbn ? null : curr));
        }
      } finally {
        inFlightIsbnsRef.current.delete(isbn);
      }
    },
    [batchMode, openBookEditor, reloadBooks, scheduleAutoSync, showToast, syncConfig],
  );

  // Global USB / Bluetooth HID barcode scanner listener
  useHidScanner({
    enabled:
      !formOpen && !syncSettingsOpen && !pendingPairBundle && !pairScannerOpen && !seriesModalOpen,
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

  const handleCycleStatus = useCallback(
    async (book: BookRecord) => {
      const updated: BookRecord = {
        ...book,
        status: STATUS_CYCLE[book.status],
        updatedAt: new Date().toISOString(),
      };
      await putBook(updated);
      await reloadBooks();
      scheduleAutoSync(syncConfig);
    },
    [reloadBooks, scheduleAutoSync, syncConfig],
  );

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
      scheduleAutoSync(syncConfig);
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
    const q = deferredSearchQuery.trim().toLowerCase();
    const matched = books.filter((b) => {
      if (filter === 'pending') {
        if (b.lookupStatus !== 'pending' && b.lookupStatus !== 'needs_agent') return false;
      } else if (filter !== 'all' && b.status !== filter) {
        return false;
      }

      if (!q) return true;
      return (
        (b.title ?? '').toLowerCase().includes(q) ||
        (b.isbn ?? '').includes(q) ||
        (b.authors ?? []).some((a) => a.toLowerCase().includes(q)) ||
        (b.publisher?.toLowerCase().includes(q) ?? false) ||
        (b.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
    return sortBooks(matched, sortConfig);
  }, [books, filter, deferredSearchQuery, sortConfig]);

  // Reset to page 1 whenever search, filter, sort, or page size changes
  useEffect(() => {
    setCurrentPage(1);
  }, [deferredSearchQuery, filter, sortConfig, pageSize]);

  const paginated = useMemo(
    () => paginateItems(filteredBooks, currentPage, pageSize),
    [filteredBooks, currentPage, pageSize],
  );

  // Lazily load cached/private covers ONLY for the currently visible page (zero cover I/O in pure list mode)
  const pageCovers = usePageCovers(
    paginated.items,
    viewMode !== 'list',
    syncConfig,
    coverRevision,
  );

  const handlePageChange = (nextPage: number) => {
    setCurrentPage(nextPage);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handlePageSizeChange = (nextSize: PageSizeOption) => {
    setPageSize(nextSize);
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(nextSize));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleChangeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleChangeSortField = (field: SortField) => {
    const next: SortConfig = {
      field,
      direction: DEFAULT_DIRECTION_BY_FIELD[field],
    };
    setSortConfig(next);
    try {
      localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleToggleSortDirection = () => {
    const next: SortConfig = {
      ...sortConfig,
      direction: sortConfig.direction === 'asc' ? 'desc' : 'asc',
    };
    setSortConfig(next);
    try {
      localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header
        className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md"
        style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.5rem)' }}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <img src="./icon.svg" alt="" className="h-9 w-9 rounded-xl" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-slate-50">Librarian</h1>
                {!isOnline && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                    <WifiOff className="h-3 w-3" />
                    離線
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                共 {books.length} 本{pendingCount > 0 ? ` · ${pendingCount} 本待補件` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* HID Scanner Ready Pill */}
            <div
              title="直接用 USB 或藍牙條碼掃描槍掃描即可，無需點選輸入框"
              className="hidden items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2.5 py-1 text-[11px] text-emerald-300 lg:inline-flex"
            >
              <Keyboard className="h-3.5 w-3.5" />
              掃碼槍待命中
            </div>

            {/* GitHub Sync Button */}
            {syncConfig ? (
              <div className="flex items-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                <button
                  type="button"
                  disabled={syncing || !isOnline}
                  onClick={() => void runSync(syncConfig, false)}
                  title={`立即同步 ${syncConfig.owner}/${syncConfig.repo}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-emerald-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">{syncing ? '同步中' : '同步'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSyncSettingsOpen(true)}
                  title="GitHub 同步設定"
                  className="border-l border-slate-800 px-2 py-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <Cloud className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSyncSettingsOpen(true)}
                title="設定 GitHub 跨裝置同步"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                <CloudOff className="h-3.5 w-3.5 text-slate-500" />
                <span className="hidden sm:inline">雲端同步</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExport}
              disabled={books.length === 0}
              title="匯出 JSON"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden md:inline">匯出</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="匯入 JSON"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden md:inline">匯入</span>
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
              onClick={() => setSeriesModalOpen(true)}
              title="搜尋並批次建立整套系列書籍"
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-400/20"
            >
              <LibraryBig className="h-4 w-4 text-amber-300" />
              <span>+系列</span>
            </button>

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
                placeholder="快速輸入 ISBN（10/13 碼或 471）並按 Enter"
                className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2.5 pl-9 pr-11 text-base text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  setQuickIsbn((prev) => (prev.toUpperCase().endsWith('X') ? prev : `${prev}X`))
                }
                title="補上 ISBN-10 檢查碼 X"
                aria-label="補上 ISBN-10 檢查碼 X"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 font-mono text-xs font-semibold text-slate-300 hover:border-amber-400/50 hover:text-amber-300 active:bg-slate-700"
              >
                X
              </button>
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
              className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2.5 pl-9 pr-3 text-base text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none sm:text-sm"
            />
          </div>
        </div>

        {/* Filter Pills + Live Status Actions */}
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

          <div className="flex flex-wrap items-center gap-2">
            {/* Sort Controls */}
            <div className="inline-flex items-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
              <select
                aria-label="排序依據"
                value={sortConfig.field}
                onChange={(e) => handleChangeSortField(e.target.value as SortField)}
                className="bg-transparent py-1.5 pl-2.5 pr-1 text-xs text-slate-200 focus:outline-none"
              >
                <option value="scannedAt" className="bg-slate-900">
                  建檔日期
                </option>
                <option value="title" className="bg-slate-900">
                  書名
                </option>
                <option value="publishedDate" className="bg-slate-900">
                  出版日期
                </option>
              </select>
              <button
                type="button"
                onClick={handleToggleSortDirection}
                title={sortConfig.direction === 'asc' ? '升冪（點擊切降冪）' : '降冪（點擊切升冪）'}
                aria-label="切換排序方向"
                className="border-l border-slate-800 px-2 py-1.5 text-slate-300 hover:bg-slate-800 hover:text-amber-300"
              >
                {sortConfig.direction === 'asc' ? (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {/* View Mode Toggle: Grid / Compact Thumbnail List / Title-only List */}
            <div
              role="group"
              aria-label="顯示模式"
              className="inline-flex items-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900 p-0.5"
            >
              <button
                type="button"
                onClick={() => handleChangeViewMode('grid')}
                title="封面卡片顯示"
                aria-label="封面卡片顯示"
                className={`rounded-lg p-1.5 transition ${
                  viewMode === 'grid'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleChangeViewMode('compact')}
                title="小圖示列表（左圖右書名）"
                aria-label="小圖示列表"
                className={`rounded-lg p-1.5 transition ${
                  viewMode === 'compact'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleChangeViewMode('list')}
                title="純文字列表（只顯示書名）"
                aria-label="純文字列表"
                className={`rounded-lg p-1.5 transition ${
                  viewMode === 'list'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>

            {pendingCount > 0 && isOnline && (
              <>
                <button
                  type="button"
                  disabled={cloudEnriching || syncing}
                  onClick={() => void handleCloudEnrichAllPending()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-400/15 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-400/25 disabled:opacity-50"
                >
                  {cloudEnriching ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <CloudDownload className="h-3 w-3" />
                  )}
                  {cloudEnriching ? '查詢博客來／誠品中…' : '查博客來／誠品'}
                </button>

                <button
                  type="button"
                  disabled={retryingPending}
                  onClick={() => void runOfflineQueueRetry(false)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${retryingPending ? 'animate-spin' : ''}`} />
                  重試 API
                </button>
              </>
            )}

            {lookingUpIsbn && (
              <div className="inline-flex items-center gap-1.5 text-xs text-amber-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在查詢 {lookingUpIsbn}…
              </div>
            )}
          </div>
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
          <div className="space-y-4">
            {viewMode === 'list' ? (
              <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/60">
                {paginated.items.map((book) => (
                  <li key={book.isbn}>
                    <button
                      type="button"
                      onClick={() => void openBookEditor(book)}
                      className="w-full px-4 py-3 text-left text-sm font-medium text-slate-100 transition hover:bg-slate-800/70 hover:text-amber-200"
                    >
                      {book.title}
                    </button>
                  </li>
                ))}
              </ul>
            ) : viewMode === 'compact' ? (
              <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/60">
                {paginated.items.map((book) => (
                  <BookCompactRow
                    key={book.isbn}
                    book={book}
                    coverDataUrl={pageCovers[book.isbn]}
                    onSelect={(selected) => void openBookEditor(selected)}
                  />
                ))}
              </ul>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {paginated.items.map((book) => (
                  <BookCard
                    key={book.isbn}
                    book={book}
                    coverDataUrl={pageCovers[book.isbn]}
                    onSelect={(selected) => void openBookEditor(selected)}
                    onCycleStatus={handleCycleStatus}
                  />
                ))}
              </div>
            )}

            <PaginationBar
              page={paginated.page}
              totalPages={paginated.totalPages}
              totalItems={paginated.totalItems}
              startIndex={paginated.startIndex}
              endIndex={paginated.endIndex}
              pageSize={pageSize}
              onPageChange={handlePageChange}
              onPageSizeChange={handlePageSizeChange}
            />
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
        hasCloudSync={Boolean(syncConfig || workerConfig)}
        onClose={() => {
          setFormOpen(false);
          setEditingBook(null);
        }}
        onSave={async (book, options) => {
          if (!book.coverDataUrl) {
            await deleteCoverDataUrl(book.isbn);
          }
          await putBook(book);
          if (options?.coverReplaced && book.coverDataUrl) {
            await putCoverDataUrl(book.isbn, book.coverDataUrl, book.coverPath, true);
          }
          await reloadBooks();
          scheduleAutoSync(syncConfig, book.lookupStatus === 'pending' ? [book.isbn] : undefined);
          showToast('success', `已儲存《${book.title}》`);
        }}
        onDelete={async (isbn) => {
          await deleteBook(isbn);
          await reloadBooks();
          scheduleAutoSync(syncConfig);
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
            coverDataUrl: meta.coverDataUrl,
            source: meta.source,
            lookupStatus: meta.lookupStatus,
          };
        }}
        onCloudEnrich={handleCloudEnrichBook}
      />

      <SyncSettingsModal
        open={syncSettingsOpen}
        config={syncConfig}
        workerConfig={workerConfig}
        syncing={syncing}
        onClose={() => setSyncSettingsOpen(false)}
        onConfigChange={setSyncConfig}
        onWorkerConfigChange={setWorkerConfig}
        onSyncNow={async (cfg) => {
          await runSync(cfg, false);
          setSyncSettingsOpen(false);
        }}
        onOpenPairScanner={() => {
          setSyncSettingsOpen(false);
          setPairScannerOpen(true);
        }}
        onImportPairBundle={(bundle) => {
          setSyncSettingsOpen(false);
          setPendingPairBundle(bundle);
        }}
      />

      <QrPairScannerModal
        open={pairScannerOpen}
        onClose={() => {
          setPairScannerOpen(false);
          setSyncSettingsOpen(true);
        }}
        onPaired={(bundle) => {
          setPairScannerOpen(false);
          setPendingPairBundle(bundle);
        }}
      />

      <SeriesImportModal
        open={seriesModalOpen}
        existingBooks={books}
        workerConfig={workerConfig}
        onClose={() => setSeriesModalOpen(false)}
        onOpenSettings={() => setSyncSettingsOpen(true)}
        onImported={async ({ added, skippedDuplicate, skippedNoIsbn }) => {
          await reloadBooks();
          if (added > 0) {
            scheduleAutoSync(syncConfig);
          }
          const notes: string[] = [];
          if (skippedDuplicate > 0) notes.push(`略過 ${skippedDuplicate} 本已在書庫`);
          if (skippedNoIsbn > 0) notes.push(`${skippedNoIsbn} 本無有效 ISBN`);
          const suffix = notes.length > 0 ? `（${notes.join('、')}）` : '';
          showToast(
            added > 0 ? 'success' : 'info',
            added > 0 ? `已批次建立 ${added} 本書籍${suffix}` : `未新增書籍${suffix}`,
          );
        }}
      />

      {/* QR Pairing Confirmation Modal */}
      {pendingPairBundle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-amber-400/40 bg-slate-900 p-5 shadow-2xl">
            <h2 className="text-base font-semibold text-slate-100">確認配對同步與查詢設定？</h2>
            <div className="mt-2 space-y-2 text-xs leading-relaxed text-slate-300">
              {pendingPairBundle.sync && (
                <div>
                  GitHub 同步 Repo：
                  <span className="mt-1 block rounded-lg bg-slate-950 px-2.5 py-1.5 font-mono text-amber-300">
                    {pendingPairBundle.sync.owner}/{pendingPairBundle.sync.repo} (
                    {pendingPairBundle.sync.branch})
                  </span>
                </div>
              )}
              {pendingPairBundle.worker && (
                <div>
                  Cloudflare Worker：
                  <span className="mt-1 block truncate rounded-lg bg-slate-950 px-2.5 py-1.5 font-mono text-emerald-300">
                    {pendingPairBundle.worker.url}
                  </span>
                </div>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingPairBundle(null)}
                className="rounded-xl bg-slate-800 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const bundle = pendingPairBundle;
                  setPendingPairBundle(null);
                  if (bundle.worker) {
                    saveWorkerConfig(bundle.worker);
                    setWorkerConfig(bundle.worker);
                  }
                  if (bundle.sync) {
                    saveSyncConfig(bundle.sync);
                    setSyncConfig(bundle.sync);
                    void runSync(bundle.sync, false);
                  } else {
                    showToast('success', '已配對 Cloudflare Worker 即時查詢');
                  }
                }}
                className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
              >
                確認套用
              </button>
            </div>
          </div>
        </div>
      )}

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
