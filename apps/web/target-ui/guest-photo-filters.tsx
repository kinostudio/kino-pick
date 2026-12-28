import { PrototypeSegment } from './prototype-segment';
export type PhotoFilter = 'all' | 'selected' | 'favorite' | 'recommended';

const labels: Record<PhotoFilter, string> = {
  all: '全部',
  selected: '已選',
  favorite: '收藏',
  recommended: '推薦',
};

export function matchesPhotoFilter(
  filter: PhotoFilter,
  photo: { selected: boolean; favorite: boolean; recommended: boolean },
) {
  return filter === 'all' || photo[filter];
}

/** A count of null means the Guest may not use that filter. */
export function GuestPhotoFilters({
  value,
  onChange,
  counts,
}: {
  value: PhotoFilter;
  onChange: (filter: PhotoFilter) => void;
  counts: Record<PhotoFilter, number | null>;
}) {
  return (
    <PrototypeSegment className="guest-filters" label="照片篩選" value={value}>
      {(Object.keys(labels) as PhotoFilter[]).map((filter) =>
        counts[filter] === null ? null : (
          <button
            key={filter}
            type="button"
            aria-pressed={value === filter}
            onClick={() => onChange(filter)}
          >
            {labels[filter]} <span>{counts[filter]}</span>
          </button>
        ),
      )}
    </PrototypeSegment>
  );
}
