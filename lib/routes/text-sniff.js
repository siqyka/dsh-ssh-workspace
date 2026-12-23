const SNIFF_BYTES = 4096;
const UTF8_BOM = Uint8Array.from([239, 187, 191]);
const UTF16LE_BOM = Uint8Array.from([255, 254]);
const UTF16BE_BOM = Uint8Array.from([254, 255]);
const UTF32LE_BOM = Uint8Array.from([255, 254, 0, 0]);
const UTF32BE_BOM = Uint8Array.from([0, 0, 254, 255]);
function startsWith(bytes, prefix) {
  if (bytes.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}
function bomlessUtf16(bytes) {
  if (bytes.length < 4) return void 0;
  let evenZero = 0;
  let oddZero = 0;
  const pairs = Math.floor(bytes.length / 2);
  for (let index = 0; index < pairs; index += 1) {
    if (bytes[index * 2] === 0) evenZero += 1;
    if (bytes[index * 2 + 1] === 0) oddZero += 1;
  }
  const threshold = Math.max(2, Math.floor(pairs / 3));
  if (oddZero >= threshold && evenZero < threshold) return "utf16le";
  if (evenZero >= threshold && oddZero < threshold) return "utf16be";
  return void 0;
}
function tryDecode(label, bytes) {
  try {
    const decoder = new TextDecoder(label, { fatal: true });
    return decoder.decode(bytes);
  } catch {
    return void 0;
  }
}
function sniffTextBytes(bytes) {
  if (startsWith(bytes, UTF32LE_BOM)) return { kind: "text", encoding: "utf32le-bom" };
  if (startsWith(bytes, UTF32BE_BOM)) return { kind: "text", encoding: "utf32be-bom" };
  if (startsWith(bytes, UTF8_BOM)) return { kind: "text", encoding: "utf8-bom" };
  if (startsWith(bytes, UTF16LE_BOM)) return { kind: "text", encoding: "utf16le-bom" };
  if (startsWith(bytes, UTF16BE_BOM)) return { kind: "text", encoding: "utf16be-bom" };
  const wide = bomlessUtf16(bytes);
  if (wide !== void 0) return { kind: "text", encoding: wide };
  for (const byte of bytes) {
    if (byte === 0) return { kind: "binary", encoding: "binary" };
  }
  if (tryDecode("utf-8", bytes) !== void 0) return { kind: "text", encoding: "utf8" };
  if (tryDecode("gb18030", bytes) !== void 0) return { kind: "text", encoding: "gb18030" };
  return { kind: "text", encoding: "utf8" };
}
export {
  SNIFF_BYTES,
  bomlessUtf16,
  sniffTextBytes
};
