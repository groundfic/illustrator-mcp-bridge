/*
  check.js — check_document（一鍵印前檢查）的 node 端
  引擎（actionCheck）走一次圖層樹、收集問題；這裡補上連結圖的分類（要用 sips 讀連結檔色彩空間、
  比對遺失連結的路徑，沿用 docinfo.js），再整理成 {doc, elapsedMs, summary, report}。
  只讀不改：引擎不碰選取、不切工作區域、不設任何屬性，回傳的 state.unchanged 會確認。
*/

import { runJsx } from "./runner.js";
import { enrichDocInfo } from "./docinfo.js";

export const CHECK_CATEGORIES = ["color", "text", "links", "bleed", "stroke", "overprint", "clutter"];

// 各類的中文說明與所屬檢查（only 用）；順序＝報告裡的順序
export const KINDS = {
  missingLinks:   { cat: "links",     label: "遺失的連結圖" },
  rgbObjects:     { cat: "color",     label: "CMYK 文件裡的 RGB 填色／筆畫" },
  rgbImages:      { cat: "links",     label: "CMYK 文件裡的 RGB 點陣圖" },
  distorted:      { cat: "links",     label: "非等比縮放（圖被拉變形）" },
  whiteOverprint: { cat: "overprint", label: "白色物件設了疊印（印出來會消失）" },
  rgbDocument:    { cat: "color",     label: "RGB 文件" },
  lowRes:         { cat: "links",     label: "有效解析度不足" },
  bleed:          { cat: "bleed",     label: "貼齊裁切線卻沒延伸到出血" },
  thinStroke:     { cat: "stroke",    label: "過細的筆畫" },
  strayPoints:    { cat: "clutter",   label: "孤立錨點" },
  emptyText:      { cat: "clutter",   label: "空文字框" },
  overprint:      { cat: "overprint", label: "設了疊印的物件" },
  spots:          { cat: "color",     label: "特別色" },
  unusedSpots:    { cat: "color",     label: "沒有物件用到的特別色" },
  liveText:       { cat: "text",      label: "未轉外框的文字框" },
  linkList:       { cat: "links",     label: "連結與嵌入圖" },
  offArtboard:    { cat: "clutter",   label: "工作區域外的物件" },
  hiddenLocked:   { cat: "clutter",   label: "隱藏／鎖定／不列印圖層的物件" },
};
const LEVEL_RANK = { error: 0, warn: 1, info: 2 };
const RGB_SPACES = new Set(["RGB", "Indexed"]); // DOM 的 imageColorSpace 與 sips 的 space

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
  return out;
}

/**
 * 連結圖事實 → 各類問題（純函式，不需要 Illustrator）。
 * links: 引擎回的 links.items（已經過 enrichDocInfo 補上連結檔的 colorSpace）
 */
export function classifyLinks(links, { isCMYK, minPPI, limit, wantLinks, wantColor, missingPaths }) {
  const report = {};
  const add = (kind, level, item) => {
    const k = (report[kind] ||= { level, count: 0, items: [] });
    k.count++;
    if (k.items.length < limit) k.items.push(item);
  };
  const base = (it) => pick(it, ["kind", "file", "name", "artboard", "layer", "x", "y", "w", "h", "uuid", "hidden", "locked"]);
  let linked = 0, embedded = 0;
  for (const it of links) {
    if (it.kind === "連結") linked++; else embedded++;
    if (wantLinks && it.missing) add("missingLinks", "error", base(it));
    if (!it.prints) continue; // 隱藏或不列印的圖不查解析度、色彩、變形
    if (wantLinks && it.effectivePPI != null && it.effectivePPI < minPPI) {
      add("lowRes", "warn", { ...base(it), effectivePPI: it.effectivePPI, pixels: it.pixels });
    }
    if ((wantLinks || wantColor) && isCMYK && it.colorSpace && RGB_SPACES.has(it.colorSpace)) {
      add("rgbImages", "error", { ...base(it), colorSpace: it.colorSpace });
    }
    if (wantLinks && it.distortion) {
      add("distorted", "error", { ...base(it), aspect: it.distortion.aspect, skewDeg: it.distortion.skewDeg });
    }
  }
  if (wantLinks && links.length) {
    report.linkList = {
      level: "info", count: links.length, linked, embedded,
      items: links.slice(0, limit).map((it) => ({ ...base(it), ...pick(it, ["path", "missing", "effectivePPI", "colorSpace"]) })),
    };
  }
  if (report.missingLinks) {
    report.missingLinks.note = "遺失的連結 Illustrator 讀不到路徑；paths 是從上次存檔記下的連結清單比對出磁碟上已不存在的檔案";
    report.missingLinks.paths = (missingPaths || []).slice(0, limit);
  }
  if (report.lowRes) report.lowRes.note = `有效解析度（依置入縮放換算）低於 ${minPPI}ppi`;
  if (report.rgbImages) report.rgbImages.note = "連結檔的色彩空間由 sips 讀檔頭；嵌入圖 Illustrator 嵌入時通常已轉成文件色彩模式";
  if (report.distorted) report.distorted.note = "aspect＝橫向縮放÷縱向縮放（1＝等比）；skewDeg＝傾斜角度";
  return report;
}

