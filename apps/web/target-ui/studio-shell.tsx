import { currentContentLink } from './content-links';
import {
  createContext,
  useContext,
  useId,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { StudioIcon, type StudioIconName } from './studio-icons';
import { OwnerDeliveryNotifications } from './delivery-notifications';
import { WorkspaceSwitcher } from './workspace-switcher';
import './sidebar-stability.css';

const workspaceNavItems = [
  { icon: 'projects', label: '專案', suffix: '', section: null },
  {
    icon: 'link',
    label: '分享連結',
    suffix: '/invites',
    section: 'invites',
  },
  {
    icon: 'history',
    label: '活動紀錄',
    suffix: '/history',
    section: 'history',
  },
  {
    icon: 'settings',
    label: '設定',
    suffix: '/settings',
    section: 'settings',
  },
] as const satisfies readonly {
  icon: StudioIconName;
  label: string;
  suffix: string;
  section: string | null;
}[];

const AlbumHeaderSlots = createContext<{
  menu: (element: HTMLDivElement | null) => void;
  notifications: (element: HTMLDivElement | null) => void;
} | null>(null);

export function StudioAlbumHeaderSlot({
  name,
}: {
  name: 'menu' | 'notifications';
}) {
  const slots = useContext(AlbumHeaderSlots);
  return <div ref={slots?.[name]} className={'studio-album-slot-' + name} />;
}

export function StudioShell({
  children,
  workspaceId,
  workspaceName,
  accountLabel = '管理員',
  signingOut,
  signOutError,
  onSignOut,
}: {
  children: ReactNode;
  workspaceId?: string | undefined;
  workspaceName?: string | undefined;
  accountLabel?: string | undefined;
  signingOut: boolean;
  signOutError: string | null;
  onSignOut: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const sidebarId = useId();
  const sidebarRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const media = window.matchMedia('(max-width: 860px)');
    const desktop = () => {
      if (!media.matches) setMenuOpen(false);
    };
    media.addEventListener('change', desktop);
    const opener = menuButtonRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = window.requestAnimationFrame(() =>
      closeButtonRef.current?.focus(),
    );
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        sidebarRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), summary',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first && last) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last && first) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => {
      media.removeEventListener('change', desktop);
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = previousOverflow;
      window.cancelAnimationFrame(frame);
      window.requestAnimationFrame(() => opener?.focus());
    };
  }, [menuOpen]);
  const inProject =
    window.location.pathname.startsWith('/dashboard/projects/') ||
    Boolean(currentContentLink());
  const inWorkspace = window.location.pathname.startsWith(
    '/dashboard/workspaces/',
  );
  const workspaceRoot = workspaceId
    ? '/dashboard/workspaces/' + workspaceId
    : null;
  const currentSection = window.location.pathname.split('/')[4];
  const [albumMenu, setAlbumMenu] = useState<HTMLDivElement | null>(null);
  const [albumNotifications, setAlbumNotifications] =
    useState<HTMLDivElement | null>(null);
  const menuButton = (
    <button
      type="button"
      className="studio-menu"
      ref={menuButtonRef}
      aria-label="切換工作台選單"
      aria-expanded={menuOpen}
      aria-controls={sidebarId}
      onClick={() => setMenuOpen((open) => !open)}
    >
      <StudioIcon name="menu" />
    </button>
  );
  const notifications = workspaceId && (
    <OwnerDeliveryNotifications workspaceId={workspaceId} />
  );

  return (
    <AlbumHeaderSlots.Provider
      value={{ menu: setAlbumMenu, notifications: setAlbumNotifications }}
    >
      <div className="studio-shell">
        <header className="studio-topbar" inert={menuOpen}>
          <div className="studio-topbar-path">
            {albumMenu ? createPortal(menuButton, albumMenu) : menuButton}
            <a href={workspaceRoot ?? '/dashboard?all=1'} title={workspaceName}>
              {workspaceName ?? '工作空間'}
            </a>
            <StudioIcon name="chevronRight" width={16} height={16} />
            <span>
              {window.location.pathname === '/dashboard/account'
                ? '帳號'
                : currentSection === 'history'
                  ? '活動紀錄'
                  : currentSection === 'settings'
                    ? '設定'
                    : currentSection === 'invites'
                      ? '分享連結'
                      : inProject
                        ? '專案相簿'
                        : inWorkspace
                          ? '專案'
                          : '總覽'}
            </span>
          </div>
          <div className="studio-topbar-actions">
            {albumNotifications
              ? createPortal(notifications, albumNotifications)
              : notifications}
          </div>
        </header>
        {menuOpen && (
          <div
            className="studio-sidebar-backdrop"
            aria-hidden="true"
            onClick={() => setMenuOpen(false)}
          />
        )}
        <aside
          ref={sidebarRef}
          className={'studio-sidebar' + (menuOpen ? ' is-open' : '')}
          id={sidebarId}
          role={menuOpen ? 'dialog' : undefined}
          aria-modal={menuOpen || undefined}
          aria-label="工作台導覽"
        >
          {menuOpen && (
            <button
              className="studio-sidebar-close"
              type="button"
              ref={closeButtonRef}
              onClick={() => setMenuOpen(false)}
              aria-label="關閉工作台選單"
            >
              <StudioIcon name="close" />
            </button>
          )}
          <WorkspaceSwitcher
            workspaceId={workspaceId}
            workspaceName={workspaceName}
          />
          <nav aria-label="主選單">
            {workspaceNavItems.map(({ icon, label, suffix, section }) => {
              const isCurrent = section
                ? currentSection === section
                : (inWorkspace && !currentSection) || inProject;
              const content = (
                <>
                  <StudioIcon name={icon} />
                  <span className="studio-nav-text">{label}</span>
                </>
              );
              return workspaceRoot ? (
                <a
                  key={label}
                  href={workspaceRoot + suffix}
                  aria-current={isCurrent ? 'page' : undefined}
                >
                  {content}
                </a>
              ) : (
                <span
                  key={label}
                  className="studio-nav-placeholder"
                  role="link"
                  aria-disabled="true"
                  aria-current={isCurrent ? 'page' : undefined}
                  aria-label={label + '，請先選擇工作空間'}
                >
                  {content}
                </span>
              );
            })}
          </nav>
          <div className="studio-sidebar-footer">
            <a
              className="studio-account-nav"
              href="/dashboard/account"
              title={accountLabel}
              aria-current={
                window.location.pathname === '/dashboard/account'
                  ? 'page'
                  : undefined
              }
            >
              <StudioIcon name="account" />
              <span>帳號</span>
            </a>
            <button type="button" disabled={signingOut} onClick={onSignOut}>
              <StudioIcon name="logout" />
              <span>{signingOut ? '登出中…' : '登出'}</span>
            </button>
            {signOutError && (
              <p
                role="alert"
                className="mt-2 px-2 text-xs leading-5 text-red-600"
              >
                {signOutError}
              </p>
            )}
          </div>
        </aside>
        <div className="studio-content" inert={menuOpen}>
          {children}
        </div>
      </div>
    </AlbumHeaderSlots.Provider>
  );
}
