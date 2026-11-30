import { beforeEach, describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';

// The UI copy is Japanese: 'Jarvis へのメッセージ' is the message box, '送る' is Send.
describe('chat', () => {
  beforeEach(async ({ app }) => {
    await app.open('/?c=e2e');
  });

  test('opens on a conversation with Jarvis and a message box', async ({ screen }) => {
    await expect(screen.getByText('Jarvis')).toBeVisible();
    await expect(screen.getByLabel('Jarvis へのメッセージ')).toBeVisible();
  });

  test('enables Send only once a message is written', async ({ screen }) => {
    const send = screen.getByRole('button', '送る');
    await expect(send).toBeDisabled();

    await screen.getByLabel('Jarvis へのメッセージ').fill('Hello');

    await expect(send).toBeEnabled();
  });
});
