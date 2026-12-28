import type { ReactNode, SVGProps } from 'react';

export type StudioIconName =
  | 'heart'
  | 'qr'
  | 'star'
  | 'comment'
  | 'info'
  | 'version'
  | 'home'
  | 'list'
  | 'refresh'
  | 'copy'
  | 'projects'
  | 'invites'
  | 'history'
  | 'settings'
  | 'account'
  | 'menu'
  | 'share'
  | 'upload'
  | 'download'
  | 'check'
  | 'image'
  | 'chevronDown'
  | 'close'
  | 'logout'
  | 'bell'
  | 'tag'
  | 'eye'
  | 'edit'
  | 'archive'
  | 'restore'
  | 'trash'
  | 'album'
  | 'wall'
  | 'big'
  | 'more'
  | 'chevronRight'
  | 'pin'
  | 'camera'
  | 'link'
  | 'lock';

export function StudioIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: StudioIconName }) {
  let shape: ReactNode;
  switch (name) {
    case 'version':
      shape = <path d="M4 8h12v12H4zM8 8V4h12v12h-4" />;
      break;
    case 'heart':
      shape = (
        <path d="M12 20C5 15.500 3.500 12 3.500 9A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 8.500 2c0 3-1.500 6.500-8.500 11z" />
      );
      break;
    case 'qr':
      shape = (
        <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2" />
      );
      break;
    case 'star':
      shape = (
        <path d="M12 4l2.5 5.2 5.5.7-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.7z" />
      );
      break;
    case 'comment':
      shape = <path d="M4 5h16v11H11l-5 4v-4H4z" />;
      break;
    case 'info':
      shape = (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5M12 7.6v.1" />
        </>
      );
      break;
    case 'tag':
      shape = (
        <>
          <path d="M3 3h7l11 11-7 7L3 10Z" />
          <circle cx="7" cy="7" r="1" />
        </>
      );
      break;
    case 'list':
      shape = <path d="M4 5h4v4H4zM4 15h4v4H4zM12 7h8M12 17h8" />;
      break;
    case 'refresh':
      shape = (
        <>
          <path d="M20 10a8 8 0 1 0-1 8M20 3v7h-7" />
        </>
      );
      break;
    case 'copy':
      shape = (
        <>
          <rect x="8" y="8" width="12" height="13" rx="2" />
          <path d="M16 8V3H3v13h5" />
        </>
      );
      break;
    case 'home':
      shape = (
        <>
          <path d="m3 10 9-7 9 7" />
          <path d="M5 9v12h14V9M9 21v-7h6v7" />
        </>
      );
      break;
    case 'projects':
      shape = <path d="M3 6h7l2 3h9v10H3z" />;
      break;
    case 'invites':
      shape = (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3.5 20c.5-3.1 2.5-5 5.5-5 2.3 0 4 .9 5 2.5M18 7v6m-3-3h6" />
        </>
      );
      break;
    case 'history':
      shape = (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7v5l3.5 2" />
        </>
      );
      break;
    case 'settings':
      shape = (
        <>
          <path d="M4 8h9M19 8h1M4 16h1M11 16h9" />
          <circle cx="16" cy="8" r="3" />
          <circle cx="8" cy="16" r="3" />
        </>
      );
      break;
    case 'account':
      shape = (
        <>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c1-4 4-6 8-6s7 2 8 6" />
        </>
      );
      break;
    case 'menu':
      shape = <path d="M4 7h16M4 12h16M4 17h16" />;
      break;
    case 'share':
      shape = (
        <path d="M15 5.500a2.500 2.500 0 1 0 5 0 2.500 2.500 0 1 0-5 0M4 12a2.500 2.500 0 1 0 5 0 2.500 2.500 0 1 0-5 0M15 18.500a2.500 2.500 0 1 0 5 0 2.500 2.500 0 1 0-5 0M8.700 10.800l6.600-4M8.700 13.200l6.600 4" />
      );
      break;
    case 'upload':
      shape = <path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" />;
      break;
    case 'download':
      shape = <path d="M12 4v12M7 11l5 5 5-5M4 20h16" />;
      break;
    case 'check':
      shape = <path d="M5 12.5l4.5 4.5L19 7.5" />;
      break;
    case 'image':
      shape = (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9" r="1.5" />
          <path d="m21 15-5-5L5 20" />
        </>
      );
      break;
    case 'chevronDown':
      shape = <path d="M5 9l7 7 7-7" />;
      break;
    case 'close':
      shape = <path d="M6 6l12 12M18 6L6 18" />;
      break;
    case 'logout':
      shape = (
        <>
          <path d="M10 17l5-5-5-5m5 5H3" />
          <path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7" />
        </>
      );
      break;
    case 'bell':
      shape = <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4" />;
      break;
    case 'edit':
      shape = (
        <>
          <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z" />
          <path d="m13.5 6.5 4 4" />
        </>
      );
      break;
    case 'archive':
      shape = (
        <>
          <rect x="3" y="4" width="18" height="4" rx="1" />
          <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
          <path d="M10 12h4" />
        </>
      );
      break;
    case 'restore':
      shape = (
        <>
          <path d="M3 12a9 9 0 1 0 3-6.7" />
          <path d="M3 4v5h5" />
        </>
      );
      break;
    case 'trash':
      shape = <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />;
      break;
    case 'album':
      shape = (
        <>
          <rect x="7" y="3" width="14" height="14" rx="2" />
          <path d="M17 21H5a2 2 0 0 1-2-2V7" />
          <path d="m21 13-4-4-6 6" />
        </>
      );
      break;
    case 'lock':
      shape = (
        <>
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </>
      );
      break;
    case 'eye':
      shape = (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      );
      break;
    case 'wall':
      shape = <path d="M4 4h7v10H4zM4 17h7v3H4zM14 4h6v4h-6zM14 11h6v9h-6z" />;
      break;
    case 'big':
      shape = <path d="M4 5h16v14H4z" />;
      break;
    case 'more':
      shape = <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.4" />;
      break;
    case 'chevronRight':
      shape = <path d="M9 5l7 7-7 7" />;
      break;
    case 'pin':
      shape = <path d="M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6" />;
      break;
    case 'camera':
      shape = (
        <>
          <path d="M3 7h5l2-3h4l2 3h5v13H3z" />
          <circle cx="12" cy="13" r="4" />
        </>
      );
      break;
    case 'link':
      shape = (
        <path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1" />
      );
      break;
  }

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {shape}
    </svg>
  );
}
