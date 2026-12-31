import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  buildPageNumbers,
  PAGE_SIZE_OPTIONS,
  type PageSizeOption,
} from '../lib/pagination';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
  pageSize: PageSizeOption;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSizeOption) => void;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  startIndex,
  endIndex,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: PaginationBarProps) {
  if (totalItems === 0) return null;

  const pages = buildPageNumbers(page, totalPages);

  return (
    <nav
      aria-label="分頁導覽"
      className="flex flex-col items-center justify-between gap-3 rounded-2xl border border-slate-800/80 bg-slate-900/50 px-4 py-3 sm:flex-row"
    >
      {/* Count & Per-page Selector */}
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <span>
          顯示第 <strong className="text-slate-200">{startIndex + 1}</strong>–
          <strong className="text-slate-200">{endIndex}</strong> 本，共{' '}
          <strong className="text-slate-200">{totalItems}</strong> 本
        </span>

        <label className="inline-flex items-center gap-1.5">
          <span>每頁</span>
          <select
            aria-label="每頁顯示筆數"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value) as PageSizeOption)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
          >
            {PAGE_SIZE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt} 本
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Page Buttons */}
      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label="上一頁"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          {pages.map((entry, idx) =>
            entry === 'ellipsis' ? (
              <span
                key={`ellipsis-${idx}`}
                className="inline-flex h-9 w-7 items-center justify-center text-xs text-slate-500"
              >
                …
              </span>
            ) : (
              <button
                key={entry}
                type="button"
                onClick={() => onPageChange(entry)}
                aria-current={entry === page ? 'page' : undefined}
                className={`inline-flex h-9 min-w-9 items-center justify-center rounded-xl px-2.5 text-xs font-medium transition ${
                  entry === page
                    ? 'bg-amber-400 font-semibold text-slate-950'
                    : 'border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {entry}
              </button>
            ),
          )}

          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            aria-label="下一頁"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </nav>
  );
}
