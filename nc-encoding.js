// NC 文件编码读取：优先严格 UTF-8，中文机床程序再回退到 GB18030。
const UTF8_BOM = [0xef, 0xbb, 0xbf];

function hasBom(bytes, bom) {
  return bom.every((value, index) => bytes[index] === value);
}

function decode(bytes, encoding, fatal) {
  return new TextDecoder(encoding, { fatal }).decode(bytes);
}

export function decodeNcBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  if (hasBom(bytes, UTF8_BOM)) return decode(bytes.subarray(UTF8_BOM.length), 'utf-8', true);
  try {
    return decode(bytes, 'utf-8', true).replace(/^\uFEFF/, '');
  } catch (utf8Error) {
    try {
      return decode(bytes, 'gb18030', true).replace(/^\uFEFF/, '');
    } catch (gb18030Error) {
      throw new Error(`无法识别 NC 文件编码（UTF-8/GB18030）：${gb18030Error.message || utf8Error.message}`);
    }
  }
}

export async function decodeNcFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new TypeError('本地 NC 文件对象无效');
  return decodeNcBuffer(await file.arrayBuffer());
}
