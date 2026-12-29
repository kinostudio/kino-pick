import { PrototypeSegment } from './prototype-segment';
import { guestShareUrl } from './guest-link';
import { ShareQrCode } from './share-qr';
import { StudioIcon } from './studio-icons';
import { appendGuestLinkPassword } from './guest-link';
import { displayReference } from './display-reference';
import {
  scopedInvitePermissionAvailable,
  supplementalInvitePermissionAvailable,
} from './invite-permission-availability';
import {
  useEffect,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { z } from 'zod';
import {
  albumSchema,
  projectSchema,
  workspaceSchema,
  type Album,
} from '@kino-pic/contracts';
import { Button } from '@kino-pic/ui';
import {
  createInviteSchema,
  invitePickRangeSchema,
  createdInviteSchema,
  inviteCapabilitiesSchema,
  inviteCreationResponseSchema,
} from '../../../packages/contracts/src/invites';
import {
  guestPasswordSchema,
  guestPermissionsSchema,
  type GuestPermission,
} from '../../../packages/contracts/src/guest-access';
import { AlbumSelectionPolicyConfiguration } from './selection-policy-configuration';

const albumPageSchema = z
  .object({
    workspace: workspaceSchema,
    project: projectSchema,
    albums: z.array(albumSchema).max(24),
    nextCursor: z.string().nullable(),
  })
  .strict();

const permissionsDefault: z.infer<typeof guestPermissionsSchema> = {
  can_view: true,
  can_download_preview: false,
  can_download_original: false,
  can_select: false,
  can_rate: false,
  can_favorite: false,
  can_tag: false,
  can_annotate: false,
  can_comment: false,
  can_submit: false,
  can_view_own_history: false,
  can_compare_versions: false,
};

function initialInvitePermissions(
  capability: z.infer<typeof inviteCapabilitiesSchema> | null,
) {
  const permissions = { ...permissionsDefault };
  for (const permission of [
    'can_favorite',
    'can_annotate',
    'can_comment',
    'can_compare_versions',
  ] as const) {
    permissions[permission] =
      scopedInvitePermissionAvailable(capability, permission) &&
      supplementalInvitePermissionAvailable(capability, permission);
  }
  return permissions;
}

const permissionLabels: Record<GuestPermission, string> = {
  can_view: '查看相簿',
  can_download_preview: '下載預覽',
  can_download_original: '下載原圖',
  can_select: '挑片',
  can_rate: '星等',
  can_favorite: '收藏',
  can_tag: '標籤',
  can_annotate: '註記',
  can_comment: '留言',
  can_submit: '提交挑片',
  can_view_own_history: '查看自己的操作歷史',
  can_compare_versions: '比較版本',
};

const basicPermissionNames = [
  'can_download_preview',
  'can_download_original',
  'can_select',
  'can_submit',
] as const satisfies readonly GuestPermission[];

const advancedPermissionNames = [
  'can_rate',
  'can_favorite',
  'can_tag',
  'can_annotate',
  'can_comment',
  'can_view_own_history',
  'can_compare_versions',
] as const satisfies readonly GuestPermission[];

const accessModes = [
  { value: 'generated_password', label: '5 位數字' },
  { value: 'custom_password', label: '自訂' },
  { value: 'link_only', label: '不設密碼' },
] as const;

const apiErrorSchema = z
  .object({ error: z.object({ code: z.string() }).strict() })
  .strict();

const dayMilliseconds = 24 * 60 * 60 * 1000;
const createdInviteModeSchema = z.enum([
  'link_only',
  'generated_password',
  'custom_password',
]);

type AccessMode = z.infer<typeof createdInviteModeSchema>;
type AlbumPage = {
  cursor: string | undefined;
  workspaceId: string;
  albums: Album[];
  nextCursor: string | null;
  projectStatus: z.infer<typeof projectSchema>['status'];
};
type InvitePayload = z.infer<typeof createInviteSchema>;
type SelectedAlbum = { id: string; name: string; linkId?: number | undefined };
type IntentSnapshot = {
  workspaceId: string;
  requestId: string;
  body: string;
  payload: InvitePayload;
  albums: SelectedAlbum[];
  uncertain: boolean;
  activations: Array<{
    id: string;
    workspaceId: string;
    expectedRevision: number;
    requestId: string;
  }>;
};
type ResolvedInvite = {
  invite: z.infer<typeof createdInviteSchema>;
  requestId: string;
  accessMode: AccessMode;
  albums: SelectedAlbum[];
  secretAvailable: boolean;
  shareUrls: string[];
  generatedPassword: string | null;
  sharePassword: string | null;
};

function localDateTimeInput(milliseconds: number): string {
  const date = new Date(milliseconds);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

function localDateInput(milliseconds: number): string {
  return localDateTimeInput(milliseconds).slice(0, 10);
}

function parseLocalDateTimeInput(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value);
  const milliseconds = date.getTime();
  if (
    !Number.isFinite(milliseconds) ||
    localDateTimeInput(milliseconds) !== value
  )
    return null;
  return milliseconds;
}

function parseLocalDateInput(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return parseLocalDateTimeInput(value + 'T23:59');
}

function definitiveFailureMessage(status: number, code: string): string {
  if (code === 'INVITE_ISSUANCE_DISABLED')
    return '目前尚未開放建立新邀請；請稍後重新載入可用狀態。';
  if (code === 'OWNER_REQUIRED' || status === 401)
    return '登入已失效，請重新登入後再建立邀請。';
  if (code === 'NOT_FOUND')
    return '找不到此專案或邀請範圍，請返回專案頁重新確認。';
  if (code === 'INVALID_INVITE_SCOPE')
    return '所選相簿已不可用，請重新載入相簿並調整範圍。';
  if (code === 'INVITE_EXPIRED')
    return '到期時間已過，請調整到期時間後再送出。';
  if (code === 'INVITE_LIMIT_REACHED')
    return '此專案已達邀請紀錄上限，請聯絡管理者檢查容量與保留政策。';
  if (code === 'REQUEST_ID_CONFLICT')
    return '此操作編號與其他內容衝突；請確認狀態後再明確開始新邀請。';
  if (status === 403) return '目前帳號無權建立此邀請。';
  if (status === 400) return '邀請資料未通過檢查，請修正表單後再送出。';
  return '邀請資料未被接受，請確認表單和專案狀態後再試。';
}

function validateAlbumPage(
  input: unknown,
  projectId: string,
): z.infer<typeof albumPageSchema> {
  const page = albumPageSchema.parse(input);
  if (
    page.project.id !== projectId ||
    page.project.workspaceId !== page.workspace.id ||
    page.albums.some(
      (album) =>
        album.projectId !== projectId ||
        album.workspaceId !== page.workspace.id,
    )
  )
    throw new Error('ALBUM_PAGE_SCOPE_MISMATCH');
  return page;
}

async function loadAlbumPage(
  projectId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<AlbumPage> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const response = await fetch(
    `/api/v1/projects/${encodeURIComponent(projectId)}/albums${query}`,
    {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error('ALBUMS_UNAVAILABLE');
  const page = validateAlbumPage(body, projectId);
  return {
    cursor,
    workspaceId: page.workspace.id,
    albums: page.albums,
    nextCursor: page.nextCursor,
    projectStatus: page.project.status,
  };
}

function CopySecret({
  value,
  label,
  iconOnly = false,
}: {
  value: string;
  label: string;
  iconOnly?: boolean;
}) {
  const generatedId = useId().replaceAll(':', '');
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);

  async function copy() {
    setCopied(false);
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error('CLIPBOARD_UNAVAILABLE');
      await navigator.clipboard.writeText(value);
      setManual(false);
      setCopied(true);
    } catch {
      setManual(true);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }

  return (
    <div className={iconOnly ? 'share-invite-copy-icon' : 'mt-2 min-w-0'}>
      <Button
        type="button"
        variant="outline"
        aria-label={`複製${label}`}
        title={`複製${label}`}
        onClick={() => void copy()}
      >
        <StudioIcon name="copy" width={20} height={20} aria-hidden="true" />
        {!iconOnly && `複製${label}`}
      </Button>
      {copied && (
        <span
          className="share-invite-copy-status text-sm text-green-800"
          role="status"
        >
          已複製
        </span>
      )}
      {manual && (
        <div className="share-invite-copy-fallback mt-2 min-w-0">
          <label
            className="block text-sm"
            htmlFor={`manual-copy-${generatedId}`}
          >
            請選取下方內容後按 Ctrl+C：
          </label>
          <input
            ref={inputRef}
            id={`manual-copy-${generatedId}`}
            className="mt-1 block w-full min-w-0 rounded border border-stone-300 p-2 text-xs"
            type="text"
            value={value}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );
}

export type InviteShareRequest = {
  sequence: number;
  album: Pick<
    Album,
    | 'id'
    | 'name'
    | 'projectId'
    | 'workspaceId'
    | 'state'
    | 'linkId'
    | 'revision'
  >;
};

type InviteCreateProps = {
  projectId: string;
  onCreated?: () => void;
  onClose?: () => void;
  onBusyChange?: (busy: boolean) => void;
  shareRequest?: InviteShareRequest | null;
};

export function InviteCreate(props: InviteCreateProps) {
  return <InviteCreateForm key={props.projectId} {...props} />;
}

function InviteCreateForm({
  projectId,
  onCreated,
  onClose,
  onBusyChange,
  shareRequest,
}: InviteCreateProps) {
  const [includePasswordInLink, setIncludePasswordInLink] = useState(false);
  const projectIdValid = z.uuid().safeParse(projectId).success;
  const [capability, setCapability] = useState<z.infer<
    typeof inviteCapabilitiesSchema
  > | null>(null);
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [capabilityError, setCapabilityError] = useState('');
  const [albumPages, setAlbumPages] = useState<AlbumPage[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [albumsLoading, setAlbumsLoading] = useState(true);
  const [albumError, setAlbumError] = useState('');
  const [selectedAlbumIds, setSelectedAlbumIds] = useState<string[]>([]);
  const [shareAlbumSnapshot, setShareAlbumSnapshot] = useState<
    InviteShareRequest['album'] | null
  >(null);
  const [selectionPoliciesOpen, setSelectionPoliciesOpen] = useState(false);
  const [selectionPoliciesMounted, setSelectionPoliciesMounted] =
    useState(false);
  const [scopeMode, setScopeMode] = useState<'one' | 'pick' | 'project'>(
    'pick',
  );
  const [pickMinimum, setPickMinimum] = useState('0');
  const [pickMaximum, setPickMaximum] = useState('0');
  const singleAlbum = scopeMode === 'one' && shareAlbumSnapshot !== null;
  const parsedRange = invitePickRangeSchema.safeParse({
    minimum: /^\d+$/.test(pickMinimum) ? Number(pickMinimum) : NaN,
    maximum: /^\d+$/.test(pickMaximum) ? Number(pickMaximum) : NaN,
  });
  const pickingEnabled = parsedRange.success && parsedRange.data.maximum > 0;
  const [shareNotice, setShareNotice] = useState('');
  const handledShareSequence = useRef<number | null>(null);
  const [clientLabel, setClientLabel] = useState('');
  const [mode, setMode] = useState<AccessMode>('generated_password');
  const [permissions, setPermissions] = useState({ ...permissionsDefault });
  const advancedPermissionsRef = useRef<HTMLDetailsElement>(null);
  const [customPassword, setCustomPassword] = useState('');
  const [expiryPreset, setExpiryPreset] = useState('14');
  const [expiryInput, setExpiryInput] = useState('');
  const [clock, setClock] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [selectionPolicyPendingIds, setSelectionPolicyPendingIds] = useState<
    Set<string>
  >(() => new Set());
  const selectionPolicyPendingRef = useRef(new Set<string>());
  const [inheritExpiry, setInheritExpiry] = useState(false);
  const inheritByRequestRef = useRef(new Map<string, boolean>());
  const [pendingIntent, setPendingIntent] = useState<IntentSnapshot | null>(
    null,
  );
  const pendingIntentRef = useRef<IntentSnapshot | null>(null);
  const [resolved, setResolved] = useState<ResolvedInvite | null>(null);
  const resolvedRef = useRef<ResolvedInvite | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  function updateBusy(nextBusy: boolean) {
    busyRef.current = nextBusy;
    setBusy(nextBusy);
    onBusyChange?.(nextBusy || selectionPolicyPendingRef.current.size > 0);
  }

  const updateSelectionPolicyPending = useCallback(
    (albumId: string, pending: boolean) => {
      const current = selectionPolicyPendingRef.current;
      if (current.has(albumId) === pending) return;
      const next = new Set(current);
      if (pending) next.add(albumId);
      else next.delete(albumId);
      selectionPolicyPendingRef.current = next;
      setSelectionPolicyPendingIds(next);
      onBusyChange?.(busyRef.current || next.size > 0);
    },
    [onBusyChange],
  );

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void fetch('/api/v1/invites/capabilities', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error('CAPABILITIES_UNAVAILABLE');
        const parsed = inviteCapabilitiesSchema.parse(body);
        if (active) {
          setCapability(parsed);
          setPermissions(initialInvitePermissions(parsed));
          if (parsed.validationScope && !parsed.validationScope.passwordModes)
            setMode('link_only');
          setCapabilityError('');
        }
      })
      .catch(() => {
        if (active) {
          setCapability(null);
          setCapabilityError('目前無法確認邀請功能是否可用。');
        }
      })
      .finally(() => {
        if (active) setCapabilityLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    if (!projectIdValid) return;
    void loadAlbumPage(projectId, undefined, controller.signal)
      .then((page) => {
        if (active) {
          setAlbumPages([page]);
          setAlbumError('');
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setAlbumPages([]);
          setAlbumError(
            reason instanceof Error &&
              reason.message === 'ALBUM_PAGE_SCOPE_MISMATCH'
              ? '相簿回應的專案範圍不符，已停止載入。'
              : '目前無法載入專案相簿，請重試。',
          );
        }
      })
      .finally(() => {
        if (active) setAlbumsLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [projectId, projectIdValid]);

  useEffect(() => {
    let active = true;
    const initial = window.setTimeout(() => {
      if (!active) return;
      const now = Date.now();
      setClock(now);
      setExpiryInput(localDateInput(now + 14 * dayMilliseconds));
    }, 0);
    const interval = window.setInterval(() => {
      if (active) setClock(Date.now());
    }, 60_000);
    return () => {
      active = false;
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!pendingIntentRef.current && !resolvedRef.current?.secretAvailable)
        return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, []);

  const currentPage = albumPages[pageIndex] ?? null;
  const activeAlbums =
    currentPage?.albums.filter((album) =>
      ['draft', 'active'].includes(album.state),
    ) ?? [];
  const projectStatus = albumPages[0]?.projectStatus ?? null;
  const parentUnavailable =
    projectStatus === null ||
    ['archived', 'deleting', 'deleted'].includes(projectStatus);
  const albumNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const page of albumPages) {
      for (const album of page.albums) names.set(album.id, album.name);
    }
    if (shareAlbumSnapshot)
      names.set(shareAlbumSnapshot.id, shareAlbumSnapshot.name);
    return names;
  }, [albumPages, shareAlbumSnapshot]);
  const selectionPolicyAlbums = selectedAlbumIds.map((id) => ({
    id,
    name: albumNames.get(id) ?? id,
  }));
  const selectedCount = selectedAlbumIds.length;
  const formLocked =
    busy ||
    pendingIntent !== null ||
    resolved !== null ||
    selectionPolicyPendingIds.size > 0;
  useEffect(() => {
    if (!shareRequest || handledShareSequence.current === shareRequest.sequence)
      return;
    if (albumsLoading && albumPages.length === 0 && !albumError) return;
    const request = shareRequest;
    const frame = window.requestAnimationFrame(() => {
      if (handledShareSequence.current === request.sequence) return;
      handledShareSequence.current = request.sequence;
      const album = request.album;
      const firstPage = albumPages[0];
      const currentAlbum = albumPages
        .flatMap((page) => page.albums)
        .find((item) => item.id === album.id);
      if (
        !firstPage ||
        albumError ||
        !z.uuid().safeParse(album.id).success ||
        !z.uuid().safeParse(album.workspaceId).success ||
        album.projectId.toLowerCase() !== projectId.toLowerCase() ||
        album.workspaceId.toLowerCase() !==
          firstPage.workspaceId.toLowerCase() ||
        !['draft', 'active'].includes((currentAlbum ?? album).state) ||
        ['archived', 'deleting', 'deleted'].includes(firstPage.projectStatus)
      ) {
        setShareNotice(
          '無法確認此相簿仍屬於目前專案且可分享；原表單內容已保留，請重新整理專案後再試。',
        );
        return;
      }
      if (busyRef.current || pendingIntentRef.current || resolvedRef.current) {
        const pending = pendingIntentRef.current !== null || busyRef.current;
        const hasOneTimeSecret = resolvedRef.current?.secretAvailable === true;
        setShareNotice(
          pending
            ? '已有一筆邀請操作尚未確認。原操作與表單已保留，授權範圍沒有更動；請先重試同一邀請或查詢建立結果。'
            : hasOneTimeSecret
              ? '一次性分享資料仍在畫面上。原結果、憑證與授權範圍已保留；請先複製並安全傳送，再明確開始另一筆邀請。'
              : '目前已有邀請建立結果。原結果與表單已保留，授權範圍沒有更動；請先處理目前結果，再開始另一筆邀請。',
        );
        return;
      }
      const albumName = currentAlbum?.name ?? album.name;
      setPickMinimum('0');
      setPickMaximum('0');
      setScopeMode('one');
      setSelectedAlbumIds([album.id]);
      setShareAlbumSnapshot({
        ...album,
        ...currentAlbum,
        name: albumName,
      });
      setShareNotice(
        '已預選「' +
          albumName +
          '」；送出時仍會由伺服器確認相簿狀態與授權範圍。',
      );
      setError('');
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    albumError,
    albumPages,
    albumsLoading,
    projectId,
    selectedAlbumIds,
    shareRequest,
  ]);
  const validationScope = capability?.validationScope;
  const validationPermission = (permission: string) =>
    scopedInvitePermissionAvailable(capability, permission);
  const projectAlbumIds = albumPages.flatMap((page) =>
    page.albums
      .filter((album) => ['draft', 'active'].includes(album.state))
      .map((album) => album.id),
  );
  const fullScopeAvailable =
    !validationScope &&
    albumPages.length > 0 &&
    albumPages.at(-1)?.nextCursor === null &&
    projectAlbumIds.length > 0 &&
    projectAlbumIds.length <= (capability?.maxAlbums ?? 24);
  const effectivePermissions = singleAlbum
    ? { ...permissions, can_select: pickingEnabled, can_submit: pickingEnabled }
    : permissions;
  const rangeAvailable =
    capability?.selectionEnabled === true &&
    validationPermission('can_select') &&
    validationPermission('can_submit');
  const canCreate =
    !formLocked &&
    (!singleAlbum ||
      (parsedRange.success && (!pickingEnabled || rangeAvailable))) &&
    (!validationScope ||
      ((validationScope.managedAlbums ||
        projectId === validationScope.projectId) &&
        selectedAlbumIds.length === 1 &&
        (validationScope.managedAlbums ||
          selectedAlbumIds[0] === validationScope.albumId) &&
        (mode === 'link_only' || validationScope.passwordModes === true) &&
        Object.entries(effectivePermissions).every(
          ([name, value]) => !value || validationPermission(name),
        ))) &&
    capability?.issuanceEnabled === true &&
    capability.exchangeEnabled === true &&
    !capabilityLoading &&
    !capabilityError &&
    projectIdValid &&
    !parentUnavailable &&
    !albumsLoading &&
    !albumError &&
    selectedCount > 0 &&
    selectedCount <= (capability?.maxAlbums ?? 24) &&
    (mode !== 'custom_password' ||
      guestPasswordSchema.safeParse(customPassword).success) &&
    (() => {
      const expiry = parseLocalDateInput(expiryInput);
      const now = clock;
      if (now === null) return false;
      return (
        expiry !== null &&
        expiry > now &&
        expiry <= now + (capability?.maxExpiryDays ?? 365) * dayMilliseconds
      );
    })();

  async function loadNextPage() {
    if (!currentPage?.nextCursor || albumsLoading || formLocked) return;
    if (albumPages[pageIndex + 1]) {
      setPageIndex((index) => index + 1);
      return;
    }
    setAlbumsLoading(true);
    setAlbumError('');
    try {
      const page = await loadAlbumPage(projectId, currentPage.nextCursor);
      setAlbumPages((existing) => {
        if (existing[pageIndex + 1]) return existing;
        return [...existing, page];
      });
      setPageIndex((index) => index + 1);
    } catch (reason) {
      setAlbumError(
        reason instanceof Error &&
          reason.message === 'ALBUM_PAGE_SCOPE_MISMATCH'
          ? '相簿回應的專案範圍不符，已停止載入。'
          : '目前無法載入下一頁相簿，請重試。',
      );
    } finally {
      setAlbumsLoading(false);
    }
  }

  async function retryAlbumPage() {
    if (albumsLoading || formLocked) return;
    setAlbumsLoading(true);
    setAlbumError('');
    try {
      const page = await loadAlbumPage(projectId, currentPage?.cursor);
      setAlbumPages((existing) => {
        const next = [...existing];
        next[pageIndex] = page;
        return next;
      });
    } catch (reason) {
      setAlbumError(
        reason instanceof Error &&
          reason.message === 'ALBUM_PAGE_SCOPE_MISMATCH'
          ? '相簿回應的專案範圍不符，已停止載入。'
          : '目前無法載入相簿，請重試。',
      );
    } finally {
      setAlbumsLoading(false);
    }
  }

  function setPending(intent: IntentSnapshot | null) {
    pendingIntentRef.current = intent;
    setPendingIntent(intent);
  }

  function markUncertain(requestId: string) {
    const current = pendingIntentRef.current;
    if (!current || current.requestId !== requestId || current.uncertain)
      return;
    setPending({ ...current, uncertain: true });
  }

  function setResolvedInvite(value: ResolvedInvite | null) {
    resolvedRef.current = value;
    setResolved(value);
  }

  function finishWithResult(
    body: unknown,
    intent: IntentSnapshot,
    recoveryOnly: boolean,
  ): boolean {
    const parsed = inviteCreationResponseSchema.safeParse(body);
    if (!parsed.success) return false;
    const result = parsed.data;
    if (
      result.invite.projectId !== projectId ||
      result.invite.workspaceId !== intent.workspaceId ||
      (recoveryOnly && result.secretAvailable)
    )
      return false;
    if (result.secretAvailable) {
      const expectsGeneratedPassword =
        intent.payload.accessMode === 'generated_password';
      if (expectsGeneratedPassword !== (result.generatedPassword !== null))
        return false;
    }
    const shareUrls = result.secretAvailable
      ? intent.albums.map((album) =>
          guestShareUrl(window.location.origin, album, result.token!),
        )
      : [];
    const resolvedValue: ResolvedInvite = {
      invite: result.invite,
      requestId: intent.requestId,
      accessMode: intent.payload.accessMode,
      albums: intent.albums,
      secretAvailable: result.secretAvailable,
      shareUrls,
      generatedPassword: result.secretAvailable
        ? result.generatedPassword
        : null,
      sharePassword: result.secretAvailable
        ? (result.generatedPassword ?? intent.payload.password ?? null)
        : null,
    };
    setPending(null);
    setIncludePasswordInLink(resolvedValue.sharePassword !== null);
    setResolvedInvite(resolvedValue);
    setCustomPassword('');
    setError('');
    setMessage('邀請建立結果已確認。');
    if (inheritByRequestRef.current.get(intent.requestId))
      void recordInheritExpiry(result.invite.inviteId);
    onCreated?.();
    return true;
  }

  // G2-02: an inherit-mode link follows album retention instead of delaying
  // cleanup. If recording fails the link is treated as a custom expiry, which
  // is the conservative default (it keeps the album out of cleanup).
  async function recordInheritExpiry(inviteId: string) {
    try {
      const response = await fetch(
        '/api/v1/invites/' + encodeURIComponent(inviteId) + '/expiry-mode',
        {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ mode: 'inherit' }),
        },
      );
      if (!response.ok) throw new Error('EXPIRY_MODE_NOT_RECORDED');
      setMessage('邀請建立結果已確認；期限跟隨相簿保留設定。');
    } catch {
      setMessage(
        '邀請已建立，但「跟隨相簿期限」未記錄成功，將視為自訂期限處理。',
      );
    }
  }

  async function sendIntent(intent: IntentSnapshot) {
    if (
      busyRef.current ||
      pendingIntentRef.current?.requestId !== intent.requestId
    )
      return;
    updateBusy(true);
    setError('');
    setMessage('正在送出同一筆邀請操作…');
    try {
      // Creating the link is the explicit consent; opening the form is read-only.
      // Keep activation command IDs in the same recoverable intent on retry.
      for (const activation of intent.activations) {
        const response = await fetch(
          '/api/v1/albums/' + encodeURIComponent(activation.id) + '/activate',
          {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              requestId: activation.requestId,
              expectedRevision: activation.expectedRevision,
              confirmActivate: true,
            }),
          },
        );
        if (!response.ok) {
          if (
            response.status >= 400 &&
            response.status < 500 &&
            !intent.uncertain
          ) {
            setPending(null);
            setError('相簿狀態已變更或無法分享，請重新整理相簿後再試。');
            setMessage('');
            return;
          }
          throw new Error('ALBUM_ACTIVATION_UNCONFIRMED');
        }
        const data = z
          .object({ album: albumSchema })
          .strict()
          .parse(await response.json()).album;
        if (
          data.id !== activation.id ||
          data.projectId !== projectId ||
          data.workspaceId !== activation.workspaceId ||
          data.state !== 'active' ||
          data.revision !== activation.expectedRevision + 1
        )
          throw new Error('ALBUM_ACTIVATION_SCOPE_MISMATCH');
        setAlbumPages((pages) =>
          pages.map((page) => ({
            ...page,
            albums: page.albums.map((album) =>
              album.id === data.id ? data : album,
            ),
          })),
        );
        setShareAlbumSnapshot((current) =>
          current?.id === data.id ? data : current,
        );
        window.dispatchEvent(new Event('kino-pic:refresh'));
      }

      const response = await fetch(
        `/api/v1/projects/${encodeURIComponent(projectId)}/invites`,
        {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: intent.body,
        },
      );
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const apiError = apiErrorSchema.safeParse(body);
        const code = apiError.success ? apiError.data.error.code : '';
        const knownRejection =
          (response.status >= 400 && response.status < 500) ||
          code === 'INVITE_ISSUANCE_DISABLED';
        const priorUnknown =
          pendingIntentRef.current?.requestId === intent.requestId &&
          pendingIntentRef.current.uncertain;
        if (knownRejection && !priorUnknown) {
          setPending(null);
          setError(definitiveFailureMessage(response.status, code));
          setMessage('');
          return;
        }
        markUncertain(intent.requestId);
        setError(
          knownRejection
            ? '這次重試未通過，但先前結果仍未確認。原操作已保留；請查詢建立結果或重試同一邀請。'
            : '建立結果尚未確認。請重試同一邀請，或查詢建立結果；請勿另建新邀請。',
        );
        setMessage('');
        return;
      }
      if (!finishWithResult(body, intent, false)) {
        markUncertain(intent.requestId);
        setError('伺服器回應無法核對；請使用相同操作重試或查詢建立結果。');
        setMessage('');
      }
    } catch {
      markUncertain(intent.requestId);
      setError(
        '建立結果尚未確認。請重試同一邀請，或查詢建立結果；請勿另建新邀請。',
      );
      setMessage('');
    } finally {
      updateBusy(false);
    }
  }

  async function recoverIntent() {
    const intent = pendingIntentRef.current;
    if (!intent || busyRef.current) return;
    updateBusy(true);
    setError('');
    setMessage('正在查詢此操作的已提交紀錄…');
    try {
      const response = await fetch(
        `/api/v1/invites/creation/${encodeURIComponent(intent.requestId)}`,
        {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        },
      );
      const body: unknown = await response.json().catch(() => null);
      if (response.ok) {
        if (!finishWithResult(body, intent, true)) {
          markUncertain(intent.requestId);
          setError(
            '建立結果無法核對；仍保留原操作，請稍後重試查詢或送出同一邀請。',
          );
          setMessage('');
        }
        return;
      }
      markUncertain(intent.requestId);
      setError(
        response.status === 404
          ? '目前查無已提交紀錄；原操作仍保留，請重試同一邀請，不要建立新邀請。'
          : '目前無法查詢建立結果；原操作仍保留，請稍後重試。',
      );
      setMessage('');
    } catch {
      markUncertain(intent.requestId);
      setError('目前無法查詢建立結果；原操作仍保留，請稍後重試。');
      setMessage('');
    } finally {
      updateBusy(false);
    }
  }

  function toggleAlbum(albumId: string, checked: boolean) {
    if (
      checked &&
      !selectedAlbumIds.includes(albumId) &&
      selectedAlbumIds.length >= (capability?.maxAlbums ?? 24)
    ) {
      setError(`最多可選 ${capability?.maxAlbums ?? 24} 個相簿。`);
      return;
    }
    setError('');
    setShareNotice('');
    setSelectedAlbumIds((current) => {
      if (checked) {
        if (current.includes(albumId)) return current;
        return [...current, albumId];
      }
      return current.filter((id) => id !== albumId);
    });
    if (!checked && shareAlbumSnapshot?.id === albumId)
      setShareAlbumSnapshot(null);
  }

  function changePermission(permission: GuestPermission, checked: boolean) {
    setPermissions((current) => ({ ...current, [permission]: checked }));
  }

  function setModeValue(value: string) {
    const parsed = createdInviteModeSchema.safeParse(value);
    if (parsed.success) setMode(parsed.data);
  }

  function resetForAnotherInvite() {
    setPending(null);
    setResolvedInvite(null);
    setError('');
    setMessage('');
    setMode(
      capability?.validationScope && !capability.validationScope.passwordModes
        ? 'link_only'
        : 'generated_password',
    );
    setPickMinimum('0');
    setPickMaximum('0');
    setPermissions(initialInvitePermissions(capability));
    if (advancedPermissionsRef.current)
      advancedPermissionsRef.current.open = false;
    setCustomPassword('');
    setClientLabel('');
    setSelectedAlbumIds([]);
    setScopeMode('pick');
    setShareAlbumSnapshot(null);
    setShareNotice('');
    setExpiryPreset('14');
    setExpiryInput(localDateInput(Date.now() + 14 * dayMilliseconds));
    setInheritExpiry(false);
    setPageIndex(0);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate || busy || pendingIntentRef.current || resolvedRef.current)
      return;
    const expiry = parseLocalDateInput(expiryInput);
    const now = Date.now();
    if (
      expiry === null ||
      expiry <= now ||
      expiry > now + (capability?.maxExpiryDays ?? 365) * dayMilliseconds
    ) {
      setError('到期時間須為未來時間，且不可超過 365 天。');
      return;
    }
    const albumIds = [...selectedAlbumIds];
    if (albumIds.some((id) => !albumNames.has(id))) {
      setError('已選相簿資料不完整，請重新載入相簿後再送出。');
      return;
    }
    const candidate = {
      requestId: crypto.randomUUID(),
      albumIds,
      accessMode: mode,
      ...(clientLabel.trim() ? { clientLabel: clientLabel.trim() } : {}),
      ...(mode === 'custom_password' ? { password: customPassword } : {}),
      ...(singleAlbum && parsedRange.success
        ? { pickRange: parsedRange.data }
        : {}),
      permissions: { ...effectivePermissions, can_view: true },
      expiresAt: new Date(expiry).toISOString(),
      maxUses: null,
    };
    const parsed = createInviteSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(
        mode === 'custom_password' &&
          !guestPasswordSchema.safeParse(customPassword).success
          ? '自訂密碼需為 12–256 個 UTF-16 單位、有效 Unicode，且 UTF-8 不超過 1024 位元組；空白會完整保留。'
          : '邀請資料未通過檢查，請確認相簿、權限與期限。',
      );
      return;
    }
    inheritByRequestRef.current.set(parsed.data.requestId, inheritExpiry);
    const selectedAlbums = albumIds.map(
      (id) =>
        albumPages
          .flatMap((page) => page.albums)
          .find((album) => album.id === id) ??
        (shareAlbumSnapshot?.id === id ? shareAlbumSnapshot : undefined),
    );
    if (
      selectedAlbums.some(
        (album) => !album || !['draft', 'active'].includes(album.state),
      )
    ) {
      setError('相簿狀態已變更，請重新整理後再試。');
      return;
    }
    const workspaceId = albumPages[0]?.workspaceId;
    if (!workspaceId) return;
    const intent: IntentSnapshot = {
      workspaceId,
      activations: selectedAlbums.flatMap((album) =>
        album?.state === 'draft'
          ? [
              {
                id: album.id,
                workspaceId: album.workspaceId,
                expectedRevision: album.revision,
                requestId: crypto.randomUUID(),
              },
            ]
          : [],
      ),
      requestId: parsed.data.requestId,
      body: JSON.stringify(parsed.data),
      payload: parsed.data,
      albums: albumIds.map((id) => ({
        id,
        name: albumNames.get(id) ?? id,
        linkId:
          albumPages
            .flatMap((page) => page.albums)
            .find((album) => album.id === id)?.linkId ??
          (shareAlbumSnapshot?.id === id
            ? shareAlbumSnapshot.linkId
            : undefined),
      })),
      uncertain: false,
    };
    setPending(intent);
    setError('');
    void sendIntent(intent);
  }

  const expiryValue = parseLocalDateInput(expiryInput);
  const expiryIsValid =
    clock !== null &&
    expiryValue !== null &&
    expiryValue > clock &&
    expiryValue <= clock + (capability?.maxExpiryDays ?? 365) * dayMilliseconds;

  function renderPermission(permission: GuestPermission) {
    const unimplemented = !supplementalInvitePermissionAvailable(
      capability,
      permission,
    );
    const selectionUnavailable =
      (permission === 'can_select' || permission === 'can_submit') &&
      capability !== null &&
      !capability.selectionEnabled;
    return (
      <li key={permission} className="min-w-0">
        <label className="share-invite-permission-tag">
          <input
            type="checkbox"
            data-testid={`invite-permission-${permission}`}
            checked={effectivePermissions[permission]}
            disabled={
              capabilityLoading ||
              (singleAlbum &&
                (permission === 'can_select' || permission === 'can_submit')) ||
              (!!validationScope && !validationPermission(permission))
            }
            onChange={(event) =>
              changePermission(permission, event.currentTarget.checked)
            }
          />
          <span className="min-w-0 break-words">
            {permissionLabels[permission]}
            {unimplemented ||
            selectionUnavailable ||
            (validationScope && !validationPermission(permission))
              ? '（尚未可用）'
              : ''}
          </span>
          <StudioIcon
            name="check"
            aria-hidden="true"
            className="share-invite-permission-check"
            width={18}
            height={18}
          />
        </label>
      </li>
    );
  }

  return (
    <section
      className="share-invite-card min-w-0"
      aria-label="建立客戶邀請"
      data-testid="invite-create"
    >
      <header className="share-invite-header">
        <div className="min-w-0">
          <h3 className="share-invite-title">
            {resolved ? '分享連結已建立' : '分享相簿'}
          </h3>
          <p className="share-invite-subtitle">
            {resolved
              ? '複製連結後就能傳給客戶。'
              : '建立連結，傳給客戶就能開啟相簿。'}
          </p>
        </div>
      </header>

      {shareNotice && !shareAlbumSnapshot && (
        <p
          className="mt-3 break-words rounded border border-stone-200 bg-stone-50 p-3 text-sm"
          data-testid="invite-share-notice"
          role="status"
        >
          {shareNotice}
        </p>
      )}

      {capabilityLoading ? (
        <p className="mt-3 text-sm" role="status">
          正在確認邀請功能狀態…
        </p>
      ) : capabilityError ? (
        <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm" role="alert">
            {capabilityError}建立按鈕已停用。
          </p>
        </div>
      ) : capability &&
        (!capability.issuanceEnabled ||
          !capability.exchangeEnabled ||
          parentUnavailable) ? (
        <details
          className="share-advanced-info"
          open={!capability.issuanceEnabled || !capability.exchangeEnabled}
        >
          <summary>分享設定說明</summary>
          {!capability.issuanceEnabled && (
            <p role="status">目前尚未開放建立新邀請。</p>
          )}
          {capability.issuanceEnabled && !capability.exchangeEnabled && (
            <p role="status">訪客登入尚未啟用，現在建立的邀請無法使用。</p>
          )}

          {projectStatus !== null &&
            ['archived', 'deleting', 'deleted'].includes(projectStatus) && (
              <p role="status">此專案目前已封存或正在清理，無法建立邀請。</p>
            )}
          {!capability.selectionEnabled && (
            <p className="mt-1 break-words">
              訪客挑片目前未啟用；「挑片」與「提交挑片」操作尚不可用，但可獨立設定各自權限。
            </p>
          )}
          {validationScope && (
            <p className="mt-1">
              {validationScope.managedAlbums
                ? '一次分享一個相簿，客戶可用功能可各自設定。'
                : validationScope.permissionNames
                  ? '此測試入口僅開放指定相簿的無密碼連結；下列權限依已驗收能力獨立設定。'
                  : '此測試入口僅開放指定相簿的無密碼連結、查看、挑片與提交；其他設定尚未開放。'}
            </p>
          )}
          <p className="mt-1">
            每筆最多 {capability.maxAlbums} 個相簿；期限最多{' '}
            {capability.maxExpiryDays} 天。
          </p>
        </details>
      ) : null}

      <form
        hidden={!!resolved}
        className="share-invite-form min-w-0"
        onSubmit={handleSubmit}
      >
        <fieldset disabled={formLocked} className="share-invite-fields min-w-0">
          <legend className="font-medium">分享範圍</legend>
          <PrototypeSegment
            className="prototype-share-seg"
            label="分享範圍"
            value={scopeMode}
          >
            <button
              type="button"
              disabled={!fullScopeAvailable}
              aria-pressed={scopeMode === 'project'}
              onClick={() => {
                setScopeMode('project');
                setSelectedAlbumIds(projectAlbumIds);
              }}
            >
              整個專案
            </button>
            {shareAlbumSnapshot && (
              <button
                type="button"
                aria-pressed={scopeMode === 'one'}
                onClick={() => {
                  setScopeMode('one');
                  setSelectedAlbumIds([shareAlbumSnapshot.id]);
                }}
              >
                這本相簿
              </button>
            )}
            <button
              type="button"
              aria-pressed={scopeMode === 'pick'}
              onClick={() => setScopeMode('pick')}
            >
              自己選
            </button>
          </PrototypeSegment>
          {scopeMode === 'one' && shareAlbumSnapshot && (
            <small
              data-testid={'invite-preselected-album-' + shareAlbumSnapshot.id}
            >
              客戶只會看到「{shareAlbumSnapshot.name}」
              {pickingEnabled ? '，可以挑片。' : '，兩欄為 0 時不開放挑片。'}
            </small>
          )}
          {scopeMode === 'project' && (
            <small>
              本次分享目前的 {selectedCount} 本相簿，不含日後新增的相簿。
            </small>
          )}
          {scopeMode === 'pick' && (
            <small>
              客戶只會看到你勾選的相簿。每本相簿沿用各自的張數設定。
            </small>
          )}
          <div hidden={scopeMode !== 'pick' && !albumError}>
            {!projectIdValid ? (
              <p role="alert" className="text-sm text-red-800">
                專案編號無效，無法載入相簿。
              </p>
            ) : albumsLoading && !currentPage ? (
              <p role="status" className="text-sm">
                載入相簿中…
              </p>
            ) : albumError ? (
              <div className="min-w-0">
                <p role="alert" className="break-words text-sm text-red-700">
                  {albumError}
                </p>
                <Button
                  type="button"
                  className="mt-2"
                  variant="outline"
                  disabled={albumsLoading}
                  onClick={() => void retryAlbumPage()}
                >
                  重試載入相簿
                </Button>
              </div>
            ) : activeAlbums.length === 0 ? (
              <p className="text-sm text-stone-600">
                {currentPage?.nextCursor
                  ? '此頁沒有可用相簿，請繼續查看下一頁。'
                  : '此專案目前沒有可分享的相簿。'}
              </p>
            ) : (
              <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
                {activeAlbums.map((album) => {
                  const checked = selectedAlbumIds.includes(album.id);
                  return (
                    <li key={album.id} className="min-w-0">
                      <label className="flex min-w-0 items-start gap-2 rounded border border-stone-200 p-3 text-sm">
                        <input
                          type="checkbox"
                          data-testid={`invite-album-${album.id}`}
                          checked={checked}
                          disabled={
                            (!!validationScope &&
                              !validationScope.managedAlbums &&
                              (projectId !== validationScope.projectId ||
                                album.id !== validationScope.albumId)) ||
                            (!checked &&
                              selectedCount >=
                                (validationScope
                                  ? 1
                                  : (capability?.maxAlbums ?? 24)))
                          }
                          onChange={(event) =>
                            toggleAlbum(album.id, event.currentTarget.checked)
                          }
                        />
                        <span className="min-w-0 break-words">
                          {album.name}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              {pageIndex > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={albumsLoading}
                  onClick={() =>
                    setPageIndex((index) => Math.max(0, index - 1))
                  }
                >
                  上一頁相簿
                </Button>
              )}
              {currentPage?.nextCursor && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={albumsLoading}
                  onClick={() => void loadNextPage()}
                >
                  {albumsLoading ? '載入中…' : '下一頁相簿'}
                </Button>
              )}
              {albumPages.length > 0 && (
                <span className="self-center text-sm text-stone-600">
                  第 {pageIndex + 1} 頁
                </span>
              )}
            </div>
          </div>
          {singleAlbum && (
            <div className="prototype-share-range">
              <div className="prototype-share-two">
                <label>
                  最少送出幾張
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100000}
                    step={1}
                    required
                    disabled={!rangeAvailable}
                    value={pickMinimum}
                    aria-describedby="invite-range-help"
                    aria-invalid={!parsedRange.success}
                    onChange={(event) =>
                      setPickMinimum(event.currentTarget.value)
                    }
                  />
                </label>
                <label>
                  最多送出幾張
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100000}
                    step={1}
                    required
                    disabled={!rangeAvailable}
                    value={pickMaximum}
                    aria-describedby="invite-range-help"
                    aria-invalid={!parsedRange.success}
                    onChange={(event) =>
                      setPickMaximum(event.currentTarget.value)
                    }
                  />
                </label>
              </div>
              <p
                id="invite-range-help"
                role="status"
                className={
                  parsedRange.success && rangeAvailable ? 'sr-only' : undefined
                }
              >
                {!rangeAvailable
                  ? '目前未開放訪客挑片。'
                  : !parsedRange.success
                    ? '請填 0／0 關閉挑片，或填 1–100,000 的整數，最多張數不能小於最少張數。'
                    : pickingEnabled
                      ? '這條連結允許客戶挑片並送出。'
                      : '兩欄皆為 0，這條連結不開放挑片。'}
              </p>
            </div>
          )}
          <div className="prototype-share-two">
            <label className="share-recipient-label">
              分享對象（選填）
              <input
                type="text"
                value={clientLabel}
                maxLength={160}
                disabled={formLocked}
                onChange={(event) => setClientLabel(event.target.value)}
                placeholder="例如：小美"
                className="mt-2 block min-h-11 w-full rounded-md border border-stone-300 bg-white px-3 py-2"
              />
            </label>
            <div className="share-invite-expiry-grid grid min-w-0 gap-4">
              <div className="min-w-0">
                <label>
                  連結期限
                  <select
                    value={expiryPreset}
                    disabled={formLocked || clock === null}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setExpiryPreset(value);
                      setInheritExpiry(value === 'inherit');
                      if (clock !== null && value !== 'custom')
                        setExpiryInput(
                          localDateInput(
                            clock +
                              (value === 'inherit'
                                ? (capability?.maxExpiryDays ?? 365) - 1
                                : Number(value)) *
                                dayMilliseconds,
                          ),
                        );
                    }}
                  >
                    {[7, 14, 30]
                      .filter(
                        (days) => days <= (capability?.maxExpiryDays ?? 365),
                      )
                      .map((days) => (
                        <option key={days} value={days}>
                          {days} 天
                        </option>
                      ))}
                    <option value="custom">指定日期</option>
                    <option value="inherit">跟隨相簿期限</option>
                  </select>
                </label>
                {expiryPreset === 'custom' && (
                  <div className="mt-2">
                    <input
                      id="invite-expires-at"
                      data-testid="invite-expires-at"
                      aria-label="指定連結有效日期"
                      className="block w-full min-w-0 rounded border border-stone-300 p-2 text-sm"
                      type="date"
                      disabled={formLocked || clock === null}
                      min={clock === null ? undefined : localDateInput(clock)}
                      max={
                        clock === null
                          ? undefined
                          : localDateInput(
                              clock +
                                (capability?.maxExpiryDays ?? 365) *
                                  dayMilliseconds,
                            )
                      }
                      value={expiryInput}
                      onChange={(event) =>
                        setExpiryInput(event.currentTarget.value)
                      }
                    />
                    {!expiryIsValid && (
                      <p className="mt-1 text-xs text-amber-800" role="alert">
                        請選擇尚未過期且在 365 天內的有效日期。
                      </p>
                    )}
                  </div>
                )}
                {!projectIdValid && (
                  <p role="alert" className="mt-1 text-xs text-red-800">
                    專案編號無效，無法載入相簿。
                  </p>
                )}
              </div>
            </div>
          </div>
          <div>
            <h4 className="font-medium">密碼</h4>
            <PrototypeSegment
              className="prototype-share-seg"
              label="密碼"
              value={mode}
            >
              {accessModes.map((accessMode) => (
                <button
                  type="button"
                  key={accessMode.value}
                  data-testid={`invite-mode-${accessMode.value}`}
                  aria-pressed={mode === accessMode.value}
                  disabled={
                    !!validationScope &&
                    !validationScope.passwordModes &&
                    accessMode.value !== 'link_only'
                  }
                  onClick={() => setModeValue(accessMode.value)}
                >
                  {accessMode.label}
                </button>
              ))}
            </PrototypeSegment>
            {mode !== 'custom_password' && (
              <p className="prototype-share-password-note">
                {mode === 'generated_password'
                  ? '系統會產生 5 位數字密碼。'
                  : '客戶只需完整連結，不必輸入密碼。'}
              </p>
            )}
            {mode === 'custom_password' && (
              <div className="mt-3 min-w-0">
                <label
                  className="block text-sm font-medium"
                  htmlFor="invite-custom-password"
                >
                  自訂密碼（輸入內容會原樣保留）
                </label>
                <input
                  id="invite-custom-password"
                  data-testid="invite-custom-password"
                  className="mt-1 block w-full min-w-0 rounded border border-stone-300 p-2"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  minLength={12}
                  maxLength={256}
                  value={customPassword}
                  onChange={(event) =>
                    setCustomPassword(event.currentTarget.value)
                  }
                />
                <p className="mt-1 break-words text-xs text-stone-600">
                  請輸入 12 至 256 個字元。
                </p>
              </div>
            )}
          </div>

          <details className="share-invite-permission-set min-w-0">
            <summary className="font-medium">客戶可以做什麼</summary>
            <p className="mt-1 text-sm text-stone-600">
              {singleAlbum
                ? '挑片與提交挑片由上方張數一起控制：0／0 為關閉，設定有效張數即可開放。'
                : '挑片與提交挑片分開設定。'}
            </p>
            <fieldset
              className="share-invite-permission-subset mt-3 min-w-0 rounded border border-stone-200 p-3"
              data-testid="invite-basic-permissions"
            >
              <legend className="px-1 font-medium">基本權限</legend>
              <p className="text-sm text-stone-600">可獨立開放下載或挑片。</p>
              <ul className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2">
                {basicPermissionNames.map(renderPermission)}
              </ul>
            </fieldset>
            <details
              ref={advancedPermissionsRef}
              className="share-invite-advanced mt-3 rounded border border-stone-200 p-3"
              data-testid="invite-advanced-permissions"
            >
              <summary className="cursor-pointer break-words font-medium">
                進階權限（已開啟{' '}
                {
                  advancedPermissionNames.filter(
                    (permission) => effectivePermissions[permission],
                  ).length
                }{' '}
                項）
              </summary>
              <p className="mt-2 text-sm text-stone-600">
                預設開啟可用的收藏、註記、留言、比較版本；其他項目可逐項設定。
              </p>
              <ul className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2">
                {advancedPermissionNames.map(renderPermission)}
              </ul>
            </details>
          </details>
        </fieldset>

        {(!singleAlbum && permissions.can_select) ||
        selectionPolicyPendingIds.size > 0 ? (
          selectionPolicyAlbums.length === 0 ? (
            <p className="break-words rounded border border-stone-200 bg-stone-50 p-3 text-sm text-stone-700">
              選擇相簿後即可設定該相簿的挑片張數。
            </p>
          ) : selectionPolicyAlbums.length === 1 ? (
            selectionPolicyAlbums.map((album) => (
              <AlbumSelectionPolicyConfiguration
                key={album.id}
                albumId={album.id}
                compact
                onPendingChange={updateSelectionPolicyPending}
              />
            ))
          ) : (
            <details
              className="min-w-0 rounded-lg border border-stone-200 bg-white p-3"
              open={selectionPoliciesOpen || selectionPolicyPendingIds.size > 0}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setSelectionPoliciesOpen(open);
                if (open) setSelectionPoliciesMounted(true);
              }}
            >
              <summary className="cursor-pointer break-words font-medium text-stone-800">
                設定所選 {selectionPolicyAlbums.length} 個相簿的挑片張數
              </summary>
              <p className="mt-2 break-words text-sm text-stone-600">
                已選相簿：
                {selectionPolicyAlbums.map((album) => album.name).join('、')}
              </p>
              {(selectionPoliciesMounted ||
                selectionPolicyPendingIds.size > 0) && (
                <div className="mt-2 min-w-0 space-y-3">
                  {selectionPolicyAlbums.map((album) => (
                    <div key={album.id} className="min-w-0">
                      <h4 className="break-words text-sm font-semibold text-stone-800">
                        {album.name}
                      </h4>
                      <AlbumSelectionPolicyConfiguration
                        albumId={album.id}
                        compact
                        onPendingChange={updateSelectionPolicyPending}
                      />
                    </div>
                  ))}
                </div>
              )}
            </details>
          )
        ) : null}

        {capability &&
          (!capability.issuanceEnabled || !capability.exchangeEnabled) && (
            <p className="break-words text-sm text-amber-900" role="status">
              邀請建立需要「建立邀請」與「訪客登入」同時啟用；目前建立按鈕保持停用。
            </p>
          )}
        <div className="share-invite-submit-row">
          {onClose && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || selectionPolicyPendingIds.size > 0}
              onClick={onClose}
            >
              取消
            </Button>
          )}
          <Button type="submit" disabled={!canCreate}>
            {busy ? '建立中…' : '建立連結'}
          </Button>
        </div>
      </form>

      {pendingIntent && (
        <div className="share-invite-pending mt-4 min-w-0 rounded border border-amber-300 bg-amber-50 p-4">
          <p
            className="break-words text-sm"
            data-testid="invite-uncertain-status"
            role="status"
          >
            {busy
              ? '正在確認這筆邀請結果…'
              : '建立結果尚未確認。請重試同一邀請，或查詢建立結果；請勿另建新邀請。'}
          </p>
          {error && (
            <p className="mt-2 break-words text-sm text-red-800" role="alert">
              {error}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void sendIntent(pendingIntent)}
            >
              重試同一邀請
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void recoverIntent()}
            >
              查詢建立結果
            </Button>
          </div>
        </div>
      )}

      {message && !pendingIntent && !resolved && (
        <p className="mt-3 text-sm" role="status">
          {message}
        </p>
      )}

      {error && !pendingIntent && (
        <p className="mt-3 break-words text-sm text-red-800" role="alert">
          {error}
        </p>
      )}

      {resolved && (
        <section
          className="share-invite-result mt-4 min-w-0"
          aria-label="邀請建立結果"
          data-testid={
            resolved.secretAvailable
              ? 'invite-secret-result'
              : 'invite-metadata-result'
          }
        >
          {resolved.secretAvailable ? (
            <div className="share-invite-secret share-invite-secret-resolved min-w-0">
              <ul className="share-invite-result-albums min-w-0">
                {resolved.albums.map((album, index) => {
                  const base = resolved.shareUrls[index] ?? '';
                  const url =
                    includePasswordInLink && resolved.sharePassword
                      ? appendGuestLinkPassword(base, resolved.sharePassword)
                      : base;
                  return (
                    <li key={album.id} className="min-w-0">
                      <p className="share-invite-result-album-name break-words">
                        {album.name}
                      </p>
                      <div className="share-invite-link-row">
                        <a
                          className="share-invite-link-box"
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          referrerPolicy="no-referrer"
                          aria-label={`開啟${album.name}分享連結`}
                          data-testid={`invite-share-link-${index}`}
                        >
                          <span>{base.split('#', 1)[0]}#…</span>
                        </a>
                        <CopySecret
                          key={includePasswordInLink ? 'included' : 'excluded'}
                          value={url}
                          label="分享連結"
                          iconOnly
                        />
                      </div>
                      <ShareQrCode value={url} label={album.name} />
                    </li>
                  );
                })}
              </ul>
              {resolved.sharePassword && (
                <div className="share-invite-password-options">
                  <label className="share-invite-permission-tag">
                    <input
                      type="checkbox"
                      checked={includePasswordInLink}
                      onChange={(event) =>
                        setIncludePasswordInLink(event.target.checked)
                      }
                      aria-describedby="share-password-in-link-note"
                    />
                    <span>密碼加入連結</span>
                    <StudioIcon
                      name="check"
                      aria-hidden="true"
                      className="share-invite-permission-check"
                      width={18}
                      height={18}
                    />
                  </label>
                  <p
                    id="share-password-in-link-note"
                    className="share-invite-muted-note"
                  >
                    開啟後，持有完整連結的人不必另外輸入密碼。
                  </p>
                </div>
              )}
              {resolved.accessMode === 'generated_password' &&
                resolved.generatedPassword && (
                  <div className="share-invite-login-password min-w-0">
                    <p className="share-invite-result-album-name">登入密碼</p>
                    <div className="share-invite-password-row">
                      <code data-testid="invite-generated-password">
                        {resolved.generatedPassword}
                      </code>
                      <CopySecret
                        value={resolved.generatedPassword}
                        label="系統密碼"
                      />
                    </div>
                  </div>
                )}
              <p className="share-invite-muted-note">
                一次性分享資料只會在這裡顯示。請立即複製並安全傳送；離開此頁或重新載入後無法再次取回。
              </p>
            </div>
          ) : (
            <div className="share-invite-secret mt-4 rounded bg-amber-50 p-3">
              <p className="mb-2 break-words text-sm">
                相簿：
                {resolved.albums.map((album) => album.name).join('、') || '無'}
              </p>
              <p className="break-words text-sm font-medium">
                邀請已建立，但一次性分享資料已無法取回。
              </p>
              <p className="mt-2 break-words text-sm">
                此處只顯示邀請中繼資料，沒有分享連結或密碼。若需要新的憑證，請先從邀請清單撤銷這筆邀請，再明確建立另一筆。
              </p>
            </div>
          )}

          <details className="share-invite-result-metadata">
            <summary>連結詳細資料</summary>
            <dl className="mt-2 grid min-w-0 gap-2 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-stone-600">邀請編號</dt>
                <dd>{displayReference(resolved.invite.inviteId, 'INV')}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-stone-600">專案編號</dt>
                <dd>{displayReference(resolved.invite.projectId, 'PRJ')}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-stone-600">建立時間</dt>
                <dd className="break-words">
                  {new Date(resolved.invite.createdAt).toLocaleString('zh-TW')}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-stone-600">到期時間</dt>
                <dd className="break-words">
                  {new Date(resolved.invite.expiresAt).toLocaleString('zh-TW')}
                </dd>
              </div>
            </dl>
          </details>

          <div className="share-invite-result-actions mt-4 flex flex-wrap gap-2">
            {resolved.secretAvailable && (
              <CopySecret
                key={includePasswordInLink ? 'included' : 'excluded'}
                label="全部"
                value={[
                  ...resolved.albums.map(
                    (album, index) =>
                      album.name +
                      '：' +
                      (includePasswordInLink && resolved.sharePassword
                        ? appendGuestLinkPassword(
                            resolved.shareUrls[index] ?? '',
                            resolved.sharePassword,
                          )
                        : resolved.shareUrls[index]),
                  ),
                  ...(resolved.sharePassword && !includePasswordInLink
                    ? ['密碼：' + resolved.sharePassword]
                    : []),
                ].join('\n')}
              />
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                resetForAnotherInvite();
                onClose?.();
              }}
            >
              完成
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={resetForAnotherInvite}
            >
              再建立一筆邀請
            </Button>
          </div>
        </section>
      )}
    </section>
  );
}
