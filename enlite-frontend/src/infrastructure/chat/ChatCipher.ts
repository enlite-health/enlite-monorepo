/**
 * Cipher of one conversation (service README, "Message format"): AES-256-GCM, `enc` = base64(nonce 12 ‖ cipher ‖ tag 16).
 * Keys are non-extractable `CryptoKey`s, in memory only; the base64 received is not kept anywhere.
 */
import { ChatKeyUnavailableError, ChatOfflineError } from '@domain/repositories/ChatGateway';
import type { ConversationKeys } from './ChatServiceApi';

const NONCE_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

/** `topic` and `account` are the engine's ids; the account comes without the `usr` prefix. */
const params = (nonce: Uint8Array, topic: string, account: string, version: number) => ({
  name: 'AES-GCM',
  iv: nonce,
  additionalData: encoder.encode(`enlite-chat:1:${topic}:${account}:${version}`),
});

export class ChatCipher {
  private readonly keys = new Map<number, CryptoKey>();
  /** Unknown versions already asked for: one request each. */
  private readonly asked = new Map<number, Promise<void>>();
  /** `null` = no key to send with: none yet, or a rotation made it stale. */
  private currentVersion: number | null = null;
  private epoch = 0;

  constructor(private readonly fetchKeys: () => Promise<ConversationKeys>) {}

  markStale(): void {
    this.epoch += 1;
    this.currentVersion = null;
    this.asked.clear();
  }

  async refresh(): Promise<void> {
    const epoch = this.epoch;
    const { currentVersion, keys } = await this.fetchKeys();
    for (const { version, key } of keys) {
      this.keys.set(version, await crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, ['encrypt', 'decrypt']));
    }
    if (epoch === this.epoch) this.currentVersion = currentVersion;
  }

  /** No key, no sending: it throws, and nothing leaves in clear text. */
  async seal(text: string, topic: string, account: string): Promise<{ version: number; enc: string }> {
    if (this.currentVersion === null) await this.refresh();
    const version = this.currentVersion;
    const key = version === null ? undefined : this.keys.get(version);
    if (version === null || !key) throw new ChatKeyUnavailableError('no current key');
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const sealed = await crypto.subtle.encrypt(params(nonce, topic, account, version), key, encoder.encode(text));
    const bytes = new Uint8Array(NONCE_BYTES + sealed.byteLength);
    bytes.set(nonce);
    bytes.set(new Uint8Array(sealed), NONCE_BYTES);
    return { version, enc: toBase64(bytes) };
  }

  /** `null` = unavailable: no key of that version, or it does not open. */
  async open(enc: string, topic: string, account: string, version: number): Promise<string | null> {
    if (!this.keys.has(version)) await this.askFor(version);
    const key = this.keys.get(version);
    if (!key) return null;
    try {
      const bytes = fromBase64(enc);
      const nonce = bytes.slice(0, NONCE_BYTES);
      const plain = await crypto.subtle.decrypt(params(nonce, topic, account, version), key, bytes.slice(NONCE_BYTES));
      return decoder.decode(plain);
    } catch {
      return null;
    }
  }

  private askFor(version: number): Promise<void> {
    let asking = this.asked.get(version);
    if (!asking) {
      asking = this.refresh().catch((error) => {
        // No answer is not an answer: ask again next time.
        if (error instanceof ChatOfflineError) this.asked.delete(version);
      });
      this.asked.set(version, asking);
    }
    return asking;
  }
}
