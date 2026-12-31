/** The SDK ships no types: only what the adapter uses, read from 0.25.5. */
declare module 'tinode-sdk' {
  export interface EngineData {
    seq?: number;
    from?: string;
    ts?: Date;
    head?: Record<string, unknown>;
    content?: unknown;
  }

  export interface EngineSub {
    user?: string;
    deleted?: Date;
    read?: number;
    recv?: number;
    acs?: { isOwner(): boolean };
  }

  export interface EngineInfo {
    what: string;
    from: string;
    seq?: number;
  }

  export interface EngineQuery {
    withDesc(): EngineQuery;
    withLaterSub(): EngineQuery;
    withLaterData(limit: number): EngineQuery;
    withEarlierData(limit: number): EngineQuery;
    withData(since: number | undefined, before: number | undefined, limit: number): EngineQuery;
    build(): object;
  }

  export interface EngineMessage {
    head?: Record<string, unknown>;
    content?: unknown;
  }

  export interface EngineTopic {
    name: string;
    seq?: number;
    read?: number;
    touched?: Date;
    onData?: (data?: EngineData) => void;
    onMeta?: (meta: { sub?: EngineSub[] }) => void;
    onInfo?: (info: EngineInfo) => void;
    onAllMessagesReceived?: () => void;
    startMetaQuery(): EngineQuery;
    isSubscribed(): boolean;
    subscribe(query: object): Promise<unknown>;
    leave(): Promise<unknown>;
    getMeta(query: object): Promise<unknown>;
    createMessage(content: object, noEcho: boolean): EngineMessage;
    /** Swallows its own failure: resolves with `undefined`. */
    publishMessage(message: EngineMessage): Promise<{ code: number; params?: { seq?: number } } | undefined>;
    noteRead(seq: number): void;
    noteRecv(seq: number): void;
    noteKeyPress(): void;
    maxMsgSeq(): number;
    minMsgSeq(): number;
    msgHasMoreMessages(min: number, max: number, newer: boolean): object[];
    getMessagesPage(
      limit: number,
      gaps: object[],
      min: number,
      max: number,
      newer: boolean,
    ): Promise<{ params?: { count?: number } } | undefined>;
  }

  export interface EngineMeTopic extends EngineTopic {
    onContactUpdate?: () => void;
    onSubsUpdated?: (names: string[]) => void;
  }

  export class Tinode {
    constructor(config: {
      appName: string;
      host: string;
      apiKey: string;
      transport: 'ws';
      secure: boolean;
      persist: boolean;
    });
    onConnect?: () => void;
    onDisconnect?: () => void;
    enableLogging(enabled: boolean): void;
    connect(): Promise<unknown>;
    disconnect(): void;
    isConnected(): boolean;
    login(scheme: 'basic', secret: string): Promise<unknown>;
    getCurrentUserID(): string;
    getMeTopic(): EngineMeTopic;
    getTopic(name: string): EngineTopic;
  }
}
