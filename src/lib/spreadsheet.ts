import 'server-only';

import ExcelJS from 'exceljs';

/**
 * Reading and writing the spreadsheets the import wizards exchange with people.
 * Every cell is read as text: an import validates its own types, and a mobile
 * number must never be turned into a float that drops its leading zero.
 */

export type SheetData = { headers: string[]; rows: string[][] };

export class SpreadsheetError extends Error {}

export async function readSpreadsheet(data: ArrayBuffer, fileName: string): Promise<SheetData> {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    return fromMatrix(parseCsv(new TextDecoder('utf-8').decode(data)));
  }

  if (lower.endsWith('.xls')) {
    // The pre-2007 binary format is not something the reader understands.
    throw new SpreadsheetError('Old .xls files are not supported. Save the file as .xlsx (Excel Workbook) or .csv and upload again.');
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(data);
  } catch {
    throw new SpreadsheetError('The file could not be read as an Excel workbook.');
  }

  const sheet = workbook.worksheets.find((ws) => ws.actualRowCount > 0);
  if (!sheet) return { headers: [], rows: [] };

  const matrix: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const values: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col += 1) {
      values.push(cellText(row.getCell(col)));
    }
    matrix.push(values);
  });

  return fromMatrix(matrix);
}

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    if ('result' in value && value.result != null) return String(value.result);
    if ('richText' in value) return value.richText.map((part) => part.text).join('');
    if ('text' in value) return String(value.text);
  }
  return (cell.text ?? String(value)).trim();
}

function fromMatrix(matrix: string[][]): SheetData {
  const nonEmpty = matrix.filter((row) => row.some((cell) => cell.trim() !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };
  const [headers, ...rows] = nonEmpty;
  return { headers: headers.map((h) => h.trim()), rows: rows.map((row) => row.map((cell) => cell.trim())) };
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF, optional BOM. */
export function parseCsv(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const escape = (value: string | number | null | undefined) => {
    const text = value == null ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  // The BOM makes Excel open UTF-8 Arabic correctly.
  return '﻿' + rows.map((row) => row.map(escape).join(',')).join('\r\n');
}

export type SheetSpec = {
  name: string;
  columns: { header: string; width?: number; required?: boolean }[];
  rows: (string | number | null)[][];
  /** Force every column to text so leading zeros survive. */
  textColumns?: boolean;
  rtl?: boolean;
};

export async function buildWorkbook(sheets: SheetSpec[]): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Green ERP';
  workbook.created = new Date();

  for (const spec of sheets) {
    const sheet = workbook.addWorksheet(spec.name, {
      views: [{ state: 'frozen', ySplit: 1, rightToLeft: spec.rtl ?? false }],
    });
    sheet.columns = spec.columns.map((column) => ({
      header: column.header,
      width: column.width ?? Math.max(12, column.header.length + 4),
      style: spec.textColumns ? { numFmt: '@' } : {},
    }));

    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.alignment = { vertical: 'middle' };
    spec.columns.forEach((column, index) => {
      header.getCell(index + 1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: column.required ? 'FF15803D' : 'FF475569' },
      };
    });

    for (const row of spec.rows) sheet.addRow(row);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
