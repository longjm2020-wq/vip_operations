import vm from "node:vm";

const MAX_CODE_CHARS = 8000;
const MAX_DATA_CHARS = 120_000;
const MAX_STDOUT_CHARS = 12_000;
const MAX_STDOUT_LINES = 100;
const EXEC_TIMEOUT_MS = 3000;

/** 静态拦截明显沙箱逃逸与宿主访问企图 */
const FORBIDDEN_CODE_PATTERN =
  /\b(?:process|require|module|exports|global|globalThis|Buffer|Function|eval|WebAssembly|child_process|import)\b|__proto__|constructor\s*\.\s*constructor|prototype\s*\.\s*constructor/u;

export type CodeInterpreterInput = {
  code: string;
  dataJson?: string;
  purpose?: string;
};

export type CodeInterpreterOutput = {
  ok: boolean;
  result?: unknown;
  stdout: string;
  durationMs: number;
  error?: string;
};

function safeFormatValue(value: unknown, maxLen = 4000): string {
  if (typeof value === "string") return value.slice(0, maxLen);
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized ? serialized.slice(0, maxLen) : String(value);
  } catch {
    return String(value).slice(0, maxLen);
  }
}

function safeCloneJson(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return safeFormatValue(value, 2000);
  }
}

/** 轻量内置 CSV 解析（支持双引号转义与中文表头），供沙箱脚本直接做表格统计 */
function parseCsv(raw: string): Record<string, string>[] {
  const lines = String(raw || "")
    .replace(/^\ufeff/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          quoted = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = splitRow(line);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h || `col_${idx + 1}`] = cols[idx] ?? "";
    });
    return row;
  });
}

/**
 * 受控安全代码解释器（JavaScript 数据分析与精确计算沙箱）：
 * - 零网络、零文件系统、零宿主进程访问
 * - 禁用 eval / Function / WebAssembly（V8 codeGeneration 硬禁用）
 * - 3 秒超时硬熔断，内置常用财务/统计/CSV 工具函数
 */
export function runCodeInterpreter(
  input: CodeInterpreterInput,
): CodeInterpreterOutput {
  const started = Date.now();
  const code = String(input.code || "").trim();
  if (!code) {
    return {
      ok: false,
      stdout: "",
      durationMs: 0,
      error: "请提供需要执行的计算或数据分析代码。",
    };
  }
  if (code.length > MAX_CODE_CHARS) {
    return {
      ok: false,
      stdout: "",
      durationMs: 0,
      error: `代码长度超出上限（最多 ${MAX_CODE_CHARS} 字符）。`,
    };
  }
  if (FORBIDDEN_CODE_PATTERN.test(code)) {
    return {
      ok: false,
      stdout: "",
      durationMs: 0,
      error: "代码解释器仅支持纯内存计算与数据处理，已拦截系统/进程/动态编译调用。",
    };
  }

  let parsedData: unknown = null;
  if (input.dataJson && input.dataJson.trim()) {
    if (input.dataJson.length > MAX_DATA_CHARS) {
      return {
        ok: false,
        stdout: "",
        durationMs: 0,
        error: `输入数据体积超出上限（最多 ${MAX_DATA_CHARS} 字符）。`,
      };
    }
    try {
      parsedData = JSON.parse(input.dataJson);
    } catch {
      // 允许直接传入原始 CSV 或纯文本字符串作为 DATA
      parsedData = input.dataJson;
    }
  }

  const logs: string[] = [];
  let stdoutChars = 0;
  const appendLog = (...args: unknown[]) => {
    if (logs.length >= MAX_STDOUT_LINES || stdoutChars >= MAX_STDOUT_CHARS) return;
    const line = args.map((a) => safeFormatValue(a, 1500)).join(" ");
    logs.push(line);
    stdoutChars += line.length;
  };

  const toNums = (arr: unknown[]): number[] =>
    (Array.isArray(arr) ? arr : [])
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n));

  const helpers = Object.freeze({
    sum: (arr: unknown[]) => toNums(arr).reduce((a, b) => a + b, 0),
    avg: (arr: unknown[]) => {
      const nums = toNums(arr);
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    },
    median: (arr: unknown[]) => {
      const nums = toNums(arr).sort((a, b) => a - b);
      if (!nums.length) return 0;
      const mid = Math.floor(nums.length / 2);
      return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
    },
    min: (arr: unknown[]) => {
      const nums = toNums(arr);
      return nums.length ? Math.min(...nums) : 0;
    },
    max: (arr: unknown[]) => {
      const nums = toNums(arr);
      return nums.length ? Math.max(...nums) : 0;
    },
    round: (value: number, digits = 2) => {
      const factor = 10 ** Math.min(8, Math.max(0, Math.floor(digits)));
      return Math.round(Number(value) * factor) / factor;
    },
    pct: (part: number, total: number, digits = 2) => {
      if (!Number.isFinite(total) || total === 0) return 0;
      const factor = 10 ** Math.min(6, Math.max(0, Math.floor(digits)));
      return Math.round(((Number(part) / Number(total)) * 100) * factor) / factor;
    },
    groupBy: <T extends Record<string, unknown>>(rows: T[], key: string) => {
      const map: Record<string, T[]> = {};
      if (!Array.isArray(rows)) return map;
      for (const item of rows) {
        const k = String(item?.[key] ?? "未分类");
        (map[k] ??= []).push(item);
      }
      return map;
    },
    parseCsv,
  });

  const sandbox = Object.create(null);
  sandbox.DATA = parsedData;
  sandbox.helpers = helpers;
  sandbox.console = Object.freeze({
    log: appendLog,
    info: appendLog,
    warn: appendLog,
  });
  sandbox.Math = Math;
  sandbox.Number = Number;
  sandbox.String = String;
  sandbox.Boolean = Boolean;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.JSON = JSON;
  sandbox.Date = Date;
  sandbox.RegExp = RegExp;
  sandbox.Map = Map;
  sandbox.Set = Set;
  sandbox.Intl = Intl;
  sandbox.parseInt = parseInt;
  sandbox.parseFloat = parseFloat;
  sandbox.isNaN = isNaN;
  sandbox.isFinite = isFinite;

  const context = vm.createContext(sandbox, {
    name: "xuti-code-interpreter",
    codeGeneration: { strings: false, wasm: false },
  });

  try {
    const wrapped = `"use strict";\n(() => {\n${code}\n})()`;
    const script = new vm.Script(wrapped, { filename: "interpreter.js" });
    const rawResult = script.runInContext(context, {
      timeout: EXEC_TIMEOUT_MS,
      breakOnSigint: true,
    });
    return {
      ok: true,
      result: safeCloneJson(rawResult),
      stdout: logs.join("\n").slice(0, MAX_STDOUT_CHARS),
      durationMs: Math.max(1, Date.now() - started),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      stdout: logs.join("\n").slice(0, MAX_STDOUT_CHARS),
      durationMs: Math.max(1, Date.now() - started),
      error: /timed out/i.test(message)
        ? `代码执行超过 ${EXEC_TIMEOUT_MS / 1000} 秒限制，已安全中止。`
        : message.slice(0, 400),
    };
  }
}
