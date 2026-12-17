import release from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
self.onmessage = async ({ data }: MessageEvent<string>) => {
  if (typeof data !== "string" || data.length > 60000) return;
  try {
    const wasm = await newQuickJSWASMModuleFromVariant(release);
    const runtime = wasm.newRuntime();
    runtime.setMemoryLimit(16 * 1024 * 1024);
    runtime.setMaxStackSize(256 * 1024);
    const deadline = performance.now() + 1000;
    runtime.setInterruptHandler(() => performance.now() > deadline);
    const vm = runtime.newContext();
    const result = vm.evalCode(
      'let __out="";const console={log:(...v)=>{__out+=(v.join(" ")+"\\n").slice(0,8000-__out.length)}};const __value=(0,eval)(' +
        JSON.stringify(data) +
        ");(__out||String(__value)).slice(0,8000)",
    );
    self.postMessage(
      result.error ? "运行失败或超出限制。" : vm.getString(result.value),
    );
  } catch {
    self.postMessage("执行失败。");
  }
  self.close();
};