/** 依嚴重度排序報告並算出摘要（純函式） */
export function summarize(report) {
  const keys = Object.keys(report).sort((a, b) => {
    const ra = LEVEL_RANK[report[a].level] ?? 3, rb = LEVEL_RANK[report[b].level] ?? 3;
    if (ra !== rb) return ra - rb;
    const order = Object.keys(KINDS);
    return order.indexOf(a) - order.indexOf(b);
  });
  const sorted = {};
  const summary = { errors: 0, warnings: 0, infos: 0, byKind: {} };
  for (const k of keys) {
    const r = report[k];
    sorted[k] = { label: KINDS[k]?.label || k, ...r };
    summary.byKind[k] = r.count;
    if (!r.count) continue;
    if (r.level === "error") summary.errors += r.count;
    else if (r.level === "warn") summary.warnings += r.count;
    else summary.infos += r.count;
  }
  const errKinds = keys.filter((k) => report[k].level === "error" && report[k].count).map((k) => KINDS[k]?.label || k);
  const warnKinds = keys.filter((k) => report[k].level === "warn" && report[k].count).map((k) => KINDS[k]?.label || k);
  summary.verdict = errKinds.length
    ? `有明確問題：${errKinds.join("、")}`
    : warnKinds.length ? `沒有明確錯誤；待確認：${warnKinds.join("、")}` : "沒有找到錯誤或警告";
  return { report: sorted, summary };
}

/**
 * 跑一次檢查。args：{ only, limit, bleed, bleedStrict, minPPI, minStroke, maxItems }
 */
export async function checkDocument(args = {}, { run = runJsx, timeoutMs = 180000 } = {}) {
  const t0 = Date.now();
  const only = args.only && args.only.length ? args.only : CHECK_CATEGORIES;
  const limit = Math.max(1, Math.min(200, Math.round(args.limit || 10)));
  const minPPI = args.minPPI || 300;
  const r = await run({
    action: "check", only, limit, bleed: args.bleed, bleedStrict: args.bleedStrict === true, minStroke: args.minStroke, maxItems: args.maxItems,
  }, timeoutMs);
  if (!r || !r.ok) return r;

  const report = { ...r.report };
  if (report.bleed) {
    report.bleed.note = args.bleedStrict === true
      ? `flushEdges＝貼齊裁切線（±0.1mm）沒延伸出去；shortBleed＝超出裁切線但不到 ${r.params.bleed}mm（bleedStrict）`
      : "只報貼齊裁切線（±0.1mm）卻沒延伸出去的邊（flushEdges）；超出但不到出血值的不報（要報給 bleedStrict:true）；貼邊的點狀文字不報";
  }
  if (r.links) {
    const holder = { links: { items: r.links.items, manifestPaths: r.links.manifestPaths } };
    if (!r.links.manifestPaths) delete holder.links.manifestPaths;
    await enrichDocInfo(holder);
    Object.assign(report, classifyLinks(r.links.items, {
      isCMYK: r.doc.colorSpace === "CMYK", minPPI, limit,
      wantLinks: only.includes("links"), wantColor: only.includes("color"),
      missingPaths: holder.links.missingPaths,
    }));
    if (holder.links.colorSpaceNote && report.rgbImages) report.rgbImages.note += `；${holder.links.colorSpaceNote}`;
    if (r.links.overflow) r.scan.linksNotChecked = r.links.overflow;
  }

  const { report: sorted, summary } = summarize(report);
  if (r.scan.truncated) summary.truncated = r.scan.truncated;
  const notChecked = Object.entries(r.scan.notChecked || {});
  if (notChecked.length) {
    summary.notCheckedTypes = notChecked.map(([t, n]) => `${t}×${n}`).join("、") +
      "（符號、即時效果等外掛物件、網格、圖表的內部顏色不在檢查範圍）";
  }
  return {
    ok: true,
    doc: r.doc,
    elapsedMs: Date.now() - t0,
    engineMs: r.scan.ms,
    params: { ...r.params, minPPI },
    summary,
    report: sorted,
    scan: r.scan,
    state: r.state,
  };
}
