export function detailRules(data: any): Record<string, string[]>;
export function listDetailFrameworks(store: any, user: any): any[];
export function getDetailProject(store: any, user: any, id: string): any;
export function saveDetailProject(store: any, user: any, input: any, id?: string): Promise<any>;
export function planDetailProject(
  project: any,
  rules?: Record<string, string[]>,
  availableFrameworks?: any[],
): {
  modules: any[];
  triggers: any[];
  sizeChart?: any;
  hemlineDrop?: any;
  parseSheetAssetId?: string;
};
export function compileDetailPrompts(
  project: any,
  rules?: Record<string, string[]>,
): {
  units: any[];
  issues: any[];
  triggers: any[];
  valid: boolean;
  stageCount: number;
  editorial?: {
    anchors: {
      roleLegend: string[];
      stylingAnchor: string;
      parseSheetAssetId: string | null;
      styleAnchorAssetId?: string | null;
      faceAnchorAssetId?: string | null;
      faceAnchorCropAssetId?: string | null;
    };
    hemlineDrop: any;
    sizeChart: any;
    batchSize: number;
    stageCount: number;
  };
};
export function queueDetailImages(
  store: any,
  config: any,
  user: any,
  id: string,
  onlyModuleId?: string,
  onlyStage?: number,
  options?: {
    autoPilot?: boolean;
    moduleIds?: string[];
    _internalStage?: "batch" | "retry";
    skipModules?: string[];
  },
  detailHooks?: {
    renderVectorDataCard?: (params: {
      project: any;
      module: any;
      readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
    }) => Promise<{ buffer: Buffer; width: number; height: number }>;
  },
): Promise<any[]>;
export function processDetailJobs(
  store: any,
  config: any,
  detailHooks?: {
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
  },
): Promise<void>;
