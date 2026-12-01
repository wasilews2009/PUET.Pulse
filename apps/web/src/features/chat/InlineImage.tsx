import { DownloadSimple, ImageBroken, Spinner } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiBytes } from '../../api/client';
import type { MessageAttachment } from '../../api/types';
import { Button, Dialog } from '../../components/ui';
import { safeName, sniffSafeType, type SafeType } from './E2eeContent';

export const INLINE_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const isInlineImage = (type: string) => INLINE_IMAGE_TYPES.includes(type);

/** True once the element has come near the viewport (pictures of old history load on demand). */
function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return { ref, near };
}

type State = { kind: 'loading' } | { kind: 'ready'; url: string; type: SafeType } | { kind: 'failed' };

/**
 * A picture inside a message. The bytes are fetched (and, in encrypted rooms,
 * decrypted) on this device, checked against the image allowlist by their
 * magic bytes and shown only as a blob: <img>, never as HTML or SVG. Nothing
 * is cached beyond the life of the bubble.
 */
export function InlineImage({ name, load, loadKey }: { name: string; load: () => Promise<Uint8Array>; loadKey: string }) {
  const { t } = useTranslation();
  const { ref, near } = useNearViewport<HTMLDivElement>();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [open, setOpen] = useState(false);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    if (!near) return;
    let live = true;
    let url: string | null = null;
    setState({ kind: 'loading' });
    loader
      .current()
      .then((bytes) => {
        const type = sniffSafeType(bytes);
        if (!type || !isInlineImage(type)) throw new Error('type');
        url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
        if (live) setState({ kind: 'ready', url, type });
        else URL.revokeObjectURL(url);
      })
      .catch(() => live && setState({ kind: 'failed' }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [near, loadKey]);

  const save = () => {
    if (state.kind !== 'ready') return;
    const a = document.createElement('a');
    a.href = state.url;
    a.download = safeName(name, state.type);
    a.click();
  };

  return (
    <div ref={ref} className="max-w-full">
      {state.kind === 'ready' ? (
        <button type="button" onClick={() => setOpen(true)} className="block max-w-full overflow-hidden rounded-xl focus-visible:outline-2 focus-visible:outline-primary" aria-label={t('image.open', { name })}>
          <img src={state.url} alt={name} className="block max-h-80 max-w-full rounded-xl object-contain" />
        </button>
      ) : state.kind === 'failed' ? (
        <ImageStatus icon={<ImageBroken size={20} aria-hidden="true" />} text={t('image.failed')} />
      ) : (
        <ImageStatus icon={<Spinner size={20} aria-hidden="true" className="motion-safe:animate-spin" />} text={t('image.loading')} />
      )}
      {state.kind === 'ready' && (
        <Dialog
          open={open}
          onClose={() => setOpen(false)}
          title={name}
          wide
          footer={
            <Button variant="secondary" icon={<DownloadSimple size={16} aria-hidden="true" />} onClick={save}>
              {t('files.download')}
            </Button>
          }
        >
          <img src={state.url} alt={name} className="mx-auto max-h-[75vh] max-w-full rounded-lg object-contain" />
        </Dialog>
      )}
    </div>
  );
}

function ImageStatus({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <span className="flex h-32 w-56 max-w-full items-center justify-center gap-2 rounded-xl bg-surface-2 px-3 caption-4 text-muted">
      {icon}
      {text}
    </span>
  );
}

/** Pictures of an official channel: scanned on the server, then fetched from the viewer endpoint. */
export function MessageImages({ items }: { items: MessageAttachment[] }) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {items.map((a) =>
        a.status === 'READY' ? (
          <InlineImage key={a.id} name={a.fileName} loadKey={a.id} load={async () => (await apiBytes(`/files/${a.id}/view`)).bytes} />
        ) : a.status === 'PENDING' ? (
          <ImageStatus key={a.id} icon={<Spinner size={20} aria-hidden="true" className="motion-safe:animate-spin" />} text={t('image.scanning')} />
        ) : (
          <ImageStatus key={a.id} icon={<ImageBroken size={20} aria-hidden="true" />} text={t('image.rejected')} />
        ),
      )}
    </div>
  );
}
