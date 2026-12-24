/**
 * 零外部依赖的标准 Adobe PSD（Version 1, 8-bit RGBA）多图层二进制编码器。
 * - 写入 72 DPI Image Resources（0x03ED），确保 Photoshop 中 1 pt === 1 px
 * - 支持 PackBits RLE 无损压缩（含行长度表）
 * - 支持多个独立透明 RGBA 图层及 UTF-16BE 中文图层名（`luni` 附加块）
 * - 支持原生可编辑文字层（`TySh` + `EngineData`），在 Photoshop 中直接双击 `T` 图标编辑文字、字号、字体、颜色与对齐
 * - 支持 Photoshop 图层组文件夹（`lsct` Section Divider），用于按分镜组织长图 PSD
 * - 同时写入合成预览图像平面，确保系统缩略图与第三方看图器可直接预览
 */

export interface PsdTextLayerMeta {
  /** 原始文本内容（换行会自动转换为 Photoshop 的 `\r`） */
  text: string;
  /** 文本框左上角绝对像素坐标（画布坐标系） */
  boxLeft: number;
  boxTop: number;
  boxWidth: number;
  boxHeight: number;
  /** 点文字（Point Text）水平对齐锚点 X（画布坐标系，缺省按 align 与 boxLeft/boxWidth 推导） */
  anchorX?: number;
  /** 点文字第一行基线 Y（画布坐标系，与 SVG `<text y>` 严格一致，缺省为 boxTop + fontSize） */
  firstBaselineY?: number;
  /** 精确预断行行数（缺省按 text 换行符计数） */
  lineCount?: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing?: number;
  fontFamily: "sans" | "serif";
  fontWeight?: string;
  align: "left" | "center" | "right";
  colorRgb: [number, number, number];
}

export interface PsdLayerInput {
  /** 图层显示名称（支持中文，自动写入 `luni` Unicode 附加块） */
  name: string;
  /** 与 `width * height * 4` 等长的 RGBA 像素缓冲（文件夹标记层可省略） */
  rgba?: Buffer;
  width: number;
  height: number;
  left?: number;
  top?: number;
  visible?: boolean;
  /** 不透明度 0..255，默认 255 */
  opacity?: number;
  /** 文件夹分组标记：open/closed 为组头，end 为组尾 `</Layer group>` */
  folderType?: "open" | "closed" | "end";
  /** 存在时自动写入 Photoshop 原生可编辑 `TySh` 文字层元数据 */
  textLayer?: PsdTextLayerMeta;
}

/**
 * 对单行字节执行标准 Apple PackBits RLE 编码。
 */
export function encodePackBits(row: Uint8Array): Buffer {
  const n = row.length;
  if (n === 0) return Buffer.alloc(0);
  const out: number[] = [];
  let i = 0;

  while (i < n) {
    let runLen = 1;
    while (i + runLen < n && runLen < 128 && row[i + runLen] === row[i]) {
      runLen++;
    }
    if (runLen >= 3) {
      out.push((257 - runLen) & 0xff, row[i]);
      i += runLen;
      continue;
    }

    const litStart = i;
    while (i < n && i - litStart < 128) {
      let ahead = 1;
      while (i + ahead < n && ahead < 3 && row[i + ahead] === row[i]) {
        ahead++;
      }
      if (ahead >= 3 && i > litStart) break;
      i++;
    }
    const litLen = i - litStart;
    out.push((litLen - 1) & 0xff);
    for (let k = litStart; k < i; k++) {
      out.push(row[k]);
    }
  }
  return Buffer.from(out);
}

/**
 * 解码标准 Apple PackBits RLE 行（供单元测试往返无损校验）。
 */
export function decodePackBits(encoded: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let i = 0;
  let o = 0;
  while (i < encoded.length && o < expectedLen) {
    const header = encoded[i++];
    if (header <= 127) {
      const count = header + 1;
      for (let k = 0; k < count && i < encoded.length && o < expectedLen; k++) {
        out[o++] = encoded[i++];
      }
    } else if (header >= 129) {
      const count = 257 - header;
      const val = encoded[i++];
      for (let k = 0; k < count && o < expectedLen; k++) {
        out[o++] = val;
      }
    }
  }
  return out;
}

