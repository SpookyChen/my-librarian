import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownAZ,
  BookOpen,
  Check,
  CheckSquare,
  LibraryBig,
  Loader2,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { BookRecord, WorkerConfig } from '../types/book';
import { fetchAndCompressCover, sanitizeCoverUrlForStorage } from '../lib/cover';
import { getBook, putBook } from '../lib/db';
import { normalizeIsbn } from '../lib/isbn';
import {
  fetchSeriesProductDetail,
  normalizeTitleForCompare,
  searchSeriesBooks,
  sortSeriesItems,
  SOURCE_LABELS,
  type ResolvedSeriesSource,
  type SeriesSearchItem,
  type SeriesSearchSource,
} from '../lib/series';

interface SeriesImportSummary {
  added: number;
  skippedDuplicate: number;
  skippedNoIsbn: number;
}

interface SeriesImportModalProps {
  open: boolean;
  existingBooks: BookRecord[];
  workerConfig: WorkerConfig | null;
  onClose: () => void;
  onOpenSettings: () => void;
  onImported: (summary: SeriesImportSummary) => Promise<void>;
}

const SOURCE_OPTIONS: Array<{ key: SeriesSearchSource; label: string }> = [
  { key: 'auto', label: '自動' },
  { key: 'eslite', label: '誠品' },
  { key: 'books', label: '博客來' },
  { key: 'kingstone', label: '金石堂' },
  { key: 'taaze', label: '讀冊' },
];

const IMPORT_CONCURRENCY = 3;

