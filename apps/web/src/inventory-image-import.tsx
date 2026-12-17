import {
  Alert,
  App,
  Button,
  Divider,
  Modal,
  Progress,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from "antd";
import {
  DownloadOutlined,
  FileExcelOutlined,
  FolderOpenOutlined,
  InboxOutlined,
  PictureOutlined,
} from "@ant-design/icons";
import { useRef, useState } from "react";
import { api } from "./api";
import { CopyableCode } from "./copyable-code";
import { downloadWorkbook, readWorkbook } from "./sheet-excel";
import { prepareUpload, readUpload } from "./upload-file";
import {
  inventoryImageArticleBatchSize,
  inventoryImageArticleMaxRows,
  inventoryImageArticleTemplate,
  inventoryImageBatchSize,
  parseInventoryImageArticleRows,
  planInventoryImageFiles,
  type InventoryImageArticleBatchResult,
  type InventoryImageBatchResult,
  type ParsedInventoryImageArticleEntry,
  type ParsedInventoryImageArticleInvalid,
} from "../../../packages/contracts/src/inventory-image";

type ResultRow = {
  key: string;
  code: string;
  styleNo: string;
  colorName: string;
  fileName: string;
  status: string;
  message: string;
};

type ParsedSheet = {
  fileName: string;
  entries: ParsedInventoryImageArticleEntry[];
  invalid: ParsedInventoryImageArticleInvalid[];
  dedupedCount: number;
};

const statusLabel: Record<string, string> = {
  SAVED: "已更新",
  NOT_FOUND: "未找到匹配",
  INVALID: "无效",
  SKIPPED: "已跳过",
  FAILED: "失败",
};

const statusColor: Record<string, string> = {
  SAVED: "success",
  NOT_FOUND: "warning",
  INVALID: "error",
  SKIPPED: "default",
  FAILED: "error",
};

const articleSheetNotes = [
  "首行保留列名「货号」「图片URL」（列顺序可调；表格中若含款号、颜色、库存等其他列会自动忽略）。",
  "货号请使用文本格式填写（与库存明细的「货号」一致），系统会自动定位该货号对应的款号与颜色，同步更新该颜色下全部尺码的图片。",
  "图片URL请填写完整 https 图片链接（唯品会官方 http 图床链接会自动升级为 https）；服务器仅保存链接，不会下载原图。",
  "同一货号在表格中出现多行时，以最后一行有效图片URL为准；通过本表格导入更新的图片将优先展示，外链失效时自动回退唯品会或罗盘图片。",
  `单次最多支持 ${inventoryImageArticleMaxRows} 行、10MB；支持 .xlsx 和 UTF-8 CSV（旧版 .xls 请另存为 .xlsx）。`,
];

const imageFormulaColumns = [
  "图片URL",
  "图片 URL",
  "图片URL（必填）",
  "图片链接",
  "图片地址",
  "图片",
  "主图URL",
  "主图链接",
  "列表图URL",
  "列表图链接",
  "50号列表图",
  "50号列表图URL",
  "IMAGE_URL",
  "IMAGEURL",
  "IMAGE",
  "URL",
];

const articleTextColumns = [
  "货号",
  "货号（必填）",
  "商品货号",
  "唯品会货号",
  "款色货号",
  "ARTICLE_NO",
  "ARTICLENO",
];

/** 批量导入库存图片：支持本地图片/款号目录（仅选用 50 号列表图）及表格按「货号 + 图片URL」批量导入更新。 */
export function InventoryImageImport({ onDone }: { onDone: () => void }) {
  const { message } = App.useApp();
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [readingSheet, setReadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState("");
  const [parsedSheet, setParsedSheet] = useState<ParsedSheet | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<ResultRow[]>([]);

  const resetAll = () => {
    setSheetError("");
    setParsedSheet(null);
    setProgress({ done: 0, total: 0 });
    setResults([]);
  };

  /** 执行本地图片或款号目录导入（目录模式严格仅选用 50 号列表图）。 */
  const runFiles = async (list: FileList | null) => {
    if (!list?.length || running) return;
    setSheetError("");
    const files = [...list].map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
    }));
    const plan = planInventoryImageFiles(files);
    const rows: ResultRow[] = plan.skipped
      .filter(({ file }) => /\.(jpe?g|png|webp)$/i.test(file.path))
      .map(({ file, reason }) => ({
        key: "skip:" + file.path,
        code: "—",
        styleNo: "—",
        colorName: "",
        fileName: file.path,
        status: "SKIPPED",
        message: reason,
      }));
    setResults(rows);
    setProgress({ done: 0, total: plan.chosen.length });
    if (!plan.chosen.length) {
      message.warning(
        "没有可导入的图片：请按款号命名文件，或选择包含 50 号列表图（50.jpg）的款号目录",
      );
      return;
    }
    setRunning(true);
    try {
      for (
        let offset = 0;
        offset < plan.chosen.length;
        offset += inventoryImageBatchSize
      ) {
        const batch = plan.chosen.slice(
          offset,
          offset + inventoryImageBatchSize,
        );
        const items: {
          styleNo: string;
          colorName: string;
          data: string;
          fileName: string;
        }[] = [];
        for (const entry of batch) {
          try {
            const prepared = await prepareUpload(entry.file.file);
            items.push({
              styleNo: entry.styleNo,
              colorName: entry.colorName,
              data: await readUpload(prepared),
              fileName: entry.file.path.slice(-255),
            });
          } catch (error) {
            rows.push({
              key: "bad:" + entry.file.path,
              code: entry.styleNo,
              styleNo: entry.styleNo,
              colorName: entry.colorName,
              fileName: entry.file.path,
              status: "INVALID",
              message: (error as Error).message,
            });
          }
        }
        if (items.length) {
          try {
            const response = await api("/inventory/images/batch", "POST", {
              items,
            });
            for (const result of response.data
              .results as InventoryImageBatchResult[])
              rows.push({
                key: `${result.status}:${result.fileName}:${result.styleNo}:${result.colorName}`,
                code: result.styleNo,
                styleNo: result.styleNo,
                colorName: result.colorName,
                fileName: result.fileName ?? "",
                status: result.status,
                message: result.message ?? "",
              });
          } catch (error) {
            for (const item of items)
              rows.push({
                key: "fail:" + item.fileName,
                code: item.styleNo,
                styleNo: item.styleNo,
                colorName: item.colorName,
                fileName: item.fileName,
                status: "FAILED",
                message: (error as Error).message,
              });
          }
        }
        setProgress({
          done: Math.min(plan.chosen.length, offset + batch.length),
          total: plan.chosen.length,
        });
        setResults([...rows]);
      }
      const saved = rows.filter((row) => row.status === "SAVED").length;
      message[saved ? "success" : "warning"](`已导入 ${saved} 张图片`);
      if (saved) onDone();
    } finally {
      setRunning(false);
      for (const input of [filesInput.current, folderInput.current])
        if (input) input.value = "";
    }
  };

  /** 读取并解析「货号 + 图片URL」表格文件。 */
  const readArticleSheet = async (selected: File) => {
    if (running || readingSheet) return;
    setReadingSheet(true);
    setSheetError("");
    setParsedSheet(null);
    setResults([]);
    setProgress({ done: 0, total: 0 });
    try {
      const sheets = (
        await readWorkbook(selected, {
          formattedCells: true,
          cachedImageFormulaColumns: imageFormulaColumns,
          textOnlyColumns: articleTextColumns,
          maxFileSizeMB: 10,
          maxRows: inventoryImageArticleMaxRows,
        })
      ).filter((sheet) => sheet.name !== "填写说明");
      if (!sheets.length) throw Error("表格中没有可读取的数据工作表。");
      const parsed = parseInventoryImageArticleRows(sheets[0].rows);
      setParsedSheet({
        fileName: selected.name,
        ...parsed,
      });
    } catch (error) {
      setSheetError((error as Error).message);
    } finally {
      setReadingSheet(false);
    }
  };

  /** 分批提交「货号 + 图片URL」表格数据并更新库存图片。 */
  const runArticleImport = async () => {
    if (!parsedSheet || !parsedSheet.entries.length || running) return;
    const rows: ResultRow[] = parsedSheet.invalid.map((item) => ({
      key: `invalid:${item.line}:${item.articleNo}`,
      code: item.articleNo,
      styleNo: "—",
      colorName: "",
      fileName: `${parsedSheet.fileName} 第${item.line}行`,
      status: "INVALID",
      message: item.reason,
    }));
    setResults([...rows]);
    setProgress({ done: 0, total: parsedSheet.entries.length });
    setRunning(true);
    try {
      for (
        let offset = 0;
        offset < parsedSheet.entries.length;
        offset += inventoryImageArticleBatchSize
      ) {
        const batch = parsedSheet.entries.slice(
          offset,
          offset + inventoryImageArticleBatchSize,
        );
        const items = batch.map((entry) => ({
          articleNo: entry.articleNo,
          url: entry.url,
          fileName: `${parsedSheet.fileName} 第${entry.line}行`.slice(0, 255),
          overridePlatform: true,
        }));
        try {
          const response = await api(
            "/inventory/images/batch-by-article",
            "POST",
            { items },
          );
          for (const result of response.data
            .results as InventoryImageArticleBatchResult[]) {
            rows.push({
              key: `${result.status}:${result.articleNo}:${result.fileName ?? ""}`,
              code: result.articleNo,
              styleNo: result.styleNo ?? "—",
              colorName: result.colorName,
              fileName: result.fileName ?? parsedSheet.fileName,
              status: result.status,
              message: result.message ?? "",
            });
          }
        } catch (error) {
          for (const entry of batch) {
            rows.push({
              key: `fail:${entry.line}:${entry.articleNo}`,
              code: entry.articleNo,
              styleNo: "—",
              colorName: "",
              fileName: `${parsedSheet.fileName} 第${entry.line}行`,
              status: "FAILED",
              message: (error as Error).message,
            });
          }
        }
        setProgress({
          done: Math.min(
            parsedSheet.entries.length,
            offset + batch.length,
          ),
          total: parsedSheet.entries.length,
        });
        setResults([...rows]);
      }
      const saved = rows.filter((row) => row.status === "SAVED").length;
      const failed = rows.length - saved;
      message[saved ? "success" : "warning"](
        `表格导入完成：成功更新 ${saved} 个货号图片${failed ? `，未更新 ${failed} 条` : ""}`,
      );
      if (saved) onDone();
    } finally {
      setRunning(false);
    }
  };

  /** 下载「货号 + 图片URL」批量导入模板。 */
  const downloadArticleTemplate = () => {
    void downloadWorkbook(
      "批量导入库存图片模板",
      inventoryImageArticleTemplate.map((field) => ({
        key: field.key,
        label: `${field.label}（必填）`,
        required: field.required,
      })),
      [
        {
          articleNo: "XFW28X31990L033",
          url: "https://a.vpimg4.com/upload/merchandise/example-50.jpg",
        },
      ],
      articleSheetNotes,
    ).catch((error: Error) => message.error(error.message));
  };

  return (
    <>
      <Button
        icon={<PictureOutlined />}
        onClick={() => {
          resetAll();
          setOpen(true);
        }}
      >
        批量导入图片
      </Button>
      <Modal
        title="批量导入库存图片"
        open={open}
        onCancel={() => !running && !readingSheet && setOpen(false)}
        footer={
          <Button
            onClick={() => setOpen(false)}
            disabled={running || readingSheet}
          >
            关闭
          </Button>
        }
        width={780}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          选择「图片批量命名」生成的款号目录时，<strong>只选用 50 号列表图</strong>
          （不选 1 号等轮播图、详情、吊牌和平铺图）。也支持直接选择按款号命名的图片（如{" "}
          <code>S22X20130.jpg</code>、<code>S22X20130_黑色.jpg</code>
          ）；同一款号／颜色再次导入会替换原上传图片。
        </Typography.Paragraph>
        <input
          ref={filesInput}
          type="file"
          hidden
          multiple
          accept="image/jpeg,image/png,image/webp"
          aria-label="选择图片文件"
          onChange={(event) => void runFiles(event.target.files)}
        />
        <input
          ref={folderInput}
          type="file"
          hidden
          multiple
          aria-label="选择图片文件夹"
          {...({ webkitdirectory: "" } as Record<string, string>)}
          onChange={(event) => void runFiles(event.target.files)}
        />
        <Space wrap>
          <Button
            type="primary"
            icon={<PictureOutlined />}
            disabled={running || readingSheet}
            onClick={() => filesInput.current?.click()}
          >
            选择图片文件
          </Button>
          <Button
            icon={<FolderOpenOutlined />}
            disabled={running || readingSheet}
            onClick={() => folderInput.current?.click()}
          >
            选择款号目录（仅 50 号列表图）
          </Button>
        </Space>

        <Divider style={{ margin: "18px 0 14px" }} />

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginBottom: 8,
            flexWrap: "wrap",
          }}
        >
          <Space size={6}>
            <FileExcelOutlined style={{ color: "var(--app-accent)" }} />
            <Typography.Text strong>
              表格批量导入图片（货号 + 图片URL）
            </Typography.Text>
          </Space>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            disabled={running || readingSheet}
            onClick={downloadArticleTemplate}
          >
            下载导入模板
          </Button>
        </div>
        <Typography.Paragraph
          type="secondary"
          style={{ fontSize: 12, marginBottom: 10 }}
        >
          上传含「货号」与「图片URL」列的 .xlsx 或 UTF-8 CSV
          表格（其余列自动忽略），按货号精准更新对应款号与颜色的图片并优先展示。
        </Typography.Paragraph>
        <Upload.Dragger
          accept=".xlsx,.csv"
          multiple={false}
          showUploadList={false}
          disabled={running || readingSheet}
          beforeUpload={(selected) => {
            void readArticleSheet(selected);
            return false;
          }}
          style={{ padding: "8px 12px" }}
        >
          <p className="ant-upload-drag-icon" style={{ marginBottom: 4 }}>
            <InboxOutlined />
          </p>
          <p style={{ margin: "0 0 2px", fontSize: 13 }}>
            {readingSheet
              ? "正在解析表格…"
              : "点击或拖拽「货号 + 图片URL」表格文件到这里"}
          </p>
          <p className="ant-upload-hint" style={{ fontSize: 12 }}>
            支持 .xlsx、UTF-8 CSV，最多 {inventoryImageArticleMaxRows} 行（.xls 请另存为 .xlsx）
          </p>
        </Upload.Dragger>

        {sheetError && (
          <Alert
            type="error"
            showIcon
            title={sheetError}
            style={{ marginTop: 12 }}
          />
        )}

        {parsedSheet && (
          <Alert
            type={parsedSheet.entries.length ? "info" : "warning"}
            showIcon
            style={{ marginTop: 12 }}
            title={
              <span>
                已读取 <strong>{parsedSheet.fileName}</strong>：有效货号{" "}
                <strong>{parsedSheet.entries.length}</strong> 条
                {parsedSheet.dedupedCount > 0
                  ? `（已合并重复货号 ${parsedSheet.dedupedCount} 条）`
                  : ""}
                {parsedSheet.invalid.length > 0
                  ? `，无效行 ${parsedSheet.invalid.length} 条`
                  : ""}
              </span>
            }
            description={
              parsedSheet.invalid.length > 0 ? (
                <div style={{ maxHeight: 96, overflowY: "auto", fontSize: 12 }}>
                  {parsedSheet.invalid.slice(0, 20).map((item) => (
                    <div key={`${item.line}:${item.articleNo}`}>
                      第 {item.line} 行（<CopyableCode value={item.articleNo} label="货号" />）：{item.reason}
                    </div>
                  ))}
                  {parsedSheet.invalid.length > 20 && (
                    <div>
                      仅预览前 20 条无效行，完整明细可在导入结果表查看
                    </div>
                  )}
                </div>
              ) : undefined
            }
            action={
              <Button
                type="primary"
                size="small"
                loading={running}
                disabled={!parsedSheet.entries.length || running}
                onClick={() => void runArticleImport()}
              >
                导入更新图片
              </Button>
            }
          />
        )}

        {progress.total > 0 && (
          <Progress
            percent={Math.round((progress.done / progress.total) * 100)}
            format={() => `${progress.done} / ${progress.total}`}
            style={{ marginTop: 12 }}
          />
        )}

        {results.length > 0 && (
          <Table<ResultRow>
            size="small"
            style={{ marginTop: 12 }}
            rowKey="key"
            pagination={{ pageSize: 8, hideOnSinglePage: true }}
            dataSource={results}
            columns={[
              {
                title: "货号 / 款号",
                dataIndex: "code",
                width: 165,
                render: (value: string) => (
                  <CopyableCode value={value} label="货号" />
                ),
              },
              {
                title: "匹配款号",
                dataIndex: "styleNo",
                width: 145,
                render: (value: string) => (
                  <CopyableCode value={value} label="款号" />
                ),
              },
              {
                title: "颜色",
                dataIndex: "colorName",
                width: 80,
                render: (value: string) => value || "整款",
              },
              { title: "来源", dataIndex: "fileName", ellipsis: true },
              {
                title: "结果",
                dataIndex: "status",
                width: 220,
                render: (value: string, row) => (
                  <Space size={4} wrap>
                    <Tag color={statusColor[value] ?? "default"}>
                      {statusLabel[value] ?? value}
                    </Tag>
                    {row.message && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {row.message}
                      </Typography.Text>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Modal>
    </>
  );
}
