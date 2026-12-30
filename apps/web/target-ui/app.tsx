import {
  guestLinkFailureNotice,
  readGuestLinkLookup,
} from './guest-short-entry';
import {
  currentAlbumId,
  ownerAlbumPath,
  guestAlbumPath,
  writeContentLink,
  resolvedLinkSchema,
  type ResolvedLink,
} from './content-links';
import { lastWorkspace, rememberWorkspace } from './workspace-switcher';
import { useContentCounts } from './content-counts';
import { ProjectMatchingRulesConfiguration } from './project-matching-rules';
import { ResolvedBatchAlbumUpload } from './resolved-batch-upload';
import { ProjectVersioningConfiguration } from './project-versioning';
import { GuestHeroCover } from './guest-album-hero';
import { GuestDeliveryNotifications } from './delivery-notifications';
import { GuestHistoryPage } from './guest-history';
import { GuestSharedReviewPage } from './shared-review-guest';
import { AlbumSharedReviews } from './shared-review-owner';
import {
  AlbumSelectionPolicyConfiguration,
  ProjectSelectionPolicyConfiguration,
} from './selection-policy-configuration';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  albumSchema,
  projectSchema,
  workspaceSchema,
  type Album,
  type Project,
} from '@kino-pic/contracts';
import { Button } from '@kino-pic/ui';
import { useRouter } from 'next/navigation';
import { WorkspacePanel } from '../app/dashboard/workspace-panel';
import { RenameContentForm } from '../app/dashboard/projects/[projectId]/content-forms';
import { ArchiveContentForm } from '../app/dashboard/projects/[projectId]/archive-form';
import { DeleteContentForm } from '../app/dashboard/projects/[projectId]/delete-form';
import { DeleteAlbumForm } from '../app/dashboard/projects/[projectId]/delete-album-form';
import { AlbumProtectionForm } from '../app/dashboard/projects/[projectId]/album-protection';
import { AlbumUpload } from './album-upload';
import { UploadWindow, type UploadProgress } from './upload-window';
import { AlbumGallery } from './album-gallery';
import { AlbumSubmissions } from './owner-submissions';
import { useAlbumReviewSummary } from './album-review-summary';
import { ProjectInvites } from './project-invites';
import type { InviteShareRequest } from './invite-create';
import { GuestAlbumPage } from './guest-selection';
import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { GuestEntryPage, type GuestEntryCredential } from './guest-entry';
import { StudioAlbumHeaderSlot, StudioShell } from './studio-shell';
import { KinoLogo } from './kino-logo';
import { StudioAccountPage } from './studio-account';
import { StudioCreateDialog } from './studio-create-dialog';
import { StudioWorkspacePage } from './studio-pages';
import { AlbumCover, ProjectCover, ProjectCoverControl } from './album-cover';
import { AlbumTabs } from './album-tabs';
import { StudioIcon } from './studio-icons';
import { OwnerClientActivity } from './owner-client-activity';
import './style.css';
import './access-page.css';
import './album-navigation.css';
import './album-workspace.css';
import './lightbox-workspace.css';
import './dashboard-home.css';
import './content-card.css';
import { HomePage } from './home-page';

type LoadState<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'error'; statusCode: number; code: string };

class ApiFailure extends Error {
  constructor(
    public statusCode: number,
    public code: string,
  ) {
    super(code);
  }
}

function useRevision() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('kino-pic:refresh', refresh);
    return () => window.removeEventListener('kino-pic:refresh', refresh);
  }, []);
  return revision;
}

/** A read is safe to repeat, so a passing 5xx or dropped connection is retried. */
async function fetchRead(path: string, signal: AbortSignal) {
  for (const delay of [700, 2000, null]) {
    try {
      const response = await fetch(path, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal,
      });
      if (delay === null || (response.status < 500 && response.status !== 429))
        return response;
      void response.body?.cancel();
    } catch (error) {
      if (delay === null || signal.aborted) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    signal.throwIfAborted();
  }
  throw new Error('unreachable');
}

function useResource<T>(path: string, schema: z.ZodType<T>): LoadState<T> {
  const revision = useRevision();
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const loadedPath = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const read = path.startsWith('/api/guest/links/')
      ? readGuestLinkLookup(
          (signal) =>
            fetch(path, {
              credentials: 'same-origin',
              signal,
              headers: { Accept: 'application/json' },
            }),
          controller.signal,
        )
      : fetchRead(path, controller.signal);
    void read
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const parsed = z
            .object({ error: z.object({ code: z.string() }) })
            .safeParse(body);
          throw new ApiFailure(
            response.status,
            parsed.success ? parsed.data.error.code : 'SERVICE_UNAVAILABLE',
          );
        }
        if (controller.signal.aborted) return;
        setState({ status: 'ready', value: schema.parse(body) });
        loadedPath.current = path;
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const statusCode = error instanceof ApiFailure ? error.statusCode : 503;
        // A failed background refresh must not replace a page that is already shown.
        if (
          loadedPath.current === path &&
          (statusCode >= 500 || statusCode === 429)
        )
          return;
        setState({
          status: 'error',
          statusCode,
          code:
            error instanceof ApiFailure ? error.code : 'SERVICE_UNAVAILABLE',
        });
      });
    return () => controller.abort();
  }, [path, schema, revision]);
  return state;
}

const oauthProviderCapabilitiesResponse = z
  .object({ providers: z.array(z.enum(['google', 'github'])) })
  .strict();
const meResponse = z.object({
  actor: z.object({ id: z.uuid() }),
  role: z.literal('owner'),
  sessionId: z.string().min(1),
});
const workspacesResponse = z.object({
  workspaces: z.array(workspaceSchema),
  nextCursor: z.string().nullable(),
});
const projectsResponse = z.object({
  workspace: workspaceSchema,
  projects: z.array(projectSchema),
  nextCursor: z.string().nullable(),
});
const albumsResponse = z.object({
  workspace: workspaceSchema,
  project: projectSchema,
  albums: z.array(albumSchema),
  nextCursor: z.string().nullable(),
});
// useResource keys effects by schema identity; keep the shell schema stable.
const ownerWorkspaceContextResponse = z.union([
  albumsResponse,
  projectsResponse,
  workspacesResponse,
]);

const projectStatusLabels: Partial<Record<Project['status'], string>> = {
  uploading: '上傳中',
  selecting: '挑片中',
  submitted: '已提交',
  retouching: '修圖中',
  reviewing: '審閱中',
  approved: '已核准',
  delivered: '已交付',
  archived: '已封存',
};
const albumStateLabels: Partial<Record<Album['state'], string>> = {
  archived: '已封存',
  deleting: '刪除中',
  deleted: '已刪除',
};

