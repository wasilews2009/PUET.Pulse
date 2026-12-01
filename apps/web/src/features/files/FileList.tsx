import { DownloadSimple, Eye, File, FilePdf, FileImage, FileText, Lock, ShareFat, ShieldCheck, Spinner, Warning } from '@phosphor-icons/react';
import { useMutation, useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { API_BASE, ApiError, api } from '../../api/client';
import { useCard, useChannels, useFiles, useMessages } from '../../api/queries';
import type { Channel, FileItem, Message } from '../../api/types';
import { useMe } from '../../session/session';
import { AttachmentCard, parseFile, type FileContent } from '../chat/E2eeContent';
import { decryptOptions } from '../chat/useDecrypted';
import { Badge, Dialog, EmptyState, InlineError, Skeleton, formatBytes, formatDateTime } from '../../components/ui';
import { pick } from '../../i18n';
import { channelName } from '../chat/channel-utils';

/**
 * «Переслати»: copy a released file into another chat. The API decides
 * (confidential files never move, files of the Chancellery, HR, Finance and
 * Legal stay inside their unit); the list only leaves out chats that cannot
 * take files at all.
 */
function TargetName({ c }: { c: Channel }) {
  const { t, i18n } = useTranslation();
  const peer = useCard(c.type === 'DIRECT' ? c.peerId : null);
  return <>{channelName(c, i18n.language, peer.data, t('chats.hiddenUser'))}</>;
}

function ForwardDialog({ f, from, open, onClose }: { f: FileItem; from: Channel; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const channels = useChannels();
  const [done, setDone] = useState<Channel | null>(null);
  const forward = useMutation({
    mutationFn: (to: Channel) => api<FileItem>(`/files/${f.id}/forward`, { method: 'POST', body: { channelId: to.id } }),
    onSuccess: (_r, to) => setDone(to),
  });
  const targets = (channels.data ?? []).filter((c) => c.id !== from.id && !c.archived && c.e2eeMode !== 'MANDATORY' && c.role !== 'READ_ONLY');
  const close = () => {
    setDone(null);
    forward.reset();
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={t('files.forwardTitle', { name: f.fileName })}>
      <div className="flex flex-col gap-3">
        {from.forwardRestricted && <p className="rounded-lg bg-surface-2 px-3 py-2 caption-4 text-muted">{t('files.forwardRestricted')}</p>}
        {done && (
          <p className="rounded-lg bg-surface-2 px-3 py-2 caption-4 text-success" role="status">
            {t('files.forwardedTo')} <TargetName c={done} />
          </p>
        )}
        {forward.isError && (
          <InlineError>{forward.error instanceof ApiError && forward.error.status === 403 ? t('files.forwardDenied') : t('app.error')}</InlineError>
        )}
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {targets.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={forward.isPending}
                onClick={() => forward.mutate(c)}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left body-5 transition-colors duration-300 ease-pulse hover:bg-surface-hover disabled:opacity-50"
              >
                <span className="truncate">
                  <TargetName c={c} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

function TypeIcon({ f }: { f: FileItem }) {
  const Icon = f.mimeType === 'application/pdf' ? FilePdf : f.mimeType.startsWith('image/') ? FileImage : f.mimeType.startsWith('text/') ? FileText : File;
  return <Icon size={28} aria-hidden="true" className="shrink-0 text-primary" />;
}

function Row({ f, channel }: { f: FileItem; channel: Channel }) {
  const { t, i18n } = useTranslation();
  const uploader = useCard(f.uploaderId);
  const ready = f.status === 'READY';
  const [forwarding, setForwarding] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
      <TypeIcon f={f} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className="truncate body-5">{f.fileName}</span>
          {f.confidential && (
            <Badge tone="accent">
              <Lock size={12} aria-hidden="true" />
              {t('files.confidential')}
            </Badge>
          )}
        </span>
        <span className="caption-5 text-muted">
          {[
            formatBytes(f.sizeBytes, i18n.language),
            f.pageCount ? t('files.pages', { count: f.pageCount }) : null,
            uploader.data ? pick(i18n.language, uploader.data.fullNameUk, uploader.data.fullNameEn) : null,
            formatDateTime(f.createdAt, i18n.language),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      <span className="flex items-center gap-1 caption-4">
        {f.status === 'PENDING' && <Spinner size={16} className="motion-safe:animate-spin text-muted" aria-hidden="true" />}
        {f.status === 'READY' && <ShieldCheck size={16} className="text-success" aria-hidden="true" />}
        {(f.status === 'REJECTED' || f.status === 'FAILED') && <Warning size={16} className="text-danger" aria-hidden="true" />}
        <span className={f.status === 'READY' ? 'text-muted' : f.status === 'PENDING' ? 'text-muted' : 'text-danger'}>{t(`files.status.${f.status}`)}</span>
      </span>
      {ready && (
        <span className="flex gap-2">
          {f.viewable && (
            <Link to={`/files/${f.id}`} className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1 button-sm text-on-primary hover:bg-primary-hover">
              <Eye size={16} aria-hidden="true" />
              {t('files.open')}
            </Link>
          )}
          {!f.confidential && (
            <a
              href={`${API_BASE}/files/${f.id}/download`}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1 button-sm text-ink hover:bg-surface-hover"
            >
              <DownloadSimple size={16} aria-hidden="true" />
              {t('files.download')}
            </a>
          )}
          {!f.confidential && (
            <button
              type="button"
              onClick={() => setForwarding(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1 button-sm text-ink hover:bg-surface-hover"
            >
              <ShareFat size={16} aria-hidden="true" />
              {t('files.forward')}
            </button>
          )}
        </span>
      )}
      {forwarding && <ForwardDialog f={f} from={channel} open={forwarding} onClose={() => setForwarding(false)} />}
    </li>
  );
}

/**
 * Files of an encrypted room: the server cannot list them (it never sees the
 * key or the name), so they are read from the decrypted history on this device.
 * Pictures sent «лише в чаті» are left out.
 */
function EncryptedFiles({ channel, onCount }: { channel: Channel; onCount: (n: number) => void }) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const history = useMessages(channel.id, null);
  const sealed = (history.data?.pages.flat() ?? []).filter((m) => m.ciphertext && !m.deleted);
  const decrypted = useQueries({ queries: sealed.map((m) => decryptOptions(m, me.userId)) });
  const items = sealed
    .map((m, i) => ({ m, f: parseFile(decrypted[i]?.data?.content) }))
    .filter((x): x is { m: Message; f: FileContent } => !!x.f && x.f.listed);
  useEffect(() => onCount(items.length), [items.length, onCount]);
  if (items.length === 0) return null;
  return (
    <section className="mb-4 flex flex-col gap-2">
      <h4 className="flex items-center gap-1 caption-3 text-muted">
        <Lock size={14} aria-hidden="true" />
        {t('files.encryptedTitle')}
      </h4>
      <ul className="flex flex-col gap-2">
        {items.map(({ m, f }) => (
          <li key={m.id} className="flex flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3">
            <AttachmentCard channelId={channel.id} f={f} />
            <span className="caption-5 text-muted">{formatDateTime(m.createdAt, i18n.language)}</span>
          </li>
        ))}
      </ul>
      {history.hasNextPage && <p className="caption-5 text-muted">{t('files.encryptedHint')}</p>}
    </section>
  );
}

export function FileList({ channel }: { channel: Channel }) {
  const { t } = useTranslation();
  const files = useFiles(channel.id);
  const [sealedCount, setSealedCount] = useState(0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <h3 className="sr-only">{t('files.title')}</h3>
      {files.isPending && (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}
      {files.isError && <InlineError>{t('app.error')}</InlineError>}
      {channel.e2eeMode !== 'DISABLED' && <EncryptedFiles channel={channel} onCount={setSealedCount} />}
      {files.data?.length === 0 && sealedCount === 0 && <EmptyState icon={<File size={28} />} title={t('files.empty')} hint={t('files.emptyHint')} />}
      <ul className="flex flex-col gap-2">
        {files.data?.map((f) => (
          <Row key={f.id} f={f} channel={channel} />
        ))}
      </ul>
    </div>
  );
}
