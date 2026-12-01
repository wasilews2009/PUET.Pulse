import { ChartBar, ImageSquare, Paperclip, PaperPlaneRight, Smiley, X } from '@phosphor-icons/react';
import { minorContentFlags } from '@puet/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { keys, upsertMessage } from '../../api/queries';
import type { Channel, FileItem, Message } from '../../api/types';
import { cx, IconButton, InlineError, Toggle } from '../../components/ui';
import { getSocket } from '../../realtime/socket';
import { useMe } from '../../session/session';
import { NewPollDialog } from '../polls/NewPollDialog';
import { MAX_E2EE_MB, NewE2eePollDialog, useSendEncryptedFile } from './E2eeContent';
import { isInlineImage } from './InlineImage';
import { encrypted, isModerator } from './channel-utils';
import { useSend } from './useSend';

const EmojiPanel = lazy(() => import('./EmojiPicker'));

const MAX_MB = 50;
/** Pictures per message (same limit as the API). */
export const MAX_IMAGES = 10;

interface Staged {
  id: string;
  file: File;
  url: string;
}

function clientId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Screenshots from the clipboard arrive as "image.png": give them a readable, unique name. */
export function pastedName(f: File, now = new Date()): string {
  if (f.name && f.name !== 'image.png' && f.name !== 'image') return f.name;
  const ext = f.type === 'image/jpeg' ? 'jpg' : f.type === 'image/webp' ? 'webp' : 'png';
  const p = (n: number) => String(n).padStart(2, '0');
  return `image-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.${ext}`;
}

/**
 * Sends staged pictures with an optional caption.
 * Official channels: each picture is uploaded (quarantine, ClamAV) and the message
 * references them; «лише в чаті» uploads stay out of the file list.
 * Encrypted rooms: each picture is encrypted on this device (AES-256-GCM, key in
 * the Megolm message); the caption follows as an encrypted text message.
 */
export function useSendImages(channel: Channel) {
  const qc = useQueryClient();
  const sealed = useSendEncryptedFile(channel);
  const send = useSend(channel, null);
  return useMutation({
    mutationFn: async ({ files: picked, caption, listed }: { files: File[]; caption: string; listed: boolean }) => {
      if (picked.some((f) => f.size > MAX_MB * 1024 * 1024)) throw new Error('too-large');
      const files = picked.map((f) => new File([f], pastedName(f), { type: f.type }));
      if (encrypted(channel)) {
        for (const file of files) await sealed.mutateAsync({ file, listed });
        if (caption) await send.mutateAsync({ text: caption });
        return;
      }
      const ids: string[] = [];
      for (const file of files) {
        const f = await api<FileItem>(`/channels/${channel.id}/files${listed ? '' : '?inline=true'}`, {
          method: 'POST',
          body: new Uint8Array(await file.arrayBuffer()),
          headers: { 'x-file-name': encodeURIComponent(file.name) },
        });
        ids.push(f.id);
      }
      const m = await api<Message>(`/channels/${channel.id}/messages`, {
        method: 'POST',
        body: { clientMessageId: clientId(), attachmentIds: ids, ...(caption ? { body: caption } : {}) },
      });
      upsertMessage(qc, m);
      if (listed) void qc.invalidateQueries({ queryKey: keys.files(channel.id) });
    },
  });
}

