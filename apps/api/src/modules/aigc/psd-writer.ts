/**
 * 零外部依赖的标准 Adobe PSD（Version 1, 8-bit RGBA）多图层二进制编码器。
 * - 支持 PackBits RLE 无损压缩（含行长度表）
 * - 支持多个独立透明 RGBA 图层及 UTF-16BE 中文图层名（`luni` 附加块）
 * - 同时写入合成预览图像平面，确保系统缩略图与第三方看图器可直接预览
 */

export interface PsdLayerInput {
  /** 图层显示名称（支持中文，自动写入 `luni` Unicode 附加块） */
  name: string;
  /** 与 `width * height * 4` 等长的 RGBA 像素缓冲 */
  rgba: Buffer;
  width: number;
  height: number;
  left?: number;
  top?: number;
  visible?: boolean;
  /** 不透明度 0..255，默认 255 */
  opacity?: number;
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
    // 探测重复字节游程（至少 3 个连续相同字节才启用 RLE，避免短游程膨胀）
    let runLen = 1;
    while (i + runLen < n && runLen < 128 && row[i + runLen] === row[i]) {
      runLen++;
    }
    if (runLen >= 3) {
      out.push((257 - runLen) & 0xff, row[i]);
      i += runLen;
      continue;
    }

    // 收集非重复字面量序列（遇连续 >=3 相同字节提前终止）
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
    // header === 128 为 NOP
  }
  return out;
}

/**
 * 提取 RGBA 缓冲中的指定单通道并用 PackBits 逐行编码。
 * @param channelOffset 0=R, 1=G, 2=B, 3=A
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
 * 编码 PSD `luni` Unicode 图层名附加块（UTF-16BE，完整保留中文名称）。
 */
function encodeLuniBlock(name: string): Buffer {
  const trimmed = name.slice(0, 120);
  const utf16Be = Buffer.alloc(trimmed.length * 2);
  for (let i = 0; i < trimmed.length; i++) {
    utf16Be.writeUInt16BE(trimmed.charCodeAt(i), i * 2);
  }
  const innerLen = 4 + utf16Be.length;
  const paddedInnerLen = innerLen % 2 === 0 ? innerLen : innerLen + 1;
  const buf = Buffer.alloc(12 + paddedInnerLen);
  buf.write("8BIM", 0, "ascii");
  buf.write("luni", 4, "ascii");
  buf.writeUInt32BE(paddedInnerLen, 8);
  buf.writeUInt32BE(trimmed.length, 12);
  utf16Be.copy(buf, 16);
  return buf;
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
  // bytes 6..11 reserved zeros
  header.writeUInt16BE(4, 12); // RGBA 4 channels
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22); // 8-bit depth
  header.writeUInt16BE(3, 24); // RGB Color mode

  // 2. Color Mode Data (empty) + 3. Image Resources (empty)
  const emptyColorMode = Buffer.alloc(4);
  const emptyResources = Buffer.alloc(4);

  // 4. Layer Records + Channel Image Data
  const layerRecords: Buffer[] = [];
  const layerChannelDatas: Buffer[] = [];
  // PSD 通道顺序：-1=Alpha(offset 3), 0=R(0), 1=G(1), 2=B(2)
  const layerChannelSpec: Array<{ id: number; offset: number }> = [
    { id: -1, offset: 3 },
    { id: 0, offset: 0 },
    { id: 1, offset: 1 },
    { id: 2, offset: 2 },
  ];

  for (const layer of params.layers) {
    const lw = Math.max(1, Math.round(layer.width));
    const lh = Math.max(1, Math.round(layer.height));
    const left = Math.round(layer.left ?? 0);
    const top = Math.round(layer.top ?? 0);
    const right = left + lw;
    const bottom = top + lh;
    if (layer.rgba.length !== lw * lh * 4) {
      throw new Error(`图层 "${layer.name}" rgba 字节长度与尺寸不匹配`);
    }

    const chMeta: Array<{ id: number; totalLen: number }> = [];
    for (const spec of layerChannelSpec) {
      const encoded = encodeChannelPackBits(layer.rgba, lw, lh, spec.offset);
      const compFlag = Buffer.alloc(2);
      compFlag.writeUInt16BE(1, 0); // PackBits RLE
      const channelBlock = Buffer.concat([compFlag, encoded.rowLengths, encoded.data]);
      layerChannelDatas.push(channelBlock);
      chMeta.push({ id: spec.id, totalLen: channelBlock.length });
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
    blendHeader.write("norm", 4, "ascii");
    const opacity = Math.max(0, Math.min(255, Math.round(layer.opacity ?? 255)));
    blendHeader.writeUInt8(opacity, 8);
    blendHeader.writeUInt8(0, 9); // clipping: base
    blendHeader.writeUInt8(layer.visible === false ? 0x02 : 0x00, 10); // bit 1 = hidden
    blendHeader.writeUInt8(0, 11); // filler

    const maskLen = Buffer.alloc(4);
    const blendRangesLen = Buffer.alloc(4);
    const pascalName = encodePascalName4(layer.name || "Layer");
    const luniBlock = encodeLuniBlock(layer.name || "Layer");
    const extraData = Buffer.concat([maskLen, blendRangesLen, pascalName, luniBlock]);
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
    emptyResources,
    layerAndMaskLen,
    layerAndMaskBody,
    imageData,
  ]);
}