function LoadError({ code }: { code: string }) {
  const message =
    code === 'NOT_FOUND'
      ? '找不到這項內容，請返回工作台重新選取。'
      : code === 'OWNER_REQUIRED'
        ? '此帳號尚未獲得 Kino Pick 管理者授權。'
        : '目前無法載入資料，請稍後重新整理。';
  return (
    <section
      role="alert"
      className="mx-auto mt-8 max-w-4xl rounded-lg border border-amber-300 bg-amber-50 p-5"
    >
      <h2 className="font-semibold">資料暫時無法載入</h2>
      <p className="mt-2 text-sm">{message}</p>
      <Button
        className="mt-4"
        type="button"
        variant="outline"
        onClick={() => window.location.reload()}
      >
        再試一次
      </Button>
    </section>
  );
}

function PageLoading() {
  return (
    <main
      className="studio-page studio-workbench mx-auto max-w-4xl px-6 py-12"
      role="status"
    >
      載入中…
    </main>
  );
}

function LoginPanel() {
  const [provider, setProvider] = useState<'google' | 'github' | null>(null);
  const [error, setError] = useState('');
  const availability = useResource(
    '/api/oauth/providers',
    oauthProviderCapabilitiesResponse,
  );
  async function signIn(value: 'google' | 'github') {
    if (
      provider ||
      availability.status !== 'ready' ||
      !availability.value.providers.includes(value)
    )
      return;
    setProvider(value);
    setError('');
    try {
      const destination = new URL(
        window.location.pathname,
        window.location.origin,
      );
      const current = new URL(window.location.href);
      for (const key of ['albumId', 'photoId']) {
        const value = current.searchParams.get(key);
        if (z.uuid().safeParse(value).success && value !== null)
          destination.searchParams.set(key, value);
      }
      const response = await fetch('/api/auth/sign-in/social', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: value,
          callbackURL: destination.href,
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      const parsed = z.object({ url: z.url() }).safeParse(body);
      if (!response.ok || !parsed.success)
        throw new Error('SIGN_IN_UNAVAILABLE');
      window.location.assign(parsed.data.url);
    } catch {
      setProvider(null);
      setError('登入尚未完成。請確認此登入來源已由管理者設定並授權，再重試。');
    }
  }
  return (
    <main className="kino-access-page">
      <section className="kino-access-card" aria-labelledby="owner-login-title">
        <div className="kino-access-brand">
          <KinoLogo className="kino-access-logo" /> <span>Kino Pick</span>
        </div>
        <h1 id="owner-login-title" className="kino-access-title">
          攝影工作台
        </h1>
        <p className="kino-access-lead">
          登入管理相簿、客戶挑片與照片交付。請使用已獲授權的帳號。
        </p>
        {availability.status === 'loading' && (
          <p role="status" className="mt-6 text-sm text-stone-600">
            正在載入可用的登入方式…
          </p>
        )}
        {availability.status === 'error' && (
          <p role="alert" className="mt-6 text-sm text-red-800">
            目前無法確認可用的登入方式，請稍後重新整理。
          </p>
        )}
        {availability.status === 'ready' &&
          availability.value.providers.length === 0 && (
            <p role="status" className="mt-6 text-sm text-stone-600">
              目前尚未設定可用的登入方式。
            </p>
          )}
        <div className="kino-access-actions">
          {availability.status === 'ready' &&
            availability.value.providers.includes('google') && (
              <Button
                type="button"
                disabled={provider !== null}
                onClick={() => void signIn('google')}
              >
                {provider === 'google' ? '前往 Google…' : '使用 Google 登入'}
              </Button>
            )}
          {availability.status === 'ready' &&
            availability.value.providers.includes('github') && (
              <Button
                type="button"
                variant={
                  availability.value.providers.includes('google')
                    ? 'outline'
                    : 'default'
                }
                disabled={provider !== null}
                onClick={() => void signIn('github')}
              >
                {provider === 'github' ? '前往 GitHub…' : '使用 GitHub 登入'}
              </Button>
            )}
        </div>
        {error && (
          <p role="alert" className="kino-access-error">
            {error}
          </p>
        )}
        <p className="kino-access-note">
          客戶不需要登入。請使用攝影師提供的相簿連結。
        </p>
        <a href="/" className="kino-access-back">
          返回首頁
        </a>
      </section>
    </main>
  );
}

function WorkspacesPage() {
  const cursor = new URLSearchParams(window.location.search).get('cursor');
  const path = cursor
    ? '/api/v1/workspaces?cursor=' + encodeURIComponent(cursor)
    : '/api/v1/workspaces';
  const resource = useResource(path, workspacesResponse);
  const showAll = new URLSearchParams(window.location.search).has('all');
  const remembered =
    resource.status === 'ready' && !cursor && !showAll
      ? resource.value.workspaces.find(
          (workspace) => workspace.id === lastWorkspace(),
        )
      : undefined;
  useEffect(() => {
    // Opening the app goes straight to the workspace used last time; the
    // switcher's "所有工作空間" link (?all=1) still shows this list.
    if (remembered)
      window.location.replace('/dashboard/workspaces/' + remembered.id);
  }, [remembered]);
  if (resource.status === 'loading' || remembered) return <PageLoading />;
  if (resource.status === 'error') return <LoadError code={resource.code} />;
  return (
    <main className="studio-page studio-workbench mx-auto max-w-4xl px-6 py-12">
      <header className="studio-workbench-heading">
        <div>
          <h1 className="mt-2 text-3xl font-semibold">工作空間</h1>
        </div>
      </header>
      <WorkspacePanel
        workspaces={resource.value.workspaces}
        nextCursor={resource.value.nextCursor}
        hasCursor={!!cursor}
        managementEnabled
      />
    </main>
  );
}

function ProjectsPage({ workspaceId }: { workspaceId: string }) {
  const parsedId = z.uuid().safeParse(workspaceId);
  const cursor = new URLSearchParams(window.location.search).get('cursor');
  const query = new URLSearchParams({ workspaceId });
  if (cursor) query.set('cursor', cursor);
  const resource = useResource(
    '/api/v1/projects?' + query.toString(),
    projectsResponse,
  );
  if (!parsedId.success) return <LoadError code="NOT_FOUND" />;
  if (resource.status === 'loading') return <PageLoading />;
  if (resource.status === 'error') return <LoadError code={resource.code} />;
  const { workspace, projects, nextCursor } = resource.value;
  return (
    <main className="studio-page studio-projects-page mx-auto max-w-5xl px-6 py-12">
      <header className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <h1 className="mt-2 break-words text-3xl font-semibold">
            {workspace.name}
          </h1>
        </div>
        <div className="kino-content-card-create">
          <StudioCreateDialog kind="project" parentId={workspace.id} />
        </div>
      </header>
      <section aria-labelledby="projects-title" className="mt-10">
        <h2 id="projects-title" className="text-xl font-semibold">
          專案
        </h2>
        {projects.length === 0 ? (
          <p className="mt-4 text-stone-600">
            {cursor ? '這一頁沒有專案，請返回第一頁。' : '尚無專案。'}
          </p>
        ) : (
          <ProjectCardGrid workspaceId={workspace.id} projects={projects} />
        )}
      </section>
      {nextCursor && (
        <nav aria-label="專案分頁" className="mt-6">
          <a
            className="underline"
            href={
              '/dashboard/workspaces/' +
              workspace.id +
              '?cursor=' +
              encodeURIComponent(nextCursor)
            }
          >
            下一頁專案
          </a>
        </nav>
      )}
    </main>
  );
}

function ProjectCardGrid({
  workspaceId,
  projects,
}: {
  workspaceId: string;
  projects: Project[];
}) {
  const counts = useContentCounts(
    '/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/project-counts',
    'albums',
  );
  return (
    <ul className="studio-content-card-grid mt-6 grid gap-4">
      {projects.map((project) => (
        <ProjectCard
          key={project.id}
          project={project}
          albumCount={counts ? (counts.get(project.id) ?? 0) : null}
        />
      ))}
    </ul>
  );
}

function ProjectCard({
  project,
  albumCount,
}: {
  project: Project;
  albumCount: number | null;
}) {
  const href = '/dashboard/projects/' + project.id;
  return (
    <li className="studio-project-card kino-content-card">
      <div className="kino-content-card__cover-wrap">
        <a
          className="studio-project-cover kino-content-card__cover"
          href={href}
          aria-label={'瀏覽專案相簿 ' + project.name}
        >
          <ProjectCover projectId={project.id} name={project.name} />
          <span className="kino-content-card__chips">
            {albumCount !== null && (
              <span
                className="kino-content-card__chip"
                title={albumCount + ' 本相簿'}
                aria-label={albumCount + ' 本相簿'}
              >
                <StudioIcon name="album" />
                {albumCount} 本相簿
              </span>
            )}
            {projectStatusLabels[project.status] && (
              <span
                className={
                  'kino-content-card__chip kino-content-card__status is-' +
                  project.status
                }
              >
                {projectStatusLabels[project.status]}
              </span>
            )}
          </span>
        </a>
        <h3 className="kino-content-card__name" aria-label={project.name}>
          <a
            href={href}
            title={project.name}
            aria-label={'開啟專案 ' + project.name}
          >
            {project.name}
          </a>
        </h3>
      </div>
      <div className="kino-content-card__actions">
        {project.status !== 'archived' && (
          <RenameContentForm
            kind="project"
            id={project.id}
            name={project.name}
            revision={project.revision}
            icon={<StudioIcon name="edit" />}
          />
        )}
        {['draft', 'delivered', 'archived'].includes(project.status) && (
          <ArchiveContentForm
            kind="project"
            id={project.id}
            name={project.name}
            revision={project.revision}
            archived={project.status === 'archived'}
            icon={
              <StudioIcon
                name={project.status === 'archived' ? 'restore' : 'archive'}
              />
            }
          />
        )}
        <DeleteContentForm
          kind="project"
          id={project.id}
          name={project.name}
          revision={project.revision}
          icon={<StudioIcon name="trash" />}
        />
      </div>
    </li>
  );
}

function navigateAlbum(album: Album | null, projectId: string) {
  if (album?.linkId) {
    writeContentLink(
      ownerAlbumPath(album.linkId),
      {
        projectId,
        albumId: album.id,
        photoId: null,
        albumLinkId: album.linkId,
        photoLinkId: null,
      },
      true,
      { kinoPickAlbum: album.id },
    );
  } else {
    const url = new URL(
      '/dashboard/projects/' + projectId,
      window.location.origin,
    );
    if (album) url.searchParams.set('albumId', album.id);
    window.history.pushState({ kinoPickAlbum: album?.id ?? null }, '', url);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0 });
}

