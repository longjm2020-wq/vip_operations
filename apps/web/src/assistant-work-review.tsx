import { useState } from "react";
import { Input, InputNumber, Radio } from "antd";
import type { Options, Plan } from "./assistant-work-mode";
import { fileProposal, type Files } from "./assistant-work-intent";
export function FileReview({
  initial,
  opts,
  onPlan,
}: {
  initial: Files;
  opts: Options;
  onPlan: (plan: Plan | undefined) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const change = (patch: Partial<Files>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onPlan(fileProposal(next, opts));
  };
  const plan = fileProposal(draft, opts);
  const hint =
    plan?.kind === "files"
      ? plan.name + " · " + plan.summary
      : plan?.kind === "blocked"
        ? plan.reason
        : !draft.name.trim() && draft.kind !== "texts"
          ? "填一个桌面文件夹名即可。"
          : draft.kind !== "folder" && !draft.count
            ? "需要几个？填写 1 至 100。"
            : "请核对文件夹名称和数量。";
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Radio.Group
        value={draft.kind}
        optionType="button"
        buttonStyle="solid"
        onChange={(e) => change({ kind: e.target.value })}
        options={[
          { label: "一个文件夹", value: "folder" },
          { label: "子文件夹", value: "folders" },
          { label: "空白文本", value: "texts" },
        ]}
      />
      <label>
        桌面文件夹{draft.kind === "texts" ? "（留空直接放在桌面）" : ""}
        <Input
          value={draft.name}
          maxLength={100}
          placeholder="例如 春款"
          onChange={(e) => change({ name: e.target.value })}
        />
      </label>
      {draft.kind !== "folder" && (
        <label>
          数量　
          <InputNumber
            aria-label="数量"
            min={1}
            max={100}
            value={draft.count}
            onChange={(count) => change({ count })}
          />
        </label>
      )}
      <div role="status" style={{ overflowWrap: "anywhere", lineHeight: 1.7 }}>
        {hint}
      </div>
      <small>自动编号，只补缺少的项目。不会覆盖原文件，也不占用键鼠。</small>
    </div>
  );
}
