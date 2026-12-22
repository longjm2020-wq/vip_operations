import { describe, expect, it } from "vitest";
import type { SelectionField } from "../../packages/contracts/src/selection-layout.js";
import { isLowQualityTemplateTitle, padFlexibleLongTitle, productTitleSystemPrompt, titleLimit, titleValueAdvisories, titleValueIssue } from "../../apps/api/src/modules/style-selections/title-ai-validation.js";
import { SELECTION_AI_LONG_TITLE_MIN_CHARACTERS, selectionTitleTargetEligible, selectionTitleWordingIssue } from "../../packages/contracts/src/selection-title-ai.js";
import { countTextCharacters } from "../../packages/contracts/src/selection-field-validation.js";

const long: SelectionField = { key: "custom:long-title", label: "长标题", type: "text", custom: true, width: 100 };
const short: SelectionField = { key: "custom:short-title", label: "短标题", type: "text", custom: true, width: 100 };
const material = "面料：100%桑蚕丝\n里料：95%聚酯纤维5%氨纶\n填充物：100%聚酯纤维\n配料：水貂毛皮\n(饰品辅料除外)";
const issue = (title: string, composition = material, field = long, facts = "三级类目：女式马夹\n季节：秋冬", image = true) =>
  titleValueIssue(field, title, composition, facts, image);