export function SeriesImportModal({
  open,
  existingBooks,
  workerConfig,
  onClose,
  onOpenSettings,
  onImported,
}: SeriesImportModalProps) {
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<SeriesSearchSource>('auto');
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeQuery, setActiveQuery] = useState('');
  const [resolvedSource, setResolvedSource] = useState<ResolvedSeriesSource | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [items, setItems] = useState<SeriesSearchItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sortByVolume, setSortByVolume] = useState(true);
  const [filterText, setFilterText] = useState('');

  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
    label: string;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setImportProgress(null);
    window.setTimeout(() => inputRef.current?.focus(), 60);
  }, [open]);

  const existingIsbnSet = useMemo(
    () => new Set(existingBooks.map((b) => b.isbn)),
    [existingBooks],
  );
  const existingTitleSet = useMemo(
    () => new Set(existingBooks.map((b) => normalizeTitleForCompare(b.title))),
    [existingBooks],
  );

  const displayItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.authors.some((a) => a.toLowerCase().includes(q)) ||
            (item.publisher?.toLowerCase().includes(q) ?? false),
        )
      : items;
    return sortByVolume ? sortSeriesItems(filtered) : filtered;
  }, [items, filterText, sortByVolume]);

  const selectableVisibleItems = useMemo(
    () => displayItems.filter((item) => !(item.isbn && existingIsbnSet.has(item.isbn))),
    [displayItems, existingIsbnSet],
  );

  const allVisibleSelected =
    selectableVisibleItems.length > 0 &&
    selectableVisibleItems.every((item) => selectedIds.has(item.id));

  if (!open) return null;

  const runSearch = async (targetQuery: string, targetSource: SeriesSearchSource, nextPage = 1) => {
    if (!workerConfig) return;
    const trimmed = targetQuery.trim();
    if (!trimmed) return;

    const isAppend = nextPage > 1;
    if (isAppend) setLoadingMore(true);
    else {
      setSearching(true);
      setError(null);
      setFilterText('');
    }

    try {
      const res = await searchSeriesBooks(trimmed, targetSource, nextPage, workerConfig);
      setActiveQuery(trimmed);
      setResolvedSource(res.source);
      setPage(res.page);
      setHasMore(res.hasMore);

      if (isAppend) {
        setItems((prev) => {
          const existingKeys = new Set(prev.map((x) => x.id));
          const merged = [...prev];
          for (const item of res.items) {
            if (!existingKeys.has(item.id)) {
              existingKeys.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setItems(res.items);
        setSelectedIds(new Set());
        if (res.items.length === 0) {
          setError(
            targetSource === 'auto'
              ? `找不到與「${trimmed}」相關的實體書籍，請試著縮短關鍵字或切換書店來源。`
              : `${SOURCE_LABELS[res.source]}查無「${trimmed}」或目前暫時無法連線，建議切回「自動」或改選金石堂／讀冊。`,
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '搜尋失敗，請稍後再試');
    } finally {
      setSearching(false);
      setLoadingMore(false);
    }
  };

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query, source, 1);
  };

  const handleChangeSource = (nextSource: SeriesSearchSource) => {
    setSource(nextSource);
    if (activeQuery && workerConfig && !importing) {
      void runSearch(activeQuery, nextSource, 1);
    }
  };

  const toggleItem = (id: string) => {
    if (importing) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (importing) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const item of selectableVisibleItems) next.delete(item.id);
      } else {
        for (const item of selectableVisibleItems) next.add(item.id);
      }
      return next;
    });
  };

  const handleImportSelected = async () => {
    if (!workerConfig || importing) return;
    const chosen = items.filter((item) => selectedIds.has(item.id));
    if (chosen.length === 0) return;

    setImporting(true);
    setError(null);
    setImportProgress({ done: 0, total: chosen.length, label: '準備匯入…' });

    const headers: HeadersInit | undefined = workerConfig.apiKey
      ? { 'X-Api-Key': workerConfig.apiKey }
      : undefined;

    let added = 0;
    let skippedDuplicate = 0;
    let skippedNoIsbn = 0;
    let completed = 0;
    let cursor = 0;

    const runWorker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= chosen.length) break;
        const item = chosen[idx];

        setImportProgress({
          done: completed,
          total: chosen.length,
          label: item.title,
        });

        try {
          let rawIsbn = item.isbn;
          let title = item.title;
          let authors = item.authors;
          let publisher = item.publisher;
          let publishedDate = item.publishedDate;
          let proxyCoverUrl = item.coverUrl;
          let cleanCoverUrl = item.rawCoverUrl;

          // Resolve exact ISBN & publication date from product detail page if search card didn't have ISBN
          if ((!rawIsbn || !publishedDate) && item.sourceProductId && item.source !== 'eslite') {
            const detail = await fetchSeriesProductDetail(
              item.source,
              item.sourceProductId,
              workerConfig,
            );
            if (detail) {
              rawIsbn = rawIsbn || detail.isbn;
              title = title || detail.title || item.title;
              if (authors.length === 0 && detail.authors?.length) authors = detail.authors;
              publisher = publisher || detail.publisher;
              publishedDate = publishedDate || detail.publishedDate;
              proxyCoverUrl = proxyCoverUrl || detail.coverUrl;
              cleanCoverUrl = cleanCoverUrl || detail.rawCoverUrl;
            }
          }

          const validIsbn = rawIsbn ? normalizeIsbn(rawIsbn) : null;
          if (!validIsbn) {
            skippedNoIsbn++;
            continue;
          }

          const alreadyExists = await getBook(validIsbn);
          if (alreadyExists) {
            skippedDuplicate++;
            continue;
          }

          let coverDataUrl: string | undefined;
          if (proxyCoverUrl) {
            coverDataUrl = await fetchAndCompressCover(proxyCoverUrl, headers);
          }

          const now = new Date().toISOString();
          const record: BookRecord = {
            isbn: validIsbn,
            title,
            authors,
            publisher,
            publishedDate,
            coverUrl: sanitizeCoverUrlForStorage(cleanCoverUrl || proxyCoverUrl),
            coverDataUrl,
            source: 'worker',
            lookupStatus: coverDataUrl || cleanCoverUrl ? 'resolved' : 'pending',
            status: 'unread',
            tags: [],
            scannedAt: now,
            updatedAt: now,
          };

          await putBook(record);
          added++;
        } finally {
          completed++;
          setImportProgress({
            done: completed,
            total: chosen.length,
            label: item.title,
          });
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(IMPORT_CONCURRENCY, chosen.length) }, () => runWorker()),
      );
      setSelectedIds(new Set());
      await onImported({ added, skippedDuplicate, skippedNoIsbn });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次建立時發生錯誤');
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  };

  const selectedCount = selectedIds.size;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex h-[92dvh] max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:h-[85dvh] sm:rounded-2xl">
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-3.5"
          style={{ paddingTop: 'max(0.875rem, env(safe-area-inset-top))' }}
        >
          <div className="flex items-center gap-2">
            <LibraryBig className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-slate-100">建立系列（批次加入套書）</h2>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            aria-label="關閉"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Worker Config Gate */}
        {!workerConfig ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <LibraryBig className="h-10 w-10 text-amber-400/70" />
            <p className="text-sm font-medium text-slate-200">
              「建立系列」需要透過 Cloudflare Worker 查詢書店書單
            </p>
            <p className="max-w-sm text-xs leading-relaxed text-slate-400">
              請先在「雲端同步」設定 Worker 網址與 API Key，即可一次搜尋並勾選整套系列書籍建檔。
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
            >
              <Settings className="h-4 w-4" />
              前往設定 Worker
            </button>
          </div>
        ) : (
          <>
            {/* Search & Source Controls */}
            <div className="shrink-0 space-y-2.5 border-b border-slate-800/90 bg-slate-950/40 px-4 py-3 sm:px-5">
              <form onSubmit={handleSubmitSearch} className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    ref={inputRef}
                    type="search"
                    value={query}
                    disabled={importing}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="輸入系列書名（例：偕雲前往北北西、名偵探柯南）"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pl-9 pr-3 text-base text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none sm:text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!query.trim() || searching || importing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                >
                  {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : '搜尋'}
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {SOURCE_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={searching || importing}
                      onClick={() => handleChangeSource(opt.key)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                        source === opt.key
                          ? 'bg-amber-400 text-slate-950'
                          : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {resolvedSource && items.length > 0 && (
                  <span className="text-[11px] text-slate-400">
                    來源：<strong className="text-slate-200">{SOURCE_LABELS[resolvedSource]}</strong>
                    {' · '}已載入 {items.length} 本
                  </span>
                )}
              </div>

              {/* Toolbar once results are loaded */}
              {items.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={importing || selectableVisibleItems.length === 0}
                      onClick={handleToggleSelectAll}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    >
                      {allVisibleSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-amber-400" />
                      ) : (
                        <Square className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      {allVisibleSelected ? '取消全選' : '全選未建檔'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSortByVolume((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
                        sortByVolume
                          ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                          : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      <ArrowDownAZ className="h-3.5 w-3.5" />
                      卷數排序
                    </button>
                  </div>

                  {items.length >= 8 && (
                    <input
                      type="search"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="篩選結果…"
                      className="w-36 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-base text-slate-200 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none sm:w-44 sm:text-xs"
                    />
                  )}
                </div>
              )}
            </div>

            {/* Results List */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
              {error && (
                <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-950/40 px-3.5 py-2.5 text-xs leading-relaxed text-amber-200">
                  {error}
                </div>
              )}

              {searching ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-slate-400">
                  <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
                  <p className="text-xs">正在查詢書店系列書目…</p>
                </div>
              ) : items.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center text-slate-500">
                  <LibraryBig className="h-9 w-9 text-slate-700" />
                  <p className="mt-3 text-sm text-slate-300">輸入系列書名一次列出全套書目</p>
                  <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                    支援自動向誠品、博客來、金石堂、讀冊查詢實體書清單，勾選你擁有的集數就能一口氣建檔並下載封面。
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
                    {displayItems.map((item) => {
                      const exactOwned = Boolean(item.isbn && existingIsbnSet.has(item.isbn));
                      const titleOwned =
                        !exactOwned && existingTitleSet.has(normalizeTitleForCompare(item.title));
                      const checked = selectedIds.has(item.id);

                      return (
                        <SeriesCandidateRow
                          key={item.id}
                          item={item}
                          checked={checked}
                          exactOwned={exactOwned}
                          titleOwned={titleOwned}
                          disabled={importing || exactOwned}
                          onToggle={() => toggleItem(item.id)}
                        />
                      );
                    })}
                  </ul>

                  {hasMore && resolvedSource && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        disabled={loadingMore || importing}
                        onClick={() =>
                          void runSearch(
                            activeQuery,
                            resolvedSource === 'books.com.tw' ? 'books' : resolvedSource,
                            page + 1,
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                      >
                        {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {loadingMore ? '載入下一頁中…' : `載入更多（第 ${page + 1} 頁）`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Sticky Bottom Bar */}
            <div
              className="shrink-0 border-t border-slate-800 bg-slate-900 px-4 py-3 sm:px-5"
              style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            >
              {importProgress ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-300">
                    <span className="flex items-center gap-1.5 truncate pr-2">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
                      <span className="truncate">
                        正在建立 {importProgress.done}/{importProgress.total}：{importProgress.label}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-amber-300">
                      {Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100)}%
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-all duration-200"
                      style={{
                        width: `${Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-400">
                    已勾選 <strong className="text-amber-300">{selectedCount}</strong> 本
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={selectedCount === 0}
                      onClick={() => void handleImportSelected()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                    >
                      <Check className="h-4 w-4" />
                      批次建立（{selectedCount} 本）
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface SeriesCandidateRowProps {
  item: SeriesSearchItem;
  checked: boolean;
  exactOwned: boolean;
  titleOwned: boolean;
  disabled: boolean;
  onToggle: () => void;
}

function SeriesCandidateRow({
  item,
  checked,
  exactOwned,
  titleOwned,
  disabled,
  onToggle,
}: SeriesCandidateRowProps) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onToggle}
        className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${
          exactOwned
            ? 'cursor-not-allowed bg-slate-950/60 opacity-55'
            : checked
              ? 'bg-amber-400/10 hover:bg-amber-400/15'
              : 'hover:bg-slate-800/60'
        }`}
      >
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
            exactOwned
              ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
              : checked
                ? 'border-amber-400 bg-amber-400 text-slate-950'
                : 'border-slate-600 bg-slate-900 text-transparent'
          }`}
        >
          <Check className="h-3.5 w-3.5" />
        </span>

        <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-slate-800 bg-slate-900">
          {item.coverUrl && !imgFailed ? (
            <img
              src={item.coverUrl}
              alt={item.title}
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-amber-400/50">
              <BookOpen className="h-4 w-4" />
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="line-clamp-2 text-sm font-medium leading-snug text-slate-100">
              {item.title}
            </p>
            {exactOwned ? (
              <span className="shrink-0 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                已在書庫
              </span>
            ) : titleOwned ? (
              <span className="shrink-0 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                書庫已有同名
              </span>
            ) : null}
          </div>

          <p className="mt-0.5 truncate text-[11px] text-slate-400">
            {[
              item.authors.join('、'),
              item.publisher,
              item.publishedDate,
              item.isbn,
            ]
              .filter(Boolean)
              .join(' · ') || SOURCE_LABELS[item.source]}
          </p>
        </div>
      </button>
    </li>
  );
}