/**
 * 提取 RGBA 缓冲中的指定单通道并用 PackBits 逐行编码。
 */
function encodeChannelPackBits(
  rgba: Buffer,
  width: number,
  height: number,
  channelOffset: number,
): { rowLengths: Buffer; data: Buffer } {
  const rowBuf = new Uint8Array(width);
  const rowLengths = Buffer.alloc(height * 2);
  const chunks: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x++) {
      rowBuf[x] = rgba[rowBase + x * 4 + channelOffset];
    }
    const packed = encodePackBits(rowBuf);
    if (packed.length > 0xffff) {
      throw new Error(`PSD PackBits 行数据超出 UInt16 上限: ${packed.length}`);
    }
    rowLengths.writeUInt16BE(packed.length, y * 2);
    chunks.push(packed);
  }
  return { rowLengths, data: Buffer.concat(chunks) };
}

/**
 * 编码 72 DPI Image Resources 块（ID 0x03ED），确保 Photoshop 中 1 pt === 1 px。
 */
function encodeResolutionInfoResources(): Buffer {
  const data = Buffer.alloc(16);
  const dpiFixed = 72 << 16; // Fixed 16.16 = 72.0 DPI
  data.writeInt32BE(dpiFixed, 0); // hRes
  data.writeUInt16BE(1, 4); // hResUnit: pixels per inch
  data.writeUInt16BE(2, 6); // widthUnit: cm
  data.writeInt32BE(dpiFixed, 8); // vRes
  data.writeUInt16BE(1, 12); // vResUnit: pixels per inch
  data.writeUInt16BE(2, 14); // heightUnit: cm

  const block = Buffer.alloc(12 + data.length);
  block.write("8BIM", 0, "ascii");
  block.writeUInt16BE(0x03ed, 4);
  block.writeUInt16BE(0, 6); // 空 Pascal 名称（2 字节偶对齐）
  block.writeUInt32BE(data.length, 8);
  data.copy(block, 12);

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(block.length, 0);
  return Buffer.concat([lenBuf, block]);
}

/**
 * 编码 Pascal ASCII 图层名（补齐至 4 字节整数倍）。
 */
function encodePascalName4(name: string): Buffer {
  const ascii = Array.from(name)
    .map((ch) => (ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0x7e ? ch.charCodeAt(0) : 0x5f))
    .slice(0, 31);
  const totalUnpadded = 1 + ascii.length;
  const paddedLen = Math.ceil(totalUnpadded / 4) * 4;
  const buf = Buffer.alloc(paddedLen);
  buf[0] = ascii.length;
  for (let i = 0; i < ascii.length; i++) buf[1 + i] = ascii[i];
  return buf;
}

/**
 * 构造标准 `8BIM` 附加图层信息块（自动偶字节对齐）。
 */
function wrapTaggedBlock(key: string, payload: Buffer): Buffer {
  const paddedLen = payload.length % 2 === 0 ? payload.length : payload.length + 1;
  const buf = Buffer.alloc(12 + paddedLen);
  buf.write("8BIM", 0, "ascii");
  buf.write(key.slice(0, 4).padEnd(4, " "), 4, "ascii");
  buf.writeUInt32BE(payload.length, 8);
  payload.copy(buf, 12);
  return buf;
}

/**
 * 编码 PSD `luni` Unicode 图层名附加块（UTF-16BE，完整保留中文名称）。
 */
function encodeLuniBlock(name: string): Buffer {
  const trimmed = name.slice(0, 120);
  const payload = Buffer.alloc(4 + trimmed.length * 2);
  payload.writeUInt32BE(trimmed.length, 0);
  for (let i = 0; i < trimmed.length; i++) {
    payload.writeUInt16BE(trimmed.charCodeAt(i), 4 + i * 2);
  }
  return wrapTaggedBlock("luni", payload);
}

