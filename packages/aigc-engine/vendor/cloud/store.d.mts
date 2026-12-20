export class CloudStore {
  data: any;
  constructor(options: { dataDir: string; kernel: any; persistence?: any });
  init(): Promise<void>;
  mutate(action: (data: any) => any): Promise<any>;
  getAssetMetadata(id: string): any;
  readAsset(id: string): Promise<{ metadata: any; buffer: Buffer } | null>;
  putAsset(input: {
    buffer: Buffer;
    name: string;
    kind: string;
    mime?: string;
    projectId?: string | null;
    source?: string;
    ownerId?: string;
  }): Promise<{ path: string; name: string; size: number; kind: string; mime: string }>;
  copyAsset(
    id: string,
    options: { projectId?: string | null; source: string; ownerId: string },
  ): Promise<{ path: string; name: string; size: number; kind: string; mime: string }>;
}
