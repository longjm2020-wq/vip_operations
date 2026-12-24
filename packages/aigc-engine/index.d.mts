import type { IncomingMessage, ServerResponse } from "node:http";
export interface StudioUser {
  id: string;
  username: string;
  displayName: string;
  role: string;
}
export interface StudioPersistence {
  readState(): Promise<any>;
  writeState(data: any, assetsDir: string): Promise<void>;
  hydrate(metadata: any, filePath: string): Promise<void>;
}
export interface Studio {
  store: any;
  config: any;
  worker: any;
  digitalHuman: any;
  start(): void;
  stop(): void;
  syncUsers(users: StudioUser[]): Promise<void>;
  importPublicReference(
    user: StudioUser,
    projectId: string,
    download: (tempPath: string) => Promise<{ name: string; mime: string }>,
    signal: AbortSignal,
  ): Promise<{ path: string; name: string; size: number; kind: string; mime: string }>;
  handle(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    user?: StudioUser,
  ): Promise<void>;
}
export interface DetailJobHooks {
  prepareFaceAnchorBuffer?: (buffer: Buffer) => Promise<{ buffer: Buffer; cropped: boolean }>;
  verifyAndLockGeneratedFace?: (
    sourceBuf: Buffer,
    generatedBuf: Buffer,
  ) => Promise<{
    buffer: Buffer;
    repaired: boolean;
    beforeScore?: number;
    afterScore?: number;
    skipped?: boolean;
  }>;
  renderVectorDataCard?: (params: {
    project: any;
    module: any;
    readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
  }) => Promise<{ buffer: Buffer; width: number; height: number }>;
}
export function createStudio(options: {
  config: any;
  persistence: StudioPersistence;
  users?: StudioUser[];
  detailHooks?: DetailJobHooks;
}): Promise<Studio>;