/**
 * 编码 PSD `lsct` 图层组（文件夹）标记附加块。
 */
function encodeLsctBlock(folderType: "open" | "closed" | "end"): Buffer {
  const typeCode = folderType === "open" ? 1 : folderType === "closed" ? 2 : 3;
  const payload = Buffer.alloc(12);
  payload.writeUInt32BE(typeCode, 0);
  payload.write("8BIM", 4, "ascii");
  payload.write("pass", 8, "ascii");
  return wrapTaggedBlock("lsct", payload);
}

// ====== Descriptor & EngineData 编码工具 ======

function u32be(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function i32be(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(Math.round(v), 0);
  return b;
}

function i16be(v: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeInt16BE(v, 0);
  return b;
}

function f64be(v: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(Number.isFinite(v) ? v : 0, 0);
  return b;
}

function descKey(key: string): Buffer {
  const ascii = Buffer.from(key, "ascii");
  if (ascii.length === 4) {
    return Buffer.concat([u32be(0), ascii]);
  }
  return Buffer.concat([u32be(ascii.length), ascii]);
}

function descUnicodeString(text: string): Buffer {
  // Photoshop Descriptor TEXT 包含结尾 null（UTF-16BE）
  const codeCount = text.length + 1;
  const out = Buffer.alloc(4 + codeCount * 2);
  out.writeUInt32BE(codeCount, 0);
  for (let i = 0; i < text.length; i++) {
    out.writeUInt16BE(text.charCodeAt(i), 4 + i * 2);
  }
  return out;
}

function descEnum(typeId: string, valId: string): Buffer {
  return Buffer.concat([Buffer.from("enum", "ascii"), descKey(typeId), descKey(valId)]);
}

function descDouble(val: number): Buffer {
  return Buffer.concat([Buffer.from("doub", "ascii"), f64be(val)]);
}

function descUnitFloat(unit: string, val: number): Buffer {
  return Buffer.concat([Buffer.from("UntF", "ascii"), Buffer.from(unit, "ascii"), f64be(val)]);
}

function descRawData(bytes: Buffer): Buffer {
  return Buffer.concat([Buffer.from("tdta", "ascii"), u32be(bytes.length), bytes]);
}

function descHeader(classId: string, itemCount: number): Buffer {
  // 空 Unicode 名称（1 个 null 字符）+ classID + 属性个数
  return Buffer.concat([descUnicodeString(""), descKey(classId), u32be(itemCount)]);
}

/**
 * 将 JS 字符串编码为 Adobe EngineData UTF-16BE BOM 字面量（转义 `\`, `(`, `)` 字节）。
 */
function encodeEngineUtf16String(str: string): Buffer {
  const bytes: number[] = [0x28, 0xfe, 0xff]; // "(" + UTF-16BE BOM
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const hi = (code >>> 8) & 0xff;
    const lo = code & 0xff;
    for (const byte of [hi, lo]) {
      if (byte === 0x5c || byte === 0x28 || byte === 0x29) {
        bytes.push(0x5c);
      }
      bytes.push(byte);
    }
  }
  bytes.push(0x29); // ")"
  return Buffer.from(bytes);
}

/**
 * 统一解析 TySh 点文字几何锚点与排版度量，确保 Transform、EngineData 与边界框完全一致。
 */
