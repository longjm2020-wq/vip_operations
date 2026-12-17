import { useEffect, useRef, useState } from "react";
import { Button } from "antd";

// Run only on an explicit click in a separate, host-free QuickJS VM.
export function ScriptRun({ answer }: { answer: string }) {
  const script = answer.match(
    /(?:^|\n)```(?:javascript|js)[ \t]*\r?\n([\s\S]*?)\r?\n```/i,
  )?.[1];
  const active = useRef<(() => void) | undefined>(undefined);
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.(), []);
  if (!script || script.length > 60000) return null;
  function run() {
    if (active.current) return;
    setBusy(true);
    setOutput("");
    const worker = new Worker(
      new URL("./subscription-script.worker.ts", import.meta.url),
      { type: "module" },
    );
    function finish(text: string) {
      active.current?.();
      setBusy(false);
      setOutput(text);
    }
    const timeout = setTimeout(() => finish("运行超时，已中止。"), 8000);
    active.current = () => {
      worker.terminate();
      clearTimeout(timeout);
      active.current = undefined;
    };
    worker.onmessage = (e) => finish(String(e.data));
    worker.onerror = () => finish("运行环境不可用。");
    worker.postMessage(script);
  }
  return (
    <div>
      <Button
        size="small"
        loading={busy}
        onClick={run}
        title="仅运行第一个 JavaScript 代码块，无网络或本机文件权限"
      >
        隔离运行 JS
      </Button>
      {output && <pre className="xe-json">{output}</pre>}
    </div>
  );
}