export function Composer({ channel, threadRootId = null, onUploaded }: { channel: Channel; threadRootId?: string | null; onUploaded?: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confidential, setConfidential] = useState(false);
  const [images, setImages] = useState<Staged[]>([]);
  const [listed, setListed] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const emojiBox = useRef<HTMLDivElement>(null);
  const lastTyping = useRef(0);
  const send = useSend(channel, threadRootId);
  // MANDATORY E2EE channels: files are encrypted on this device (the server keeps ciphertext only).
  const sealedFiles = channel.e2eeMode === 'MANDATORY';
  const attachAllowed = !threadRootId;
  const sendSealed = useSendEncryptedFile(channel);
  const sendImages = useSendImages(channel);
  // Encrypted rooms: polls are Megolm events tallied on each device.
  const e2eePollAllowed = !threadRootId && channel.e2eeMode !== 'DISABLED' && !channel.archived;
  // Polls are stored readable by the server, so only unencrypted channels offer them (same rule as the API).
  const moderated = channel.type === 'GOVERNANCE' || channel.type === 'ANNOUNCEMENT' || channel.type === 'EMERGENCY';
  const pollAllowed = !threadRootId && channel.e2eeMode === 'DISABLED' && (!moderated || isModerator(channel));
  const directiveAllowed = !threadRootId && isModerator(channel);
  const [pollOpen, setPollOpen] = useState(false);
  const [directive, setDirective] = useState(false);
  const busy = send.isPending || sendImages.isPending;

  // Staged previews are blob: URLs of local files; release them when they go.
  const staged = useRef(images);
  staged.current = images;
  useEffect(() => () => staged.current.forEach((s) => URL.revokeObjectURL(s.url)), []);

  useEffect(() => {
    if (!emojiOpen) return;
    const close = (e: MouseEvent | globalThis.KeyboardEvent) => {
      if (e instanceof globalThis.KeyboardEvent ? e.key === 'Escape' : !emojiBox.current?.contains(e.target as Node)) setEmojiOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [emojiOpen]);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > MAX_MB * 1024 * 1024) throw new Error('too-large');
      return api<FileItem>(`/channels/${channel.id}/files${confidential ? '?confidential=true' : ''}`, {
        method: 'POST',
        body: new Uint8Array(await file.arrayBuffer()),
        headers: { 'x-file-name': encodeURIComponent(file.name) },
      });
    },
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: keys.files(channel.id) });
      onUploaded?.();
    },
    onError: (e) =>
      setError(
        (e instanceof Error && e.message === 'too-large') || (e instanceof ApiError && e.status === 413)
          ? t('files.tooLarge', { mb: MAX_MB })
          : e instanceof ApiError && e.status === 403
            ? t('files.uploadForbidden')
            : t('files.uploadFailed'),
      ),
  });

  /** Pictures go to the preview strip above the text field; other files keep the old flow. */
  const stage = (files: File[]) => {
    const pics = files.filter((f) => isInlineImage(f.type));
    if (files.some((f) => f.type.startsWith('image/') && !isInlineImage(f.type))) setError(t('image.badType'));
    if (pics.length === 0) return false;
    const room = MAX_IMAGES - staged.current.length;
    if (pics.length > room) setError(t('image.tooMany', { count: MAX_IMAGES }));
    const add = pics.slice(0, Math.max(0, room)).map((file) => ({ id: clientId(), file, url: URL.createObjectURL(file) }));
    setImages((l) => [...l, ...add]);
    textArea.current?.focus();
    return true;
  };

  const unstage = (id: string) =>
    setImages((l) => {
      const gone = l.find((s) => s.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return l.filter((s) => s.id !== id);
    });

  const submit = () => {
    const body = text.trim();
    if (busy || (!body && images.length === 0)) return;
    // Minors: the same filter the API applies, here also for end-to-end encrypted chats.
    if (me.isMinor && body && minorContentFlags(body).length > 0) {
      setError(t('safety.blocked'));
      return;
    }
    if (images.length > 0) {
      sendImages.mutate(
        { files: images.map((s) => s.file), caption: body, listed },
        {
          onSuccess: () => {
            images.forEach((s) => URL.revokeObjectURL(s.url));
            setImages([]);
            setText('');
            setError(null);
          },
          onError: (e) =>
            setError(
              (e instanceof Error && e.message === 'too-large') || (e instanceof ApiError && e.status === 413)
                ? t('files.tooLarge', { mb: encrypted(channel) ? MAX_E2EE_MB : MAX_MB })
                : e instanceof ApiError && e.status === 415
                  ? t('image.badType')
                  : e instanceof ApiError && e.status === 403
                    ? t('files.uploadForbidden')
                    : e instanceof ApiError && e.status === 422
                      ? t('safety.blocked')
                      : t('image.sendFailed'),
            ),
        },
      );
      return;
    }
    send.mutate({ text: body, requiresAck: directive && directiveAllowed }, {
      onSuccess: () => {
        setText('');
        setDirective(false);
        setError(null);
      },
      onError: (e) => setError(e instanceof ApiError && e.status === 422 ? t('safety.blocked') : t('message.failed')),
    });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const onChange = (v: string) => {
    setText(v);
    const now = Date.now();
    if (now - lastTyping.current > 3000) {
      lastTyping.current = now;
      getSocket().emit('typing', { channelId: channel.id });
    }
  };

  /** Ctrl+V of a screenshot or a copied picture (web and desktop alike). */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!attachAllowed) return;
    const files = [...e.clipboardData.files];
    if (files.length > 0 && stage(files)) e.preventDefault();
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!attachAllowed || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (!stage(files)) attachOther(files[0]);
  };

  const attachOther = (f: File | undefined) => {
    if (f && sealedFiles)
      sendSealed.mutate(f, {
        onSuccess: () => setError(null),
        onError: (e) => setError(e.message === 'too-large' ? t('files.tooLarge', { mb: MAX_E2EE_MB }) : e.message === 'type' ? t('e2eeFile.badType') : t('files.uploadFailed')),
      });
    else if (f) upload.mutate(f);
  };

  const insertEmoji = (emoji: string) => {
    const el = textArea.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    if (next.length > 20_000) return;
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  return (
    <div className="border-t border-line bg-surface px-4 py-3" onDragOver={(e) => attachAllowed && e.preventDefault()} onDrop={onDrop}>
      {error && (
        <div className="mb-2">
          <InlineError>{error}</InlineError>
        </div>
      )}
      {(upload.isPending || sendSealed.isPending || sendImages.isPending) && (
        <p role="status" className="mb-2 caption-4 text-muted">
          {t('files.uploading')}
        </p>
      )}
      {images.length > 0 && (
        <div className="mb-2 flex flex-col gap-2">
          <ul className="flex flex-wrap gap-2" aria-label={t('image.staged')}>
            {images.map((s) => (
              <li key={s.id} className="relative">
                <img src={s.url} alt={s.file.name} className="size-20 rounded-lg object-cover ring-1 ring-line" />
                <button
                  type="button"
                  onClick={() => unstage(s.id)}
                  disabled={sendImages.isPending}
                  aria-label={t('image.remove', { name: s.file.name })}
                  className="absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full bg-ink text-surface shadow-sm hover:opacity-90"
                >
                  <X size={14} weight="bold" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <Toggle checked={listed} onChange={setListed} label={t('image.saveToFiles')} disabled={sendImages.isPending} />
          <p className="caption-5 text-muted">{listed ? t('image.savedHint') : t('image.chatOnlyHint')}</p>
        </div>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {!threadRootId && (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                const rest = files.filter((f) => !isInlineImage(f.type));
                stage(files);
                attachOther(rest[0]);
                e.target.value = '';
              }}
            />
            <IconButton
              label={attachAllowed ? t('message.attach') : t('message.attachDisabledE2ee')}
              disabled={!attachAllowed || upload.isPending || sendSealed.isPending || sendImages.isPending}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={22} />
            </IconButton>
          </>
        )}
        {(pollAllowed || e2eePollAllowed) && (
          <IconButton label={t('poll.create')} onClick={() => setPollOpen(true)}>
            <ChartBar size={22} />
          </IconButton>
        )}
        <label className="min-w-0 flex-1">
          <span className="sr-only">{threadRootId ? t('message.placeholderThread') : t('message.placeholder')}</span>
          <textarea
            ref={textArea}
            rows={1}
            value={text}
            maxLength={20_000}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKey}
            onPaste={onPaste}
            placeholder={images.length > 0 ? t('image.caption') : threadRootId ? t('message.placeholderThread') : t('message.placeholder')}
            className="block max-h-40 min-h-10 w-full resize-none rounded-xl border border-line bg-surface-2 px-3 py-2 body-6 [field-sizing:content] placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </label>
        <div ref={emojiBox} className="relative">
          <IconButton label={t('emoji.open')} aria-expanded={emojiOpen} aria-haspopup="dialog" onClick={() => setEmojiOpen((v) => !v)}>
            <Smiley size={22} />
          </IconButton>
          {emojiOpen && (
            <div role="dialog" aria-label={t('emoji.title')} className="absolute right-0 bottom-12 z-30">
              <Suspense fallback={<div className="flex h-[22rem] w-[min(22rem,calc(100vw-2rem))] items-center justify-center rounded-2xl border border-line bg-surface caption-4 text-muted shadow-lg">{t('emoji.loading')}</div>}>
                <EmojiPanel onPick={insertEmoji} />
              </Suspense>
            </div>
          )}
        </div>
        <button
          type="submit"
          aria-label={t('message.send')}
          title={t('message.send')}
          disabled={(!text.trim() && images.length === 0) || busy}
          className={cx(
            'flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-on-accent transition-[background-color,transform,opacity] duration-300 ease-pulse hover:bg-accent-hover active:scale-[0.98] disabled:opacity-40',
          )}
        >
          {images.length > 0 ? <ImageSquare size={20} weight="fill" aria-hidden="true" /> : <PaperPlaneRight size={20} weight="fill" />}
        </button>
      </form>
      {((attachAllowed && !sealedFiles && channel.type !== 'DIRECT' && channel.type !== 'PRIVATE_GROUP') || directiveAllowed) && (
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
          {attachAllowed && !sealedFiles && channel.type !== 'DIRECT' && channel.type !== 'PRIVATE_GROUP' && images.length === 0 && (
            <Toggle checked={confidential} onChange={setConfidential} label={t('message.attachConfidential')} />
          )}
          {directiveAllowed && <Toggle checked={directive} onChange={setDirective} label={t('directive.toggle')} />}
        </div>
      )}
      {pollAllowed && <NewPollDialog channel={channel} open={pollOpen} onClose={() => setPollOpen(false)} />}
      {e2eePollAllowed && <NewE2eePollDialog channel={channel} open={pollOpen} onClose={() => setPollOpen(false)} />}
    </div>
  );
}