function resolveTextLayerMetrics(meta: PsdTextLayerMeta) {
  const normalized = meta.text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
  const engineText = normalized.endsWith("\r") ? normalized : `${normalized}\r`;
  const rawLines = normalized.split("\r");
  const lineCount = Math.max(1, meta.lineCount ?? rawLines.length);

  const fontSize = Math.max(8, Math.round(meta.fontSize * 100) / 100);
  const leading = Math.max(fontSize, Math.round(meta.lineHeight * 100) / 100);
  const boxW = Math.max(10, Math.round(meta.boxWidth * 100) / 100);
  const anchorX = Math.round(
    meta.anchorX ??
      (meta.align === "center"
        ? meta.boxLeft + boxW / 2
        : meta.align === "right"
          ? meta.boxLeft + boxW
          : meta.boxLeft),
  );
  const firstBaselineY = Math.round(meta.firstBaselineY ?? meta.boxTop + fontSize);

  // 相对点文字锚点 (anchorX, firstBaselineY) 的局部边界框
  const relLeft = meta.align === "center" ? -boxW / 2 : meta.align === "right" ? -boxW : 0;
  const relRight = meta.align === "center" ? boxW / 2 : meta.align === "right" ? 0 : boxW;
  const relTop = -fontSize;
  const relBottom = (lineCount - 1) * leading + fontSize * 0.35;

  return {
    normalized,
    engineText,
    lineCount,
    fontSize,
    leading,
    boxW,
    anchorX,
    firstBaselineY,
    relLeft,
    relRight,
    relTop,
    relBottom,
  };
}

/**
 * 构造 Photoshop 原生 `EngineData` 二进制段落（精确基线点文字 + 简体中文脚本 + 三处同步完整样式）。
 */
