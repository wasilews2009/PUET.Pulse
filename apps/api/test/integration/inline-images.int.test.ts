/**
 * End-to-end tests of pictures inside chat messages against a real PostgreSQL:
 * «лише в чаті» uploads stay out of the file list, are scanned like every file,
 * attach only to their uploader's message in the same official channel and
 * disappear with that message.
 *
 *   RUN_DB_TESTS=1 DATABASE_URL=... pnpm --filter @puet/api test
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@puet/database';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule, REDIS } from '../../src/app.module';
import { OIDC_PROVIDER, type IdTokenClaims, type OidcProvider } from '../../src/auth/oidc.service';
import { APP_CONFIG, loadConfig } from '../../src/config/config';
import { FilesService } from '../../src/files/files.service';
import { FakeScanner, MALWARE_SCANNER } from '../../src/files/malware-scanner';
import { MemoryObjectStore, OBJECT_STORE } from '../../src/files/object-store';
import { sign } from '../../src/integrations/hmac';
import { DIGEST_STORE, MemoryDigestStore } from '../../src/notifications/digest.store';
import { CA_LOADER } from '../../src/pki/pki.service';
import { createRootCa, loadCa, type CaMaterial } from '../../src/pki/x509';
import { MemoryRealtimeBus, REALTIME_BUS } from '../../src/realtime/realtime.bus';
import { MemorySessionStore, SESSION_STORE } from '../../src/session/session.store';
import { plainPdf } from '../fixtures/pdfs';

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const enabled = process.env.RUN_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const WEB = 'https://pulse.test';
const SERVER_NAME = 'pulse.test';
const sfx = randomUUID().slice(0, 8).toUpperCase();

const clients = {
  hr: { id: randomUUID(), secret: 'h'.repeat(40), tenantCode: 'PUET_MAIN', kinds: ['HR_STAFF', 'TEACHING_LOAD', 'OFFBOARDING'] },
  edebo: { id: randomUUID(), secret: 'e'.repeat(40), tenantCode: 'PUET_MAIN', kinds: ['EDEBO_STUDENTS', 'OFFBOARDING'] },
  lyceum: { id: randomUUID(), secret: 'l'.repeat(40), tenantCode: 'PUET_LYCEUM', kinds: ['EDEBO_STUDENTS', 'HR_STAFF'] },
};

let nextClaims: IdTokenClaims = { sub: 'nobody' };
const fakeOidc: OidcProvider = {
  authorizationUrl: async (p) => `https://sso.test/auth?state=${p.state}${p.acr ? `&acr_values=${p.acr}` : ''}`,
  exchange: async () => nextClaims,
  endSessionUrl: async () => undefined,
};

interface Att {
  id: string;
  listed: boolean;
  status: string;
  mimeType: string;
}
interface Msg {
  id: string;
  body: string | null;
  attachments: Att[];
}

describe.skipIf(!enabled)('Pictures in messages (PostgreSQL)', () => {
  let app: INestApplication;
  let base: string;
  let ca: CaMaterial;
  const store = new MemoryObjectStore();
  const prisma = new PrismaClient();
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let groupChannelId: string;

  async function http(path: string, init: RequestInit & { cookie?: string; persona?: string } = {}) {
    const headers = new Headers(init.headers);
    if (init.cookie) headers.set('cookie', init.cookie);
    if (init.persona) headers.set('x-pulse-persona', init.persona);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    if (init.method && init.method !== 'GET') headers.set('origin', WEB);
    return fetch(`${base}${path}`, { ...init, headers, redirect: 'manual' });
  }
  const as = (who: string, persona?: string) => ({
    get: (path: string) => http(path, { cookie: cookies[who]!, ...(persona ? { persona } : {}) }),
    post: (path: string, body: unknown = {}) => http(path, { method: 'POST', cookie: cookies[who]!, body: JSON.stringify(body), ...(persona ? { persona } : {}) }),
    del: (path: string) => http(path, { method: 'DELETE', cookie: cookies[who]! }),
    upload: (channelId: string, bytes: Buffer, name: string, query = '') =>
      http(`/channels/${channelId}/files${query}`, {
        method: 'POST',
        cookie: cookies[who]!,
        body: bytes,
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
      }),
  });
  const json = async <T>(res: Response) => (await res.json()) as T;

  async function webhook(client: keyof typeof clients, path: string, payload: unknown) {
    const body = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    const res = await fetch(`${base}/integrations/${path}`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-puet-client': client,
        'x-puet-signature': sign(clients[client].secret, t, body),
        'idempotency-key': randomUUID(),
      },
    });
    expect(res.status).toBe(200);
    return res.json();
  }

  async function login(who: string, claims: IdTokenClaims) {
    nextClaims = claims;
    let res = await http('/auth/login?returnTo=/chats');
    let state = new URL(res.headers.get('location')!).searchParams.get('state')!;
    res = await http(`/auth/callback?code=c&state=${state}`);
    const location = res.headers.get('location')!;
    if (location.startsWith('https://sso.test/')) {
      state = new URL(location).searchParams.get('state')!;
      res = await http(`/auth/callback?code=c&state=${state}`);
    }
    const sc = res.headers.get('set-cookie');
    if (!sc) throw new Error(`login failed for ${who}`);
    cookies[who] = sc.split(';')[0]!;
  }

  beforeAll(async () => {
    const root = await createRootCa({ commonName: 'PUET Internal CA (test)', years: 10 });
    ca = await loadCa(root.certificatePem, root.privateKeyPem);
    const config = loadConfig({
      NODE_ENV: 'test',
      WEB_ORIGIN: WEB,
      REDIS_URL: 'redis://unused',
      OIDC_ISSUER_URL: 'https://sso.test/realms/puet',
      OIDC_CLIENT_ID: 'pulse',
      OIDC_CLIENT_SECRET: 'secret',
      OIDC_REDIRECT_URI: `${WEB}/api/auth/callback`,
      INTEGRATION_CLIENTS: JSON.stringify(clients),
      JOBS_ENABLED: 'false',
      E2EE_SERVER_NAME: SERVER_NAME,
      TRUST_INTAKE_SECRET: 't'.repeat(48),
      FILE_SCAN_INLINE: 'false',
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .overrideProvider(REDIS)
      .useValue({})
      .overrideProvider(SESSION_STORE)
      .useValue(new MemorySessionStore())
      .overrideProvider(OIDC_PROVIDER)
      .useValue(fakeOidc)
      .overrideProvider(REALTIME_BUS)
      .useValue(new MemoryRealtimeBus())
      .overrideProvider(DIGEST_STORE)
      .useValue(new MemoryDigestStore())
      .overrideProvider(OBJECT_STORE)
      .useValue(store)
      .overrideProvider(MALWARE_SCANNER)
      .useValue(new FakeScanner())
      .overrideProvider(CA_LOADER)
      .useValue(async () => ca)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true, logger: ['error'] });
    await app.listen(0);
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const main = await prisma.tenant.findUniqueOrThrow({ where: { code: 'PUET_MAIN' } });
    void main;

    await webhook('hr', 'hr/staff', {
      records: [
        { hrId: `O-${sfx}`, corporateId: `O-${sfx}`, email: `o-${sfx}@puet.test`, fullNameUk: 'Омбудсмен Тест', position: 'Студентський омбудсмен', orgUnitCodes: ['OMBUDSMAN'], roles: [{ role: 'TRUST_SERVICE_OFFICER', orgUnitCode: 'OMBUDSMAN' }] },
        { hrId: `L-${sfx}`, corporateId: `L-${sfx}`, email: `l-${sfx}@puet.test`, fullNameUk: 'Викладач Дев’ять', position: 'Доцент', primaryDepartmentCode: 'COMPUTER_SCIENCE_IT', roles: [{ role: 'LECTURER' }] },
        { hrId: `C-${sfx}`, corporateId: `C-${sfx}`, email: `c-${sfx}@puet.test`, fullNameUk: 'Діловод Канцелярії', position: 'Діловод', orgUnitCodes: ['CHANCELLERY'], roles: [{ role: 'ADMIN_STAFF', orgUnitCode: 'CHANCELLERY' }] },
      ],
    });
    await webhook('lyceum', 'edebo/students', {
      records: ['P1', 'P2'].map((n) => ({ edeboId: `${n}-${sfx}`, corporateId: `${n}-${sfx}`, email: `${n.toLowerCase()}-${sfx}@puet.test`, fullNameUk: `Учень ${n}`, educationLevel: 'LYCEUM', groupCode: `10B-${sfx}`, courseYear: 10 })),
    });
    const student = (n: string, group: string) => ({
      edeboId: `${n}-${sfx}`,
      corporateId: `${n}-${sfx}`,
      email: `${n.toLowerCase()}-${sfx}@puet.test`,
      fullNameUk: `Студент ${n}`,
      birthDate: '2004-05-01',
      educationLevel: 'BACHELOR',
      instituteCode: 'NNI_DAYTIME',
      groupCode: group,
      courseYear: 2,
    });
    await webhook('edebo', 'edebo/students', { records: [student('S1', `KN9-${sfx}`), student('S2', `KN9-${sfx}`), student('X', `EK9-${sfx}`)] });
    await webhook('hr', 'teaching-load', {
      semester: { code: `S9-${sfx}`, startsOn: '2026-09-01', endsOn: '2027-01-31', isCurrent: true },
      offerings: [{ externalId: `CO9-${sfx}`, departmentCode: 'COMPUTER_SCIENCE_IT', discipline: { code: `AL-${sfx}`, nameUk: 'Алгоритми', nameEn: 'Algorithms' }, lecturerHrIds: [`L-${sfx}`], groupCodes: [`KN9-${sfx}`] }],
    });
    for (const n of ['S1', 'S2', 'X', 'P1', 'P2']) ids[n] = (await prisma.user.findUniqueOrThrow({ where: { edeboId: `${n}-${sfx}` } })).id;
    ids.C = (await prisma.user.findUniqueOrThrow({ where: { hrId: `C-${sfx}` } })).id;
    ids.O = (await prisma.user.findUniqueOrThrow({ where: { hrId: `O-${sfx}` } })).id;
    ids.L = (await prisma.user.findUniqueOrThrow({ where: { hrId: `L-${sfx}` } })).id;
    groupChannelId = (await prisma.channel.findFirstOrThrow({ where: { type: 'ACADEMIC_GROUP', academicGroup: { code: `KN9-${sfx}` } } })).id;
    for (const n of ['S1', 'S2', 'X', 'L', 'P1']) await login(n, { sub: `sub-${n}-${sfx}`, email: `${n.toLowerCase()}-${sfx}@puet.test`, amr: ['pwd'] });
    await login('O', { sub: `sub-O-${sfx}`, email: `o-${sfx}@puet.test`, amr: ['pwd', 'otp'] });
    await login('C', { sub: `sub-C-${sfx}`, email: `c-${sfx}@puet.test`, amr: ['pwd', 'otp'] });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  });

  const files = () => app.get(FilesService);

  async function picture(who: string, channelId: string, inline: boolean, bytes: Buffer = PNG) {
    const res = await as(who).upload(channelId, bytes, 'image.png', inline ? '?inline=true' : '');
    return { res, id: res.status === 201 ? (await json<{ id: string }>(res)).id : '' };
  }

  it('a picture «лише в чаті» is scanned, shown in the message and kept out of the file list', async () => {
    const { res, id } = await picture('S1', groupChannelId, true);
    expect(res.status).toBe(201);
    const sent = await as('S1').post(`/channels/${groupChannelId}/messages`, { clientMessageId: `pic-${sfx}-1`, attachmentIds: [id] });
    expect(sent.status).toBe(201);
    const m = await json<Msg>(sent);
    expect(m.body).toBeNull();
    expect(m.attachments).toEqual([expect.objectContaining({ id, listed: false, status: 'PENDING', mimeType: 'image/png' })]);
    // A retry with the same client id returns the same message, pictures included.
    const retry = await json<Msg>(await as('S1').post(`/channels/${groupChannelId}/messages`, { clientMessageId: `pic-${sfx}-1`, attachmentIds: [id] }));
    expect(retry.id).toBe(m.id);

    expect(await files().process(id)).toBe('released');
    const history = await json<Msg[]>(await as('S2').get(`/channels/${groupChannelId}/messages`));
    expect(history.find((x) => x.id === m.id)?.attachments[0]?.status).toBe('READY');
    const view = await as('S2').get(`/files/${id}/view`);
    expect(view.status).toBe(200);
    expect(Buffer.from(await view.arrayBuffer()).equals(PNG)).toBe(true);
    const list = await json<{ id: string }[]>(await as('S2').get(`/channels/${groupChannelId}/files`));
    expect(list.map((f) => f.id)).not.toContain(id);
  });

  it('a picture saved to «Файли» is in the message and in the list, and stays there after the message is deleted', async () => {
    const { id } = await picture('S1', groupChannelId, false);
    const m = await json<Msg>(await as('S1').post(`/channels/${groupChannelId}/messages`, { body: 'Розклад консультацій', attachmentIds: [id] }));
    expect(m.attachments).toEqual([expect.objectContaining({ id, listed: true })]);
    expect(m.body).toBe('Розклад консультацій');
    await files().process(id);
    expect((await json<{ id: string }[]>(await as('S2').get(`/channels/${groupChannelId}/files`))).map((f) => f.id)).toContain(id);
    expect((await as('S1').del(`/messages/${m.id}`)).status).toBe(200);
    expect((await as('S2').get(`/files/${id}/view`)).status).toBe(200);
  });

  it('a picture «лише в чаті» goes away with its message', async () => {
    const { id } = await picture('S1', groupChannelId, true);
    await files().process(id);
    // Not attached yet: nobody can open it, not even the uploader.
    expect((await as('S1').get(`/files/${id}/view`)).status).toBe(403);
    const m = await json<Msg>(await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id] }));
    expect((await as('S2').get(`/files/${id}/view`)).status).toBe(200);
    expect((await as('S1').del(`/messages/${m.id}`)).status).toBe(200);
    const history = await json<Msg[]>(await as('S2').get(`/channels/${groupChannelId}/messages`));
    expect(history.find((x) => x.id === m.id)?.attachments).toEqual([]);
    expect((await as('S2').get(`/files/${id}/view`)).status).toBe(403);
    expect((await as('S1').get(`/files/${id}/download`)).status).toBe(403);
  });

  it('IDOR: pictures attach only to their uploader’s message, once, in the same channel', async () => {
    const { id } = await picture('S1', groupChannelId, true);
    // Someone else's upload.
    expect((await as('S2').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id] })).status).toBe(400);
    // Another channel: a DM of the uploader (and encrypted rooms never take server-side pictures).
    const dm = (await json<{ channelId: string }>(await as('S1').post(`/users/${ids.S2}/direct`))).channelId;
    expect((await as('S1').post(`/channels/${dm}/messages`, { body: 'x', attachmentIds: [id] })).status).toBe(400);
    expect((await picture('S1', dm, true)).res.status).toBe(400);
    // Unknown ids look the same as foreign ones.
    expect((await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [randomUUID()] })).status).toBe(400);
    // Once attached, never again.
    expect((await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id] })).status).toBe(201);
    expect((await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id] })).status).toBe(400);
    // Outsiders cannot open it.
    await files().process(id);
    expect((await as('X').get(`/files/${id}/view`)).status).toBe(403);
    // Duplicates and ciphertext with attachments are refused by validation.
    expect((await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id, id] })).status).toBe(400);
  });

  it('only pictures can be kept out of the list or shown inside a message', async () => {
    const pdf = await plainPdf('Order');
    expect((await picture('S1', groupChannelId, true, pdf)).res.status).toBe(415);
    const listedPdf = await picture('S1', groupChannelId, false, pdf);
    expect(listedPdf.res.status).toBe(201);
    expect((await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [listedPdf.id] })).status).toBe(400);
    // DB guardrails: a document can never be hidden, and an attached picture never moves.
    await expect(prisma.fileObject.update({ where: { id: listedPdf.id }, data: { listed: false } })).rejects.toThrow();
    const { id } = await picture('S1', groupChannelId, true);
    const m1 = await json<Msg>(await as('S1').post(`/channels/${groupChannelId}/messages`, { attachmentIds: [id] }));
    const m2 = await json<Msg>(await as('S1').post(`/channels/${groupChannelId}/messages`, { body: 'інше' }));
    expect(m1.attachments).toHaveLength(1);
    await expect(prisma.fileObject.update({ where: { id }, data: { messageId: m2.id } })).rejects.toThrow();
    const s2msg = await json<Msg>(await as('S2').post(`/channels/${groupChannelId}/messages`, { body: 'моє' }));
    const fresh = await picture('S1', groupChannelId, true);
    await expect(prisma.fileObject.update({ where: { id: fresh.id }, data: { messageId: s2msg.id } })).rejects.toThrow();
  });
});
