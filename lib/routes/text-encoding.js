const WRITE_ENCODINGS = /* @__PURE__ */ new Set(["utf8", "utf16le", "utf16be"]);
const DECODER_LABELS = {
  utf8: "utf-8",
  utf16le: "utf-16le",
  utf16be: "utf-16be",
  gb18030: "gb18030"
};
const SAMPLE_BYTES = 8192;
const PAGE_BYTES = 128 * 1024;
const UNIT_BYTES = { utf8: 4, gb18030: 4, utf16le: 2, utf16be: 2 };
const BOM_UTF8 = Buffer.from([239, 187, 191]);
const BOM_UTF16LE = Buffer.from([255, 254]);
const BOM_UTF16BE = Buffer.from([254, 255]);
const BOM_UTF32LE = Buffer.from([255, 254, 0, 0]);
const BOM_UTF32BE = Buffer.from([0, 0, 254, 255]);
const UTF16_TEXT_RATIO = 0.9;
const CJK = /[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/u;
function startsWith(buffer, prefix) {
  return buffer.length >= prefix.length && buffer.subarray(0, prefix.length).equals(prefix);
}
function decodeStrict(buffer, encoding, options = {}) {
  const label = DECODER_LABELS[encoding];
  if (label === void 0) throw new Error(`unknown text encoding: ${encoding}`);
  return new TextDecoder(label, { fatal: true, ignoreBOM: options.keepBom === true }).decode(buffer);
}
function tryDecode(buffer, encoding) {
  try {
    return decodeStrict(buffer, encoding);
  } catch (error) {
    if (isInvalidData(error)) return void 0;
    throw error;
  }
}
function textRatio(text) {
  if (text.length === 0) return 1;
  let text_units = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 65533) continue;
    if (code >= 32 || code === 9 || code === 10 || code === 13) text_units += 1;
  }
  return text_units / [...text].length;
}
function fileFormatOf(raw, options) {
  const truncated = options?.truncated === true;
  const sample = raw.subarray(0, SAMPLE_BYTES);
  const holdsWholeFile = truncated !== true && raw.length <= SAMPLE_BYTES;
  if (startsWith(sample, BOM_UTF32LE) || startsWith(sample, BOM_UTF32BE)) return { reason: "not-utf8" };
  if (startsWith(sample, BOM_UTF16LE)) return { encoding: "utf16le", bom: true };
  if (startsWith(sample, BOM_UTF16BE)) return { encoding: "utf16be", bom: true };
  if (startsWith(sample, BOM_UTF8)) return { encoding: "utf8", bom: true };
  if (sample.includes(0)) {
    if (holdsWholeFile && sample.length % 2 !== 0) return { reason: "binary" };
    const guessed = guessBomlessUtf16(sample);
    if (guessed !== void 0) return { encoding: guessed, bom: false };
    return { reason: "binary" };
  }
  if (sample.every((byte) => byte < 128)) return { encoding: "utf8", bom: false };
  const sampleIsPrefix = truncated === true || raw.length > SAMPLE_BYTES;
  const readSample = sampleIsPrefix ? tryDecodeHead : tryDecode;
  if (readSample(sample, "utf8") !== void 0) return { encoding: "utf8", bom: false };
  const decoded = readSample(sample, "gb18030");
  if (decoded !== void 0 && CJK.test(decoded)) return { encoding: "gb18030", bom: false };
  return { reason: "not-utf8" };
}
function tryDecodeHead(buffer, encoding) {
  const budget = encoding === "utf8" || encoding === "gb18030" ? 3 : 1;
  for (let trim = 0; trim <= budget; trim += 1) {
    const candidate = buffer.subarray(0, Math.max(0, buffer.length - trim));
    const decoded = tryDecode(candidate, encoding);
    if (decoded !== void 0) return decoded;
  }
  return void 0;
}
function guessBomlessUtf16(sample) {
  const usable = sample.subarray(0, sample.length - sample.length % 2);
  if (usable.length < 2) return void 0;
  for (const encoding of ["utf16le", "utf16be"]) {
    if (!laneLooksTextual(usable, encoding)) continue;
    try {
      const decoded = decodeStrict(usable, encoding);
      if (textRatio(decoded) >= UTF16_TEXT_RATIO) return encoding;
    } catch {
    }
  }
  return void 0;
}
function laneLooksTextual(sample, encoding) {
  const lowIndex = encoding === "utf16le" ? 0 : 1;
  for (let index = lowIndex; index < sample.length; index += 2) {
    const byte = sample[index];
    if (byte === 9 || byte === 10 || byte === 13) continue;
    if (byte < 32 || byte === 127) return false;
  }
  return true;
}
function decodeBody(raw, encoding) {
  let body = raw;
  if (startsWith(body, BOM_UTF8) && encoding === "utf8") body = body.subarray(3);
  else if (startsWith(body, BOM_UTF16LE) && encoding === "utf16le") body = body.subarray(2);
  else if (startsWith(body, BOM_UTF16BE) && encoding === "utf16be") body = body.subarray(2);
  return decodeStrict(body, encoding);
}
function decodeTruncated(raw, encoding) {
  const body = raw.subarray(0, raw.length - (encoding === "utf8" || encoding === "gb18030" ? 0 : raw.length % 2));
  const budget = encoding === "utf8" || encoding === "gb18030" ? 4 : 2;
  for (let trim = 0; trim <= budget; trim += 1) {
    const candidate = encoding === "utf8" || encoding === "gb18030" ? body.subarray(0, Math.max(0, body.length - trim)) : body.subarray(0, Math.max(0, body.length - trim * 2));
    try {
      return decodeBody(candidate, encoding);
    } catch (error) {
      if (trim === budget) throw error;
    }
  }
  return "";
}
function decodePage(raw, encoding, options = {}) {
  const first = options.first === true;
  const wide = encoding === "utf16le" || encoding === "utf16be";
  const body = wide ? raw.subarray(0, raw.length - raw.length % 2) : raw;
  const unit = wide ? 2 : 1;
  const decodeOnce = (buffer) => first ? decodeBody(buffer, encoding) : decodeStrict(buffer, encoding, { keepBom: true });
  const budget = UNIT_BYTES[encoding] ?? 4;
  for (let trim = 0; trim <= budget; trim += unit) {
    const candidate = body.subarray(0, Math.max(0, body.length - trim));
    try {
      return { text: decodeOnce(candidate), consumed: candidate.length };
    } catch (error) {
      if (!isInvalidData(error)) throw error;
    }
  }
  throw new Error(`a page of this file does not line up with ${encoding} character boundaries`);
}
function isInvalidData(error) {
  return error?.code === "ERR_ENCODING_INVALID_ENCODED_DATA";
}
function encodeBody(text, encoding, bom) {
  if (!WRITE_ENCODINGS.has(encoding)) {
    throw new Error(`cannot encode text as ${encoding}: no encoder is available for it`);
  }
  if (encoding === "utf8") {
    return Buffer.from(bom === true ? `\uFEFF${text}` : text, "utf8");
  }
  const body = Buffer.from(text, "utf16le");
  if (encoding === "utf16le") {
    return bom === true ? Buffer.concat([BOM_UTF16LE, body]) : body;
  }
  const swapped = Buffer.from(body);
  for (let index = 0; index + 1 < swapped.length; index += 2) {
    const first = swapped[index];
    swapped[index] = swapped[index + 1];
    swapped[index + 1] = first;
  }
  return bom === true ? Buffer.concat([BOM_UTF16BE, swapped]) : swapped;
}
function isWritableEncoding(encoding) {
  return WRITE_ENCODINGS.has(encoding);
}
export {
  PAGE_BYTES,
  SAMPLE_BYTES,
  WRITE_ENCODINGS,
  decodeBody,
  decodePage,
  decodeTruncated,
  encodeBody,
  fileFormatOf,
  isWritableEncoding
};