function buildEngineDataBytes(meta: PsdTextLayerMeta): Buffer {
  const m = resolveTextLayerMetrics(meta);
  const runLen = m.engineText.length;

  const fontSize = m.fontSize;
  const leading = m.leading;
  const tracking = Math.round(((meta.letterSpacing || 0) / Math.max(1, fontSize)) * 1000);
  const weightNum = Number(meta.fontWeight || "500");
  const isBold = Number.isFinite(weightNum) ? weightNum >= 600 : false;
  const fontPsName =
    meta.fontFamily === "serif"
      ? "SimSun"
      : isBold
        ? "MicrosoftYaHei-Bold"
        : "MicrosoftYaHei";
  const fauxBold = meta.fontFamily === "serif" && isBold ? "true" : "false";
  const justCode = meta.align === "right" ? 1 : meta.align === "center" ? 2 : 0;

  const r = Math.max(0, Math.min(1, meta.colorRgb[0] / 255)).toFixed(5);
  const g = Math.max(0, Math.min(1, meta.colorRgb[1] / 255)).toFixed(5);
  const b = Math.max(0, Math.min(1, meta.colorRgb[2] / 255)).toFixed(5);

  const buildStyleSheetDataLines = (indent: string) =>
    [
      `${indent}/Font 0`,
      `${indent}/FontSize ${fontSize.toFixed(2)}`,
      `${indent}/FauxBold ${fauxBold}`,
      `${indent}/FauxItalic false`,
      `${indent}/AutoLeading false`,
      `${indent}/Leading ${leading.toFixed(2)}`,
      `${indent}/HorizontalScale 1.0`,
      `${indent}/VerticalScale 1.0`,
      `${indent}/Tracking ${tracking}`,
      `${indent}/AutoKerning true`,
      `${indent}/Kerning 0`,
      `${indent}/BaselineShift 0.0`,
      `${indent}/FontCaps 0`,
      `${indent}/FontBaseline 0`,
      `${indent}/NoBreak false`,
      `${indent}/Language 10`,
      `${indent}/FillColor <<`,
      `${indent}  /Type 1`,
      `${indent}  /Values [ 1.0 ${r} ${g} ${b} ]`,
      `${indent}>>`,
      `${indent}/FillFlag true`,
      `${indent}/StrokeFlag false`,
    ].join("\n");

  const fontSetBlock = [
    "/FontSet [",
    "  <<",
    "    /Name ",
    "__FONT0__",
    "    /Script 2",
    "    /FontType 1",
    "    /Synthetic 0",
    "  >>",
    "  <<",
    "    /Name ",
    "__FONT1__",
    "    /Script 0",
    "    /FontType 0",
    "    /Synthetic 0",
    "  >>",
    "]",
  ].join("\n");

  const template = [
    "",
    "<<",
    "  /EngineDict <<",
    "    /Editor <<",
    "      /Text __TEXT__",
    "    >>",
    "    /ParagraphRun <<",
    "      /DefaultRunData <<",
    "        /ParagraphSheet <<",
    "          /DefaultStyleSheet 0",
    "          /Properties <<",
    `            /Justification ${justCode}`,
    "          >>",
    "        >>",
    "        /Adjustments <<",
    "          /Axis [ 1.0 0.0 1.0 ]",
    "          /XY [ 0.0 0.0 ]",
    "        >>",
    "      >>",
    "      /RunArray [",
    "        <<",
    "          /ParagraphSheet <<",
    "            /DefaultStyleSheet 0",
    "            /Properties <<",
    `              /Justification ${justCode}`,
    "              /FirstLineIndent 0.0",
    "              /StartIndent 0.0",
    "              /EndIndent 0.0",
    "              /SpaceBefore 0.0",
    "              /SpaceAfter 0.0",
    "              /AutoHyphenate false",
    "              /AutoLeading 1.2",
    "            >>",
    "          >>",
    "          /Adjustments <<",
    "            /Axis [ 1.0 0.0 1.0 ]",
    "            /XY [ 0.0 0.0 ]",
    "          >>",
    "        >>",
    "      ]",
    `      /RunLengthArray [ ${runLen} ]`,
    "      /IsJoinable 1",
    "    >>",
    "    /StyleRun <<",
    "      /DefaultRunData <<",
    "        /StyleSheet <<",
    "          /StyleSheetData <<",
    buildStyleSheetDataLines("            "),
    "          >>",
    "        >>",
    "      >>",
    "      /RunArray [",
    "        <<",
    "          /StyleSheet <<",
    "            /StyleSheetData <<",
    buildStyleSheetDataLines("              "),
    "            >>",
    "          >>",
    "        >>",
    "      ]",
    `      /RunLengthArray [ ${runLen} ]`,
    "      /IsJoinable 2",
    "    >>",
    "    /GridInfo <<",
    "      /GridIsOn false",
    "      /ShowGrid false",
    "      /GridSize 18.0",
    "      /GridLeading 22.0",
    "      /GridColor << /Type 1 /Values [ 0.0 0.0 0.0 1.0 ] >>",
    "      /GridLeadingFillColor << /Type 1 /Values [ 0.0 0.0 0.0 1.0 ] >>",
    "      /AlignLineHeightToGridFlags false",
    "    >>",
    "    /AntiAlias 4",
    "    /UseFractionalGlyphWidths true",
    "    /Rendered <<",
    "      /Version 1",
    "      /Shapes <<",
    "        /WritingDirection 0",
    "        /Children [",
    "          <<",
    "            /ShapeType 0",
    "            /Procession 0",
    "            /Lines << /WritingDirection 0 /Children [ ] >>",
    "            /Cookie <<",
    "              /Photoshop <<",
    "                /ShapeType 0",
    "                /PointBase [ 0.0 0.0 ]",
    "                /Base <<",
    "                  /ShapeType 0",
    "                  /TransformPoint0 [ 1.0 0.0 ]",
    "                  /TransformPoint1 [ 0.0 1.0 ]",
    "                  /TransformPoint2 [ 0.0 0.0 ]",
    "                >>",
    "              >>",
    "            >>",
    "          >>",
    "        ]",
    "      >>",
    "    >>",
    "  >>",
    "  /ResourceDict <<",
    "    /KinsokuSet [ ]",
    "    /MojiKumiSet [ ]",
    "    /TheNormalStyleSheet 0",
    "    /TheNormalParagraphSheet 0",
    "    /ParagraphSheetSet [",
    `      << /Name __PNAME__ /DefaultStyleSheet 0 /Properties << /Justification ${justCode} >> >>`,
    "    ]",
    "    /StyleSheetSet [",
    "      <<",
    "        /Name __SNAME__",
    "        /StyleSheetData <<",
    buildStyleSheetDataLines("          "),
    "        >>",
    "      >>",
    "    ]",
    `    ${fontSetBlock}`,
    "    /SuperscriptSize 0.583",
    "    /SuperscriptPosition 0.333",
    "    /SubscriptSize 0.583",
    "    /SubscriptPosition 0.333",
    "    /SmallCapSize 0.7",
    "  >>",
    "  /DocumentResources <<",
    "    /KinsokuSet [ ]",
    "    /MojiKumiSet [ ]",
    "    /TheNormalStyleSheet 0",
    "    /TheNormalParagraphSheet 0",
    "    /ParagraphSheetSet [",
    `      << /Name __PNAME__ /DefaultStyleSheet 0 /Properties << /Justification ${justCode} >> >>`,
    "    ]",
    "    /StyleSheetSet [",
    "      <<",
    "        /Name __SNAME__",
    "        /StyleSheetData <<",
    buildStyleSheetDataLines("          "),
    "        >>",
    "      >>",
    "    ]",
    `    ${fontSetBlock}`,
    "    /SuperscriptSize 0.583",
    "    /SuperscriptPosition 0.333",
    "    /SubscriptSize 0.583",
    "    /SubscriptPosition 0.333",
    "    /SmallCapSize 0.7",
    "  >>",
    ">>",
  ].join("\n");

  const replacements: Array<[string, Buffer]> = [
    ["__TEXT__", encodeEngineUtf16String(m.engineText)],
    ["__FONT0__", encodeEngineUtf16String(fontPsName)],
    ["__FONT1__", encodeEngineUtf16String("AdobeInvisFont")],
    ["__PNAME__", encodeEngineUtf16String("Normal RGB")],
    ["__SNAME__", encodeEngineUtf16String("Normal RGB")],
  ];

  let parts: Buffer[] = [Buffer.from(template, "ascii")];
  for (const [token, rep] of replacements) {
    const tokenBuf = Buffer.from(token, "ascii");
    const nextParts: Buffer[] = [];
    for (const part of parts) {
      let start = 0;
      let idx = part.indexOf(tokenBuf, start);
      while (idx >= 0) {
        if (idx > start) nextParts.push(part.subarray(start, idx));
        nextParts.push(rep);
        start = idx + tokenBuf.length;
        idx = part.indexOf(tokenBuf, start);
      }
      if (start < part.length) nextParts.push(part.subarray(start));
    }
    parts = nextParts;
  }
  return Buffer.concat(parts);
}

