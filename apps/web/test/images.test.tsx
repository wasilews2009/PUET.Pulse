import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Channel, Message, MessageAttachment } from '../src/api/types';

vi.mock('../src/session/session', () => ({
  useMe: () => ({ userId: '00000000-0000-4000-8000-0000000000aa', roles: [] }),
}));
vi.mock('../src/api/queries', async (orig) => ({
  ...(await orig<typeof import('../src/api/queries')>()),
  useCard: () => ({ data: undefined }),
}));
const served = new Map<string, Uint8Array>();
vi.mock('../src/api/client', async (orig) => ({
  ...(await orig<typeof import('../src/api/client')>()),
  apiBytes: async (path: string) => ({ bytes: served.get(path) ?? new Uint8Array(), type: 'application/octet-stream' }),
}));

const { Bubble } = await import('../src/features/chat/MessageList');
const { pastedName } = await import('../src/features/chat/Composer');
const { parseFile, FILE_MSG } = await import('../src/features/chat/E2eeContent');

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

beforeAll(() => {
  let n = 0;
  URL.createObjectURL = () => `blob:test/${++n}`;
  URL.revokeObjectURL = () => undefined;
});

const channel = { id: '00000000-0000-4000-8000-000000000001', type: 'ACADEMIC_GROUP', e2eeMode: 'DISABLED', role: 'MEMBER', threadsRequired: false } as unknown as Channel;
const att = (id: string, status: MessageAttachment['status']): MessageAttachment => ({ id, fileName: 'image.png', mimeType: 'image/png', sizeBytes: PNG.length, listed: false, status });
const message = (attachments: MessageAttachment[], body: string | null = null): Message => ({
  id: '00000000-0000-4000-8000-000000000002',
  channelId: channel.id,
  senderId: '00000000-0000-4000-8000-0000000000bb',
  senderDeviceId: null,
  threadRootId: null,
  scheme: 'NONE',
  body,
  ciphertext: null,
  isPriority: false,
  attachments,
  createdAt: '2026-12-01T09:15:00.000Z',
  editedAt: null,
  expiresAt: null,
  deleted: false,
});
const show = (m: Message) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ol>
        <Bubble m={m} channel={channel} showAuthor />
      </ol>
    </QueryClientProvider>,
  );

describe('pictures in messages', () => {
  it('shows a scanned picture inside the bubble with its caption', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1';
    served.set(`/files/${id}/view`, PNG);
    const { container } = show(message([att(id, 'READY')], 'Аудиторія 214'));
    expect(screen.getByText('Аудиторія 214')).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/));
  });

  it('waits for the virus scan before fetching anything', () => {
    const { container } = show(message([att('00000000-0000-4000-8000-0000000000c2', 'PENDING')]));
    expect(screen.getByText(/антивірусом/)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('content spoofing: bytes that are not a PNG, JPEG or WebP picture are never shown as one', async () => {
    const id = '00000000-0000-4000-8000-0000000000c3';
    served.set(`/files/${id}/view`, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'));
    const { container } = show(message([att(id, 'READY')]));
    await waitFor(() => expect(screen.getByText(/Не вдалося показати/)).toBeInTheDocument());
    expect(container.querySelector('img')).toBeNull();
  });

  it('gives clipboard screenshots a readable name and keeps real names', () => {
    const at = new Date(2026, 11, 1, 9, 5, 7);
    expect(pastedName(new File([PNG], 'image.png', { type: 'image/png' }), at)).toBe('image-2026-12-01-090507.png');
    expect(pastedName(new File([PNG], 'Розклад.png', { type: 'image/png' }), at)).toBe('Розклад.png');
  });

  it('encrypted pictures sent «лише в чаті» are marked so on every device; older files count as listed', () => {
    const base = { msgtype: FILE_MSG, body: 'a.png', info: { mimetype: 'image/png', size: 10 }, file: { blobId: '00000000-0000-4000-8000-0000000000d1' } };
    expect(parseFile(base)?.listed).toBe(true);
    expect(parseFile({ ...base, listed: false })?.listed).toBe(false);
  });
});
