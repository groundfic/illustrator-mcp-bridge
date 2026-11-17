/*
  csv.js — 卡片欄位表的讀寫

  寫出時一律帶 UTF-8 BOM：Excel 開中文 CSV 沒有 BOM 會變亂碼
  （Numbers 沒 BOM 也開得起來，所以以 Excel 為準）。
*/

import fs from "fs";

/** 逐字元解析，處理引號內的逗號與換行、"" 跳脫 */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", quoted = false, i = 0;

  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { quoted = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  row.push(field);
  rows.push(row);

  // 檔尾的空白列不算資料（試算表匯出常多一列）
  while (rows.length && rows[rows.length - 1].every((v) => String(v).trim() === "")) rows.pop();
  return rows;
}

/** CSV 文字 → { header, rows: [{欄名: 值}] }；整列皆空的資料列會被略過 */
export function rowsFromCsv(text) {
  const grid = parseCsv(text);
  if (grid.length === 0) return { header: [], rows: [] };

  const header = grid[0].map((h) => String(h).trim());
  const rows = [];
  for (let r = 1; r < grid.length; r++) {
    const line = grid[r];
    if (line.every((v) => String(v).trim() === "")) continue;
    const o = {};
    for (let c = 0; c < header.length; c++) {
      if (!header[c]) continue;
      o[header[c]] = line[c] === undefined ? "" : line[c];
    }
    rows.push(o);
  }
  return { header, rows };
}

export function toCsv(header, rows) {
  const esc = (v) => {
    const s = v === undefined || v === null ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.map(esc).join(",")];
  for (const r of rows) lines.push(header.map((h) => esc(r[h])).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function readCsvFile(file) {
  return rowsFromCsv(fs.readFileSync(file, "utf8"));
}

export function writeCsvFile(file, header, rows) {
  fs.writeFileSync(file, toCsv(header, rows), "utf8");
  return file;
}
