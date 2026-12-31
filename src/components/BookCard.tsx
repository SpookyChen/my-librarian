import { memo, useEffect, useState } from 'react';
import { BookOpen, Clock, Sparkles } from 'lucide-react';
import type { BookRecord, ReadingStatus } from '../types/book';
import { getDisplayCover } from '../lib/cover';
import { formatIsbn } from '../lib/isbn';

interface BookCardProps {
  book: BookRecord;
  coverDataUrl?: string;
  onSelect: (book: BookRecord) => void;
  onCycleStatus: (book: BookRecord) => void;
}

const STATUS_META: Record<ReadingStatus, { label: string; className: string }> = {
  unread: {
    label: '未讀',
    className: 'bg-slate-800/90 text-slate-300 ring-1 ring-slate-700',
  },
  reading: {
    label: '閱讀中',
    className: 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/40',
  },
  done: {
    label: '已讀',
    className: 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40',
  },
};

export const BookCard = memo(function BookCard({
  book,
  coverDataUrl,
  onSelect,
  onCycleStatus,
}: BookCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const rawCoverSrc = getDisplayCover({
    coverDataUrl: coverDataUrl || book.coverDataUrl,
    coverUrl: book.coverUrl,
  });

  useEffect(() => {
    setImgFailed(false);
  }, [rawCoverSrc]);

  const coverSrc = !imgFailed ? rawCoverSrc : undefined;
  const statusMeta = STATUS_META[book.status];

  return (
    <article
      onClick={() => onSelect(book)}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 340px' }}
      className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/80 transition hover:border-amber-400/50 hover:bg-slate-900"
    >
      {/* Cover */}
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-slate-950">
        {coverSrc ? (
          <img
            src={coverSrc}
            alt={book.title}
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full flex-col justify-between bg-gradient-to-br from-slate-800 via-slate-900 to-slate-950 p-3.5">
            <BookOpen className="h-5 w-5 text-amber-400/70" />
            <div>
              <p className="line-clamp-3 text-sm font-semibold leading-snug text-slate-100">
                {book.title}
              </p>
              <p className="mt-1 font-mono text-[10px] text-slate-500">{formatIsbn(book.isbn)}</p>
            </div>
          </div>
        )}

        {/* Enrichment status badge */}
        {book.lookupStatus === 'pending' && (
          <span
            title="待背景補件（Phase 3 GitHub Actions）"
            className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-amber-950/90 px-2 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-400/40"
          >
            <Clock className="h-3 w-3" />
            待補件
          </span>
        )}
        {book.lookupStatus === 'needs_agent' && (
          <span
            title="待 Agent 補件（Claude Duet / Meta Muse）"
            className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-violet-950/90 px-2 py-0.5 text-[10px] font-medium text-violet-300 ring-1 ring-violet-400/40"
          >
            <Sparkles className="h-3 w-3" />
            待 Agent
          </span>
        )}

        {/* Quick reading status toggle */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCycleStatus(book);
          }}
          title="點擊切換閱讀狀態"
          className={`absolute bottom-2 right-2 rounded-full px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm transition hover:brightness-110 ${statusMeta.className}`}
        >
          {statusMeta.label}
        </button>
      </div>

      {/* Metadata */}
      <div className="flex flex-1 flex-col justify-between gap-1.5 p-3">
        <div>
          <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-slate-100">
            {book.title}
          </h3>
          {book.authors.length > 0 && (
            <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">{book.authors.join('、')}</p>
          )}
        </div>

        <div className="flex items-center justify-between pt-1 text-[10px] text-slate-500">
          <span className="font-mono">{book.isbn}</span>
          <span>{new Date(book.scannedAt).toLocaleDateString('zh-TW')}</span>
        </div>
      </div>
    </article>
  );
});