/**
 * 编码 Adobe PSD `TySh`（Type Tool Object Setting）原生可编辑点文字层附加块。
 */
export function encodeTyShBlock(meta: PsdTextLayerMeta): Buffer {
  const m = resolveTextLayerMetrics(meta);
  const engineData = buildEngineDataBytes(meta);

  const boundsObj = Buffer.concat([
    Buffer.from("Objc", "ascii"),
    descHeader("bounds", 4),
    descKey("Left"),
    descUnitFloat("#Pxl", m.relLeft),
    descKey("Top "),
    descUnitFloat("#Pxl", m.relTop),
    descKey("Rght"),
    descUnitFloat("#Pxl", m.relRight),
    descKey("Btom"),
    descUnitFloat("#Pxl", m.relBottom),
  ]);

  const textDescriptor = Buffer.concat([
    descHeader("TxLr", 6),
    descKey("Txt "),
    Buffer.from("TEXT", "ascii"),
    descUnicodeString(m.normalized),
    descKey("textGridding"),
    descEnum("textGridding", "None"),
    descKey("Ornt"),
    descEnum("Ornt", "Hrzn"),
    descKey("AntA"),
    descEnum("Annt", "antiAliasSmooth"),
    descKey("bounds"),
    boundsObj,
    descKey("EngineData"),
    descRawData(engineData),
  ]);

  const warpDescriptor = Buffer.concat([
    descHeader("warp", 5),
    descKey("warpStyle"),
    descEnum("warpStyle", "warpNone"),
    descKey("warpValue"),
    descDouble(0),
    descKey("warpPerspective"),
    descDouble(0),
    descKey("warpPerspectiveOther"),
    descDouble(0),
    descKey("warpRotate"),
    descEnum("Ornt", "Hrzn"),
  ]);

  const payload = Buffer.concat([
    i16be(1), // TySh version = 1
    // 2D Transform (xx, xy, yx, yy, tx, ty) 锚定在点文字第一行基线处
    f64be(1),
    f64be(0),
    f64be(0),
    f64be(1),
    f64be(m.anchorX),
    f64be(m.firstBaselineY),
    i16be(50), // Text version = 50
    u32be(16), // Descriptor version = 16
    textDescriptor,
    i16be(1), // Warp version = 1
    u32be(16), // Warp descriptor version = 16
    warpDescriptor,
    // Adobe PSD 规范：TySh 末尾为 4 个 int32（left, top, right, bottom）
    i32be(m.anchorX + m.relLeft),
    i32be(m.firstBaselineY + m.relTop),
    i32be(m.anchorX + m.relRight),
    i32be(m.firstBaselineY + m.relBottom),
  ]);

  return wrapTaggedBlock("TySh", payload);
}

