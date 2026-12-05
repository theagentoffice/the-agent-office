import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { RemoteChannel, RemoteMessage, RemoteButton, IncomingMessage, ButtonPress, RemoteChannelEvents } from './channel.js';

describe('RemoteChannel interface', () => {
  it('defines the expected message structure', () => {
    const message: RemoteMessage = {
      threadId: 'worker-123',
      text: 'Test message',
      buttons: [
        { id: 'approve', label: 'Approve', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'danger' },
      ],
      meta: {
        requestId: 'req-456',
        workerId: 'worker-123',
      },
    };

    assert.strictEqual(message.threadId, 'worker-123');
    assert.strictEqual(message.text, 'Test message');
    assert.strictEqual(message.buttons?.length, 2);
    assert.strictEqual(message.meta?.requestId, 'req-456');
  });

  it('defines incoming message structure', () => {
    const incoming: IncomingMessage = {
      threadId: 'worker-123',
      text: 'Reply from user',
      messageId: 'msg-789',
      timestamp: new Date('2026-10-13T12:00:00Z'),
    };

    assert.strictEqual(incoming.threadId, 'worker-123');
    assert.strictEqual(incoming.text, 'Reply from user');
    assert.strictEqual(incoming.messageId, 'msg-789');
  });

  it('defines button press structure', () => {
    const press: ButtonPress = {
      buttonId: 'approve',
      threadId: 'worker-123',
      meta: { requestId: 'req-456', workerId: 'worker-123' },
      callbackId: 'cb-123',
    };

    assert.strictEqual(press.buttonId, 'approve');
    assert.strictEqual(press.meta?.requestId, 'req-456');
  });

  it('accepts buttons with optional style', () => {
    const button: RemoteButton = {
      id: 'action',
      label: 'Do it',
    };
    assert.strictEqual(button.style, undefined);

    const styledButton: RemoteButton = {
      id: 'action',
      label: 'Do it',
      style: 'primary',
    };
    assert.strictEqual(styledButton.style, 'primary');
  });
});