describe("AI product title validation", () => {
  it("selects completion by Unicode characters, keeps full titles, and limits this mode to long titles", () => {
    expect(selectionTitleTargetEligible("complete", "long", "字".repeat(28) + "🌼")).toBe(true);
    expect(selectionTitleTargetEligible("complete", "long", "字".repeat(29) + "🌼")).toBe(false);
    expect(selectionTitleTargetEligible("complete", "long", "")).toBe(true);
    expect(selectionTitleTargetEligible("complete", "short", "短标题")).toBe(false);
    expect(selectionTitleTargetEligible("improve", "long", "  ")).toBe(false);
    expect(selectionTitleTargetEligible("improve", "short", "已有描述")).toBe(true);
  });
  it("counts a completion's exact 30 characters independently of a larger field or Han-character limit", () => {
    const title = "【水貂毛拼接100桑蚕丝】锦纨春女式皮衣皮草女士外套穿搭单品";
    for (const field of [long, { ...long, textConfig: { countMode: "han" as const, maxLength: 40 } }]) {
      expect(titleValueIssue(field, title, material, "三级类目：女士皮衣", false, { mode: "complete" })).toBeNull();
      expect(titleValueIssue(field, title.slice(0, -1), material, "三级类目：女士皮衣", false, { mode: "complete" })).toContain("至少需要30");
      expect(titleValueIssue(field, title + "款", material, "三级类目：女士皮衣", false, { mode: "complete" })).toContain("须为30");
    }
  });
  it("uses this cell's description for design, while composition, functions and explicit seasons remain authoritative", () => {
    const title = "【盘扣设计】秋冬新中式国风圆领女士背心马甲日常通勤外搭服饰";
    const options = { mode: "improve" as const, existingDescription: "秋冬新中式圆领盘扣马甲，100%桑蚕丝，非遗手工，防晒" };
    expect(titleValueIssue(long, title, "", "", false, options)).toBeNull();
    expect(titleValueIssue(long, title.replace("盘扣设计", "100桑蚕丝"), "", "", false, options)).toContain("成分依据");
    expect(titleValueIssue(long, title.replace("盘扣设计", "非遗手工"), "", "", false, options)).toContain("文字资料依据");
    expect(titleValueIssue(long, title.replace("盘扣设计", "防晒设计"), "", "", false, options)).toContain("文字资料依据");
    expect(titleValueIssue(long, title, "", "季节：夏季", false, options)).toContain("与本款季节文字资料不一致");
    expect(titleValueIssue(long, title, "", "", false, { ...options, mode: "blank" })).toContain("没有足够");
  });
  const downComposition = "面料：100%粘胶纤维\n里料：100%聚酯纤维\n胆料：100%锦纶\n毛领：水貂毛皮\n填充物：白鹅绒（绒子含量90%）\n小部分填充物：100%聚酯纤维\n充绒量：S80gM83gL87gXL91g\n（饰品辅料除外）";
  const downLong = { ...long, textConfig: { maxLength: 30, countMode: "characters" as const } };
  const downShort = { ...short, textConfig: { maxLength: 15, countMode: "characters" as const } };
  const downFacts = "三级类目：女式羽绒服\n季节：秋冬";
  const downIssue = (title: string, composition = downComposition, field = downLong) => issue(title, composition, field, downFacts);

  it("accepts documented mink collars and mixed down filling through a natural down-garment category", () => {
    const title = "【水貂毛领含鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套";
    expect(countTextCharacters(title, "characters")).toBe(29);
    expect(downIssue(title)).toBeNull();
    expect(downIssue("花卉水貂毛领含鹅绒羽绒外套", downComposition, downShort)).toBeNull();
    expect(downIssue(title.replace("鹅绒", "白鹅绒"))).toBeNull();
  });

  it("keeps the shell, liner, collar and minor filling distinct rather than inheriting the preceding role", () => {
    expect(downIssue("【水貂毛领含鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toBeNull();
    expect(downIssue("【水貂毛领含鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套",
      downComposition.replace("毛领：", "衣领成分：").replace("小部分填充物：", "部分填充料："))).toBeNull();
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
      "面料：100%聚酯纤维\n胆料：100%桑蚕丝")).toContain("对应部位");
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
      "面料：100%聚酯纤维\n口袋：100%桑蚕丝")).toContain("对应部位");
  });

  it.each(["水貂毛", "水貂毛袖口", "水貂毛帽沿", "水貂毛领袖口"])("does not promote the documented collar into %s", sellingPoint => {
    expect(downIssue(`【${sellingPoint}】秋冬季新中式花卉翻领长袖女士短款羽绒外套`)).toContain("对应部位");
  });

  it("allows both named trims only when this product documents both material placements", () => {
    expect(downIssue("【水貂毛领及袖口】秋冬季新中式花卉翻领长袖女士短款羽绒外套",
      downComposition + "\n袖口：水貂毛皮")).toBeNull();
  });

  it("requires exact named down evidence while permitting the verified general species", () => {
    const title = "【水貂毛领含白鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套";
    expect(downIssue(title, downComposition.replace("白鹅绒", "鹅绒"))).toContain("成分依据");
    expect(downIssue(title, downComposition.replace("白鹅绒", "灰鹅绒"))).toContain("成分依据");
    expect(downIssue(title, downComposition.replace("白鹅绒", "白鸭绒"))).toContain("成分依据");
    expect(downIssue(title.replace("白鹅绒", "鸭绒"), downComposition.replace("白鹅绒", "灰鸭绒"))).toBeNull();
    expect(selectionTitleWordingIssue("白鹅绒羽绒外套")).toBeNull();
    expect(selectionTitleWordingIssue("灰鸭绒羽绒外套")).toBeNull();
    expect(selectionTitleWordingIssue("白鹅绒粉色羽绒外套")).toContain("颜色");
    expect(selectionTitleWordingIssue("灰鸭绒灰色羽绒外套")).toContain("颜色");
  });

  it("does not treat down-cluster content or fill weight as a fiber purity or proportion", () => {
    expect(downIssue("【纯鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toContain("100%");
    expect(downIssue("【100鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toContain("比例");
    expect(downIssue("【90%鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toContain("不写具体含量比例");
  });

  it("does not turn one pure down compartment plus ordinary minor filling into pure or 100% down", () => {
    const composition = "面料：100%粘胶纤维\n填充物：100%白鹅绒\n小部分填充物：100%聚酯纤维";
    expect(downIssue("【纯鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套", composition)).toContain("100%");
    expect(downIssue("【100鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套", composition)).toContain("其他填充");
    const pureComposition = "面料：100%粘胶纤维\n填充物：100%白鹅绒";
    expect(downIssue("【纯鹅绒】秋冬季新中式花卉翻领长袖女士短款通勤穿搭羽绒外套", pureComposition)).toBeNull();
    expect(downIssue("【100鹅绒】秋冬季新中式花卉翻领长袖女士短款通勤羽绒外套", pureComposition)).toBeNull();
  });

  it("does not use documented down filling as a collar, woven material or ordinary knitwear selling point", () => {
    expect(downIssue("【含鹅绒】秋冬季新中式花卉翻领长袖女士短款针织外套")).toContain("对应部位");
    expect(downIssue("【鹅绒毛领】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toContain("对应部位");
    expect(downIssue("【鹅绒拼接】秋冬季新中式花卉翻领长袖女士短款羽绒外套")).toContain("对应部位");
  });

  it("asks for naturally described grounded selling points without asking for forbidden composition tags", () => {
    expect(productTitleSystemPrompt).toContain("有依据的拼接/毛领/镶边设计");
    expect(productTitleSystemPrompt).not.toContain("方括号优先贵重主面料");
    expect(productTitleSystemPrompt).not.toContain("注明部位的配料");
  });
  it.each(["面料", "主面料", "里料", "内里", "衬里", "胆料", "胆布", "填充物", "配料", "辅料"])("omits the composition-role tag %s from both long and short titles", tag => {
    expect(issue(`【100桑蚕丝${tag}】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`)).toContain("部位标签");
    expect(issue(`庭春漾${tag}马甲`, material, short)).toContain("部位标签");
  });
  it.each(["暖橙", "碧纨春", "燕麦", "卡其", "咖啡", "黑色", "米色", "撞色", "纯色", "navy"])("omits color %s even in an original poetic name or verified image description", color => {
    expect(issue(`【100桑蚕丝】${color}秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, material, long, `标准颜色：${color}\n季节：秋冬`, true)).toContain("颜色");
    expect(issue(`${color}盘扣马甲`, material, short)).toContain("颜色");
  });
  it.each(["聚酯纤维", "化纤", "涤纶", "氨纶", "腈纶", "锦纶", "粘胶", "黏胶纤维", "尼龙"])("does not advertise the ordinary material %s even with 100%% input evidence", fiber => {
    expect(issue(`【100${fiber}】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, `面料：100%${fiber}`)).toContain("普通材质");
    expect(issue(`庭春漾${fiber}马甲`, `面料：100%${fiber}`, short)).toContain("普通材质");
  });
  it.each(["96.8%山羊绒3.2%桑蚕丝", "９６．８％山羊绒３．２％桑蚕丝", "山羊绒96.8%", "96.8%含山羊绒", "96.8山羊绒", "山羊绒96.8"])("omits partial composition numbers in %s and keeps actual fibers as a grounded selling point", compositionTitle => {
    const composition = "面料：96.8%山羊绒3.2%桑蚕丝\n里料：100%聚酯纤维";
    expect(issue(`【${compositionTitle}】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, composition)).toContain("不写具体含量比例");
    expect(issue("【含山羊绒桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toBeNull();
    expect(issue("【100山羊绒】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toContain("比例");
  });
  it("does not misread metal hardware or youthful style as color and preserves the 100% exception", () => {
    expect(selectionTitleWordingIssue("庭春漾金属盘扣青春通勤马甲")).toBeNull();
    expect(selectionTitleWordingIssue("【100%桑蚕丝】庭春漾盘扣马甲")).toBeNull();
  });
  it("supports the user's silk main-fabric and mink-trim selling-point format", () => {
    expect(issue("【水貂毛拼接100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲外搭单品")).toBeNull();
    expect(issue("庭春漾水貂毛拼接盘扣马甲", material, short)).toBeNull();
  });

  it.each([
    "【水貂毛】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
    "【95聚酯纤维】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
    "【100聚酯纤维】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
    "【100水貂毛拼接】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
    "【100羊绒】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
    "【110桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款",
  ])("rejects unqualified auxiliary material and unverified proportions in %s", title => {
    expect(issue(title)).toBeTruthy();
  });

  it("requires a trim qualifier in the same title segment as the auxiliary material", () => {
    expect(issue("【水貂毛】庭春漾圆领拼接马甲")).toContain("对应部位");
    expect(issue("【水貂毛镶边100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款")).toBeNull();
  });

  it("omits composition tags and ordinary synthetic materials even when their evidence is true", () => {
    expect(issue("【95聚酯纤维里料】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款")).toContain("部位标签");
    expect(issue("【100聚酯纤维填充】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款")).toContain("普通材质");
  });

  it("resolves material roles independent of their order and supports numbered fabric labels", () => {
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "里料：95%聚酯纤维5%氨纶\n主面料成分：100%桑蚕丝")).toBeNull();
    expect(issue("【水貂毛拼接100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲外搭单品女士外搭单品款", "配料：水貂毛皮\n面料1：100%桑蚕丝\n里料1：聚酯纤维")).toBeNull();
  });

  it("never promotes pure-cotton lining into a pure-cotton garment", () => {
    const composition = "面料：50%棉50%聚酯纤维\n里料：100%棉";
    expect(issue("【纯棉】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toContain("对应部位");
    expect(issue("【纯棉内衬】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toBeNull();
    expect(issue("【纯棉】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100%棉")).toBeNull();
  });

  it("requires 100% evidence for pure-silk, pure-wool and pure-cashmere claims", () => {
    expect(issue("【纯羊绒】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：5%羊绒95%羊毛")).toContain("100%");
    expect(issue("【纯羊毛】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：50%羊毛50%聚酯纤维")).toContain("100%");
    expect(issue("【纯桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款")).toBeNull();
    expect(issue("【纯羊毛内衬】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100%聚酯纤维\n内里：100%羊毛")).toBeNull();
  });

  it("does not treat an invalid larger proportion as a substring proof of 100%", () => {
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：1100%桑蚕丝")).toContain("比例");
    expect(issue("【纯桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：1100%桑蚕丝")).toContain("100%");
  });
  it("compares real full-width composition percentages without modifying the stored title", () => {
    const composition = "面料：74.2％山羊绒25.8％桑蚕丝";
    expect(issue("【含山羊绒桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toBeNull();
    expect(issue("【７４．２％山羊绒２５．８％桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toContain("不写具体含量比例");
    expect(issue("【含山羊绒桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：７４．２０％山羊绒２５．８％桑蚕丝")).toBeNull();
    expect(issue("【74山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toContain("比例");
  });
  it.each(["山羊绒", "绵羊毛", "牦牛绒", "骆驼绒", "羊驼绒", "兔绒"])("validates the full fiber name and rejects invented 100%% %s claims", fiber => {
    expect(issue(`【含${fiber}桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, `面料：50％${fiber}50％桑蚕丝`)).toBeNull();
    expect(issue(`【100${fiber}】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, `面料：50％${fiber}50％桑蚕丝`)).toContain("比例");
    expect(issue(`【纯${fiber}】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, `面料：50％${fiber}50％桑蚕丝`)).toContain("100%");
    expect(issue(`【纯${fiber}】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款`, `面料：１００％${fiber}`)).toBeNull();
  });
  it("allows a general fiber name only when its specifically named source supplies the same percentage", () => {
    expect(issue("【含羊绒桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：74.2％山羊绒25.8％桑蚕丝")).toBeNull();
    expect(issue("【100羊毛】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100％绵羊毛")).toBeNull();
    expect(issue("【纯羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100％山羊绒")).toBeNull();
    expect(issue("【含山羊绒桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：74.2％羊绒25.8％桑蚕丝")).toContain("成分依据");
    expect(issue("【山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：74.2％羊绒25.8％桑蚕丝")).toContain("成分依据");
    expect(issue("【纯山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100％羊绒")).toContain("成分依据");
    expect(issue("【纯绵羊毛】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：100％羊毛")).toContain("成分依据");
  });
  it("does not treat yak, camel or rabbit fiber as goat cashmere", () => {
    for (const fiber of ["牦牛绒", "骆驼绒", "兔毛", "兔绒"]) expect(issue("【100羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", `面料：100％${fiber}`)).toContain("成分依据");
  });
  it("preserves main/lining roles when matching generalized fiber names and full-width percentages", () => {
    const composition = "主面料：74.2％山羊绒25.8％桑蚕丝\n里料：100％绵羊毛";
    expect(issue("【100羊毛】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toContain("对应部位");
    expect(issue("【100羊毛内衬】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toBeNull();
    expect(issue("【纯羊毛内衬】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", composition)).toBeNull();
  });
  it("rejects fractional substring, negative and adjacent-component percentage proofs", () => {
    expect(issue("【40羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：140％山羊绒")).toContain("比例");
    expect(issue("【5.8桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：25.8％桑蚕丝")).toContain("比例");
    expect(issue("【8桑蚕丝】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：25.8％桑蚕丝")).toContain("比例");
    expect(issue("【40羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：-40％山羊绒")).toContain("比例");
    expect(issue("【－40％山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：40％山羊绒")).toContain("比例");
    expect(issue("【25.8山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：74.2％山羊绒25.8％桑蚕丝")).toContain("比例");
  });
  it("validates postfix percentage claims against explicitly matching source proportions", () => {
    expect(issue("【山羊绒１００％】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：山羊绒１００％")).toBeNull();
    expect(issue("【山羊绒100％】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：50％山羊绒50％桑蚕丝")).toContain("比例");
    expect(issue("【100山羊绒】锦纨春秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "面料：山羊绒100％")).toBeNull();
  });
  it("counts the original title's characters even when the semantic comparison uses NFKC", () => {
    expect(issue("锦ﬁ马甲", material, { ...short, textConfig: { countMode: "characters", maxLength: 4 } })).toBeNull();
  });

  it("preserves legacy unlabelled main compositions", () => {
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "100%桑蚕丝（饰品辅料除外）")).toBeNull();
    expect(issue("【纯棉】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "100%棉")).toBeNull();
    for (const label of ["成分", "材质", "材料"]) {
      expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", `${label}：100%桑蚕丝`)).toBeNull();
      expect(downIssue("【水貂毛领含鹅绒】秋冬季新中式花卉翻领长袖女士短款羽绒外套", `${label}：${downComposition}`)).toBeNull();
    }
  });

  it.each(["【100桑蚕丝】最佳圆领马甲", "【100桑蚕丝】冰雪奇缘圆领马甲", "【100桑蚕丝】治疗圆领马甲"])("rejects prohibited claims or known IP in %s", title => {
    expect(issue(title)).toBeTruthy();
  });

  it("rejects unsupported craftsmanship and functions instead of deriving them from photographs", () => {
    expect(issue("【100桑蚕丝】非遗盘扣圆领马甲")).toContain("文字资料依据");
    expect(issue("【100桑蚕丝】抗菌圆领马甲")).toContain("文字资料依据");
    expect(issue("【100桑蚕丝】手工盘扣圆领女式背心马甲外搭女装上衣穿搭单品", material, long, "工艺：手工盘扣")).toBeNull();
  });
  it("requires the product's own text for design descriptions when no image could be used", () => {
    expect(issue("【100桑蚕丝】庭春漾圆领盘扣女式背心马甲外搭女装上衣穿搭单品", material, long, "三级类目：女式马夹", false)).toContain("图片依据");
    expect(issue("【100桑蚕丝】庭春漾圆领盘扣女式背心马甲外搭女装上衣穿搭单品", material, long, "领型：圆领\n设计：盘扣\n三级类目：女式马夹", false)).toBeNull();
    expect(issue("【100桑蚕丝】庭春漾圆领盘扣女式背心马甲外搭女装上衣穿搭单品", material, long, "三级类目：女式马夹", true)).toBeNull();
  });
  it("allows visual season evidence and accepts the product own structured season text", () => {
    expect(issue("【100桑蚕丝】庭春漾秋冬女式背心马甲外搭女装上衣穿搭单品", material, long, "三级类目：女式马夹", true)).toBeNull();
    expect(issue("【100桑蚕丝】庭春漾秋冬女式背心马甲外搭女装上衣穿搭单品", material, long, "适穿季节：秋、冬", true)).toBeNull();
  });
  it("gives structured season facts priority over pictures and unrelated descriptor words", () => {
    const title = "【100桑蚕丝】庭春漾秋冬女式背心马甲外搭女装上衣穿搭单品";
    expect(issue(title, material, long, "季节：夏季\n产品卖点：秋冬风格", true)).toContain("季节文字资料不一致");
    expect(issue(title.replace("秋冬", "冬日"), material, long, "适用季节：夏季", true)).toContain("季节文字资料不一致");
    expect(issue(title.replace("秋冬", "春季"), material, long, "适穿季节：春秋", true)).toBeNull();
    expect(issue(title.replace("秋冬", "秋季"), material, long, "适穿季节：春秋", true)).toBeNull();
    expect(issue(title.replace("秋冬", "春夏"), material, long, "适穿季节：春秋", true)).toContain("季节文字资料不一致");
    expect(issue(title, material, long, "季节：四季", true)).toBeNull();
    expect(issue(title, material, long, "三级类目：女式马夹", false)).toContain("季节文字或可用图片依据");
    expect(issue(title.replace("秋冬", "四季"), material, long, "三级类目：女式马夹", true)).toContain("季节文字或可用图片依据");
    expect(issue(title.replace("秋冬", "春夏秋冬"), material, long, "三级类目：女式马夹", true)).toContain("季节文字或可用图片依据");
  });
  it.each([
    ["秋冬季", "冬季", "秋冬"], ["秋冬季", "夏季", "秋冬"],
    ["春夏季", "夏季", "春夏"], ["春秋季", "秋季", "春秋"], ["冬春季", "春季", "冬春"],
  ])("validates the complete compound season %s against %s instead of only its suffix", (season, conflicting, supported) => {
    const title = `【100桑蚕丝】庭春漾${season}女式背心马甲外搭女装上衣穿搭单品`;
    expect(issue(title, material, long, `适穿季节：${conflicting}`, true)).toContain("季节文字资料不一致");
    expect(issue(title, material, long, `适穿季节：${supported}`, true)).toBeNull();
  });
  it("retains bare autumn-winter after a poetic spring name and rejects ambiguous compound-plus-season claims", () => {
    const description = "女式背心马甲外搭女装上衣穿搭单品";
    expect(issue("【100桑蚕丝】锦纨春秋冬" + description, material, long, "季节：秋冬", true)).toBeNull();
    expect(issue("【100桑蚕丝】锦纨春秋季" + description, material, long, "季节：秋季", true)).toContain("季节文字资料不一致");
    expect(issue("【100桑蚕丝】秋季锦纨春" + description, material, long, "季节：秋季", true)).toBeNull();
    expect(issue("【100桑蚕丝】锦纨春·秋季" + description, material, long, "季节：秋季", true)).toBeNull();
  });
  it("does not misread a poetic name's single spring or autumn character as a season", () => {
    expect(issue("【100桑蚕丝】锦纨春圆领盘扣女式背心马甲外搭女装上衣穿搭单品", material, long,
      "领型：圆领\n设计：盘扣\n三级类目：女式马夹", false)).toBeNull();
  });
  it("enforces an original Unicode 29-character long-title minimum independently of the Han maximum", () => {
    const title28 = "【100桑蚕丝】庭春漾秋冬新中式盘扣圆领女式背心马甲外搭";
    const title29 = title28 + "款", title30 = title28 + "女款";
    const characterField = { ...long, textConfig: { maxLength: 30, countMode: "characters" as const } };
    const hanField = { ...long, textConfig: { maxLength: 24, countMode: "han" as const } };
    expect(countTextCharacters(title28, "characters")).toBe(28);
    expect(countTextCharacters(title29, "characters")).toBe(SELECTION_AI_LONG_TITLE_MIN_CHARACTERS);
    expect(titleLimit(characterField)).toEqual({ minCharacters: 29, maxLength: 30, countMode: "characters" });
    expect(issue(title28, material, characterField)).toContain("至少需要29个字符，当前28");
    expect(issue(title29, material, characterField)).toBeNull();
    expect(issue(title30, material, characterField)).toBeNull();
    expect(issue(title30 + "装", material, characterField)).toContain("30个字符");
    expect(issue(title28, material, hanField)).toContain("至少需要29个字符，当前28");
    expect(issue(title29, material, hanField)).toBeNull();
    expect(issue(title28 + "😀", material, hanField)).toBeNull();
    expect(issue("  " + title28 + "  ", material, characterField)).toContain("当前28");
    expect(issue(title29, material, { ...long, textConfig: { maxLength: 28, countMode: "characters" } })).toContain("字段管理");
  });

  it("enforces each configured Unicode character or Han count without silently truncating titles", () => {
    expect(issue("庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", material, { ...short, textConfig: { maxLength: 5, countMode: "han" } })).toContain("5个汉字");
    expect(issue("庭春漾😀马甲", material, { ...short, textConfig: { maxLength: 6, countMode: "characters" } })).toBeNull();
    expect(issue("庭春漾😀马甲", material, { ...short, textConfig: { maxLength: 5, countMode: "characters" } })).toContain("5个字符");
  });

  it("rejects scripts, multiline output, invalid title formats and lack of facts", () => {
    expect(issue("<script>庭春漾</script>", material, short)).toContain("单行纯文本");
    expect(issue("庭春漾\n圆领马甲", material, short)).toContain("单行纯文本");
    expect(issue("庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款")).toContain("长标题");
    expect(issue("【100桑蚕丝】庭春漾圆领马甲", material, short)).toContain("短标题");
    expect(issue("庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "", short, "", false)).toContain("足够");
  });

  it("recognizes extended garment main parts, collar/hem trims, down garments, and non-color words even in strict mode", () => {
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "大身：100%桑蚕丝\n里料：100%聚酯纤维")).toBeNull();
    expect(issue("【100桑蚕丝】庭春漾秋冬新中式提花盘扣圆领背心马甲女士外搭单品款", "衣身：100%桑蚕丝")).toBeNull();
    expect(issue("【100水貂毛】庭春漾秋冬皮毛一体翻领女士短款皮草外套单品款", "毛皮：100%水貂毛")).toBeNull();
    expect(issue("【水貂毛翻领100桑蚕丝】庭春漾秋冬新中式盘扣背心马甲女士单品", "面料：100%桑蚕丝\n毛领：水貂毛皮")).toBeNull();
    expect(issue("【含鹅绒】秋冬季新中式花卉翻领长袖女士短款加厚羽绒轻奢潮款", "填充物：白鹅绒（绒子含量90%）\n小部分填充物：100%聚酯纤维")).toBeNull();
    expect(selectionTitleWordingIssue("【100桑蚕丝】常青白领优雅圆领外套")).toBeNull();
  });

  it("relaxes non-critical bottlenecks in flexible mode with advisories while still blocking false claims and limits", () => {
    const flexLong = { ...long, textConfig: { maxLength: 30, countMode: "characters" as const } };
    const flexOpts = { mode: "blank" as const, strictness: "flexible" as const };
    // 1. 配料部位词不再硬拦截，转为核对提示
    const trimTitle = "【水貂毛】秋冬季轻奢气质长袖短款皮草外套日常通勤百搭款式";
    expect(countTextCharacters(trimTitle, "characters")).toBe(28);
    expect(titleValueIssue(flexLong, trimTitle, "配料：水貂毛皮\n面料：100%聚酯纤维", "三级类目：皮草外套", true, flexOpts)).toBeNull();
    expect(titleValueAdvisories(flexLong, trimTitle, "配料：水貂毛皮\n面料：100%聚酯纤维", "三级类目：皮草外套", true).some(n => n.includes("对应部位"))).toBe(true);
    // 2. 28 字、无【】、保暖与颜色字在灵活模式下放行并提示
    const cozyTitle = "清月轩秋冬季保暖白色翻领长袖女士通勤外套日常百搭穿搭单品";
    expect(countTextCharacters(cozyTitle, "characters")).toBe(28);
    expect(titleValueIssue(flexLong, cozyTitle, "", "三级类目：外套", false, flexOpts)).toBeNull();
    expect(titleValueAdvisories(flexLong, cozyTitle, "", "三级类目：外套", false).length).toBeGreaterThan(0);
    // 3. 底线红线依然硬拦截：违禁词、已知 IP、虚构成分、错误比例、超上限与少于28字
    expect(titleValueIssue(flexLong, "【全网第一】清月轩秋冬优雅短款外套女士百搭外搭单品", "", "", false, flexOpts)).toContain("不允许使用");
    expect(titleValueIssue(flexLong, "【100桑蚕丝】清月轩香奈儿风格圆领短款马甲女外套单品", "面料：100%桑蚕丝", "", false, flexOpts)).toContain("品牌名称");
    expect(titleValueIssue(flexLong, "【100山羊绒】清月轩秋冬优雅圆领短款外套女士百搭单品", "面料：100%聚酯纤维", "", false, flexOpts)).toContain("成分依据");
    expect(titleValueIssue(flexLong, "【100桑蚕丝】清月轩", "面料：100%桑蚕丝", "", false, flexOpts)).toContain("至少需要28个字符");
    expect(titleValueIssue(flexLong, cozyTitle.slice(0, -1), "", "三级类目：外套", false, flexOpts)).toContain("至少需要28个字符");
    expect(titleValueIssue(flexLong, "【100桑蚕丝】".padEnd(32, "款"), "面料：100%桑蚕丝", "", false, flexOpts)).toContain("超过30个字符");
  });

  it("padFlexibleLongTitle 在灵活模式下仅对差 1–3 字且非模板的长标题精简补字，不追加空洞套话", () => {
    const flexLong = { ...long, textConfig: { maxLength: 30, countMode: "characters" as const } };
    const flexOpts = { mode: "blank" as const, strictness: "flexible" as const };
    // 27 字不含“女”差 1 字 → 优先补精简“女款”至 29 字，不含时尚/百搭/气质/优雅等水词
    const short27NoFemale = "【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖宽松绣花外";
    expect(countTextCharacters(short27NoFemale, "characters")).toBe(27);
    const healed27 = padFlexibleLongTitle(flexLong, short27NoFemale, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts);
    expect(healed27.padded).toBe(true);
    expect(healed27.value).toBe(short27NoFemale + "女款");
    expect(countTextCharacters(healed27.value, "characters")).toBe(29);
    expect(titleValueIssue(flexLong, healed27.value, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts)).toBeNull();
    expect(isLowQualityTemplateTitle(healed27.value, "long")).toBe(false);

    // 27 字已含“女” → 跳过“女款”“女装”，避免重复“女”，补“上衣”
    const short27HasFemale = "【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖绣花女外套";
    expect(countTextCharacters(short27HasFemale, "characters")).toBe(27);
    const healedNoDup = padFlexibleLongTitle(flexLong, short27HasFemale, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts);
    expect(healedNoDup.padded).toBe(true);
    expect(healedNoDup.value).toBe(short27HasFemale + "上衣");
    expect(healedNoDup.value).not.toContain("女女");

    // 25 字差 3 字 → 最多 2 轮补至 29 字，不含空洞水词
    const short25 = "【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖绣花套";
    expect(countTextCharacters(short25, "characters")).toBe(25);
    const healed25 = padFlexibleLongTitle(flexLong, short25, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts);
    expect(healed25.padded).toBe(true);
    expect(countTextCharacters(healed25.value, "characters")).toBeGreaterThanOrEqual(28);
    expect(countTextCharacters(healed25.value, "characters")).toBeLessThanOrEqual(30);
    expect(healed25.value).not.toMatch(/时尚|百搭|气质|优雅|推荐|系列|服饰|新款/u);
    expect(titleValueIssue(flexLong, healed25.value, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts)).toBeNull();

    // 差 4 字以上（24 字）不硬凑
    const short24 = "【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖绣花";
    expect(countTextCharacters(short24, "characters")).toBe(24);
    expect(padFlexibleLongTitle(flexLong, short24, "面料：100%桑蚕丝", "三级类目：女式外套", true, flexOpts).padded).toBe(false);

    // 含空洞套话的低质模板 27 字绝不自动补字放行
    const template27 = "【100桑蚕丝】吟霏外套女士经典简约百搭气质时尚优雅通";
    expect(countTextCharacters(template27, "characters")).toBe(27);
    expect(padFlexibleLongTitle(flexLong, template27, "面料：100%桑蚕丝", "三级类目：女式外套", false, flexOpts).padded).toBe(false);

    // strict 与 complete 模式不自动补字
    expect(padFlexibleLongTitle(flexLong, short27NoFemale, "面料：100%桑蚕丝", "三级类目：女式外套", true, { mode: "blank", strictness: "strict" }).padded).toBe(false);
    expect(padFlexibleLongTitle(flexLong, short27NoFemale, "面料：100%桑蚕丝", "三级类目：女式外套", true, { mode: "complete", strictness: "flexible" }).padded).toBe(false);

    // 含违禁词或虚构成分的 27 字绝不放行
    const forbidden27 = "【全网第一】清月轩秋冬立领盘扣长袖短外套日常修身女款";
    expect(padFlexibleLongTitle(flexLong, forbidden27, "", "三级类目：外套", false, flexOpts).padded).toBe(false);
    const fakeFiber27 = "【100山羊绒】清月轩秋冬立领盘扣长袖短外套修身设计";
    expect(padFlexibleLongTitle(flexLong, fakeFiber27, "面料：100%聚酯纤维", "三级类目：外套", false, flexOpts).padded).toBe(false);

    // han 计数模式不得超出汉字上限
    const hanLong = { ...long, textConfig: { maxLength: 26, countMode: "han" as const } };
    const han27 = "【100桑蚕丝】庭春漾秋冬新中式盘扣圆领女式背心马甲外";
    expect(countTextCharacters(han27, "han")).toBe(22);
    const healedHan = padFlexibleLongTitle(hanLong, han27, "面料：100%桑蚕丝", "三级类目：女式马夹", false, flexOpts);
    expect(healedHan.padded).toBe(true);
    expect(countTextCharacters(healedHan.value, "han")).toBeLessThanOrEqual(26);
  });

  it("isLowQualityTemplateTitle 精准识别截图低质模板并放行序缇原版标杆标题", () => {
    // 截图中的低质模板长标题
    expect(isLowQualityTemplateTitle("【100%桑蚕丝】吟霏外套女士经典简约百搭气质时尚优雅通勤款", "long")).toBe(true);
    expect(isLowQualityTemplateTitle("【含绵羊毛山羊绒】怀袖大衣女士经典简约百搭气质时尚优雅通勤款", "long")).toBe(true);
    expect(isLowQualityTemplateTitle("【100%桑蚕丝】吟霏外套女士", "long")).toBe(true);

    // 截图中的低质短标题（仅款名+材质+大类目）
    expect(isLowQualityTemplateTitle("吟霏桑蚕丝外套", "short")).toBe(true);
    expect(isLowQualityTemplateTitle("明絮桑蚕丝外套", "short")).toBe(true);
    expect(isLowQualityTemplateTitle("怀袖山羊绒大衣", "short")).toBe(true);

    // 用户原版高质量长短标题全部放行
    expect(isLowQualityTemplateTitle("【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖宽松绣花外套女", "long")).toBe(false);
    expect(isLowQualityTemplateTitle("【含羊毛羊绒】揽月秋冬狐狸毛领翻领收腰系带长袖中长款大衣女", "long")).toBe(false);
    expect(isLowQualityTemplateTitle("【含白鹅绒】枝间语秋冬新中式国风翻领盘扣花卉长袖宽松羽绒服女", "long")).toBe(false);
    expect(isLowQualityTemplateTitle("【100绵羊毛】微风弦秋冬简约半高领修身长袖针织打底羊毛衫女", "long")).toBe(false);
    expect(isLowQualityTemplateTitle("吟霏提花立领盘扣短外套", "short")).toBe(false);
    expect(isLowQualityTemplateTitle("揽月狐狸毛领收腰大衣", "short")).toBe(false);
    expect(isLowQualityTemplateTitle("庭春漾水貂毛拼接盘扣马甲", "short")).toBe(false);

    // titleValueAdvisories 对低质模板长短标题输出提醒
    expect(
      titleValueAdvisories(long, "【100%桑蚕丝】吟霏外套女士经典简约百搭气质时尚优雅通勤款", "面料：100%桑蚕丝", "三级类目：女式外套", true)
        .some(note => note.includes("偏模板化")),
    ).toBe(true);
    expect(
      titleValueAdvisories(short, "吟霏桑蚕丝外套", "面料：100%桑蚕丝", "三级类目：女式外套", true)
        .some(note => note.includes("缺少核心视觉设计词")),
    ).toBe(true);

    // 真实视觉特征（无领/按扣/绗缝/暗花/滚边）的长短标题放行
    expect(isLowQualityTemplateTitle("【含桑蚕丝】凛川秋冬无领按扣绗缝暗花滚边长袖短款外套女", "long")).toBe(false);
    expect(isLowQualityTemplateTitle("凛川无领按扣绗缝短外套", "short")).toBe(false);

    // 系统提示词包含 A1/A2 序缇结构与正反例标杆及防臆造领型/门襟约束
    expect(productTitleSystemPrompt).toContain("长标题固定结构（序缇风格）");
    expect(productTitleSystemPrompt).toContain("短标题固定结构（序缇风格）");
    expect(productTitleSystemPrompt).toContain("【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖宽松绣花外套女");
    expect(productTitleSystemPrompt).toContain("吟霏提花立领盘扣短外套");
    expect(productTitleSystemPrompt).toContain("严禁反例");
    expect(productTitleSystemPrompt).toContain("绝不可把无领/圆领单排按扣错写成“立领拉链”");
    expect(productTitleSystemPrompt).toContain("按扣");
    expect(productTitleSystemPrompt).toContain("严禁凭空猜测领型、拉链、盘扣等不存在的设计");
  });
});
