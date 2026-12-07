import { Bell, Certificate as CertIcon, DeviceMobile, Key, Moon, Palette, ShieldCheck, User } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { keys } from '../../api/queries';
import type { Certificate, QuietHours } from '../../api/types';
import { Badge, Button, cx, Field, InlineError, Input, Skeleton, Toggle, formatDateTime } from '../../components/ui';
import { pick } from '../../i18n';
import { currentDeviceId, getCrypto, resetCrypto } from '../../e2ee/crypto';
import { useMe } from '../../session/session';
import { useTheme, type ThemeChoice } from '../../theme/theme';
import { LanguageSwitch } from '../shell/LanguageSwitch';
import { disablePush, enablePush, pushState, type PushState } from '../shell/push';
import { deleteKey, saveKey } from '../signatures/keystore';
import { useLocalCertificate } from '../signatures/SignDialog';

function Card({ id, icon, title, hint, children }: { id?: string; icon: ReactNode; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id ?? title}-h`} className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-6">
      <header className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-hover text-primary">{icon}</span>
        <div>
          <h2 id={`${id ?? title}-h`} className="heading-6">
            {title}
          </h2>
          {hint && <p className="body-6 text-muted">{hint}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

const toHm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

function QuietHoursCard() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['quiet-hours'], queryFn: () => api<QuietHours>('/me/quiet-hours') });
  const [v, setV] = useState<QuietHours | null>(null);
  useEffect(() => {
    if (q.data) setV(q.data);
  }, [q.data]);
  const save = useMutation({ mutationFn: (body: QuietHours) => api<QuietHours>('/me/quiet-hours', { method: 'PUT', body: { ...body } }) });
  const days = t('settings.days', { returnObjects: true }) as string[];
  return (
    <Card icon={<Moon size={22} />} title={t('settings.quietHours')} hint={t('settings.quietHoursHint')}>
      {!v ? (
        <Skeleton className="h-24" />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(v);
          }}
        >
          <Toggle checked={v.enabled} onChange={(enabled) => setV({ ...v, enabled })} label={t('settings.enabled')} />
          <div className="flex flex-wrap gap-4">
            <Field label={t('settings.from')}>{(id) => <Input id={id} type="time" value={toHm(v.startMinute)} onChange={(e) => setV({ ...v, startMinute: fromHm(e.target.value) })} />}</Field>
            <Field label={t('settings.to')}>{(id) => <Input id={id} type="time" value={toHm(v.endMinute)} onChange={(e) => setV({ ...v, endMinute: fromHm(e.target.value) })} />}</Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 title-4">{t('settings.weekdays')}</legend>
            <div className="flex flex-wrap gap-2">
              {days.map((d, i) => {
                const n = i + 1;
                const on = v.weekdays.includes(n);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setV({ ...v, weekdays: on ? v.weekdays.filter((x) => x !== n) : [...v.weekdays, n].sort() })}
                    className={cx('min-w-12 rounded-lg border px-3 py-1 button-sm transition-colors duration-300 ease-pulse', on ? 'border-primary bg-primary text-on-primary' : 'border-line text-muted hover:bg-surface-hover')}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <Toggle checked={v.digestEnabled} onChange={(digestEnabled) => setV({ ...v, digestEnabled })} label={t('settings.digest')} />
          <div className="flex items-center gap-3">
            <Button type="submit" loading={save.isPending}>
              {t('app.save')}
            </Button>
            {save.isSuccess && <span role="status" className="caption-4 text-success">{t('app.saved')}</span>}
            {save.isError && <span className="caption-4 text-danger">{t('app.error')}</span>}
          </div>
        </form>
      )}
    </Card>
  );
}

function CertificatesCard() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const { cert: localCert, certs } = useLocalCertificate();
  const create = useMutation({
    mutationFn: async () => {
      const { generateSigningKeyPair, createCsr } = await import('@puet/signing');
      // Non-extractable ECDSA P-256 key: generated here, never exported, never sent.
      const pair = await generateSigningKeyPair();
      const csr = await createCsr(pair);
      const cert = await api<Certificate>('/me/certificates', { method: 'POST', body: { csr } });
      await saveKey({ userId: me.userId, privateKey: pair.privateKey, publicKey: pair.publicKey, certificateId: cert.id, createdAt: new Date().toISOString() });
      return cert;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.certificates });
      void qc.invalidateQueries({ queryKey: ['local-key', me.userId] });
    },
  });
  const revoke = useMutation({
    mutationFn: async (c: Certificate) => {
      await api(`/me/certificates/${c.id}/revoke`, { method: 'POST', body: { reason: 'UNSPECIFIED' } });
      if (c.id === localCert?.id) await deleteKey(me.userId);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.certificates });
      void qc.invalidateQueries({ queryKey: ['local-key', me.userId] });
    },
  });
  const tone = (s: string) => (s === 'ACTIVE' ? 'success' : s === 'REVOKED' ? 'danger' : 'neutral');

  return (
    <Card id="certificates" icon={<CertIcon size={22} />} title={t('settings.certificates')} hint={t('settings.certificatesHint')}>
      {create.isError && <InlineError>{t('app.error')}</InlineError>}
      {certs.isPending ? (
        <Skeleton className="h-16" />
      ) : certs.data?.length === 0 ? (
        <p className="body-6 text-muted">{t('settings.noCertificates')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {certs.data?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-4 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2 body-5">
                  {c.provider === 'EXTERNAL_QES' ? 'КЕП' : 'УЕП'}
                  <Badge tone={tone(c.status)}>{t(`settings.certStatus.${c.status}`, { defaultValue: c.status })}</Badge>
                  {c.id === localCert?.id && <Badge tone="navy">{t('settings.keyHere')}</Badge>}
                </span>
                <span className="truncate caption-5 text-muted">{c.subjectDn}</span>
                <span className="caption-5 text-muted">{t('settings.validUntil', { date: formatDateTime(c.notAfter, i18n.language) })}</span>
              </span>
              {c.status === 'ACTIVE' && c.provider === 'INTERNAL_PKI' && (
                <Button size="sm" variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(c)}>
                  {t('settings.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Button variant="accent" className="self-start" loading={create.isPending} icon={<Key size={18} />} onClick={() => create.mutate()}>
        {create.isPending ? t('settings.creating') : t('settings.createCertificate')}
      </Button>
    </Card>
  );
}

type BackupFailure = 'wrong_passphrase' | 'replaced' | 'no_backup' | 'mismatch' | 'other';
const failureOf = (e: unknown): BackupFailure =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' && ['wrong_passphrase', 'replaced', 'no_backup', 'mismatch'].includes(e.code)
    ? (e.code as BackupFailure)
    : 'other';

const MIN_PASSPHRASE = 12;

/** A new backup under a new master passphrase (first time, change, or "I forgot the old one"). */
function NewBackupForm({ replacing, onDone }: { replacing: boolean; onDone: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const [pass, setPass] = useState('');
  const [repeat, setRepeat] = useState('');
  const [understood, setUnderstood] = useState(!replacing);
  const create = useMutation({
    mutationFn: async () => (await getCrypto(me.userId)).enableBackup(pass),
    onSuccess: () => {
      setPass('');
      setRepeat('');
      onDone();
    },
  });
  const short = pass.length > 0 && pass.length < MIN_PASSPHRASE;
  const mismatch = repeat.length > 0 && repeat !== pass;
  const valid = pass.length >= MIN_PASSPHRASE && repeat === pass && understood;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) create.mutate();
      }}
    >
      <input type="text" name="username" autoComplete="username" value={me.corporateId ?? ''} readOnly hidden />
      {replacing && <p className="rounded-lg bg-surface-hover px-3 py-2 body-6">{t('settings.backupReplaceWarning')}</p>}
      <Field label={t('settings.newPassphrase')} hint={t('settings.passphraseHint')} error={short ? t('settings.passphraseShort', { count: MIN_PASSPHRASE }) : undefined}>
        {(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />}
      </Field>
      <Field label={t('settings.repeatPassphrase')} error={mismatch ? t('settings.passphraseMismatch') : undefined}>
        {(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />}
      </Field>
      {replacing && (
        <label className="flex items-start gap-2 body-6">
          <input type="checkbox" className="mt-1" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          {t('settings.backupReplaceConfirm')}
        </label>
      )}
      <Button type="submit" className="self-start" disabled={!valid} loading={create.isPending}>
        {replacing ? t('settings.replaceBackup') : t('settings.enableBackup')}
      </Button>
      {create.isPending && <p className="caption-4 text-muted">{t('settings.backupWorking')}</p>}
      {create.isError && <InlineError>{t('settings.backupFailed')}</InlineError>}
    </form>
  );
}

function RestoreForm({ onDone }: { onDone: (count: number) => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const [pass, setPass] = useState('');
  const restore = useMutation({
    mutationFn: async () => (await getCrypto(me.userId)).restoreBackup(pass),
    onSuccess: (count) => {
      setPass('');
      onDone(count);
    },
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pass) restore.mutate();
      }}
    >
      <input type="text" name="username" autoComplete="username" value={me.corporateId ?? ''} readOnly hidden />
      <Field label={t('settings.passphrase')}>
        {(id) => <Input id={id} type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />}
      </Field>
      <Button type="submit" className="self-start" disabled={!pass} loading={restore.isPending}>
        {t('settings.restoreBackup')}
      </Button>
      {restore.isPending && <p className="caption-4 text-muted">{t('settings.backupWorking')}</p>}
      {restore.isError && <InlineError>{t(`settings.backupError.${failureOf(restore.error)}`)}</InlineError>}
    </form>
  );
}

export function E2eeCard() {
  const { t } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [restored, setRestored] = useState<number | null>(null);
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api<{ id: string; label: string; createdAt: string; verifiedAt: string | null }[]>('/e2ee/devices') });
  const status = useQuery({ queryKey: ['backup-status', me.userId], queryFn: async () => (await getCrypto(me.userId)).backupStatus() });
  const thisDevice = currentDeviceId(me.userId);
  const refresh = () => {
    setShowNew(false);
    void status.refetch();
    // Keys may have arrived: retry the messages this device could not decrypt.
    void qc.invalidateQueries({ queryKey: ['plain'], predicate: (q) => q.state.status === 'error' });
  };
  const reset = useMutation({
    mutationFn: () => resetCrypto(me.userId),
    onSettled: () => {
      void devices.refetch();
      refresh();
    },
  });
  const s = status.data;
  const reason = status.error instanceof Error ? status.error.message.slice(0, 160) : '';
  return (
    <Card icon={<ShieldCheck size={22} />} title={t('settings.e2ee')} hint={t('settings.e2eeHint')}>
      {status.isPending ? (
        <Skeleton className="h-24" />
      ) : status.isError || !s ? (
        <div className="flex flex-col gap-3">
          <InlineError>{t('settings.cryptoFailed', { reason })}</InlineError>
          <p className="body-6">{t('settings.resetDeviceHint')}</p>
          <Button variant="danger" className="self-start" loading={reset.isPending} onClick={() => reset.mutate()}>
            {t('settings.resetDevice')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            {s.active ? (
              <Badge tone="success" className="self-start">
                {t('settings.backupActive')}
              </Badge>
            ) : s.exists ? (
              <Badge tone="accent" className="self-start">
                {t('settings.backupNotHere')}
              </Badge>
            ) : (
              <Badge className="self-start">{t('settings.backupNone')}</Badge>
            )}
            <p role="status" className="caption-4 text-muted">
              {t('settings.keyCounts', { total: s.totalKeys, backedUp: s.active ? s.backedUpKeys : 0 })}
            </p>
            {restored !== null && <p role="status" className="caption-4 text-success">{t('settings.restored', { count: restored })}</p>}
          </div>

          {!s.exists && <NewBackupForm replacing={false} onDone={refresh} />}

          {s.exists && !s.active && (
            <>
              <p className="body-6">{t('settings.restoreHint')}</p>
              <RestoreForm
                onDone={(n) => {
                  setRestored(n);
                  refresh();
                }}
              />
            </>
          )}

          {s.exists && (
            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <Button variant="secondary" size="sm" className="self-start" aria-expanded={showNew} onClick={() => setShowNew(!showNew)}>
                {s.active ? t('settings.changePassphrase') : t('settings.forgotPassphrase')}
              </Button>
              {showNew && (
                <>
                  {!s.active && <p className="body-6">{t('settings.forgotHint', { count: s.totalKeys })}</p>}
                  <NewBackupForm replacing onDone={refresh} />
                </>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="title-4">{t('settings.devices')}</h3>
        <ul className="flex flex-col gap-2">
          {devices.data?.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-xl border border-line px-4 py-2">
              <DeviceMobile size={20} aria-hidden="true" className="text-primary" />
              <span className="flex-1 body-6">{d.label}</span>
              {d.id === thisDevice && <Badge tone="navy">{t('settings.thisDevice')}</Badge>}
              <Badge tone={d.verifiedAt ? 'success' : 'neutral'}>{d.verifiedAt ? t('settings.verified') : t('settings.unverified')}</Badge>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function PushCard() {
  const { t } = useTranslation();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void pushState().then(setState).catch(() => setState('off'));
  }, []);
  const run = (f: () => Promise<PushState>) => {
    setBusy(true);
    void f()
      .then(setState)
      .catch(() => setState('unavailable'))
      .finally(() => setBusy(false));
  };
  const message = state === 'on' ? t('push.on') : state === 'off' ? t('push.off') : state ? t(`push.${state}`) : '';
  return (
    <Card id="push" icon={<Bell size={22} />} title={t('push.title')} hint={t('push.hint')}>
      <div className="flex flex-wrap items-center gap-3">
        {state === 'on' ? <Badge tone="success">{message}</Badge> : <p className="body-6 text-muted">{message}</p>}
        {state === 'off' && (
          <Button size="sm" icon={<Bell size={16} />} loading={busy} onClick={() => run(() => enablePush(true))}>
            {t('push.enable')}
          </Button>
        )}
        {state === 'on' && (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => run(() => disablePush().then(() => 'off' as const))}>
            {t('push.disable')}
          </Button>
        )}
      </div>
    </Card>
  );
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const { choice, setChoice } = useTheme();
  return (
    <main id="main" className="min-h-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6">
        <h1 className="heading-5">{t('settings.title')}</h1>

        <Card icon={<User size={22} />} title={t('settings.profile')}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 body-6">
            <dt className="text-muted">{t('admin.user')}</dt>
            <dd className="body-5">{pick(i18n.language, me.fullNameUk, me.fullNameEn)}</dd>
            {me.corporateId && (
              <>
                <dt className="text-muted">ID</dt>
                <dd className="font-mono">{me.corporateId}</dd>
              </>
            )}
            <dt className="text-muted">{t('admin.roles')}</dt>
            <dd className="flex flex-wrap gap-1">
              {me.roles.map((r) => (
                <Badge key={`${r.role}-${JSON.stringify(r.scope)}`} tone="navy">
                  {r.role}
                </Badge>
              ))}
            </dd>
            <dt className="text-muted">{t('settings.mfa')}</dt>
            <dd>{me.mfaVerified ? <Badge tone="success">{t('settings.mfaOn')}</Badge> : <Badge>{t('settings.mfaOff')}</Badge>}</dd>
          </dl>
        </Card>

        <Card icon={<Palette size={22} />} title={t('settings.appearance')}>
          <div className="flex flex-wrap items-center gap-6">
            <div role="radiogroup" aria-label={t('nav.theme')} className="inline-flex rounded-lg bg-surface-hover p-0.5">
              {(['light', 'dark', 'system'] as ThemeChoice[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={choice === c}
                  onClick={() => setChoice(c)}
                  className={cx('rounded-md px-3 py-1 button-sm transition-colors duration-300 ease-pulse', choice === c ? 'bg-surface text-ink shadow-sm' : 'text-muted')}
                >
                  {t(c === 'light' ? 'settings.themeLight' : c === 'dark' ? 'settings.themeDark' : 'settings.themeSystem')}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 body-6">
              {t('settings.language')}
              <LanguageSwitch />
            </div>
          </div>
        </Card>

        <PushCard />
        <QuietHoursCard />
        <CertificatesCard />
        <E2eeCard />
      </div>
    </main>
  );
}
