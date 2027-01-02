import { describe, expect, it } from "vitest";
import {
  applyDeferredSelectionNormalizations,
  collectDeferredSelectionNormalization,
  mergeSelectionRemote,
  mergeSelectionSave,
  normalizeSelection,
  selectionDelta,
  SelectionSaveAttempts,
  type DeferredSelectionNormalization,
} from "../../apps/web/src/selection-autosave.js";
import { withSelectionCreationTime } from "../../apps/web/src/selection-creation-time.js";

describe("selection autosave", () => {
  it("normalizes the server's pending creation state without inventing a timestamp", () => {
    expect(normalizeSelection({ id: "1", createdAt: null })).toMatchObject({ createdAt: null, creationTimePending: true });
    expect(normalizeSelection({ createdAt: "2026-10-16T04:00:00.000Z" }).creationTimePending).toBe(false);
    expect(normalizeSelection({ createdAt: null, creationTimePending: false }).creationTimePending).toBe(false);
    expect(selectionDelta({ creationTimePending: false, createdAt: null, material: "棉" }, { creationTimePending: true, createdAt: "2026-10-16T04:00:00.000Z", material: "羊毛" })).toEqual({ material: "棉" });
  });

  it("adopts the first recorded timestamp even when its qualifying content is undone during save", () => {
    const blank = { _key: "one", id: "1", createdAt: null, creationTimePending: true, xutiStyleNo: "" };
    const sent = { ...blank, xutiStyleNo: "STYLE" }, current = { ...blank };
    const saved = { ...sent, createdAt: "2026-10-16T04:00:00.000Z", creationTimePending: false, version: 2 };
    expect(mergeSelectionSave(current, sent, saved)).toMatchObject({ xutiStyleNo: "", createdAt: saved.createdAt, creationTimePending: false, version: 2 });
    expect(mergeSelectionRemote(current, sent, saved)).toMatchObject({ row: { xutiStyleNo: "", createdAt: saved.createdAt, creationTimePending: false, version: 2 }, conflicts: [] });
  });

  it("does not replace the first saved timestamp with a cleared pending date draft", () => {
    const blank = { _key: "one", id: "1", createdAt: null, creationTimePending: true, xutiStyleNo: "STYLE" };
    const sent = withSelectionCreationTime(blank, "2025/4/22 0:42");
    const current = withSelectionCreationTime(sent, "");
    const saved: Record<string, any> = { ...sent, creationTimePending: false, version: 2 };
    delete saved.creationTimeDraft;
    const merged = mergeSelectionSave(current, sent, saved);
    expect(merged).toMatchObject({ createdAt: "2025-04-21T16:42:00.000Z", creationTimePending: false });
    expect(merged).not.toHaveProperty("creationTimeDraft");
    expect(mergeSelectionRemote(current, sent, saved)).toMatchObject({ row: { createdAt: "2025-04-21T16:42:00.000Z", creationTimePending: false }, conflicts: [] });
  });

  it("retains newer partial date typing without discarding a first established server timestamp", () => {
    const sent = { _key: "one", id: "1", createdAt: null, creationTimePending: true, xutiStyleNo: "STYLE" };
    const current = withSelectionCreationTime(sent, "2026-10-");
    const saved = { ...sent, createdAt: "2026-10-16T04:00:00.000Z", creationTimePending: false, version: 2 };
    expect(mergeSelectionSave(current, sent, saved)).toMatchObject({ creationTimeDraft: "2026-10-", createdAt: saved.createdAt, creationTimePending: false });
  });

  it("uses distinct keys for successive edits to the same row", () => {
    const attempts = new SelectionSaveAttempts();
    const row = { _key: "row", id: "1", material: "棉" };
    const first = attempts.start(row, { material: "棉" });
    attempts.succeed(row._key);
    const second = attempts.start({ ...row, material: "羊毛" }, { material: "羊毛" });
    expect(second.key).not.toBe(first.key);
  });

  it("pauses after a failed request and retries uncertain creation without duplicates", () => {
    const attempts = new SelectionSaveAttempts();
    const row = { _key: "new", material: "棉" };
    const first = attempts.start(row, { material: "棉" });
    attempts.fail(row._key, row);
    const edited = { ...row, material: "羊毛" };
    expect(attempts.eligible(row)).toBe(false);
    expect(attempts.eligible(edited)).toBe(false);
    attempts.retry();
    expect(attempts.eligible(edited)).toBe(true);
    expect(attempts.start(edited, { material: "羊毛" })).toEqual(first);
    const merged = mergeSelectionSave(edited, first.sent, { ...row, id: "42", updatedAt: "new" });
    expect(merged).toMatchObject({ id: "42", material: "羊毛", updatedAt: "new" });
  });

  it("only resumes invalid data after an edit; a conflict stays paused", () => {
    const attempts = new SelectionSaveAttempts();
    const row = { _key: "row", vipPrice: "-1" };
    const first = attempts.start(row, { vipPrice: "-1" });
    attempts.fail(row._key, row, 400);
    expect(attempts.eligible(row)).toBe(false);
    const edited = { ...row, vipPrice: "100" };
    expect(attempts.eligible(edited)).toBe(true);
    expect(attempts.start(edited, { vipPrice: "100" }).key).not.toBe(first.key);
    attempts.fail(row._key, edited, 409);
    expect(attempts.eligible({ ...edited, vipPrice: "200" })).toBe(false);
  });

  it("tracks uncertain row creation separately from deterministic failures and clears removed rows", () => {
    const attempts = new SelectionSaveAttempts();
    const unsaved = { _key: "new-1", xutiStyleNo: "DUP-1" };
    expect(attempts.hasUncertainCreate(unsaved)).toBe(false);
    attempts.start(unsaved, { xutiStyleNo: "DUP-1" });
    attempts.fail(unsaved._key, unsaved, 400);
    expect(attempts.hasUncertainCreate(unsaved)).toBe(false);

    const networkFailed = { _key: "new-2", xutiStyleNo: "NET-1" };
    attempts.start(networkFailed, { xutiStyleNo: "NET-1" });
    attempts.fail(networkFailed._key, networkFailed, 503);
    expect(attempts.hasUncertainCreate(networkFailed)).toBe(true);
    expect(attempts.hasUncertainCreate({ ...networkFailed, id: "99" })).toBe(false);

    attempts.clear(networkFailed._key);
    expect(attempts.hasUncertainCreate(networkFailed)).toBe(false);
    expect(attempts.eligible(networkFailed)).toBe(true);
  });

  it("keeps changes made during a save, while adopting the server version and normalization", () => {
    const sent = { _key: "row", color: "白", vipPrice: "99", images: [], updatedAt: "old" };
    const current = { ...sent, color: "白/黑", images: [{ id: "new-image" }] };
    const saved = { ...sent, id: "1", vipPrice: "99.00", updatedAt: "new", version: 2 };
    expect(mergeSelectionSave(current, sent, saved)).toMatchObject({
      color: "白/黑", images: [{ id: "new-image" }], vipPrice: "99.00", updatedAt: "new", version: 2,
    });
  });

  it("normalizes a saved date before another edit is submitted", () => {
    expect(normalizeSelection({ registrationBatch: "2026-09-28T00:00:00.000Z" }).registrationBatch).toBe("2026-09-28");
    expect(normalizeSelection({ registrationBatch: "2026-09-28" }).registrationBatch).toBe("2026-09-28");
    expect(normalizeSelection({ registrationBatch: null }).registrationBatch).toBeNull();
  });

  it("shows remote changes to other fields while retaining a draft and rebasing its version", () => {
    const before = { _key:"a",id:"1",color:"白",material:"棉",updatedAt:"old",version:1,extraFields:{"custom:one":"a","custom:two":"b"} };
    const current = { ...before,color:"黑",extraFields:{...before.extraFields,"custom:one":"local"} };
    const incoming = { ...before,material:"羊毛",extraFields:{...before.extraFields,"custom:two":"remote"},updatedAt:"new",version:2 };
    expect(mergeSelectionRemote(current,before,incoming)).toEqual({row:{...incoming,color:"黑",extraFields:{"custom:one":"local","custom:two":"remote"}},conflicts:[]});
  });

  it("retains a colliding draft and the old version so a retry cannot overwrite another user", () => {
    const before = { _key:"a",id:"1",material:"棉",color:"白",updatedAt:"old",version:1 };
    const result = mergeSelectionRemote({...before,material:"local"},before,{...before,material:"remote",color:"黑",updatedAt:"new",version:2});
    expect(result.conflicts).toEqual(["material"]);
    expect(result.row).toMatchObject({material:"local",color:"黑",updatedAt:"old",version:1});
    const attempts = new SelectionSaveAttempts(); attempts.fail("a",result.row,409);
    expect(attempts.eligible({...result.row,material:"another draft"})).toBe(false);
  });

  it("drops newly forbidden local values and formatting instead of retaining a private draft", () => {
    const before = {_key:"a",id:"1",material:"private",color:"白",extraFields:{"custom:secret":"secret"},cellColors:{material:"red"}};
    const current = {...before,material:"private draft",color:"黑",extraFields:{"custom:secret":"secret draft"},cellColors:{material:"blue"}};
    const incoming = {...before,material:null,extraFields:{"custom:secret":""},cellColors:{},cellAccess:{material:"deny","custom:secret":"deny",color:"edit"},defaultCellAccess:"edit",policyRevision:1};
    expect(mergeSelectionRemote(current,before,incoming)).toEqual({row:{...incoming,color:"黑"},conflicts:[]});
  });

  it("keeps local format removal and separate remote format changes", () => {
    const before = {_key:"a",id:"1",cellColors:{material:"red",color:"green"}};
    const result = mergeSelectionRemote({...before,cellColors:{color:"green"}},before,{...before,cellColors:{material:"red",color:"blue"}});
    expect(result.row.cellColors).toEqual({color:"blue"});
    expect(result.conflicts).toEqual([]);
  });

  it.each([
    ["cellColors", "BLUE"],
    ["cellAlignments", "right"],
    ["cellVerticalAlignments", "top"],
    ["cellTextColors", "#0958d9"],
    ["cellNumberFormats", {type:"currency",decimals:2}],
  ])("publishes a %s removal made while an earlier save is pending", (key, value) => {
    const sent = {_key:"a",id:"1",[key]:{material:value,color:value}};
    const current = {...sent,[key]:{color:value}};
    const saved = {...sent,updatedAt:"saved",version:2};
    const merged = mergeSelectionSave(current,sent,saved);
    expect(merged[key]).toEqual({color:value});
    expect(selectionDelta({[key]:merged[key]},saved)).toEqual({[key]:{material:null}});
  });

  it("adopts every remote format for a read-only cell and removes denied formatting", () => {
    const before = {_key:"a",id:"1",material:"visible",cellColors:{},cellAlignments:{},cellVerticalAlignments:{},cellTextColors:{},cellNumberFormats:{}};
    const formats = {
      cellColors:{material:"BLUE"},cellAlignments:{material:"right"},cellVerticalAlignments:{material:"top"},
      cellTextColors:{material:"#0958d9"},cellNumberFormats:{material:{type:"currency",decimals:2}},
    };
    const incoming = {...before,...formats,cellAccess:{material:"read"},defaultCellAccess:"read",version:2};
    expect(mergeSelectionRemote(before,before,incoming)).toEqual({row:incoming,conflicts:[]});
    const denied = {...incoming,material:null,cellColors:{},cellAlignments:{},cellVerticalAlignments:{},cellTextColors:{},cellNumberFormats:{},cellAccess:{material:"deny"},version:3};
    expect(mergeSelectionRemote({...incoming,cellColors:{material:"GREEN"}},incoming,denied)).toEqual({row:denied,conflicts:[]});
  });

  it("retains trailing newline or space in the actively edited builtin text cell without overwriting caret position", () => {
    const sent = { _key: "a", id: "1", material: "面料：底布100%桑蚕\n里料：100%桑蚕丝\n", updatedAt: "old", version: 1 };
    const saved = { ...sent, material: "面料：底布100%桑蚕\n里料：100%桑蚕丝", updatedAt: "new", version: 2 };
    const retained = mergeSelectionSave(sent, sent, saved, { activeColumnKey: "material" });
    expect(retained.material).toBe("面料：底布100%桑蚕\n里料：100%桑蚕丝\n");
    expect(retained.updatedAt).toBe("new");
    expect(retained.version).toBe(2);

    const blurred = mergeSelectionSave(sent, sent, saved, { activeColumnKey: null });
    expect(blurred.material).toBe("面料：底布100%桑蚕\n里料：100%桑蚕丝");
  });

  it("retains trailing whitespace in the actively edited custom product name inside extraFields", () => {
    const key = "custom:product:name";
    const sent = { _key: "a", id: "1", extraFields: { [key]: "真丝衬衫 ", "custom:other": "kept" }, updatedAt: "old", version: 1 };
    const saved = { ...sent, extraFields: { [key]: "真丝衬衫", "custom:other": "server" }, updatedAt: "new", version: 2 };
    const merged = mergeSelectionSave(sent, sent, saved, { activeColumnKey: key });
    expect(merged.extraFields).toEqual({ [key]: "真丝衬衫 ", "custom:other": "server" });
  });

  it("does not retain local draft when saved permissions revoke edit access or lock migration", () => {
    const sent = { _key: "a", id: "1", material: "桑蚕丝\n", updatedAt: "old", version: 1 };
    const readonlySaved = { ...sent, material: "桑蚕丝", cellAccess: { material: "read" }, defaultCellAccess: "edit", version: 2 };
    expect(mergeSelectionSave(sent, sent, readonlySaved, { activeColumnKey: "material" }).material).toBe("桑蚕丝");
    expect(collectDeferredSelectionNormalization("a", "material", sent, sent, readonlySaved)).toBeNull();

    const deniedSaved = { ...sent, material: null, cellAccess: { material: "deny" }, defaultCellAccess: "edit", version: 2 };
    expect(mergeSelectionSave(sent, sent, deniedSaved, { activeColumnKey: "material" }).material).toBeNull();
    expect(collectDeferredSelectionNormalization("a", "material", sent, sent, deniedSaved)).toBeNull();

    const lockedSaved = { ...sent, material: "桑蚕丝", migrationLocked: true, version: 2 };
    expect(mergeSelectionSave(sent, sent, lockedSaved, { activeColumnKey: "material" }).material).toBe("桑蚕丝");
    expect(collectDeferredSelectionNormalization("a", "material", sent, sent, lockedSaved)).toBeNull();
  });

  it("tracks deferred normalization to suppress redundant dirty saves and drops it once edited further", () => {
    const sent = { _key: "a", id: "1", material: "桑蚕丝\n", updatedAt: "old", version: 1, extraFields: { "custom:product:name": "真丝 " } };
    const saved = { ...sent, material: "桑蚕丝", updatedAt: "new", version: 2, extraFields: { "custom:product:name": "真丝" } };
    const entry = collectDeferredSelectionNormalization("a", "material", sent, sent, saved);
    expect(entry).toEqual({ rowKey: "a", columnKey: "material", raw: "桑蚕丝\n", saved: "桑蚕丝" });
    const customEntry = collectDeferredSelectionNormalization("a", "custom:product:name", sent, sent, saved);
    expect(customEntry).toEqual({ rowKey: "a", columnKey: "custom:product:name", raw: "真丝 ", saved: "真丝" });
    expect(collectDeferredSelectionNormalization("a", "material", saved, saved, saved)).toBeNull();

    const deferred = new Map<string, DeferredSelectionNormalization>([
      ["a::material", entry!],
      ["a::custom:product:name", customEntry!],
    ]);
    const normalized = applyDeferredSelectionNormalizations(sent, deferred);
    expect(normalized.material).toBe("桑蚕丝");
    expect(normalized.extraFields["custom:product:name"]).toBe("真丝");
    expect(selectionDelta({ material: normalized.material, extraFields: normalized.extraFields }, saved)).toEqual({});

    const typedFurther = { ...sent, material: "桑蚕丝\n提花" };
    const afterTyping = applyDeferredSelectionNormalizations(typedFurther, deferred);
    expect(afterTyping.material).toBe("桑蚕丝\n提花");
    expect(afterTyping.extraFields["custom:product:name"]).toBe("真丝");
  });
});

