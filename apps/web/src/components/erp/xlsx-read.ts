/**
 * Minimal Excel (.xlsx) reader without dependencies: the first sheet as rows of text, keyed by the
 * sheet's own row numbers (so error messages can point at the row the user sees). Uses the browser's
 * DecompressionStream to inflate the ZIP entries.
 */

/** Sheet row number (1-based) → cell texts by column (A = 0). Empty rows are absent. */
export type SheetRows = Map<number, string[]>;

const decoder = new TextDecoder();

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads the ZIP central directory and returns a lazy reader of each entry by name. */
function unzip(bytes: Uint8Array<ArrayBuffer>): Map<string, () => Promise<Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, () => Promise<Uint8Array>>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('bad central directory');
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, () => {
      const start =
        localOffset +
        30 +
        view.getUint16(localOffset + 26, true) +
        view.getUint16(localOffset + 28, true);
      const data = bytes.slice(start, start + compressedSize);
      if (method === 0) return Promise.resolve(data);
      if (method === 8) return inflate(data);
      return Promise.reject(new Error(`unsupported zip method ${String(method)}`));
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function parseXml(bytes: Uint8Array): Document {
  return new DOMParser().parseFromString(decoder.decode(bytes), 'application/xml');
}

/** Children by local name, ignoring namespace prefixes. */
function all(node: Document | Element, name: string): Element[] {
  return Array.from(node.getElementsByTagNameNS('*', name));
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Text of a shared or inline string (rich text runs concatenated, phonetic runs left out). */
function stringText(node: Element): string {
  return all(node, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent)
    .join('');
}

/** Excel stores binary floats ("1.1000000000000001"): at most 7 decimals, as the system does. */
function numberText(raw: string): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  return value.toFixed(7).replace(/\.?0+$/, '');
}

export async function readFirstSheet(file: Blob): Promise<SheetRows> {
  const entries = unzip(new Uint8Array(await file.arrayBuffer()));
  const read = async (path: string) => {
    const entry = entries.get(path);
    return entry ? parseXml(await entry()) : null;
  };

  const workbook = await read('xl/workbook.xml');
  const relations = await read('xl/_rels/workbook.xml.rels');
  const firstSheet = workbook ? all(workbook, 'sheet')[0] : undefined;
  const relationId =
    firstSheet?.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'id',
    ) ?? '';
  const target =
    (relations ? all(relations, 'Relationship') : [])
      .find((relation) => relation.getAttribute('Id') === relationId)
      ?.getAttribute('Target') ?? 'worksheets/sheet1.xml';
  const sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target}`;

  const sharedDoc = await read('xl/sharedStrings.xml');
  const shared = sharedDoc ? all(sharedDoc, 'si').map(stringText) : [];
  const sheet = await read(sheetPath);
  if (!sheet) throw new Error('no sheet');

  const rows: SheetRows = new Map();
  all(sheet, 'row').forEach((row, position) => {
    const number = Number(row.getAttribute('r') ?? position + 1);
    const cells: (string | undefined)[] = []; // sparse: missing cells are holes
    let next = 0;
    for (const cell of all(row, 'c')) {
      const ref = cell.getAttribute('r');
      const column = ref ? columnIndex(ref) : next;
      next = column + 1;
      const type = cell.getAttribute('t');
      const raw = all(cell, 'v')[0]?.textContent ?? '';
      let text: string;
      if (type === 's') text = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') text = stringText(cell);
      else if (type === 'b') text = raw === '1' ? 'VERDADERO' : 'FALSO';
      else if (type === 'str' || type === 'e') text = raw;
      else text = raw === '' ? '' : numberText(raw);
      cells[column] = text.trim();
    }
    const filled = Array.from(cells, (value) => value ?? '');
    if (filled.some((value) => value !== '')) rows.set(number, filled);
  });
  return rows;
}
