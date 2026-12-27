import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { KinoLogo } from './kino-logo';
import { StudioIcon, type StudioIconName } from './studio-icons';
import { OwnerDeliveryNotifications } from './delivery-notifications';
import { WorkspaceSwitcher } from './workspace-switcher';
import './sidebar-stability.css';

const workspaceNavItems = [
  { icon: 'projects', label: '專案', suffix: '', section: null },
  {
    icon: 'invites',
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
    label: '處理設定',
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
  onSignOut,
}: {
  children: ReactNode;
  workspaceId?: string | undefined;
  workspaceName?: string | undefined;
  accountLabel?: string | undefined;
  signingOut: boolean;
  onSignOut: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const sidebarId = useId();
  const inProject = window.location.pathname.startsWith('/dashboard/projects/');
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
  const signOutButton = (
    <button type="button" disabled={signingOut} onClick={onSignOut}>
      <StudioIcon name="logout" width={16} height={16} />
      {signingOut ? '登出中…' : '登出'}
    </button>
  );

  return (
    <AlbumHeaderSlots.Provider
      value={{ menu: setAlbumMenu, notifications: setAlbumNotifications }}
    >
      <div className="studio-shell">
        <header className="studio-topbar">
          <div className="studio-topbar-path">
            {albumMenu ? createPortal(menuButton, albumMenu) : menuButton}
            <a href={workspaceRoot ?? '/dashboard?all=1'} title={workspaceName}>
              {workspaceName ?? '工作空間'}
            </a>
            <span>/</span>
            <span>
              {window.location.pathname === '/dashboard/account'
                ? '帳號'
                : currentSection === 'history'
                  ? '活動紀錄'
                  : currentSection === 'settings'
                    ? '處理設定'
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
        <aside
          className={'studio-sidebar' + (menuOpen ? ' is-open' : '')}
          id={sidebarId}
          aria-label="工作台導覽"
        >
          <a
            className="studio-brand"
            href="/dashboard"
            aria-label="Kino Pick 奇諾選圖"
          >
            <KinoLogo className="studio-brand-logo" />
            <span>
              <b>Kino Pick</b>
              <small>奇諾選圖</small>
            </span>
          </a>
          <WorkspaceSwitcher
            workspaceId={workspaceId}
            workspaceName={workspaceName}
          />
          <p className="studio-nav-label">工作空間</p>
          <nav>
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
                  aria-label={label + '，工作空間資訊就緒後可用'}
                >
                  {content}
                  <small aria-hidden="true" className="studio-nav-status">
                    載入中
                  </small>
                </span>
              );
            })}
            <a
              href="/dashboard/account"
              aria-current={
                window.location.pathname === '/dashboard/account'
                  ? 'page'
                  : undefined
              }
            >
              <StudioIcon name="account" />
              <span className="studio-nav-text">帳號</span>
            </a>
          </nav>
          <div className="studio-sidebar-footer">
            <div className="studio-profile">
              <div>
                <b>{accountLabel}</b>
                <small>帳號</small>
              </div>
            </div>
            <div className="studio-signout">{signOutButton}</div>
          </div>
        </aside>
        <div className="studio-content">{children}</div>
      </div>
    </AlbumHeaderSlots.Provider>
  );
}
