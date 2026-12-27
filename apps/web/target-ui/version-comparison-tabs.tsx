import type { CSSProperties, Ref } from 'react';
import type { CompareMode } from './version-comparison-canvas';

export type CompareChoice = 'off' | CompareMode;
const choices = [
  ['off', '不比對'],
  ['slider', '拖曳'],
  ['side', '並排'],
  ['overlay', '重疊'],
] as const;

function CompareIcon({ mode }: { mode: CompareChoice }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {(mode === 'off' || mode === 'slider') && (
        <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
      )}
      {mode === 'slider' && (
        <path d="M12 2.5v19M8.5 10l-2 2 2 2M15.5 10l2 2-2 2" />
      )}
      {mode === 'side' && (
        <>
          <rect x="2.5" y="6" width="8" height="12" rx="1.5" />
          <rect x="13.5" y="6" width="8" height="12" rx="1.5" />
        </>
      )}
      {mode === 'overlay' && (
        <>
          <rect x="3" y="4" width="12.5" height="12.5" rx="1.5" />
          <rect x="8.5" y="8.5" width="12.5" height="12.5" rx="1.5" />
        </>
      )}
    </svg>
  );
}
export function VersionComparisonTabs({
  value,
  onChange,
  testPrefix,
  entryTestId,
  entryRef,
}: {
  value: CompareChoice;
  onChange: (choice: CompareChoice) => void;
  testPrefix: string;
  entryTestId?: string;
  entryRef?: Ref<HTMLButtonElement>;
}) {
  const index = Math.max(
    0,
    choices.findIndex(([id]) => id === value),
  );
  return (
    <div className="kino-compare-mode">
      <h3>比對：{choices[index]?.[1]}</h3>
      <div
        role="group"
        aria-label="比對方式"
        className="kino-compare-tabs"
        style={{ '--compare-index': index } as CSSProperties}
      >
        {choices.map(([id, label]) => (
          <button
            key={id}
            type="button"
            ref={id === 'slider' ? entryRef : undefined}
            data-testid={
              id === 'slider' && value === 'off' && entryTestId
                ? entryTestId
                : testPrefix + id
            }
            aria-label={label}
            title={label}
            aria-pressed={value === id}
            onClick={() => onChange(id)}
          >
            <CompareIcon mode={id} />
          </button>
        ))}
      </div>
    </div>
  );
}
