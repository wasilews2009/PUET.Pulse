import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupError, type BackupStatus } from '@puet/e2ee';

vi.mock('../src/session/session', () => ({
  useMe: () => ({ userId: '00000000-0000-4000-8000-0000000000aa', corporateId: 'PUET-0001', roles: [] }),
}));
vi.mock('../src/api/client', async (orig) => ({
  ...(await orig<typeof import('../src/api/client')>()),
  api: async () => [],
}));
let status: BackupStatus;
const enableBackup = vi.fn(async () => '2');
const restoreBackup = vi.fn(async (_: string): Promise<number> => {
  throw new BackupError('wrong_passphrase', 'Wrong passphrase or damaged backup');
});
let startError: Error | null = null;
const resetCrypto = vi.fn(async () => {
  startError = null;
});
vi.mock('../src/e2ee/crypto', () => ({
  getCrypto: async () => {
    if (startError) throw startError;
    return { backupStatus: async () => status, enableBackup, restoreBackup };
  },
  resetCrypto,
  currentDeviceId: () => null,
}));

const { E2eeCard } = await import('../src/features/settings/SettingsPage');
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <E2eeCard />
    </QueryClientProvider>,
  );
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('key backup settings', () => {
  beforeEach(() => {
    enableBackup.mockClear();
    restoreBackup.mockClear();
  });

  it('explains a wrong passphrase instead of a generic error', async () => {
    status = { exists: true, active: false, totalKeys: 0, backedUpKeys: 0 };
    show();
    await screen.findByLabelText('Майстер-фраза');
    type('Майстер-фраза', 'not the phrase');
    fireEvent.click(screen.getByRole('button', { name: 'Відновити з резервної копії' }));
    expect(await screen.findByText('Неправильна майстер-фраза.')).toBeTruthy();
  });

  it('forgotten passphrase: a new backup needs the phrase twice and an explicit confirmation', async () => {
    status = { exists: true, active: false, totalKeys: 42, backedUpKeys: 0 };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Забули майстер-фразу?' }));
    type('Нова майстер-фраза', 'a brand new phrase');
    type('Повторіть майстер-фразу', 'a brand new phrasE');
    const submit = screen.getByRole('button', { name: 'Створити нову резервну копію' }) as HTMLButtonElement;
    expect(screen.getByText('Фрази не збігаються.')).toBeTruthy();
    expect(submit.disabled).toBe(true);
    type('Повторіть майстер-фразу', 'a brand new phrase');
    expect(submit.disabled).toBe(true); // not confirmed yet
    fireEvent.click(screen.getByRole('checkbox'));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(enableBackup).toHaveBeenCalledWith('a brand new phrase'));
  });

  it('first backup: no replacement warning, short phrases are refused', async () => {
    status = { exists: false, active: false, totalKeys: 3, backedUpKeys: 0 };
    show();
    await screen.findByLabelText('Нова майстер-фраза');
    type('Нова майстер-фраза', 'short');
    expect(screen.getByText('Потрібно щонайменше 12 символів.')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect((screen.getByRole('button', { name: 'Увімкнути резервну копію' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a device whose encryption does not start shows the reason and can be reset', async () => {
    startError = new Error("the account in the store doesn't match the account in the constructor");
    status = { exists: true, active: false, totalKeys: 0, backedUpKeys: 0 };
    show();
    expect(await screen.findByText(/doesn't match the account/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Скинути шифрування на цьому пристрої' }));
    await waitFor(() => expect(resetCrypto).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Відновити з резервної копії' })).toBeTruthy();
  });
});