/**
 * 生成标准多图层 Adobe PSD 二进制缓冲（layers 按自底向上顺序传入）。
 */
export function encodeLayeredPsd(params: {
  width: number;
  height: number;
  compositeRgba: Buffer;
  layers: PsdLayerInput[];
}): Buffer {
  const width = Math.max(1, Math.round(params.width));
  const height = Math.max(1, Math.round(params.height));
  if (params.compositeRgba.length !== width * height * 4) {
    throw new Error("compositeRgba 字节长度与画布尺寸不匹配");
  }
  if (!params.layers.length) {
    throw new Error("PSD 至少需要 1 个图层");
  }

  // 1. File Header (26 bytes)
  const header = Buffer.alloc(26);
  header.write("8BPS", 0, "ascii");
  header.writeUInt16BE(1, 4); // Version 1 (PSD)
  header.writeUInt16BE(4, 12); // RGBA 4 channels
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22); // 8-bit depth
  header.writeUInt16BE(3, 24); // RGB Color mode

  // 2. Color Mode Data (empty) + 3. Image Resources (72 DPI)
  const emptyColorMode = Buffer.alloc(4);
  const imageResources = encodeResolutionInfoResources();

  // 4. Layer Records + Channel Image Data
  const layerRecords: Buffer[] = [];
  const layerChannelDatas: Buffer[] = [];
  const layerChannelSpec: Array<{ id: number; offset: number }> = [
    { id: -1, offset: 3 },
    { id: 0, offset: 0 },
    { id: 1, offset: 1 },
    { id: 2, offset: 2 },
  ];

  for (const layer of params.layers) {
    const isFolderMarker = Boolean(layer.folderType);
    const lw = isFolderMarker ? 0 : Math.max(1, Math.round(layer.width));
    const lh = isFolderMarker ? 0 : Math.max(1, Math.round(layer.height));
    const left = isFolderMarker ? 0 : Math.round(layer.left ?? 0);
    const top = isFolderMarker ? 0 : Math.round(layer.top ?? 0);
    const right = left + lw;
    const bottom = top + lh;

    const chMeta: Array<{ id: number; totalLen: number }> = [];
    if (isFolderMarker || !layer.rgba || lw === 0 || lh === 0) {
      for (const spec of layerChannelSpec) {
        const emptyChannel = Buffer.alloc(2); // Raw compression (0) + 0 bytes
        layerChannelDatas.push(emptyChannel);
        chMeta.push({ id: spec.id, totalLen: emptyChannel.length });
      }
    } else {
      if (layer.rgba.length !== lw * lh * 4) {
        throw new Error(`图层 "${layer.name}" rgba 字节长度与尺寸不匹配`);
      }
      for (const spec of layerChannelSpec) {
        const encoded = encodeChannelPackBits(layer.rgba, lw, lh, spec.offset);
        const compFlag = Buffer.alloc(2);
        compFlag.writeUInt16BE(1, 0); // PackBits RLE
        const channelBlock = Buffer.concat([compFlag, encoded.rowLengths, encoded.data]);
        layerChannelDatas.push(channelBlock);
        chMeta.push({ id: spec.id, totalLen: channelBlock.length });
      }
    }

    const boundsAndChannels = Buffer.alloc(18);
    boundsAndChannels.writeInt32BE(top, 0);
    boundsAndChannels.writeInt32BE(left, 4);
    boundsAndChannels.writeInt32BE(bottom, 8);
    boundsAndChannels.writeInt32BE(right, 12);
    boundsAndChannels.writeUInt16BE(4, 16);

    const chInfoBuf = Buffer.alloc(4 * 6);
    chMeta.forEach((m, idx) => {
      chInfoBuf.writeInt16BE(m.id, idx * 6);
      chInfoBuf.writeUInt32BE(m.totalLen, idx * 6 + 2);
    });

    const blendHeader = Buffer.alloc(12);
    blendHeader.write("8BIM", 0, "ascii");
    blendHeader.write(isFolderMarker ? "pass" : "norm", 4, "ascii");
    const opacity = Math.max(0, Math.min(255, Math.round(layer.opacity ?? 255)));
    blendHeader.writeUInt8(opacity, 8);
    blendHeader.writeUInt8(0, 9);
    let flags = layer.visible === false ? 0x02 : 0x00;
    if (isFolderMarker) flags |= 0x18; // Adobe 文件夹标记推荐 bit3/bit4 置位
    blendHeader.writeUInt8(flags, 10);
    blendHeader.writeUInt8(0, 11);

    const maskLen = Buffer.alloc(4);
    const blendRangesLen = Buffer.alloc(4);
    const pascalName = encodePascalName4(layer.name || "Layer");
    const taggedBlocks: Buffer[] = [encodeLuniBlock(layer.name || "Layer")];
    if (layer.folderType) {
      taggedBlocks.push(encodeLsctBlock(layer.folderType));
    } else if (layer.textLayer && layer.textLayer.text.trim()) {
      taggedBlocks.push(encodeTyShBlock(layer.textLayer));
    }
    const extraData = Buffer.concat([maskLen, blendRangesLen, pascalName, ...taggedBlocks]);
    const extraLen = Buffer.alloc(4);
    extraLen.writeUInt32BE(extraData.length, 0);

    layerRecords.push(
      Buffer.concat([boundsAndChannels, chInfoBuf, blendHeader, extraLen, extraData]),
    );
  }

  const layerCountBuf = Buffer.alloc(2);
  layerCountBuf.writeInt16BE(params.layers.length, 0);
  const rawLayerInfo = Buffer.concat([layerCountBuf, ...layerRecords, ...layerChannelDatas]);
  const layerInfoPad = rawLayerInfo.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  const layerInfo = Buffer.concat([rawLayerInfo, layerInfoPad]);

  const layerInfoLenBuf = Buffer.alloc(4);
  layerInfoLenBuf.writeUInt32BE(layerInfo.length, 0);
  const globalMaskLen = Buffer.alloc(4);
  const layerAndMaskBody = Buffer.concat([layerInfoLenBuf, layerInfo, globalMaskLen]);
  const layerAndMaskLen = Buffer.alloc(4);
  layerAndMaskLen.writeUInt32BE(layerAndMaskBody.length, 0);

  // 5. Image Data Section（合成预览图：R, G, B, A 4 平面顺序）
  const imgCompFlag = Buffer.alloc(2);
  imgCompFlag.writeUInt16BE(1, 0);
  const compOffsets = [0, 1, 2, 3];
  const compRowLenParts: Buffer[] = [];
  const compDataParts: Buffer[] = [];
  for (const offset of compOffsets) {
    const enc = encodeChannelPackBits(params.compositeRgba, width, height, offset);
    compRowLenParts.push(enc.rowLengths);
    compDataParts.push(enc.data);
  }
  const imageData = Buffer.concat([imgCompFlag, ...compRowLenParts, ...compDataParts]);

  return Buffer.concat([
    header,
    emptyColorMode,
    imageResources,
    layerAndMaskLen,
    layerAndMaskBody,
    imageData,
  ]);
}
