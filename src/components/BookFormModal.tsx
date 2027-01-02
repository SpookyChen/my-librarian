import { useEffect, useState } from 'react';
import {
  Camera,
  CloudDownload,
  ExternalLink,
  ImageOff,
  ImagePlus,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { BookRecord, LookupStatus, ReadingStatus } from '../types/book';
import { compressCoverFile, getDisplayCover } from '../lib/cover';
import { formatIsbn, normalizeIsbn } from '../lib/isbn';
import { getBooksComSearchUrl, getEsliteSearchUrl } from '../lib/bookstore';

interface BookFormModalProps {
  open: boolean;
  initialBook: BookRecord | null;
  prefillIsbn?: string;
  hasCloudSync: boolean;
  onClose: () => void;
  onSave: (book: BookRecord, options?: { coverReplaced?: boolean }) => Promise<void>;
  onDelete?: (isbn: string) => Promise<void>;
  onRefetch?: (isbn: string) => Promise<Partial<BookRecord> | null>;
  onCloudEnrich?: (book: BookRecord) => Promise<BookRecord | null>;
}

export function BookFormModal({
  open,
  initialBook,
  prefillIsbn,
  hasCloudSync,
  onClose,
  onSave,
  onDelete,
  onRefetch,
  onCloudEnrich,
}: BookFormModalProps) {
  const isEditing = Boolean(initialBook);

  const [isbn, setIsbn] = useState('');
  const [title, setTitle] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [publisher, setPublisher] = useState('');
  const [publishedDate, setPublishedDate] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [coverDataUrl, setCoverDataUrl] = useState<string | undefined>(undefined);
  const [coverReplaced, setCoverReplaced] = useState(false);
  const [status, setStatus] = useState<ReadingStatus>('unread');
  const [lookupStatus, setLookupStatus] = useState<LookupStatus>('manual');
  const [tagsText, setTagsText] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initialBook) {
      setIsbn(initialBook.isbn);
      setTitle(initialBook.title);
      setAuthorsText(initialBook.authors.join(', '));
      setPublisher(initialBook.publisher ?? '');
      setPublishedDate(initialBook.publishedDate ?? '');
      setCoverUrl(initialBook.coverUrl ?? '');
      setCoverDataUrl(initialBook.coverDataUrl);
      setStatus(initialBook.status);
      setLookupStatus(initialBook.lookupStatus);
      setTagsText(initialBook.tags.join(', '));
      setNotes(initialBook.notes ?? '');
    } else {
      setIsbn(prefillIsbn ?? '');
      setTitle('');
      setAuthorsText('');
      setPublisher('');
      setPublishedDate('');
      setCoverUrl('');
      setCoverDataUrl(undefined);
      setStatus('unread');
      setLookupStatus('manual');
      setTagsText('');
      setNotes('');
    }
    setCoverReplaced(false);
    setError(null);
    setInfoMessage(null);
  }, [open, initialBook, prefillIsbn]);

  if (!open) return null;

  const previewCover = getDisplayCover({ coverDataUrl, coverUrl: coverUrl.trim() || undefined });
  const normalizedForLinks = normalizeIsbn(isbn);

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so picking the same image again still triggers onChange
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressCoverFile(file);
      setCoverDataUrl(compressed);
      setCoverUrl('');
      setCoverReplaced(true);
      setLookupStatus('manual');
    } catch {
      setError('圖片處理失敗，請改用 JPG / PNG / WebP / HEIC 格式。');
    }
  };

  const handleRefetch = async () => {
    if (!onRefetch) return;
    const valid = normalizeIsbn(isbn);
    if (!valid) {
      setError('請先輸入有效的 ISBN 才能重新查詢');
      return;
    }
    setBusy(true);
    setError(null);
    setInfoMessage(null);
    try {
      const meta = await onRefetch(valid);
      if (!meta || !meta.title) {
        setError('公開 API（Google / OpenBD / Open Library）查無此書，可改按下方「雲端查博客來／誠品」或直接開網頁查看。');
      } else {
        setTitle(meta.title);
        if (meta.authors?.length) setAuthorsText(meta.authors.join(', '));
        if (meta.publisher) setPublisher(meta.publisher);
        if (meta.publishedDate) setPublishedDate(meta.publishedDate);
        if (meta.coverUrl) setCoverUrl(meta.coverUrl);
        if (meta.coverDataUrl) setCoverDataUrl(meta.coverDataUrl);
        if (meta.lookupStatus) setLookupStatus(meta.lookupStatus);
        setInfoMessage('已從公開 API 更新書目資料');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCloudEnrich = async () => {
    if (!onCloudEnrich) return;
    const valid = normalizeIsbn(isbn);
    if (!valid) {
      setError('請先輸入有效的 ISBN');
      return;
    }
    setCloudBusy(true);
    setError(null);
    setInfoMessage('已送出至 GitHub Actions，正在向誠品 API 與博客來查詢書名與封面（約 20–40 秒）…');

    try {
      const now = new Date().toISOString();
      const draft: BookRecord = {
        isbn: valid,
        title: title.trim() || `待補件書籍 (${valid})`,
        authors: authorsText
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean),
        publisher: publisher.trim() || undefined,
        publishedDate: publishedDate.trim() || undefined,
        coverUrl: coverUrl.trim() || undefined,
        coverPath: undefined,
        coverDataUrl,
        source: 'manual',
        lookupStatus: 'pending',
        status,
        tags: tagsText
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean),
        notes: notes.trim() || undefined,
        scannedAt: initialBook?.scannedAt ?? now,
        updatedAt: now,
      };

      const enriched = await onCloudEnrich(draft);
      if (!enriched) {
        setInfoMessage(null);
        return;
      }

      setTitle(enriched.title);
      setAuthorsText(enriched.authors.join(', '));
      setPublisher(enriched.publisher ?? '');
      setPublishedDate(enriched.publishedDate ?? '');
      setCoverUrl(enriched.coverUrl ?? '');
      setCoverDataUrl(enriched.coverDataUrl);
      setLookupStatus(enriched.lookupStatus);

      if (enriched.lookupStatus === 'resolved') {
        setInfoMessage('已從博客來／誠品補齊書名與封面！');
      } else {
        setError('博客來／誠品自動查詢未找到完整資料，已標記 needs_agent，可直接點右側按鈕開網頁查看。');
        setInfoMessage(null);
      }
    } catch (err) {
      setInfoMessage(null);
      setError(err instanceof Error ? err.message : '雲端補件查詢失敗');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validIsbn = normalizeIsbn(isbn);
    if (!validIsbn) {
      setError('ISBN 格式無效，請確認為 10 碼或 13 碼書籍條碼');
      return;
    }

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('請輸入書名');
      return;
    }

    setBusy(true);
    try {
      const now = new Date().toISOString();
      const record: BookRecord = {
        isbn: validIsbn,
        title: cleanTitle,
        authors: authorsText
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean),
        publisher: publisher.trim() || undefined,
        publishedDate: publishedDate.trim() || undefined,
        coverUrl: coverUrl.trim() || undefined,
        coverPath: coverReplaced ? undefined : initialBook?.coverPath,
        coverDataUrl,
        source: initialBook?.source ?? 'manual',
        lookupStatus,
        status,
        tags: tagsText
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean),
        notes: notes.trim() || undefined,
        scannedAt: initialBook?.scannedAt ?? now,
        updatedAt: now,
      };
      await onSave(record, { coverReplaced });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-100">
            {isEditing ? '編輯書籍資料' : '新增／補件書籍'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Cover Preview + Quick Capture */}
          <div className="flex gap-4">
            <div className="relative h-36 w-24 shrink-0 overflow-hidden rounded-xl border border-slate-700 bg-slate-950">
              {previewCover ? (
                <img
                  src={previewCover}
                  alt={title || '封面預覽'}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-slate-600">
                  <ImageOff className="h-6 w-6" />
                  <span className="text-[11px]">無封面</span>
                </div>
              )}
            </div>

            <div className="flex flex-1 flex-col justify-between gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-400">
                  ISBN-13 / 471 書碼
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    value={isbn}
                    disabled={isEditing}
                    onChange={(e) => setIsbn(e.target.value)}
                    placeholder="978... / 471..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-base text-slate-100 disabled:opacity-60 focus:border-amber-400 focus:outline-none sm:text-sm"
                  />
                  {onRefetch && (
                    <button
                      type="button"
                      disabled={busy || cloudBusy}
                      onClick={handleRefetch}
                      title="從公開 API 重查"
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                      API重查
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700">
                  <ImagePlus className="h-3.5 w-3.5 text-amber-400" />
                  從相簿選圖
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleCoverUpload}
                    className="hidden"
                  />
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700">
                  <Camera className="h-3.5 w-3.5 text-amber-400" />
                  拍實體封面
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleCoverUpload}
                    className="hidden"
                  />
                </label>

                {coverDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setCoverDataUrl(undefined);
                      setCoverReplaced(false);
                    }}
                    className="text-xs text-rose-400 hover:underline"
                  >
                    清除本地圖
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Taiwanese Bookstores Lookup Action Bar */}
          {normalizedForLinks && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">台灣網路書店查詢</span>
                <div className="flex flex-wrap items-center gap-2">
                  {onCloudEnrich && (
                    <button
                      type="button"
                      disabled={cloudBusy || busy}
                      onClick={handleCloudEnrich}
                      title={
                        hasCloudSync
                          ? '透過 GitHub Actions 自動抓取誠品 API 與博客來書目與封面'
                          : '需先綁定 GitHub 雲端同步 Repo'
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/20 px-2.5 py-1.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/40 hover:bg-amber-400/30 disabled:opacity-50"
                    >
                      {cloudBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CloudDownload className="h-3.5 w-3.5" />
                      )}
                      {cloudBusy ? '查詢博客來／誠品中…' : '自動抓博客來／誠品'}
                    </button>
                  )}

                  <a
                    href={getBooksComSearchUrl(normalizedForLinks)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    博客來
                    <ExternalLink className="h-3 w-3 text-slate-400" />
                  </a>

                  <a
                    href={getEsliteSearchUrl(normalizedForLinks)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    誠品
                    <ExternalLink className="h-3 w-3 text-slate-400" />
                  </a>
                </div>
              </div>
            </div>
          )}

          {infoMessage && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-950/50 px-3 py-2 text-xs text-sky-200">
              {infoMessage}
            </div>
          )}

          {/* Core Fields */}
          <div>
            <label className="block text-xs font-medium text-slate-400">書名 *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="輸入書名"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">作者（逗號分隔）</label>
              <input
                type="text"
                value={authorsText}
                onChange={(e) => setAuthorsText(e.target.value)}
                placeholder="例：Martin Kleppmann"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">出版社</label>
              <input
                type="text"
                value={publisher}
                onChange={(e) => setPublisher(e.target.value)}
                placeholder="例：歐萊禮"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">閱讀狀態</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as ReadingStatus)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              >
                <option value="unread">未讀</option>
                <option value="reading">閱讀中</option>
                <option value="done">已讀</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">補件狀態（Phase 3 連動）</label>
              <select
                value={lookupStatus}
                onChange={(e) => setLookupStatus(e.target.value as LookupStatus)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              >
                <option value="manual">manual（人工鎖定，不自動覆蓋）</option>
                <option value="resolved">resolved（資料完整）</option>
                <option value="pending">pending（交給 GitHub Actions 補件）</option>
                <option value="needs_agent">needs_agent（交給 Muse / Duet 兜底）</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400">封面圖網址（選填）</label>
            <input
              type="url"
              value={coverUrl}
              onChange={(e) => setCoverUrl(e.target.value)}
              placeholder="https://..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">標籤（逗號分隔）</label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="技術, 架構, 2026"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">出版日期</label>
              <input
                type="text"
                value={publishedDate}
                onChange={(e) => setPublishedDate(e.target.value)}
                placeholder="2025-05"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400">備註</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="購買地點、書架位置、讀後筆記…"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {initialBook && (
            <p className="text-[11px] text-slate-500">
              ISBN {formatIsbn(initialBook.isbn)} · 掃入時間{' '}
              {new Date(initialBook.scannedAt).toLocaleString('zh-TW')} · 來源 {initialBook.source}
            </p>
          )}

          {/* Footer Actions */}
          <div
            className="flex items-center justify-between border-t border-slate-800 pt-4"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            {isEditing && onDelete ? (
              <button
                type="button"
                disabled={busy || cloudBusy}
                onClick={async () => {
                  if (!window.confirm(`確定刪除《${initialBook!.title}》？`)) return;
                  await onDelete(initialBook!.isbn);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                刪除
              </button>
            ) : (
              <div />
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-slate-800 px-4 py-2 text-sm text-slate-300 hover:bg-slate-700"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || cloudBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                儲存
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
