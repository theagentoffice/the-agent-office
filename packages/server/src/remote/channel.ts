/**
 * Remote channel interface for the phone remote control, or any other way of running the office from afar.
 * The office sends messages through these channels and receives replies and button presses.
 */

import type { AttachmentUpload } from '../protocol.js';

/** A button shown with a message, for approvals or choices. */
export interface RemoteButton {
  id: string;
  label: string;
  style?: 'primary' | 'danger' | 'default';
}

/** A message sent to a remote channel. */
export interface RemoteMessage {
  /** The thread/topic to send to (worker id or 'pam'). */
  threadId: string;
  /** The message text. */
  text: string;
  /** Optional inline buttons. */
  buttons?: RemoteButton[];
  /** What happened, for a channel that notifies rather than shows the text, such as a phone push. */
  kind?: 'needs_you' | 'question' | 'approval' | 'done' | 'error';
  /** Optional metadata to track this message (for approval sync). */
  meta?: {
    /** The approval request id, so the channel can expire or sync it. */
    requestId?: string;
    /** The worker id this approval is for. */
    workerId?: string;
  };
}

/** An incoming message from a remote channel. */
export interface IncomingMessage {
  /** The thread/topic it came from (worker id or 'pam'). */
  threadId: string;
  /** The message text. */
  text: string;
  /** Files sent with it, as the Mac's composer sends them. */
  attachments?: AttachmentUpload[];
  /** Raw message id for reply tracking. */
  messageId: string;
  /** Timestamp of the message. */
  timestamp: Date;
}

/** A button press from a remote channel. */
export interface ButtonPress {
  /** The button id that was pressed. */
  buttonId: string;
  /** The thread it came from. */
  threadId: string;
  /** Metadata from the original message. */
  meta?: {
    requestId?: string;
    workerId?: string;
    /** "Yes, this session" from the phone; any other press is answered once. */
    scope?: 'session';
  };
  /** Identifies the press, for acknowledging it. */
  callbackId: string;
}

/** Events the channel emits to the office. */
export interface RemoteChannelEvents {
  /** May return a promise, which a channel that can report back to the sender waits on; a rejection is the error to report. */
  onMessage: (msg: IncomingMessage) => void | Promise<void>;
  onButtonPress: (press: ButtonPress) => void | Promise<void>;
  onConnected: () => void;
  onDisconnected: (reason: string) => void;
}

/**
 * A remote messaging channel adapter. Implementations handle platform-specific
 * details like authentication, threading/topics, and button rendering.
 */
export interface RemoteChannel {
  /** Human-readable name for logs and UI. */
  readonly name: string;

  /** Whether the channel is currently connected and polling. */
  readonly connected: boolean;

  /** Start the channel (begin polling/listening). */
  start(): Promise<void>;

  /** Stop the channel gracefully. */
  stop(): Promise<void>;

  /** Send a message to a thread. */
  send(message: RemoteMessage): Promise<void>;

  /**
   * Create a new thread for a worker.
   * @returns The thread id (may be the same as workerId for direct chats).
   */
  createThread(workerId: string, name: string): Promise<string>;

  /** Close/archive a thread when a worker is done or fired. */
  closeThread(threadId: string): Promise<void>;

  /** Update buttons on a previous message (e.g., mark as answered). */
  updateButtons(threadId: string, messageId: string, buttons: RemoteButton[] | null): Promise<void>;

  /** Acknowledge a button press, with what came of it. */
  acknowledgeButton(callbackId: string, text?: string): Promise<void>;

  /** Register event handlers. */
  on<K extends keyof RemoteChannelEvents>(event: K, handler: RemoteChannelEvents[K]): void;
}

/**
 * Configuration for a remote channel, stored securely.
 */
export interface RemoteChannelConfig {
  /** Whether the channel is enabled. */
  enabled: boolean;
  /** Platform-specific settings. */
  settings: Record<string, unknown>;
}
