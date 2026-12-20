export function listDetailAssetGroups(store: any, user: any): any[];
export function saveDetailAssetGroup(
  store: any,
  user: any,
  projectId: string,
  kind: string,
): Promise<any>;
export function useDetailAssetGroup(
  store: any,
  user: any,
  id: string,
  projectId: string,
): Promise<any>;
export function removeDetailAssetGroup(
  store: any,
  user: any,
  id: string,
  revision: string,
): Promise<{ ok: boolean }>;