function ProjectPage({
  projectId,
  actorId,
  initialAlbum,
}: {
  projectId: string;
  actorId: string;
  initialAlbum?: Album | undefined;
}) {
  const [selectedAlbumId, setSelectedAlbumId] = useState(() =>
    currentAlbumId(),
  );
  useEffect(() => {
    const sync = () => setSelectedAlbumId(currentAlbumId());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const parsedId = z.uuid().safeParse(projectId);
  const resource = useResource(
    '/api/v1/projects/' + encodeURIComponent(projectId) + '/albums',
    albumsResponse,
  );
  const albumSwitcher = useRef<HTMLDetailsElement>(null);
  const [shareRequest, setShareRequest] = useState<InviteShareRequest | null>(
    null,
  );
  const [uploadAlbumId, setUploadAlbumId] = useState<string | null>(null);
  const [uploadExpanded, setUploadExpanded] = useState(true);
  const [directProgress, setDirectProgress] = useState<UploadProgress | null>(
    null,
  );
  const [versionProgress, setVersionProgress] = useState<UploadProgress | null>(
    null,
  );
  const uploadProgress =
    [directProgress, versionProgress].find((entry) => entry?.active) ??
    directProgress ??
    versionProgress;
  function refreshUploadedAlbum() {
    window.dispatchEvent(new Event('kino-pic:album-uploaded:' + uploadAlbumId));
  }
  if (!parsedId.success) return <LoadError code="NOT_FOUND" />;
  if (resource.status === 'loading') return <PageLoading />;
  if (resource.status === 'error') return <LoadError code={resource.code} />;
  const { workspace, project, nextCursor } = resource.value;
  // Deleting albums vanish at once; their files are reclaimed in the background.
  const albums = resource.value.albums.filter(
    (album) => !['deleting', 'deleted'].includes(album.state),
  );
  if (
    initialAlbum &&
    selectedAlbumId === initialAlbum.id &&
    !albums.some((album) => album.id === initialAlbum.id)
  )
    albums.push(initialAlbum);
  const responseScopeValid =
    project.id.toLowerCase() === parsedId.data.toLowerCase() &&
    project.workspaceId.toLowerCase() === workspace.id.toLowerCase() &&
    albums.every(
      (album) =>
        album.projectId.toLowerCase() === project.id.toLowerCase() &&
        album.workspaceId.toLowerCase() === workspace.id.toLowerCase(),
    );
  if (!responseScopeValid) return <LoadError code="ALBUM_SCOPE_MISMATCH" />;
  const uploadAlbum =
    project.status !== 'archived'
      ? albums.find(
          (album) =>
            album.id === uploadAlbumId &&
            ['draft', 'active'].includes(album.state),
        )
      : undefined;
  const selectedAlbum = albums.find((album) => album.id === selectedAlbumId);
  if (selectedAlbumId && !selectedAlbum) return <LoadError code="NOT_FOUND" />;

  function shareAlbum(album: Album) {
    setShareRequest((current) => ({
      sequence: (current?.sequence ?? 0) + 1,
      album: {
        id: album.id,
        name: album.name,
        linkId: album.linkId,
        projectId: album.projectId,
        workspaceId: album.workspaceId,
        state: album.state,
        revision: album.revision,
      },
    }));
  }
  return (
    <main
      className={
        'studio-page mx-auto max-w-5xl px-6 py-12' +
        (selectedAlbum ? ' studio-album-workspace' : '')
      }
    >
      {!selectedAlbum && (
        <>
          <header className="flex flex-wrap items-end justify-between gap-5">
            <div>
              <h1 className="mt-2 break-words text-3xl font-semibold">
                {project.name}
              </h1>
            </div>
            {project.status !== 'archived' && (
              <div className="kino-content-card-create">
                <StudioCreateDialog
                  kind="album"
                  parentId={project.id}
                  onCreated={(albumId) => {
                    // Straight to uploading, unless another upload is running.
                    if (uploadAlbum && uploadProgress?.active) return;
                    setDirectProgress(null);
                    setVersionProgress(null);
                    setUploadAlbumId(albumId);
                    setUploadExpanded(true);
                  }}
                />
              </div>
            )}
          </header>
        </>
      )}
      <section
        aria-labelledby="albums-title"
        className={selectedAlbum ? 'owner-album-section' : 'mt-10'}
      >
        <h2
          id="albums-title"
          className={selectedAlbum ? 'sr-only' : 'text-xl font-semibold'}
        >
          相簿
        </h2>
        {albums.length === 0 ? (
          <p className="mt-4 text-stone-600">
            {nextCursor
              ? '這一頁沒有相簿，請返回第一頁。'
              : '尚無相簿，建立第一個相簿開始整理照片。'}
          </p>
        ) : (
          <>
            <ul
              className={
                'grid gap-4 ' +
                (selectedAlbumId
                  ? 'studio-album-selected'
                  : 'mt-6 studio-content-card-grid')
              }
            >
              {albums
                .filter(
                  (album) => !selectedAlbumId || album.id === selectedAlbumId,
                )
                .map((album) => (
                  <AlbumCard
                    key={album.id}
                    album={album}
                    focused={Boolean(selectedAlbum)}
                    navigation={
                      selectedAlbum && (
                        <nav
                          className="owner-album-crumb"
                          aria-label="階層導覽"
                        >
                          <button
                            type="button"
                            onClick={() => navigateAlbum(null, project.id)}
                          >
                            {project.name}
                          </button>
                          <span aria-hidden="true">›</span>
                          <details
                            ref={albumSwitcher}
                            className="owner-album-switcher"
                            name="kino-album-actions"
                          >
                            <summary aria-label="切換相簿">
                              <span>{album.name}</span>
                              <StudioIcon name="chevronDown" />
                            </summary>
                            <AlbumTabs
                              albums={albums}
                              selectedAlbumId={selectedAlbumId}
                              onSelect={(id) => {
                                if (albumSwitcher.current) {
                                  albumSwitcher.current.open = false;
                                  albumSwitcher.current
                                    .querySelector('summary')
                                    ?.focus();
                                }
                                navigateAlbum(
                                  albums.find((item) => item.id === id) ?? null,
                                  project.id,
                                );
                              }}
                            />
                          </details>
                          <h1 className="sr-only">{album.name}</h1>
                        </nav>
                      )
                    }
                    uploadDisabled={Boolean(
                      uploadAlbum && uploadAlbum.id !== album.id,
                    )}
                    onUpload={() => {
                      setUploadAlbumId(album.id);
                      setUploadExpanded(true);
                    }}
                    editable={project.status !== 'archived'}
                    shareEnabled={
                      !['archived', 'deleting', 'deleted'].includes(
                        project.status,
                      )
                    }
                    onShareAlbum={shareAlbum}
                    versioningMode={project.versioningMode}
                  />
                ))}
            </ul>
          </>
        )}
      </section>
      {nextCursor && !selectedAlbum && (
        <nav aria-label="相簿分頁" className="mt-6">
          <a
            className="underline"
            href={
              '/dashboard/projects/' +
              project.id +
              '?cursor=' +
              encodeURIComponent(nextCursor)
            }
          >
            下一頁相簿
          </a>
        </nav>
      )}

      {uploadAlbum && (
        <UploadWindow
          key={uploadAlbum.id}
          albumName={uploadAlbum.name}
          expanded={uploadExpanded}
          progress={uploadProgress}
          onToggle={() => setUploadExpanded((expanded) => !expanded)}
          onClose={() => {
            setUploadAlbumId(null);
            setDirectProgress(null);
            setVersionProgress(null);
          }}
        >
          <ResolvedBatchAlbumUpload
            key={`resolved:${actorId}:${uploadAlbum.id}`}
            actorId={actorId}
            workspaceId={uploadAlbum.workspaceId}
            projectId={uploadAlbum.projectId}
            albumId={uploadAlbum.id}
            modeActive={
              project.versioningMode === 'auto_filename' ||
              project.versioningMode === 'assisted'
            }
            onChanged={refreshUploadedAlbum}
            onUploadProgress={setVersionProgress}
          />
          {project.versioningMode === 'auto_filename' ||
          project.versioningMode === 'assisted' ? (
            <details className="mt-4 rounded border border-stone-200 p-3">
              <summary className="cursor-pointer text-sm">
                直接上傳獨立照片（略過版本比對）
              </summary>
              <AlbumUpload
                key={`manual:${uploadAlbum.workspaceId}:${uploadAlbum.projectId}:${uploadAlbum.id}`}
                workspaceId={uploadAlbum.workspaceId}
                projectId={uploadAlbum.projectId}
                albumId={uploadAlbum.id}
                onCompleted={refreshUploadedAlbum}
                onUploadProgress={setDirectProgress}
              />
            </details>
          ) : (
            <AlbumUpload
              key={`${uploadAlbum.workspaceId}:${uploadAlbum.projectId}:${uploadAlbum.id}`}
              workspaceId={uploadAlbum.workspaceId}
              projectId={uploadAlbum.projectId}
              albumId={uploadAlbum.id}
              onCompleted={refreshUploadedAlbum}
              onUploadProgress={setDirectProgress}
            />
          )}
        </UploadWindow>
      )}
      <ProjectInvites
        key={'invites:' + project.id}
        projectId={project.id}
        shareRequest={shareRequest}
        compact={Boolean(selectedAlbum)}
      />
      {!selectedAlbum && (
        <>
          <details className="studio-project-settings mt-8">
            <summary>
              <StudioIcon name="settings" /> 專案進階設定
            </summary>
            {project.status !== 'archived' && (
              <ProjectVersioningConfiguration
                key={'versioning:' + project.id}
                projectId={project.id}
                onChanged={() => window.location.reload()}
              />
            )}
            {project.status !== 'archived' && (
              <ProjectMatchingRulesConfiguration
                key={'matching-rules:' + project.id}
                projectId={project.id}
                onChanged={() => window.location.reload()}
              />
            )}
            <ProjectSelectionPolicyConfiguration
              key={'selection-policy:' + project.id}
              projectId={project.id}
            />
          </details>
        </>
      )}
    </main>
  );
}

function AlbumCard({
  album,
  focused = false,
  navigation,
  uploadDisabled,
  onUpload,
  editable,
  shareEnabled,
  onShareAlbum,
  versioningMode,
}: {
  album: Album;
  focused?: boolean;
  navigation?: React.ReactNode;
  uploadDisabled: boolean;
  onUpload: () => void;
  editable: boolean;
  shareEnabled: boolean;
  onShareAlbum: (album: Album) => void;
  versioningMode: Project['versioningMode'];
}) {
  // Album list cards use icon-only actions; the album page toolbar keeps text.
  const compact = !focused;
  const counts = useContentCounts(
    '/api/v1/projects/' + encodeURIComponent(album.projectId) + '/album-counts',
    'photos',
  );
  const photoCount = counts ? (counts.get(album.id) ?? 0) : null;
  const [galleryOpened, setGalleryOpened] = useState(
    () => currentAlbumId() === album.id,
  );
  const [hasGalleryPhotos, setHasGalleryPhotos] = useState<boolean | null>(
    null,
  );
  const reviewSummary = useAlbumReviewSummary(
    album.id,
    focused && galleryOpened,
  );
  const hasPhotos =
    hasGalleryPhotos ?? (photoCount === null ? null : photoCount > 0);
  const canShare = shareEnabled && ['draft', 'active'].includes(album.state);
  const primaryAction =
    focused && hasPhotos
      ? reviewSummary.data?.hasSubmission
        ? 'review'
        : canShare
          ? 'share'
          : null
      : null;
  const [submissionsOpened, setSubmissionsOpened] = useState(false);
  const [reopenOnly, setReopenOnly] = useState(false);
  const [policyOpened, setPolicyOpened] = useState(false);
  useEffect(() => {
    const syncGalleryRoute = () => {
      setGalleryOpened(currentAlbumId() === album.id);
    };
    window.addEventListener('popstate', syncGalleryRoute);
    return () => window.removeEventListener('popstate', syncGalleryRoute);
  }, [album.id]);
  const settings = editable && (
    <details className="studio-album-settings">
      <summary
        title={compact ? '相簿設定' : undefined}
        className={compact ? 'kino-icon-button' : undefined}
      >
        <StudioIcon name="settings" />
        <span className={compact ? 'sr-only' : undefined}>相簿設定</span>
      </summary>
      <div className="mt-3 flex flex-wrap gap-3">
        {!['deleting', 'deleted'].includes(album.state) && (
          <ProjectCoverControl projectId={album.projectId} albumId={album.id} />
        )}
        {editable &&
          !['archived', 'deleting', 'deleted'].includes(album.state) && (
            <RenameContentForm
              kind="album"
              id={album.id}
              name={album.name}
              revision={album.revision}
            />
          )}
        {editable && !['deleting', 'deleted'].includes(album.state) && (
          <AlbumProtectionForm album={album} />
        )}
        {editable && ['draft', 'archived'].includes(album.state) && (
          <ArchiveContentForm
            kind="album"
            id={album.id}
            name={album.name}
            revision={album.revision}
            archived={album.state === 'archived'}
          />
        )}
        {album.state !== 'deleted' && <DeleteAlbumForm albumId={album.id} />}
      </div>
    </details>
  );
  return (
    <li
      data-testid={'album-card-' + album.id}
      className={
        focused
          ? 'studio-album-card min-w-0 rounded-lg border border-stone-200 bg-white p-6'
          : 'studio-album-card kino-content-card'
      }
    >
      {!focused && !['deleting', 'deleted'].includes(album.state) ? (
        <div className="kino-content-card__cover-wrap">
          <button
            type="button"
            className="studio-album-open kino-content-card__cover"
            onClick={() => navigateAlbum(album, album.projectId)}
            aria-label={'開啟相簿 ' + album.name}
            aria-expanded={galleryOpened}
          >
            <AlbumCover albumId={album.id} name={album.name} />
            <span className="kino-content-card__chips">
              {photoCount !== null && (
                <span
                  className="kino-content-card__chip"
                  title={photoCount + ' 張照片'}
                  aria-label={photoCount + ' 張照片'}
                >
                  <StudioIcon name="image" />
                  {photoCount} 張照片
                </span>
              )}
              {(albumStateLabels[album.state] || album.isPinned) && (
                <span
                  className={
                    'kino-content-card__chip kino-content-card__status is-' +
                    album.state
                  }
                >
                  {[albumStateLabels[album.state], album.isPinned && '已釘選']
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
              {album.legalHold && (
                <span className="kino-content-card__chip" title="保留保護">
                  <StudioIcon name="lock" />
                  <span className="sr-only">保留保護</span>
                </span>
              )}
            </span>
          </button>
          <h3 className="kino-content-card__name" title={album.name}>
            {album.name}
          </h3>
        </div>
      ) : !focused ? (
        <h3 className="kino-content-card__fallback-title">{album.name}</h3>
      ) : null}
      <div
        className={
          compact ? 'kino-content-card__actions' : 'owner-album-topline'
        }
      >
        {focused && <StudioAlbumHeaderSlot name="menu" />}
        {navigation}
        {focused && <StudioAlbumHeaderSlot name="notifications" />}
        <div className={compact ? 'contents' : 'owner-album-actions'}>
          {editable && ['draft', 'active'].includes(album.state) && (
            <Button
              type="button"
              variant="outline"
              data-album-action="upload"
              onClick={onUpload}
              disabled={uploadDisabled}
              aria-label={'上傳照片 ' + album.name}
              title={
                uploadDisabled
                  ? '請先關閉目前的上傳視窗'
                  : compact
                    ? '上傳照片'
                    : undefined
              }
              className={compact ? 'kino-icon-button' : undefined}
            >
              <StudioIcon name="upload" />
              {!compact && <span>上傳</span>}
            </Button>
          )}
          <Button
            type="button"
            variant={primaryAction === 'share' ? 'default' : 'outline'}
            data-primary-action={
              primaryAction === 'share' ? 'share' : undefined
            }
            data-album-action="share"
            data-testid={'invite-from-album-' + album.id}
            aria-label={'分享相簿 ' + album.name}
            disabled={!canShare}
            title={!canShare ? '僅可分享未封存的相簿' : undefined}
            onClick={() => onShareAlbum(album)}
            className={compact ? 'kino-icon-button' : undefined}
          >
            <StudioIcon name="share" />
            {!compact && <span>分享相簿</span>}
          </Button>
          {!['deleting', 'deleted'].includes(album.state) && (
            <Button
              type="button"
              variant={primaryAction === 'review' ? 'default' : 'outline'}
              data-primary-action={
                primaryAction === 'review' ? 'review' : undefined
              }
              data-album-action="review"
              onClick={() => {
                setPolicyOpened(true);
                setReopenOnly(false);
                setSubmissionsOpened((value) => !value);
              }}
              aria-label={'審查挑片 ' + album.name}
              aria-expanded={submissionsOpened}
              title={compact ? '查看客戶挑片' : undefined}
              className={compact ? 'kino-icon-button' : undefined}
            >
              <StudioIcon name="check" />
              {!compact && (
                <span>{submissionsOpened ? '收起挑片' : '查看挑片'}</span>
              )}
            </Button>
          )}
        </div>
        {compact && settings}
      </div>
      {focused && submissionsOpened && (
        <AlbumSubmissions
          albumId={album.id}
          albumName={album.name}
          reopenOnly={reopenOnly}
        />
      )}
      {galleryOpened && (
        <AlbumGallery
          key={album.id}
          albumId={album.id}
          albumLinkId={album.linkId}
          projectId={album.projectId}
          albumName={album.name}
          photoCount={photoCount}
          onPhotoPresenceChange={setHasGalleryPhotos}
          submissionNotice={
            focused &&
            reviewSummary.data?.hasSubmission && (
              <div className="owner-album-submission-banner">
                <span>客戶已送出挑片</span>
                <button
                  type="button"
                  onClick={() => {
                    setPolicyOpened(true);
                    setReopenOnly(false);
                    setSubmissionsOpened(true);
                  }}
                >
                  查看與匯出
                </button>
                {editable && ['draft', 'active'].includes(album.state) && (
                  <button
                    type="button"
                    onClick={() => {
                      setPolicyOpened(true);
                      setReopenOnly(true);
                      setSubmissionsOpened(true);
                    }}
                  >
                    重新開放挑片
                  </button>
                )}
              </div>
            )
          }
          reviewSummary={reviewSummary.data}
          reviewSummaryFailed={reviewSummary.failed}
          refreshReviewSummary={reviewSummary.reload}
          onUpload={
            editable &&
            ['draft', 'active'].includes(album.state) &&
            !uploadDisabled
              ? onUpload
              : undefined
          }
          albumSettings={
            <>
              {settings}
              {focused && primaryAction === 'review' && (
                <button
                  type="button"
                  className="owner-album-share-in-more"
                  disabled={!canShare}
                  onClick={() => onShareAlbum(album)}
                >
                  <StudioIcon name="share" />
                  分享相簿
                </button>
              )}
            </>
          }
          utilities={
            <>
              {focused && (
                <button
                  type="button"
                  className="owner-more-review"
                  onClick={() => {
                    setPolicyOpened(true);
                    setReopenOnly(false);
                    setSubmissionsOpened(true);
                  }}
                >
                  <StudioIcon name="check" />
                  挑片紀錄與匯出
                </button>
              )}
              <OwnerClientActivity albumId={album.id} />
            </>
          }
          {...(editable && ['draft', 'active'].includes(album.state)
            ? {
                uploadContext: {
                  workspaceId: album.workspaceId,
                  projectId: album.projectId,
                  versioningMode,
                },
              }
            : {})}
        />
      )}
      {policyOpened && editable && (
        <section hidden={!submissionsOpened}>
          <AlbumSelectionPolicyConfiguration
            key={album.id}
            albumId={album.id}
          />
          <AlbumSharedReviews
            key={'shared:' + album.id}
            albumId={album.id}
            projectId={album.projectId}
          />
        </section>
      )}
      {!focused && submissionsOpened && (
        <AlbumSubmissions
          albumId={album.id}
          albumName={album.name}
          reopenOnly={reopenOnly}
        />
      )}
    </li>
  );
}

function ContentRouter({
  guestEntryCredential = { token: null, invalid: false },
  actorId,
}: { guestEntryCredential?: GuestEntryCredential; actorId?: string } = {}) {
  const segments = window.location.pathname.split('/').filter(Boolean);
  if (segments[0] === 'guest') {
    if (segments[1] === 'history' && segments.length === 2) {
      return <GuestHistoryPage />;
    }
    if (
      segments[1] === 'albums' &&
      segments.length === 4 &&
      segments[3] === 'enter' &&
      z.uuid().safeParse(segments[2]).success
    ) {
      return (
        <GuestEntryPage
          albumId={segments[2] ?? ''}
          credential={guestEntryCredential}
        />
      );
    }
    if (
      segments[1] === 'albums' &&
      segments.length === 5 &&
      segments[3] === 'shared' &&
      z.uuid().safeParse(segments[2]).success &&
      z.uuid().safeParse(segments[4]).success
    ) {
      return (
        <GuestSharedReviewPage
          key={segments[2] + ':' + segments[4]}
          albumId={segments[2] ?? ''}
          reviewId={segments[4] ?? ''}
        />
      );
    }
    if (
      segments[1] === 'albums' &&
      segments.length === 3 &&
      z.uuid().safeParse(segments[2]).success
    ) {
      return <GuestAlbumPage albumId={segments[2] ?? ''} />;
    }
    return <HomePage notFound />;
  }
  if (
    segments.length === 0 ||
    (segments.length === 1 && segments[0] === 'dashboard')
  ) {
    return <WorkspacesPage />;
  }
  if (segments[0] !== 'dashboard') return <LoadError code="NOT_FOUND" />;
  if (segments[1] === 'account' && segments.length === 2)
    return <StudioAccountPage />;
  if (segments[1] === 'workspaces' && segments.length === 4) {
    const section = segments[3];
    if (
      section === 'history' ||
      section === 'settings' ||
      section === 'invites'
    )
      return actorId ? (
        <StudioWorkspacePage
          key={segments[2] + ':' + section + ':' + actorId}
          workspaceId={segments[2] ?? ''}
          actorId={actorId}
          section={section}
        />
      ) : (
        <LoadError code="OWNER_REQUIRED" />
      );
  }

  if (segments[1] === 'workspaces' && segments.length === 3) {
    return actorId ? (
      <ProjectsPage workspaceId={segments[2] ?? ''} />
    ) : (
      <LoadError code="OWNER_REQUIRED" />
    );
  }
  if (segments[1] === 'projects' && segments.length === 3) {
    return actorId ? (
      <ProjectPage projectId={segments[2] ?? ''} actorId={actorId} />
    ) : (
      <LoadError code="OWNER_REQUIRED" />
    );
  }
  return <LoadError code="NOT_FOUND" />;
}

function OwnerWorkspaceShell({
  children,
  signingOut,
  signOutError,
  onSignOut,
  resolvedProjectId,
}: {
  children: React.ReactNode;
  signingOut: boolean;
  signOutError: string | null;
  onSignOut: () => void;
  resolvedProjectId?: string;
}) {
  const segments = window.location.pathname.split('/').filter(Boolean);
  const projectId =
    resolvedProjectId ??
    (segments[0] === 'dashboard' &&
    segments[1] === 'projects' &&
    segments.length === 3 &&
    z.uuid().safeParse(segments[2]).success
      ? segments[2]
      : null);
  const routeWorkspace =
    segments[1] === 'workspaces' && z.uuid().safeParse(segments[2]).success
      ? segments[2]
      : undefined;
  const context = useResource(
    projectId
      ? '/api/v1/projects/' + projectId + '/albums'
      : routeWorkspace
        ? '/api/v1/projects?workspaceId=' + encodeURIComponent(routeWorkspace)
        : '/api/v1/workspaces',
    ownerWorkspaceContextResponse,
  );
  // On the all-workspaces page the shell follows the workspace the Owner last
  // used (if still listed), otherwise the first one.
  const current =
    context.status === 'ready'
      ? 'workspace' in context.value
        ? context.value.workspace
        : (context.value.workspaces.find(
            (workspace) => workspace.id === lastWorkspace(),
          ) ?? context.value.workspaces[0])
      : undefined;
  const scoped = context.status === 'ready' && 'workspace' in context.value;
  useEffect(() => {
    if (scoped) rememberWorkspace(current?.id);
  }, [scoped, current?.id]);
  return (
    <StudioShell
      workspaceId={current?.id}
      workspaceName={current?.name}
      accountLabel="管理員"
      signingOut={signingOut}
      signOutError={signOutError}
      onSignOut={onSignOut}
    >
      {children}
    </StudioShell>
  );
}

function OwnerShortRoute({
  actorId,
  signingOut,
  signOutError,
  onSignOut,
}: {
  actorId: string;
  signingOut: boolean;
  signOutError: string | null;
  onSignOut: () => void;
}) {
  const [initialPath] = useState(() => window.location.pathname);
  const match = /^\/(a|p)\/([0-9a-z]{6,11})$/.exec(initialPath);
  const path = match
    ? '/api/v1/links/' + (match[1] === 'a' ? 'album' : 'photo') + '/' + match[2]
    : '';
  const resource = useResource(path, resolvedLinkSchema);
  const [link, setLink] = useState<ResolvedLink | null>(null);
  useEffect(() => {
    if (resource.status !== 'ready') return;
    let active = true;
    const resolved = resource.value;
    queueMicrotask(() => {
      if (!active) return;
      // Background revalidation may complete after navigation to another album
      // or the project list. Never restore the entry URL in that case.
      if (window.location.pathname === initialPath)
        writeContentLink(initialPath, resolved, false);
      setLink(resolved);
    });
    return () => {
      active = false;
    };
  }, [initialPath, resource]);
  if (!match) return <LoadError code="NOT_FOUND" />;
  if (
    resource.status === 'error' &&
    (!link || window.location.pathname === initialPath)
  )
    return <LoadError code={resource.code} />;
  if (!link) return <PageLoading />;
  return (
    <OwnerWorkspaceShell
      resolvedProjectId={link.projectId}
      signingOut={signingOut}
      signOutError={signOutError}
      onSignOut={onSignOut}
    >
      <ProjectPage
        projectId={link.projectId}
        actorId={actorId}
        initialAlbum={link.album}
      />
    </OwnerWorkspaceShell>
  );
}

function OwnerApp() {
  const [initialPath] = useState(() => window.location.pathname);
  const router = useRouter();
  const me = useResource('/api/v1/me', meResponse);
  const [signingOut, setSigningOut] = useState(false);
  const signingOutLock = useRef(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  async function signOut() {
    if (signingOutLock.current) return;
    signingOutLock.current = true;
    setSigningOut(true);
    setSignOutError(null);
    try {
      const response = await fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok) throw new Error('SIGN_OUT_FAILED');
      router.replace('/');
    } catch {
      signingOutLock.current = false;
      setSigningOut(false);
      setSignOutError('無法確認登出完成，請再試一次。');
    }
  }
  if (me.status === 'loading') return <PageLoading />;
  if (me.status === 'error' && me.statusCode === 401) {
    // 登入過期要回原頁，不能丟到首頁；其他沒登入的網址顯示首頁。
    const path = window.location.pathname;
    if (
      path === '/dashboard' ||
      path.startsWith('/dashboard/') ||
      /^\/(a|p)\//.test(path)
    )
      return <LoginPanel />;
    return <HomePage notFound={path !== '/'} />;
  }
  if (me.status === 'error') return <LoadError code={me.code} />;
  if (/^\/(a|p)\//.test(initialPath))
    return (
      <OwnerShortRoute
        actorId={me.value.actor.id}
        signingOut={signingOut}
        signOutError={signOutError}
        onSignOut={() => void signOut()}
      />
    );
  return (
    <OwnerWorkspaceShell
      signingOut={signingOut}
      signOutError={signOutError}
      onSignOut={() => void signOut()}
    >
      <ContentRouter actorId={me.value.actor.id} />
    </OwnerWorkspaceShell>
  );
}

function GuestShortEntry({
  code,
  credential,
}: {
  code: string;
  credential: GuestEntryCredential;
}) {
  const [resolved, setResolved] = useState<ResolvedLink | null>(null);
  const [failure, setFailure] = useState<number | null>(null);
  useEffect(() => {
    if (!credential.token || credential.invalid) return;
    const controller = new AbortController();
    // This POST resolves the link only. Session creation is a separate exchange.
    void readGuestLinkLookup(
      (signal) =>
        fetch('/api/guest/short-entry', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, token: credential.token }),
          signal,
        }),
      controller.signal,
    )
      .then(async (response) => {
        if (!response.ok)
          throw new ApiFailure(response.status, 'GUEST_ACCESS_REQUIRED');
        return resolvedLinkSchema.parse(await response.json());
      })
      .then((link) => {
        if (!controller.signal.aborted) setResolved(link);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setFailure(error instanceof ApiFailure ? error.statusCode : 503);
      });
    return () => controller.abort();
  }, [code, credential.token, credential.invalid]);
  if (!credential.token || credential.invalid)
    return <HomePage notice={guestLinkFailureNotice(401)} />;
  if (failure !== null)
    return <HomePage notice={guestLinkFailureNotice(failure)} />;
  if (!resolved) return <PageLoading />;
  return (
    <GuestEntryPage
      albumId={resolved.albumId}
      albumLinkId={resolved.albumLinkId}
      credential={credential}
    />
  );
}

function GuestShortAlbum() {
  const [initialPath] = useState(() => window.location.pathname);
  const match =
    /^\/s\/(p\/)?([0-9a-z]{6,11})(\/(?:albums|history|shared\/[0-9a-f-]{36}))?$/.exec(
      initialPath,
    );
  const path = match
    ? '/api/guest/links/' + (match[1] ? 'photo' : 'album') + '/' + match[2]
    : '';
  const resource = useResource(path, resolvedLinkSchema);
  const [link, setLink] = useState<ResolvedLink | null>(null);
  useEffect(() => {
    if (resource.status !== 'ready') return;
    let active = true;
    const resolved = resource.value;
    queueMicrotask(() => {
      if (!active) return;
      writeContentLink(initialPath, resolved, false);
      setLink(resolved);
    });
    return () => {
      active = false;
    };
  }, [initialPath, resource]);
  if (!match || (match[1] && match[3])) return <HomePage notFound />;
  if (resource.status === 'error')
    return <HomePage notice={guestLinkFailureNotice(resource.statusCode)} />;
  if (!link) return <PageLoading />;
  if (match[3]?.startsWith('/shared/'))
    return (
      <GuestSharedReviewPage
        albumId={link.albumId}
        reviewId={match[3].slice(8)}
      />
    );
  if (match[3] === '/history')
    return (
      <GuestHistoryPage
        albumId={link.albumId}
        returnPath={guestAlbumPath(link.albumLinkId)}
      />
    );
  return match[3] ? (
    <GuestAlbumIndex link={link} />
  ) : (
    <GuestAlbumPage albumId={link.albumId} />
  );
}

function GuestAlbumIndex({ link }: { link: ResolvedLink }) {
  const resource = useResource(
    '/api/guest/albums/' + link.albumId + '/heading',
    guestAlbumHeadingSchema,
  );
  if (resource.status === 'loading') return <PageLoading />;
  if (resource.status === 'error') return <LoadError code={resource.code} />;
  return (
    <main className="guest-studio guest-album-index">
      <header className="guest-album-index-top">
        <a href={guestAlbumPath(link.albumLinkId)} aria-label="返回相簿">
          <StudioIcon name="chevronDown" className="guest-hero-back-arrow" />
          返回相簿
        </a>
        <GuestDeliveryNotifications albumId={link.albumId} />
      </header>
      <GuestHeroCover
        titleAs="h1"
        source={
          resource.value.cover
            ? `/api/guest/photos/${resource.value.cover.photoId}/versions/${resource.value.cover.versionId}/assets/preview`
            : null
        }
        eyebrow={resource.value.workspace}
        heading={resource.value.project}
        meta={`${resource.value.albums?.length ?? 0} 本相簿`}
      />
      <h2 className="sr-only">所有相簿</h2>
      <ul>
        {resource.value.albums?.map((album) => (
          <li key={album.id}>
            <a href={guestAlbumPath(album.linkId)}>
              <div className="guest-album-index-cover">
                {album.cover ? (
                  <img
                    alt=""
                    loading="lazy"
                    src={`/api/guest/photos/${album.cover.photoId}/versions/${album.cover.versionId}/assets/preview`}
                  />
                ) : (
                  <StudioIcon name="album" />
                )}
              </div>
              <span>{album.name}</span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}

export default function App({
  guestEntryCredential,
}: {
  guestEntryCredential: GuestEntryCredential;
}) {
  const isGuestRoute =
    typeof window !== 'undefined' &&
    window.location.pathname.startsWith('/guest');
  const shortGuest =
    /^\/s\/(?:p\/)?([0-9a-z]{6,11})(?:\/(?:albums|history|shared\/[0-9a-f-]{36}))?$/.exec(
      window.location.pathname,
    );
  if (shortGuest) {
    return guestEntryCredential.token || guestEntryCredential.invalid ? (
      <GuestShortEntry
        code={shortGuest[1]!}
        credential={guestEntryCredential}
      />
    ) : (
      <GuestShortAlbum />
    );
  }
  if (isGuestRoute) {
    return <ContentRouter guestEntryCredential={guestEntryCredential} />;
  }
  return <OwnerApp />;
}
