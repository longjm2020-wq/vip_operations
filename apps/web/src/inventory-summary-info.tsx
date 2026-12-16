import { useEffect, useState, type ReactNode } from "react";
import { Button, Popover } from "antd";
import { InfoCircleOutlined } from "@ant-design/icons";
import { DISMISS_ALL_DROPDOWNS_EVENT } from "./dropdown-dismiss";

export function InventorySummaryInfo({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(false);
    window.addEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
    return () => window.removeEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
  }, [open]);
  return (
    <Popover
      title="库存统计与补货说明"
      content={<div className="inventory-summary-info">{children}</div>}
      placement="bottomLeft"
      trigger={["hover", "click"]}
      open={open}
      onOpenChange={setOpen}
    >
      <Button
        type="text"
        aria-label="统计与补货说明"
        aria-expanded={open}
        icon={<InfoCircleOutlined />}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      />
    </Popover>
  );
}
