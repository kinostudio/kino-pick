import type { GalleryPhoto } from '../../../packages/contracts/src/gallery';

const sortGroups = [
  [
    '檔名',
    [
      ['filename', '小到大'],
      ['filename-desc', '大到小'],
    ],
  ],
  [
    '上傳時間',
    [
      ['newest', '新到舊'],
      ['oldest', '舊到新'],
    ],
  ],
] as const;
export type GallerySort = (typeof sortGroups)[number][1][number][0];
const filenameOrder = new Intl.Collator('zh-TW', { numeric: true });

export function sortGalleryPhotos(photos: GalleryPhoto[], sort: GallerySort) {
  return [...photos].sort((left, right) => {
    const pinned =
      Number(Boolean(right.isPinned)) - Number(Boolean(left.isPinned));
    if (pinned) return pinned;
    if (sort === 'filename' || sort === 'filename-desc')
      return (
        filenameOrder.compare(left.filename, right.filename) *
        (sort === 'filename' ? 1 : -1)
      );
    const chronological = left.createdAt.localeCompare(right.createdAt);
    return sort === 'oldest' ? chronological : -chronological;
  });
}

export function GallerySortSelect({
  value,
  onChange,
  hasMore,
}: {
  value: GallerySort;
  onChange: (sort: GallerySort) => void;
  hasMore: boolean;
}) {
  return (
    <span className="inline-flex flex-col gap-1">
      <select
        aria-label={hasMore ? '排序已載入照片' : '照片排序'}
        title={hasMore ? '排序已載入照片' : '照片排序'}
        value={value}
        onChange={(event) => {
          const sort = event.currentTarget.value;
          for (const [, options] of sortGroups) {
            for (const [key] of options) if (key === sort) return onChange(key);
          }
        }}
        className="gallery-sort-select min-h-11 rounded-[10px] border border-[#0000001f] bg-white px-3 text-[15px] text-[#1a1b1b]"
      >
        {sortGroups.map(([label, options]) => (
          <optgroup key={label} label={label}>
            {options.map(([key, direction]) => (
              <option key={key} value={key}>
                {label}：{direction}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {hasMore && (
        <span className="whitespace-nowrap text-center text-xs leading-none text-[#6b6c6c]">
          僅排序已載入照片
        </span>
      )}
    </span>
  );
}
