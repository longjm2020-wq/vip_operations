export function detailRules(data: any): Record<string, string[]>;
export function listDetailFrameworks(store: any, user: any): any[];
export function getDetailProject(store: any, user: any, id: string): any;
export function saveDetailProject(store: any, user: any, input: any, id?: string): Promise<any>;
export function planDetailProject(
  project: any,
  rules?: Record<string, string[]>,
  availableFrameworks?: any[],
): { modules: any[]; triggers: any[] };
export function compileDetailPrompts(
  project: any,
  rules?: Record<string, string[]>,
): { units: any[]; issues: any[]; triggers: any[]; valid: boolean; stageCount: number };
export function queueDetailImages(
  store: any,
  config: any,
  user: any,
  id: string,
  onlyModuleId?: string,
): Promise<any[]>;
export function processDetailJobs(store: any, config: any): Promise<void>;
