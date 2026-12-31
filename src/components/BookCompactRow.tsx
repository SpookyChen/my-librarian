import { memo, useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import type { BookRecord } from '../types/book';
import { getDisplayCover } from '../lib/cover';

interface BookCompactRowProps {
  book: BookRecord;
  coverDataUrl?: string;
  onSelect: (book: BookRecord) => void;
}

export const BookCompactRow = memo(function BookCompactRow({
  book,
  coverDataUrl,
  onSelect,
}: BookCompactRowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const rawCoverSrc = getDisplayCover({
    coverDataUrl: coverDataUrl || book.coverDataUrl,
    coverUrl: book.coverUrl,
  });

  useEffect(() => {
    setImgFailed(false);
  }, [rawCoverSrc]);

  const coverSrc = !imgFailed ? rawCoverSrc : undefined;

  return (
    <li style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 68px' }}>
      <button
        type="button"
        onClick={() => onSelect(book)}
        className="flex w-full items-center gap-3.5 px-3.5 py-2.5 text-left transition hover:bg-slate-800/70 active:bg-slate-800"
      >
        <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-slate-800 bg-slate-950">
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={book.title}
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-slate-900 text-amber-400/60">
              <BookOpen className="h-4 w-4" />
            </div>
          )}
        </div>

        <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug text-slate-100">
          {book.title}
        </span>
      </button>
    </li>
  );
});
