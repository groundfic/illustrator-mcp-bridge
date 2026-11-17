/*
  engine.jsx — illustrator-bridge 的 ExtendScript 引擎（Adobe Illustrator）

  不單獨執行：由 MCP server 在前面接上
      $.global.AI_PAYLOAD = { action: "...", ... };
  後串接本檔，寫成暫存 .jsx（含 UTF-8 BOM），再由 AppleScript
      do javascript (POSIX file "...")
  執行。整個檔案最後一個運算式即回傳值，會原樣傳回 stdout。

  回傳一律是 JSON 字串，且非 ASCII 全部轉成 \uXXXX，
  避開 AppleScript ↔ stdout 之間的編碼問題（中文工作區域名稱必經之路）。

  座標系：Illustrator 的 artboardRect 為 [left, top, right, bottom]，
  單位 pt，y 軸向上為正 —— 所以往下排列是把 y「減」下去。
*/

(function () {

  var MM2PT = 2.83464566929134;

  // ---------- JSON 輸出（ExtendScript 沒有原生 JSON 物件）----------

  function escStr(s) {
    s = String(s);
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i), code = s.charCodeAt(i);
      if (c === '"') out += '\\"';
      else if (c === "\\") out += "\\\\";
      else if (code < 0x20 || code > 0x7e) {
        var h = code.toString(16);
        while (h.length < 4) h = "0" + h;
        out += "\\u" + h;
      } else out += c;
    }
    return out;
  }

  function J(v) {
    if (v === null || v === undefined) return "null";
    var t = typeof v;
    if (t === "number") return isFinite(v) ? String(v) : "null";
    if (t === "boolean") return v ? "true" : "false";
    if (v instanceof Array) {
      var a = [];
      for (var i = 0; i < v.length; i++) a.push(J(v[i]));
      return "[" + a.join(",") + "]";
    }
    if (t === "object") {
      var o = [];
      for (var k in v) if (v.hasOwnProperty(k)) o.push('"' + escStr(k) + '":' + J(v[k]));
      return "{" + o.join(",") + "}";
    }
    return '"' + escStr(v) + '"';
  }

  function round2(v) { return Math.round(v * 100) / 100; }
  function pt2mm(v) { return round2(v / MM2PT); }

  function toPt(value, unit) {
    switch (String(unit || "mm").toLowerCase()) {
      case "pt": return value;
      case "px": return value;              // Illustrator 內 1px = 1pt（72ppi 文件）
      case "mm": return value * MM2PT;
      case "cm": return value * MM2PT * 10;
      case "in": return value * 72;
      case "q":  return value * 0.25 * MM2PT; // 級／齒：1Q = 0.25mm
      default:   return value * MM2PT;
    }
  }

  // 工作區域名稱：只處理 Illustrator 真的會出問題的字元（2026-11 實測 Illustrator 30.8）。
  // 全形括號、全形空白、/ : \\ * ? " < > | 、emoji 都原樣接受；長度 130 字也照收（沒有 100 字上限）。
  // 會出問題的只有：U+0000（名稱在那裡被截斷）、空字串（被改回「工作區域 N」）；
  // 換行與 tab 雖然收，但面板只顯示一行、匯出檔名會壞，所以換成空白。
  function cleanName(s) {
    return String(s).replace(/[\r\n\t\u2028\u2029]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
  }

  // create_artboards 的間距單位：layout.unit ＞ 最外層 unit ＞ mm。
  // 1.1.0 起 gutter／groupGap 跟著 unit 走（舊版不論 unit 一律 mm）；沒給數值時預設仍是 10mm／20mm。
  function gapToPt(value, unit, defaultMM) {
    if (value === undefined || value === null) return defaultMM * MM2PT;
    return toPt(Number(value), unit || "mm");
  }

  // create_artboards 沒給 unit 時的預設單位（1.2.1 起）：看目標文件的色彩模式，CMYK → mm、RGB → px。
  // targetNew＝這次會新建文件（看 P.documentColorSpace，沒給是 CMYK）；否則看要附加的文件。
  // 回 { unit, source }，source 是給人看的原因，原樣回傳讓 Claude 在執行前發現單位猜錯。
  function createUnit(P, targetNew, docColorSpace) {
    if (P.unit) return { unit: String(P.unit), source: "有給 unit" };
    var cs, why;
    if (targetNew) {
      cs = String(P.documentColorSpace || "CMYK").toUpperCase() === "RGB" ? "RGB" : "CMYK";
      why = P.documentColorSpace ? "新建文件是 " + cs : "新建文件是 CMYK（documentColorSpace 預設）";
    } else {
      cs = String(docColorSpace).replace("DocumentColorSpace.", "") === "RGB" ? "RGB" : "CMYK";
      why = "文件是 " + cs;
    }
    return cs === "RGB" ? { unit: "px", source: why + "（沒給 unit：RGB 用 px）" }
                        : { unit: "mm", source: why + "（沒給 unit：CMYK 用 mm）" };
  }

  // ---------- 讀取現況 ----------

  function artboardReport(doc) {
    var out = [];
    for (var i = 0; i < doc.artboards.length; i++) {
      var ab = doc.artboards[i], r = ab.artboardRect;
      out.push({
        index: i,
        name: ab.name,
        widthMM: pt2mm(r[2] - r[0]),
        heightMM: pt2mm(r[1] - r[3]),
        leftPt: round2(r[0]),
        topPt: round2(r[1])
      });
    }
    return out;
  }

  function docInfo(doc) {
    var fp = savedPath(doc);
    return {
      name: doc.name,
      path: fp,                                // 未存檔過的新文件為 null（舊版會回假路徑 /未命名-1）
      colorSpace: String(doc.documentColorSpace).replace("DocumentColorSpace.", ""),
      saved: doc.saved,
      artboardCount: doc.artboards.length,
      activeArtboard: doc.artboards.getActiveArtboardIndex(),
      artboards: artboardReport(doc)
    };
  }

  // ---------- 文件細節（get_document_info 擴充）----------
  // 每一類都回 count；items 只列前 N 筆（摘要模式 5 筆，sections 指定時用 limit）。
  // 大文件防護：集合一律邊走邊處理、設上限，不先整批塞進陣列。

  function enumName(v, prefix) { return String(v).replace(prefix, ""); }
  function r1(v) { return Math.round(v * 10) / 10; }

  function colorValues(c) {
    if (!c) return null;
    switch (c.typename) {
      case "CMYKColor": return { c: r1(c.cyan), m: r1(c.magenta), y: r1(c.yellow), k: r1(c.black) };
      case "RGBColor":  return { r: Math.round(c.red), g: Math.round(c.green), b: Math.round(c.blue) };
      case "GrayColor": return { gray: r1(c.gray) };
      case "LabColor":  return { l: r1(c.l), a: r1(c.a), b: r1(c.b) };
    }
    return null;
  }

  function spotKind(sp) {
    var t = String(sp.colorType);
    if (t.indexOf("SPOT") >= 0) return "特別色";
    if (t.indexOf("REGISTRATION") >= 0) return "拼版標示色";
    return "整體印刷色";
  }

  function swatchEntry(sw) {
    var c = sw.color, t = c.typename, e = { name: sw.name };
    switch (t) {
      case "CMYKColor": e.type = "印刷色"; e.model = "CMYK"; e.values = colorValues(c); break;
      case "RGBColor":  e.type = "印刷色"; e.model = "RGB"; e.values = colorValues(c); break;
      case "GrayColor": e.type = "印刷色"; e.model = "灰階"; e.values = colorValues(c); break;
      case "LabColor":  e.type = "印刷色"; e.model = "Lab"; e.values = colorValues(c); break;
      case "SpotColor":
        e.type = spotKind(c.spot);
        e.model = enumName(c.spot.spotKind, "SpotColorKind.").replace("SPOT", "");
        e.values = colorValues(c.spot.color);
        if (c.tint !== 100) e.tint = c.tint;
        break;
      case "GradientColor":
        e.type = "漸層";
        try { e.gradient = { name: c.gradient.name, kind: enumName(c.gradient.type, "GradientType."), stops: c.gradient.gradientStops.length }; } catch (x) {}
        break;
      case "PatternColor": e.type = "圖樣"; break;
      case "NoColor": e.type = "無"; break;
      default: e.type = t;
    }
    return e;
  }

  function layerTree(layers, depth, budget, cap, maxDepth) {
    var out = [];
    for (var i = 0; i < layers.length; i++) {
      if (budget.n >= cap) { budget.truncated = true; break; }
      var L = layers[i];
      budget.n++;
      var e = { name: L.name, visible: L.visible, locked: L.locked, items: L.pageItems.length };
      if (L.layers.length) {
        e.sublayerCount = L.layers.length;
        if (depth < maxDepth) e.sublayers = layerTree(L.layers, depth + 1, budget, cap, maxDepth);
      }
      out.push(e);
    }
    return out;
  }

  function countLayers(layers) {
    var n = layers.length;
    for (var i = 0; i < layers.length; i++) n += countLayers(layers[i].layers);
    return n;
  }

  var RASTER_EXT = /\.(jpe?g|png|tiff?|psd|psb|gif|bmp|heic|webp|jp2)$/i;

  // 置入／嵌入物件的變換：matrix 的兩個軸長是 x／y 方向的縮放，兩軸不垂直＝有傾斜
  function imageScale(it) {
    try {
      var M = it.matrix;
      var sx = Math.sqrt(M.mValueA * M.mValueA + M.mValueB * M.mValueB);
      var sy = Math.sqrt(M.mValueC * M.mValueC + M.mValueD * M.mValueD);
      if (!(sx > 0 && sy > 0)) return null;
      var cos = (M.mValueA * M.mValueC + M.mValueB * M.mValueD) / (sx * sy);   // 兩軸夾角的餘弦，0＝垂直
      return { sx: sx, sy: sy, skewDeg: Math.round(Math.asin(Math.max(-1, Math.min(1, cos))) * 1800 / Math.PI) / 10 };
    } catch (e) { return null; }
  }

  // 置入／嵌入影像的有效解析度：boundingBox 是像素座標，matrix 是像素→pt 的縮放（72 = 原尺寸 72ppi）
  function imagePPI(it) {
    try {
      var s = imageScale(it);
      if (!s) return null;
      var bb = it.boundingBox;
      return { ppi: Math.round(72 / Math.max(s.sx, s.sy)), pixels: { w: Math.round(Math.abs(bb[2] - bb[0])), h: Math.round(Math.abs(bb[1] - bb[3])) } };
    } catch (e) { return null; }
  }

  // 非等比縮放（圖被拉變形）：兩軸縮放差超過 0.5%，或兩軸傾斜超過 0.5°
  function distortionOf(it) {
    var s = imageScale(it);
    if (!s) return null;
    var ratio = s.sx / s.sy;
    if (Math.abs(ratio - 1) <= 0.005 && Math.abs(s.skewDeg) <= 0.5) return null;
    return { aspect: Math.round(ratio * 1000) / 1000, skewDeg: s.skewDeg };
  }

  // 一個連結圖（PlacedItem）的資訊：get_document_info 與 check_document 共用
  function placedEntry(p) {
    var f = null, miss = false;
    try { f = p.file; miss = !f.exists; } catch (e) { miss = true; f = null; }
    var e = { kind: "連結", name: p.name || null, file: f ? f.name : null, path: f ? f.fsName : null, missing: miss };
    try { e.layer = p.layer.name; } catch (x) {}
    if (f && RASTER_EXT.test(f.name)) {
      var q1 = imagePPI(p);
      if (q1) { e.effectivePPI = q1.ppi; e.pixels = q1.pixels; }
    }
    var dist = distortionOf(p);
    if (dist) e.distortion = dist;
    return e;
  }

  // 一個嵌入圖（RasterItem）的資訊
  function rasterEntry(r) {
    var e2 = { kind: "嵌入", name: r.name || null, missing: false };
    try { e2.colorSpace = enumName(r.imageColorSpace, "ImageColorSpace."); } catch (x) {}
    try { var rf = r.file; e2.file = rf.name; e2.originalPath = rf.fsName; } catch (x) { e2.file = null; }
    try { e2.layer = r.layer.name; } catch (x) {}
    var q2 = imagePPI(r);
    if (q2) { e2.effectivePPI = q2.ppi; e2.pixels = q2.pixels; }
    var dist = distortionOf(r);
    if (dist) e2.distortion = dist;
    return e2;
  }

  // 遺失連結 DOM 讀不到路徑，只能從存檔時寫進 XMP 的連結清單撈（node 端再比對哪些檔不在了）
  function manifestPaths(doc) {
    try {
      var m = doc.XMPString.match(/<stRef:filePath>[^<]*<\/stRef:filePath>/g), paths = [];
      if (m) for (var k = 0; k < m.length && k < 500; k++) paths.push(m[k].replace(/<\/?stRef:filePath>/g, ""));
      return paths;
    } catch (x) { return null; }
  }

  function linksSection(doc, cap) {
    var items = [], missing = 0, linked = 0, embedded = 0;
    var P = doc.placedItems, nP = P.length;
    for (var i = 0; i < nP; i++) {
      linked++;
      if (items.length < cap) {
        var e = placedEntry(P[i]);
        if (e.missing) missing++;
        items.push(e);
      } else {
        try { if (!P[i].file.exists) missing++; } catch (x) { missing++; }
      }
    }
    var R = doc.rasterItems, nR = R.length;
    for (var j = 0; j < nR; j++) {
      embedded++;
      if (items.length < cap) items.push(rasterEntry(R[j]));
    }
    var out = { count: linked + embedded, linked: linked, embedded: embedded, missing: missing, items: items };
    if (missing > 0) {
      var mp = manifestPaths(doc);
      if (mp) out.manifestPaths = mp;
    }
    return out;
  }

  // 字型只從文件裡的文字讀，絕不碰 app.textFonts（整個系統字型清單，會鎖死很久）。
  // textRanges 是逐字的（實測）。每字成本隨文件文字框數變大：
  // 300 個框約 15µs／字，1500 個框約 145µs／字。所以設總預算，超過的文字框改成等距抽樣。
  function fontsSection(doc, cap, budgetChars) {
    var TF = doc.textFrames, n = TF.length;
    var fonts = {}, order = [], used = 0, sampledFrames = 0, frames = 0;
    function add(font, frameIdx) {
      var key;
      try { key = font.name; } catch (e) { return; }
      var f = fonts[key];
      if (!f) {
        f = { name: key, family: null, style: null, frames: 0, _last: -1 };
        try { f.family = font.family; f.style = font.style; } catch (e) {}
        fonts[key] = f; order.push(key);
      }
      if (f._last !== frameIdx) { f.frames++; f._last = frameIdx; }
    }
    for (var i = 0; i < n; i++) {
      var tf = TF[i], tr, len;
      try { tr = tf.textRanges; len = tr.length; } catch (e) { continue; }
      frames++;
      if (len === 0) continue;
      var left = budgetChars - used;
      var probes = Math.min(len, Math.max(left, 0), 2000);   // 單一文字框最多 2000 次
      if (probes < 2) probes = 2;                              // 預算用完仍看頭尾兩字
      var step = len <= probes ? 1 : len / probes;
      if (step > 1) sampledFrames++;
      for (var k = 0; k < probes; k++) {
        var idx = Math.floor(k * step);
        if (idx >= len) break;
        try { add(tr[idx].characterAttributes.textFont, i); } catch (e) {}
      }
      if (step > 1) { try { add(tr[len - 1].characterAttributes.textFont, i); } catch (e) {} }
      used += probes;
    }
    var list = [];
    for (var j = 0; j < order.length && list.length < cap; j++) {
      var f0 = fonts[order[j]];
      list.push({ name: f0.name, family: f0.family, style: f0.style, frames: f0.frames });
    }
    var scan = { frames: frames, charsProbed: used, sampledFrames: sampledFrames, complete: sampledFrames === 0 };
    if (sampledFrames) scan.note = "有 " + sampledFrames + " 個文字框字數太多改成抽樣，少量混用的字型可能沒列到";
    return { count: order.length, items: list, scan: scan };
  }

  function textSection(doc) {
    var TF = doc.textFrames, n = TF.length, live = 0, kinds = { point: 0, area: 0, path: 0 };
    for (var i = 0; i < n; i++) {
      var tf = TF[i];
      try { if (tf.contents.length > 0) live++; } catch (e) {}
      try {
        var k = String(tf.kind);
        if (k.indexOf("POINT") >= 0) kinds.point++;
        else if (k.indexOf("AREA") >= 0) kinds.area++;
        else kinds.path++;
      } catch (e) {}
    }
    var o = { textFrames: n, liveText: live, kinds: kinds };
    if (live) o.note = "liveText＝內容不是空的文字框，也就是還沒轉外框的文字";
    return o;
  }

  function actionInfoFull(doc, P) {
    var secs = P.sections && P.sections.length ? P.sections : null;
    var limit = Math.max(1, Math.min(2000, Number(P.limit) || 200));
    var SUMMARY_N = 5;
    function want(s) { if (!secs) return true; for (var i = 0; i < secs.length; i++) if (secs[i] === s) return true; return false; }
    function cap(s) { return secs ? (want(s) ? limit : 0) : SUMMARY_N; }

    var fp = savedPath(doc);
    var out = {
      name: doc.name,
      fullName: fp,
      path: fp,
      everSaved: fp !== null,
      saved: doc.saved,
      hasUnsavedChanges: !doc.saved,
      colorSpace: enumName(doc.documentColorSpace, "DocumentColorSpace."),
      rulerUnits: enumName(doc.rulerUnits, "RulerUnits."),
      artboardCount: doc.artboards.length,
      activeArtboard: doc.artboards.getActiveArtboardIndex()
    };
    out.mode = secs ? "detail" : "summary";

    if (!secs || want("artboards")) out.artboards = artboardReport(doc);

    var lb = { n: 0, truncated: false };
    out.layers = { count: countLayers(doc.layers), topLevel: doc.layers.length };
    if (cap("layers") > 0) {
      // 摘要只列最上層（子圖層只給數量），detail 才展開整棵樹
      out.layers.items = layerTree(doc.layers, 0, lb, cap("layers"), secs ? 20 : 0);
      if (lb.truncated) out.layers.truncated = true;
    }

    var SW = doc.swatches, nSW = SW.length, swItems = [], swCap = cap("swatches");
    for (var s = 0; s < nSW && swItems.length < swCap; s++) { try { swItems.push(swatchEntry(SW[s])); } catch (e) {} }
    out.swatches = { count: nSW };
    if (swCap) out.swatches.items = swItems;

    var SP = doc.spots, nSP = SP.length, spItems = [], spotCount = 0, spCap = cap("spots");
    for (var t = 0; t < nSP; t++) {
      var sp = SP[t], kind;
      try { kind = spotKind(sp); } catch (e) { continue; }
      if (kind !== "特別色") continue;
      spotCount++;
      if (spItems.length < spCap) spItems.push({ name: sp.name, model: enumName(sp.spotKind, "SpotColorKind.").replace("SPOT", ""), values: colorValues(sp.color) });
    }
    out.spots = { count: spotCount };
    if (spCap) out.spots.items = spItems;

    out.links = linksSection(doc, cap("links"));
    if (!cap("links")) delete out.links.items;

    out.text = textSection(doc);

    if (!secs || want("fonts")) {
      out.fonts = fontsSection(doc, secs ? limit : SUMMARY_N, secs ? 40000 : 15000);
    } else {
      out.fonts = { count: null, note: "沒有掃描字型（sections 沒有 fonts）" };
    }
    return out;
  }

  // ---------- 規格展開與排列 ----------

  // items → 逐一展開（含 count 與命名樣板），並換算成 pt
  function expand(items, defaults) {
    var list = [], errors = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var unit = it.unit || defaults.unit || "mm";
      var w = toPt(Number(it.width), unit);
      var h = toPt(Number(it.height), unit);
      var count = Math.max(1, Math.round(Number(it.count || 1)));
      var base = cleanName(it.name === undefined || it.name === null ? "工作區域" : it.name);
      if (base === "") base = "工作區域";

      if (!(w > 0) || !(h > 0)) { errors.push("第 " + (i + 1) + " 項「" + base + "」尺寸無效"); continue; }
      // Illustrator 硬性限制：邊長 1pt ~ 16383pt
      if (w > 16383 || h > 16383) { errors.push("第 " + (i + 1) + " 項「" + base + "」超過 Illustrator 上限 16383pt（約 5779mm）"); continue; }
      if (w < 1 || h < 1) { errors.push("第 " + (i + 1) + " 項「" + base + "」小於 Illustrator 下限 1pt"); continue; }

      var tpl = it.nameTemplate || defaults.nameTemplate || (count > 1 ? "{name}-{nn}" : "{name}");
      for (var n = 1; n <= count; n++) {
        var nn = n < 10 ? "0" + n : String(n);
        var nm = cleanName(tpl.replace(/\{name\}/g, base).replace(/\{nn\}/g, nn).replace(/\{n\}/g, String(n)));
        list.push({ name: nm, w: w, h: h, sizeKey: round2(w) + "x" + round2(h),
                    group: it.group || null, specIndex: i });
      }
    }
    return { list: list, errors: errors };
  }

  // 網格排列：由左上往右，滿一列往下；同尺寸成組，換尺寸另起一組
  function layout(list, opt) {
    var gutter = gapToPt(opt.gutter, opt.gutterUnit, 10);
    var groupGap = gapToPt(opt.groupGap, opt.gutterUnit, 20);
    var originX = Number(opt.originX || 0);
    var originY = Number(opt.originY || 0);

    // 分組優先序：自訂 group ＞ 依尺寸 ＞ 全部一組。
    // 自訂 group 是為了「按區域成列」—— 展場圖裡倉庫四面、五個主題地景
    // 各自要連成一排才對得起現場動線，照尺寸或照數量硬切都會拆散它們。
    var hasGroups = false;
    for (var g0 = 0; g0 < list.length; g0++) {
      if (list[g0].group) { hasGroups = true; break; }
    }

    var groups = [];
    if (!hasGroups && opt.groupBySize === false) {
      groups.push(list);
    } else {
      var seen = {}, order = [];
      for (var i = 0; i < list.length; i++) {
        var k = hasGroups ? (list[i].group || "（未分組）") : list[i].sizeKey;
        if (!seen[k]) { seen[k] = []; order.push(k); }
        seen[k].push(list[i]);
      }
      for (var o = 0; o < order.length; o++) groups.push(seen[order[o]]);
    }

    var cursorY = originY;
    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      var cols = Number(opt.cols || 0);
      if (!(cols >= 1)) {
        if (hasGroups) {
          cols = Math.min(grp.length, 6);          // 一組排成一列，超過 6 件才換行
        } else {
          cols = Math.ceil(Math.sqrt(grp.length)); // 未指定時排成近正方形
          if (cols > 8) cols = 8;
        }
      }
      var cursorX = originX, rowMaxH = 0;
      for (var j = 0; j < grp.length; j++) {
        if (j > 0 && j % cols === 0) {
          cursorY -= (rowMaxH + gutter);
          cursorX = originX;
          rowMaxH = 0;
        }
        var it = grp[j];
        it.rect = [cursorX, cursorY, cursorX + it.w, cursorY - it.h];
        cursorX += it.w + gutter;
        if (it.h > rowMaxH) rowMaxH = it.h;
      }
      cursorY -= (rowMaxH + groupGap);
    }

    var flat = [];
    for (var q = 0; q < groups.length; q++) for (var p = 0; p < groups[q].length; p++) flat.push(groups[q][p]);
    return flat;
  }

  // 既有工作區域佔用範圍的下緣與左緣 —— 新的接著往下排，不會壓到舊的
  function stackBelow(doc, gapPt) {
    var minLeft = null, minBottom = null;
    for (var i = 0; i < doc.artboards.length; i++) {
      var r = doc.artboards[i].artboardRect;
      if (minLeft === null || r[0] < minLeft) minLeft = r[0];
      if (minBottom === null || r[3] < minBottom) minBottom = r[3];
    }
    if (minLeft === null) return { x: 0, y: 0 };
    return { x: minLeft, y: minBottom - gapPt };
  }

  function uniqueName(used, name) {
    if (!used[name]) { used[name] = 1; return name; }
    var n = used[name] + 1;
    while (used[name + " (" + n + ")"]) n++;
    used[name] = n;
    used[name + " (" + n + ")"] = 1;
    return name + " (" + n + ")";
  }

  // ---------- 出血參考框（可選）----------

  function bleedLayer(doc) {
    var lay;
    try { lay = doc.layers.getByName("出血參考"); }
    catch (e) {
      lay = doc.layers.add();
      lay.name = "出血參考";
    }
    lay.locked = false;
    return lay;
  }

  function drawBleed(doc, lay, rect, bleedPt) {
    var r = lay.pathItems.rectangle(
      rect[1] + bleedPt,                       // top
      rect[0] - bleedPt,                       // left
      (rect[2] - rect[0]) + bleedPt * 2,       // width
      (rect[1] - rect[3]) + bleedPt * 2        // height
    );
    r.filled = false;
    r.stroked = true;
    r.strokeWidth = 0.25;
    var c = new RGBColor();
    c.red = 255; c.green = 0; c.blue = 255;
    if (doc.documentColorSpace === DocumentColorSpace.CMYK) {
      var k = new CMYKColor();
      k.cyan = 0; k.magenta = 100; k.yellow = 0; k.black = 0;
      r.strokeColor = k;
    } else {
      r.strokeColor = c;
    }
    return r;
  }

  // ---------- 卡片：掃描結構、批次複製 ----------

  function trim(s) { return String(s).replace(/^[\s\u3000]+|[\s\u3000]+$/g, ""); }

  function toArray(sel) {
    var a = [];
    for (var i = 0; i < sel.length; i++) a.push(sel[i]);
    return a;
  }

  // 遞迴取出所有文字框。原件與複本的結構一致，所以走訪順序也一致 ——
  // 欄位就是靠這個順序對回去的，不靠名稱比對。
  function collectTextFrames(items, out) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i], tn;
      try { tn = String(it.typename); } catch (e) { continue; }
      if (tn === "TextFrame") out.push(it);
      else if (tn === "GroupItem") {
        try { collectTextFrames(it.pageItems, out); } catch (e) {}
      }
    }
    return out;
  }

  // 由上而下、由左至右。排序條件全是嚴格比較（同值再比原始序），
  // 複本才會排出跟原件完全一樣的順序。
  function readingOrder(frames) {
    var arr = [];
    for (var i = 0; i < frames.length; i++) {
      var b;
      try { b = frames[i].geometricBounds; } catch (e) { b = [0, 0, 0, 0]; }
      arr.push({ tf: frames[i], left: b[0], top: b[1], seq: i });
    }
    arr.sort(function (a, b) {
      if (a.top !== b.top) return b.top - a.top;
      if (a.left !== b.left) return a.left - b.left;
      return a.seq - b.seq;
    });

    // 同一行裡字級不同時基線會差一點，8pt 內視為同一列，列內改照左右排
    var rows = [], cur = [];
    for (var j = 0; j < arr.length; j++) {
      if (cur.length === 0 || Math.abs(cur[0].top - arr[j].top) <= 8) cur.push(arr[j]);
      else { rows.push(cur); cur = [arr[j]]; }
    }
    if (cur.length) rows.push(cur);

    var out = [];
    for (var r = 0; r < rows.length; r++) {
      rows[r].sort(function (a, b) { return a.left !== b.left ? a.left - b.left : a.seq - b.seq; });
      for (var k = 0; k < rows[r].length; k++) out.push(rows[r][k].tf);
    }
    return out;
  }

  // 欄名：物件名稱優先，其次用現有文字，都沒有才給流水號
  function fieldKey(tf, idx, used) {
    var base = "";
    try { base = trim(tf.name || ""); } catch (e) {}
    if (!base) {
      var c = "";
      try { c = String(tf.contents || ""); } catch (e) {}
      c = trim(c.replace(/[\r\n\u2028\u2029]+/g, " "));
      if (c.length > 20) c = c.substring(0, 20);
      base = c;
    }
    if (!base) base = "text_" + (idx + 1 < 10 ? "0" + (idx + 1) : String(idx + 1));
    // 同一張卡有兩處寫一樣的字時，CSV 不能有兩個同名欄位
    if (used[base]) { used[base] = used[base] + 1; return base + "_" + used[base]; }
    used[base] = 1;
    return base;
  }

  // 一框內有多種字級／字體時，改寫 contents 會被統一成第一個字的格式
  function mixedStyle(tf) {
    try {
      var n = tf.characters.length;
      if (n < 2) return false;
      var a = tf.characters[0].characterAttributes;
      var b = tf.characters[n - 1].characterAttributes;
      if (Math.abs(Number(a.size) - Number(b.size)) > 0.01) return true;
      if (String(a.textFont.name) !== String(b.textFont.name)) return true;
    } catch (e) {}
    return false;
  }

  function unionBounds(items) {
    var L = null, T = null, R = null, B = null;
    for (var i = 0; i < items.length; i++) {
      var b;
      try { b = items[i].visibleBounds; } catch (e) { continue; }
      if (L === null || b[0] < L) L = b[0];
      if (T === null || b[1] > T) T = b[1];
      if (R === null || b[2] > R) R = b[2];
      if (B === null || b[3] < B) B = b[3];
    }
    if (L === null) return null;
    return [L, T, R, B];
  }

  function resolveArtboard(doc, ref) {
    if (ref === undefined || ref === null || ref === "") return doc.artboards.getActiveArtboardIndex();
    if (typeof ref === "number") return (ref >= 0 && ref < doc.artboards.length) ? ref : -1;
    var s = String(ref);
    for (var i = 0; i < doc.artboards.length; i++) if (doc.artboards[i].name === s) return i;
    if (/^\d+$/.test(s)) { var n = parseInt(s, 10); if (n >= 0 && n < doc.artboards.length) return n; }
    return -1;
  }

  // 來源卡片：選取的物件，或指定工作區域裡的全部物件
  function sourceItems(doc, src) {
    src = src || {};
    var mode = src.mode || "selection";

    if (mode === "artboard") {
      var idx = resolveArtboard(doc, src.artboard);
      if (idx < 0) return { error: "找不到工作區域：" + src.artboard + "（可先用 get_document_info 看名稱與索引）" };
      doc.artboards.setActiveArtboardIndex(idx);
      try { doc.selection = null; } catch (e) {}
      try { app.executeMenuCommand("selectallinartboard"); }
      catch (e) { return { error: "無法選取工作區域內的物件：" + e }; }
      var sel = doc.selection;
      if (!sel || sel.length === 0) {
        return { error: "工作區域「" + doc.artboards[idx].name + "」裡沒有選得到的物件（整層被鎖定或隱藏時也會這樣）" };
      }
      var r = doc.artboards[idx].artboardRect;
      return { items: toArray(sel), rect: [r[0], r[1], r[2], r[3]], rectFrom: "artboard",
               artboardIndex: idx, artboardName: doc.artboards[idx].name };
    }

    var s = doc.selection;
    if (!s || s.length === 0) {
      return { error: "目前沒有選取任何物件。請在 Illustrator 選好那張卡片，或用 source.mode=\"artboard\" 指定工作區域。" };
    }
    var items = toArray(s);
    var bb = unionBounds(items);
    if (!bb) return { error: "選取的物件量不到邊界，無法當成卡片範圍" };
    return { items: items, rect: bb, rectFrom: "selection", artboardIndex: -1, artboardName: null };
  }

  // 鎖定／隱藏的東西複製不了，也改不了字。先擋下來講清楚，比做到一半才炸好。
  function checkEditable(items) {
    var bad = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      try {
        if (it.locked) bad.push("物件「" + (it.name || it.typename) + "」被鎖定");
        else if (it.hidden) bad.push("物件「" + (it.name || it.typename) + "」被隱藏");
        else {
          var lay = it.layer;
          if (lay && lay.locked) bad.push("圖層「" + lay.name + "」被鎖定");
          else if (lay && !lay.visible) bad.push("圖層「" + lay.name + "」被隱藏");
        }
      } catch (e) {}
    }
    // 同一個圖層會重複報，去掉
    var seen = {}, out = [];
    for (var j = 0; j < bad.length; j++) if (!seen[bad[j]]) { seen[bad[j]] = 1; out.push(bad[j]); }
    return out;
  }

  function scanFields(items) {
    var frames = readingOrder(collectTextFrames(items, []));
    var used = {}, fields = [];
    for (var i = 0; i < frames.length; i++) {
      var tf = frames[i], value = "", named = false, kind = "";
      try { value = String(tf.contents || ""); } catch (e) {}
      try { named = trim(tf.name || "") !== ""; } catch (e) {}
      try { kind = String(tf.kind).replace("TextType.", ""); } catch (e) {}
      fields.push({
        index: i,
        key: fieldKey(tf, i, used),
        from: named ? "物件名稱" : (trim(value) ? "文字內容" : "位置流水號"),
        value: value.replace(/[\r\n\u2028\u2029]+/g, " "),
        kind: kind,
        mixedStyle: mixedStyle(tf)
      });
    }
    return fields;
  }

  function fillTemplate(tpl, row, n) {
    var nn = n < 10 ? "0" + n : String(n);
    return String(tpl).replace(/\{([^}]*)\}/g, function (m, k) {
      if (k === "n") return String(n);
      if (k === "nn") return nn;
      if (row && row.hasOwnProperty(k) && String(row[k]) !== "") return String(row[k]);
      return "";
    });
  }

  function actionCardScan(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var src = sourceItems(doc, P.source);
    if (src.error) return { ok: false, error: src.error };

    var fields = scanFields(src.items);
    if (fields.length === 0) {
      return { ok: false, error: "這張卡片裡找不到任何文字框（只有圖形的話沒有欄位可以做成表格）" };
    }

    var warnings = [], mixed = [];
    for (var i = 0; i < fields.length; i++) if (fields[i].mixedStyle) mixed.push(fields[i].key);
    if (mixed.length) {
      warnings.push("這些欄位一框內混了不同字級／字體，換文字後會統一成第一個字的格式：" + mixed.join("、"));
    }
    var lock = checkEditable(src.items);
    if (lock.length) warnings.push("有鎖定／隱藏的部分，實際生成前要先解開：" + lock.join("；"));

    return {
      ok: true,
      source: {
        mode: src.rectFrom,
        artboardName: src.artboardName,
        artboardIndex: src.artboardIndex,
        itemCount: src.items.length,
        widthMM: pt2mm(src.rect[2] - src.rect[0]),
        heightMM: pt2mm(src.rect[1] - src.rect[3])
      },
      fieldCount: fields.length,
      fields: fields,
      warnings: warnings
    };
  }

  function actionCardBuild(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var rows = P.rows || [];
    if (rows.length === 0) return { ok: false, error: "沒有資料列可以生成" };

    var src = sourceItems(doc, P.source);
    if (src.error) return { ok: false, error: src.error };

    var fields = scanFields(src.items);
    if (fields.length === 0) return { ok: false, error: "來源卡片裡沒有文字框" };

    // 欄名 → 走訪序號
    var keyIndex = {}, knownKeys = [];
    for (var f = 0; f < fields.length; f++) { keyIndex[fields[f].key] = fields[f].index; knownKeys.push(fields[f].key); }

    var warnings = [], unknown = {}, emptyMode = (P.emptyMeans === "keep") ? "keep" : "clear";
    for (var r0 = 0; r0 < rows.length; r0++) {
      for (var k in rows[r0]) {
        if (rows[r0].hasOwnProperty(k) && !keyIndex.hasOwnProperty(k)) unknown[k] = 1;
      }
    }
    var unknownList = [];
    for (var uk in unknown) if (unknown.hasOwnProperty(uk)) unknownList.push(uk);
    if (unknownList.length) {
      warnings.push("表格有卡片上找不到的欄位，這幾欄會被忽略：" + unknownList.join("、") +
                    "（卡片上的欄位是：" + knownKeys.join("、") + "）");
    }

    var w = src.rect[2] - src.rect[0];
    var h = src.rect[1] - src.rect[3];
    if (!(w > 0 && h > 0)) return { ok: false, error: "來源卡片的尺寸算不出來" };

    // 沿用 create_artboards 那套網格排列
    var lay = P.layout || {};
    var list = [];
    var tpl = P.nameTemplate || ("{" + fields[0].key + "}");
    var usedNames = {};
    for (var i = 0; i < rows.length; i++) {
      var nm = trim(cleanName(fillTemplate(tpl, rows[i], i + 1)));
      if (!nm) nm = "卡片-" + (i + 1 < 10 ? "0" + (i + 1) : String(i + 1));
      list.push({ name: nm, w: w, h: h, sizeKey: round2(w) + "x" + round2(h), group: null, rowIndex: i });
    }

    var gapPt = toPt(lay.groupGap === undefined ? 20 : Number(lay.groupGap), "mm");
    var base = stackBelow(doc, gapPt);
    lay.originX = base.x;
    lay.originY = base.y;
    var placed = layout(list, lay);

    if (P.dryRun) {
      var preview = [];
      for (var p = 0; p < placed.length; p++) {
        preview.push({
          name: placed[p].name,
          leftPt: round2(placed[p].rect[0]),
          topPt: round2(placed[p].rect[1])
        });
      }
      var lock0 = checkEditable(src.items);
      if (lock0.length) warnings.push("有鎖定／隱藏的部分，實際生成前要先解開：" + lock0.join("；"));
      return {
        ok: true,
        dryRun: true,
        willCreate: placed.length,
        cardSize: { widthMM: pt2mm(w), heightMM: pt2mm(h) },
        fields: knownKeys,
        emptyMeans: emptyMode,
        existingArtboards: doc.artboards.length,
        note: "實際執行時會複製這張卡片 " + placed.length + " 份，接在現有工作區域下方",
        warnings: warnings,
        preview: preview
      };
    }

    var lock = checkEditable(src.items);
    if (lock.length) {
      return { ok: false, error: "來源卡片有鎖定或隱藏的部分，複製會失敗。請先解開：" + lock.join("；") };
    }
    if (doc.artboards.length + placed.length > 1000) {
      return { ok: false, error: "超過 Illustrator 上限：一份文件最多 1000 個工作區域（現有 " +
               doc.artboards.length + "，欲新增 " + placed.length + "）" };
    }

    var abUsed = {};
    for (var u = 0; u < doc.artboards.length; u++) abUsed[doc.artboards[u].name] = 1;

    var created = 0, madeNames = [], overflow = [];
    for (var q = 0; q < placed.length; q++) {
      var it = placed[q];
      var row = rows[it.rowIndex];
      var dx = it.rect[0] - src.rect[0];
      var dy = it.rect[1] - src.rect[1];

      // 逐一複製、各自平移同樣距離，相對位置自然保持，不必動到原件的群組結構
      var copies = [];
      for (var c = 0; c < src.items.length; c++) {
        var d = src.items[c].duplicate();
        d.translate(dx, dy);
        copies.push(d);
      }

      var frames = readingOrder(collectTextFrames(copies, []));
      for (var fi = 0; fi < fields.length; fi++) {
        var key = fields[fi].key;
        if (!row.hasOwnProperty(key)) continue;
        var val = row[key] === undefined || row[key] === null ? "" : String(row[key]);
        if (val === "" && emptyMode === "keep") continue;
        var tf = frames[fields[fi].index];
        if (!tf) { warnings.push("第 " + (it.rowIndex + 1) + " 列：複本裡找不到欄位「" + key + "」"); continue; }
        try {
          // Illustrator 的段落分隔是 \r
          tf.contents = val.replace(/\r\n|\n|\u2028|\u2029/g, "\r");
        } catch (e) {
          warnings.push("第 " + (it.rowIndex + 1) + " 列的「" + key + "」寫不進去：" + e);
        }
      }

      // 換了字之後有沒有撐出卡片外
      for (var ov = 0; ov < frames.length; ov++) {
        try {
          var vb = frames[ov].visibleBounds;
          if (vb[0] < it.rect[0] - 1 || vb[2] > it.rect[2] + 1 || vb[1] > it.rect[1] + 1 || vb[3] < it.rect[3] - 1) {
            overflow.push(it.name);
            break;
          }
        } catch (e) {}
      }

      var ab = doc.artboards.add(it.rect);
      ab.artboardRect = it.rect;
      var nm2 = uniqueName(abUsed, it.name);
      ab.name = nm2;
      madeNames.push(nm2);
      created++;
    }

    if (overflow.length) {
      warnings.push("這幾張的文字撐出卡片範圍了，字太長或框太小，要回去調：" + overflow.join("、"));
    }

    try { doc.selection = null; } catch (e) {}
    try { app.executeMenuCommand("fitall"); } catch (e) {}

    return {
      ok: true,
      created: created,
      names: madeNames,
      cardSize: { widthMM: pt2mm(w), heightMM: pt2mm(h) },
      warnings: warnings,
      document: docInfo(doc)
    };
  }

  // ---------- 動作 ----------

  // 文件存過檔才有磁碟上的路徑；未存檔的新文件 path 是空字串、fullName 是假路徑（/未命名-1）
  function savedPath(doc) {
    try {
      if (String(doc.path.fsName || "") === "") return null;
      var f = doc.fullName;
      return f.exists ? f.fsName : null;
    } catch (e) { return null; }
  }

  // 給 node 端判斷要不要先備份：輕量，只讀三個屬性
  function actionDocState() {
    if (app.documents.length === 0) return { ok: true, hasDocument: false };
    var d = app.activeDocument;
    return { ok: true, hasDocument: true, name: d.name, fullName: savedPath(d), saved: d.saved };
  }

  // ---------- 截圖 ----------

  function pickArtboard(doc, idx) {
    if (idx === undefined || idx === null || idx === "") return doc.artboards.getActiveArtboardIndex();
    idx = Number(idx);
    return (idx >= 0 && idx < doc.artboards.length && Math.floor(idx) === idx) ? idx : -1;
  }

  function actionArtboardSize(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var i = pickArtboard(doc, P.artboardIndex);
    if (i < 0) return { ok: false, error: "工作區域索引超出範圍：" + P.artboardIndex + "（共 " + doc.artboards.length + " 個，0 起算）" };
    var r = doc.artboards[i].artboardRect;
    return { ok: true, index: i, name: doc.artboards[i].name,
             widthMM: (r[2] - r[0]) / MM2PT, heightMM: (r[1] - r[3]) / MM2PT };
  }

  // 匯出單一工作區域成圖檔。不可改變使用者文件的狀態：
  // - exportFile 只認「作用中的工作區域」，切過去之後一定切回來
  // - exportFile 會把文件標成「已修改」（實測：它把匯出設定記進文件），
  //   所以匯出前若是已存檔狀態，匯出後把 saved 設回 true；本來就有未存修改的維持原樣
  // - 不用 saveAs，存檔路徑不變
  function actionSnapshot(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var i = pickArtboard(doc, P.artboardIndex);
    if (i < 0) return { ok: false, error: "工作區域索引超出範圍：" + P.artboardIndex };
    var scale = Number(P.scale);
    if (!(scale > 0)) return { ok: false, error: "匯出倍率無效：" + P.scale };
    if (scale > 776) scale = 776;

    var savedBefore = doc.saved;
    var prevActive = doc.artboards.getActiveArtboardIndex();
    var restored = true, err = null;
    try {
      if (prevActive !== i) doc.artboards.setActiveArtboardIndex(i);
      var file = new File(P.outPath);
      if (P.format === "png") {
        var p = new ExportOptionsPNG24();
        p.artBoardClipping = true;
        p.horizontalScale = scale;
        p.verticalScale = scale;
        p.antiAliasing = true;
        p.transparency = false;          // 白底，跟紙面一樣
        doc.exportFile(file, ExportType.PNG24, p);
      } else {
        var o = new ExportOptionsJPEG();
        o.artBoardClipping = true;
        o.horizontalScale = scale;
        o.verticalScale = scale;
        o.antiAliasing = true;
        o.qualitySetting = 80;
        doc.exportFile(file, ExportType.JPEG, o);
      }
    } catch (e) {
      err = e;
    } finally {
      try { if (doc.artboards.getActiveArtboardIndex() !== prevActive) doc.artboards.setActiveArtboardIndex(prevActive); }
      catch (e2) { restored = false; }
      try { if (savedBefore && !doc.saved) doc.saved = true; } catch (e3) {}
    }
    if (err) return { ok: false, error: "匯出失敗：" + err, line: err.line || null };
    return { ok: true, scale: scale, savedBefore: savedBefore, savedAfter: doc.saved,
             activeArtboardRestored: restored && doc.artboards.getActiveArtboardIndex() === prevActive };
  }

  // ---------- 工作區域上的物件 ----------
  // Illustrator 的工作區域不是容器：物件都掛在圖層下，只能拿 artboardRect 跟物件 bounds 做幾何比對。
  // 兩者都是 [left, top, right, bottom]、Y 向上為正（top > bottom）。輸出換成工作區域左上角原點、Y 向下、mm。

  // 剪裁群組的 geometricBounds 會把被遮掉的內容也算進去，改用剪裁路徑的範圍。
  // visible=true 時改用 visibleBounds（含筆畫寬度；出血檢查用），剪裁群組仍以剪裁路徑為準（剪裁路徑的筆畫不會顯示）
  function itemBounds(it, visible) {
    try {
      if (it.typename === "GroupItem" && it.clipped) {
        var pi = it.pageItems;
        for (var i = 0; i < pi.length; i++) {
          var c = pi[i];
          try {
            if (c.clipping) return c.geometricBounds;
            if (c.typename === "CompoundPathItem" && c.pathItems.length && c.pathItems[0].clipping) return c.geometricBounds;
          } catch (e) {}
        }
      }
    } catch (e) {}
    return visible ? it.visibleBounds : it.geometricBounds;
  }

  function hitTest(b, R, mode) {
    var EPS = 0.01;
    if (mode === "contain") {
      return b[0] >= R[0] - EPS && b[2] <= R[2] + EPS && b[1] <= R[1] + EPS && b[3] >= R[3] - EPS;
    }
    // intersect：重疊面積 > 0 才算；寬或高為 0 的線段只要落在範圍內也算。只貼齊邊緣不算（不然鄰板的東西都會被算進來）
    var ox = Math.min(b[2], R[2]) - Math.max(b[0], R[0]);
    var oy = Math.min(b[1], R[1]) - Math.max(b[3], R[3]);
    var w = b[2] - b[0], h = b[1] - b[3];
    return (ox > EPS || (w <= EPS && ox >= -EPS)) && (oy > EPS || (h <= EPS && oy >= -EPS));
  }

  function itemEntry(it, b, R, layerPath, layerLocked, layerHidden, parentGroup) {
    var e = { type: it.typename, name: null, layer: layerPath };
    try { if (it.name) e.name = it.name; } catch (x) {}
    try { e.uuid = it.uuid; } catch (x) {}
    var lk = false, hd = false;
    try { lk = it.locked; } catch (x) {}
    try { hd = it.hidden; } catch (x) {}
    e.locked = lk || layerLocked;
    e.hidden = hd || layerHidden;
    e.x = round2((b[0] - R[0]) / MM2PT);
    e.y = round2((R[1] - b[1]) / MM2PT);
    e.w = round2((b[2] - b[0]) / MM2PT);
    e.h = round2((b[1] - b[3]) / MM2PT);
    e.partial = !(b[0] >= R[0] - 0.01 && b[2] <= R[2] + 0.01 && b[1] <= R[1] + 0.01 && b[3] >= R[3] - 0.01);
    if (parentGroup !== undefined) e.parentGroup = parentGroup;
    try {
      switch (it.typename) {
        case "GroupItem":
          e.children = it.pageItems.length;
          if (it.clipped) e.clipped = true;
          break;
        case "TextFrame":
          var s = String(it.contents).replace(/[\r\n\u0003]+/g, " ");
          e.text = s.length > 40 ? s.substring(0, 40) + "…" : s;
          break;
        case "PlacedItem":
          try { e.file = it.file.name; } catch (x) { e.file = null; e.missing = true; }
          break;
        case "PathItem":
          if (it.guides) e.guide = true;
          if (it.clipping) e.clipping = true;
          break;
      }
    } catch (x) {}
    return e;
  }

  function actionArtboardItems(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var ai = pickArtboard(doc, P.artboardIndex);
    if (ai < 0) return { ok: false, error: "工作區域索引超出範圍：" + P.artboardIndex + "（共 " + doc.artboards.length + " 個，0 起算）" };
    var R = doc.artboards[ai].artboardRect;
    var mode = P.mode === "contain" ? "contain" : "intersect";
    var includeLocked = P.includeLocked !== false, includeHidden = P.includeHidden !== false;
    var expand = P.expandGroups === true;
    var limit = Math.max(1, Math.min(2000, Number(P.limit) || 200));
    var MAX_SCAN = 20000;

    var items = [], st = { scanned: 0, matched: 0, skippedLocked: 0, skippedHidden: 0, truncatedScan: false };

    function consider(it, layerPath, lLocked, lHidden, parentGroup) {
      if (st.scanned >= MAX_SCAN) { st.truncatedScan = true; return false; }
      st.scanned++;
      var b;
      try { b = itemBounds(it); } catch (e) { return true; }
      if (!hitTest(b, R, mode)) return true;
      var lk = lLocked, hd = lHidden;
      try { lk = lk || it.locked; } catch (e) {}
      try { hd = hd || it.hidden; } catch (e) {}
      if (lk && !includeLocked) { st.skippedLocked++; return true; }
      if (hd && !includeHidden) { st.skippedHidden++; return true; }
      st.matched++;
      if (items.length < limit) items.push(itemEntry(it, b, R, layerPath, lLocked, lHidden, parentGroup));
      return true;
    }

    function walkLayer(L, parentPath, pLocked, pHidden) {
      var path = parentPath ? parentPath + "/" + L.name : L.name;
      var lLocked = pLocked || L.locked, lHidden = pHidden || !L.visible;
      var pi = L.pageItems, n = pi.length;           // 只含這層的最上層物件（不含群組內、不含子圖層）
      for (var i = 0; i < n; i++) {
        var it = pi[i];
        if (expand && it.typename === "GroupItem") {
          // 群組本身不列，改列它的直接子物件（只展開一層）
          var gb;
          try { gb = itemBounds(it); } catch (e) { continue; }
          if (!hitTest(gb, R, "intersect")) { st.scanned++; continue; }
          var gLocked = lLocked, gHidden = lHidden;
          try { gLocked = gLocked || it.locked; gHidden = gHidden || it.hidden; } catch (e) {}
          var gName = null;
          try { gName = it.name || "(未命名群組)"; } catch (e) {}
          var ch = it.pageItems;
          for (var k = 0; k < ch.length; k++) if (consider(ch[k], path, gLocked, gHidden, gName) === false) return false;
        } else if (consider(it, path, lLocked, lHidden) === false) return false;
      }
      for (var j = 0; j < L.layers.length; j++) if (walkLayer(L.layers[j], path, lLocked, lHidden) === false) return false;
      return true;
    }

    for (var l = 0; l < doc.layers.length; l++) if (walkLayer(doc.layers[l], "", false, false) === false) break;

    var out = {
      ok: true,
      artboardIndex: ai,
      artboardName: doc.artboards[ai].name,
      artboardMM: { w: round2((R[2] - R[0]) / MM2PT), h: round2((R[1] - R[3]) / MM2PT) },
      mode: mode,
      expandGroups: expand,
      total: st.matched,
      returned: items.length,
      scanned: st.scanned,
      items: items
    };
    if (st.matched > items.length) out.omitted = "另有 " + (st.matched - items.length) + " 個未列出（limit=" + limit + "）";
    if (st.skippedLocked) out.skippedLocked = st.skippedLocked;
    if (st.skippedHidden) out.skippedHidden = st.skippedHidden;
    if (st.truncatedScan) out.warning = "物件超過 " + MAX_SCAN + " 個，只掃了前面這些；結果可能不完整";
    return out;
  }

  // ---------- 印前檢查（check_document，唯讀）----------
  // 只讀不改：不碰選取、不切工作區域、不設任何屬性。沿著圖層樹走一次（含子圖層、群組），
  // 每類只留前 limit 筆、其餘只計數。連結圖只收集事實，分類在 node 端做（要用 sips 讀連結檔的色彩空間）。
  // 隱藏或「不列印」圖層／物件不做色彩、筆畫、疊印、出血檢查（印不出來），但會算進「隱藏／鎖定」與特別色用量。

  var CHECK_CATS = ["color", "text", "links", "bleed", "stroke", "overprint", "clutter"];

  function noColor(c) { return !c || c.typename === "NoColor"; }

  // CMYK 文件裡的 RGB：RGBColor、以 RGB 定義的整體印刷色、漸層色標裡有 RGB。
  // 特別色以 RGB 定義是另一回事（自己一個版），不算在這裡，會在特別色清單的 model 看到。
  function colorIsRGB(c) {
    if (noColor(c)) return false;
    switch (c.typename) {
      case "RGBColor": return true;
      case "SpotColor":
        try { return spotKind(c.spot) === "整體印刷色" && c.spot.color.typename === "RGBColor"; } catch (e) { return false; }
      case "GradientColor":
        try {
          var gs = c.gradient.gradientStops;
          for (var i = 0; i < gs.length; i++) if (colorIsRGB(gs[i].color)) return true;
        } catch (e) {}
        return false;
    }
    return false;
  }

  // 白色（會被疊印吃掉、印不出來的那種）：C0M0Y0K0、灰階 0、RGB 白、色值×濃度後是白的整體印刷色。
  // 特別色（白墨、MATTE、燙金…）本來就該疊印，不算白色。
  function isWhiteColor(c) {
    if (noColor(c)) return false;
    var t = 1, v = c;
    if (c.typename === "SpotColor") {
      try { if (spotKind(c.spot) !== "整體印刷色") return false; v = c.spot.color; t = (c.tint === undefined ? 100 : c.tint) / 100; }
      catch (e) { return false; }
    }
    switch (v.typename) {
      case "CMYKColor": return v.cyan * t < 0.5 && v.magenta * t < 0.5 && v.yellow * t < 0.5 && v.black * t < 0.5;
      case "GrayColor": return v.gray * t < 0.5;
      case "RGBColor": return 255 - (255 - v.red) * t > 254.5 && 255 - (255 - v.green) * t > 254.5 && 255 - (255 - v.blue) * t > 254.5;
    }
    return false;
  }

  function colorLabel(c) {
    if (noColor(c)) return null;
    switch (c.typename) {
      case "SpotColor":
        var s = "";
        try { s = (spotKind(c.spot) === "特別色" ? "特別色 " : "整體色 ") + c.spot.name; } catch (e) { s = "特別色"; }
        if (c.tint !== undefined && c.tint !== 100) s += " " + Math.round(c.tint) + "%";
        return s;
      case "GradientColor": return "漸層";
      case "PatternColor": return "圖樣";
      case "CMYKColor": var v = colorValues(c); return "CMYK " + v.c + "/" + v.m + "/" + v.y + "/" + v.k;
      case "RGBColor": var w = colorValues(c); return "RGB " + w.r + "/" + w.g + "/" + w.b;
      case "GrayColor": return "灰階 " + colorValues(c).gray;
    }
    return c.typename;
  }

  function actionCheck(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument;
    var t0 = new Date().getTime();

    var only = (P.only && P.only.length) ? P.only : CHECK_CATS;
    function on(c) { for (var i = 0; i < only.length; i++) if (only[i] === c) return true; return false; }
    var LIMIT = Math.max(1, Math.min(200, Math.round(Number(P.limit) || 10)));
    var bleedMM = (P.bleed === undefined || P.bleed === null) ? 3 : Number(P.bleed);
    var bleedPt = bleedMM > 0 ? bleedMM * MM2PT : 0;
    // 1.2.1：出血預設只報「貼齊裁切線（±0.1mm）卻沒延伸出去」；超出但不到 bleed 的（shortBleed）要 bleedStrict:true 才報
    var bleedStrict = P.bleedStrict === true;
    var minStroke = (P.minStroke === undefined || P.minStroke === null) ? 0.25 : Number(P.minStroke);
    var MAX_VISIT = Math.max(100, Number(P.maxItems) || 50000);
    var TIME_LIMIT = Math.max(1000, Number(P.timeLimitMs) || 90000);
    var LINK_CAP = 2000;
    var EDGE = 0.1 * MM2PT;                 // 「貼齊裁切線」的容許值
    var isCMYK = enumName(doc.documentColorSpace, "DocumentColorSpace.") === "CMYK";

    // 事後比對用：檢查不可改到這些
    var savedBefore = doc.saved, abBefore = doc.artboards.getActiveArtboardIndex(), selBefore = -1;
    try { selBefore = doc.selection.length; } catch (e) {}

    var report = {};
    function add(name, level, make) {
      var k = report[name];
      if (!k) k = report[name] = { level: level, count: 0, items: [] };
      k.count++;
      if (k.items.length < LIMIT) { try { k.items.push(make()); } catch (e) { k.items.push({ error: String(e) }); } }
    }

    // ---- 工作區域索引（多的時候用空間格，不必每個物件都跟全部工作區域比）----
    var ABS = [], nAB = doc.artboards.length;
    for (var a = 0; a < nAB; a++) ABS.push({ name: doc.artboards[a].name, R: doc.artboards[a].artboardRect });
    var GRID = nAB > 32 ? 2000 : 0, cells = {};
    function eachCell(b, fn) {
      var x0 = Math.floor(b[0] / GRID), x1 = Math.floor(b[2] / GRID), y0 = Math.floor(b[3] / GRID), y1 = Math.floor(b[1] / GRID);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return false;
      for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) fn("c" + x + "_" + y);
      return true;
    }
    if (GRID) for (var g = 0; g < nAB; g++) {
      (function (idx) { eachCell(ABS[idx].R, function (k) { (cells[k] = cells[k] || []).push(idx); }); })(g);
    }
    function abHits(b) {
      var out = [], i;
      if (!b) return out;
      if (GRID) {
        var seen = {}, cand = [];
        var fine = eachCell(b, function (k) {
          var c = cells[k];
          if (c) for (var j = 0; j < c.length; j++) if (!seen[c[j]]) { seen[c[j]] = 1; cand.push(c[j]); }
        });
        if (fine) {
          cand.sort(function (x, y) { return x - y; });
          for (i = 0; i < cand.length; i++) if (hitTest(b, ABS[cand[i]].R, "intersect")) out.push(cand[i]);
          return out;
        }
      }
      for (i = 0; i < nAB; i++) if (hitTest(b, ABS[i].R, "intersect")) out.push(i);
      return out;
    }

    // 清單裡的一筆：沿用 get_artboard_items 的欄位（type／name／layer／uuid／x,y,w,h mm），加上工作區域名稱
    function entry(it, b, abIdx, ctx, hid, lck, extra) {
      var idx = abIdx;
      if (idx === undefined || idx === null) { var h = abHits(b); idx = h.length ? h[0] : -1; }
      var R = idx >= 0 ? ABS[idx].R : (nAB ? ABS[0].R : [0, 0, 0, 0]);
      var e = itemEntry(it, b || [0, 0, 0, 0], R, ctx.path, lck, hid);
      e.artboard = idx >= 0 ? ABS[idx].name : null;
      if (idx < 0) e.positionFrom = "第 1 個工作區域左上角（物件不在任何工作區域上）";
      if (!e.locked) delete e.locked;
      if (!e.hidden) delete e.hidden;
      if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) e[k] = extra[k];
      return e;
    }
    function boundsOf(it) { try { return itemBounds(it); } catch (e) { return null; } }

    // ---- 走訪 ----
    var st = { visited: 0, truncated: null, notChecked: {} };
    var spotUse = {}, layerStats = [], hiddenObjects = 0, lockedObjects = 0;
    var liveByAb = [], liveOff = 0, links = [], linkOverflow = 0;
    for (var z = 0; z < nAB; z++) liveByAb.push(0);

    function timeUp() {
      if (st.visited >= MAX_VISIT) { st.truncated = "物件超過 " + MAX_VISIT + " 個，後面的沒有檢查"; return true; }
      if ((st.visited & 255) === 0 && new Date().getTime() - t0 > TIME_LIMIT) {
        st.truncated = "超過時間上限 " + Math.round(TIME_LIMIT / 1000) + " 秒，後面的沒有檢查"; return true;
      }
      return false;
    }

    function countSpots(c) {
      if (noColor(c)) return;
      try {
        if (c.typename === "SpotColor") {
          if (spotKind(c.spot) === "特別色") { var k = "$" + c.spot.name; spotUse[k] = (spotUse[k] || 0) + 1; }
        } else if (c.typename === "GradientColor") {
          var gs = c.gradient.gradientStops;
          for (var i = 0; i < gs.length; i++) countSpots(gs[i].color);
        }
      } catch (e) {}
    }

    function paint(owner, ctx, hid, lck, prints, fc, sc, sw, fo, so) {
      if (on("color")) { countSpots(fc); countSpots(sc); }
      if (!prints) return;
      if (isCMYK && on("color")) {
        var where = [];
        if (colorIsRGB(fc)) where.push("填色");
        if (colorIsRGB(sc)) where.push("筆畫");
        if (where.length) add("rgbObjects", "error", function () {
          return entry(owner, boundsOf(owner), null, ctx, hid, lck, { where: where.join("、"), fill: colorLabel(fc), stroke: colorLabel(sc) });
        });
      }
      if (sc && on("stroke") && sw < minStroke) add("thinStroke", "warn", function () {
        return entry(owner, boundsOf(owner), null, ctx, hid, lck, { strokePt: Math.round(sw * 1000) / 1000, stroke: colorLabel(sc) });
      });
      if (on("overprint") && (fo || so)) {
        var white = (fo && isWhiteColor(fc)) || (so && isWhiteColor(sc));
        add(white ? "whiteOverprint" : "overprint", white ? "error" : "info", function () {
          var x = { overprint: (fo ? "填色" : "") + (fo && so ? "、" : "") + (so ? "筆畫" : "") };
          if (fo) x.fill = colorLabel(fc);
          if (so) x.stroke = colorLabel(sc);
          return entry(owner, boundsOf(owner), null, ctx, hid, lck, x);
        });
      }
    }

    // 路徑或複合路徑（複合路徑的顏色在第一條子路徑上）
    function pathPaint(owner, src, ctx, hid, lck, prints) {
      var fc = null, sc = null, sw = 0, fo = false, so = false;
      try { if (src.filled) fc = src.fillColor; } catch (e) {}
      try { if (src.stroked) { sc = src.strokeColor; sw = src.strokeWidth; } } catch (e) {}
      if (noColor(fc)) fc = null;
      if (noColor(sc)) sc = null;
      if (fc) { try { fo = src.fillOverprint; } catch (e) {} }
      if (sc) { try { so = src.strokeOverprint; } catch (e) {} }
      paint(owner, ctx, hid, lck, prints, fc, sc, sw, fo, so);
    }

    // 文字：只讀整框的字元屬性（一框混色時 Illustrator 回的是其中一種），不逐字讀，大文件才不會慢
    function textCheck(tf, ctx, hid, lck, prints) {
      var s = "";
      try { s = String(tf.contents); } catch (e) {}
      var b = boundsOf(tf);
      if (s.replace(/[\s　\u0003﻿]+/g, "") === "") {
        if (on("clutter")) add("emptyText", "warn", function () { return entry(tf, b, null, ctx, hid, lck, { chars: s.length }); });
        return;
      }
      if (on("text")) {
        var h = abHits(b);
        if (h.length) liveByAb[h[0]]++; else liveOff++;
        add("liveText", "info", function () { return entry(tf, b, h.length ? h[0] : -1, ctx, hid, lck); });
      }
      if (!(on("color") || on("stroke") || on("overprint"))) return;
      var ca;
      try { ca = tf.textRange.characterAttributes; } catch (e) { return; }
      var fc = null, sc = null, sw = 0, fo = false, so = false;
      try { fc = ca.fillColor; } catch (e) {}
      try { sc = ca.strokeColor; sw = ca.strokeWeight; } catch (e) {}
      if (noColor(fc)) fc = null;
      if (noColor(sc)) sc = null;
      if (fc) { try { fo = ca.overprintFill; } catch (e) {} }
      if (sc) { try { so = ca.overprintStroke; } catch (e) {} }
      paint(tf, ctx, hid, lck, prints, fc, sc, sw, fo, so);
    }

    function linkFact(it, tn, ctx, hid, lck, prints) {
      if (links.length >= LINK_CAP) { linkOverflow++; return; }
      var e = tn === "PlacedItem" ? placedEntry(it) : rasterEntry(it);
      var b = boundsOf(it), h = abHits(b), idx = h.length ? h[0] : -1;
      var R = idx >= 0 ? ABS[idx].R : (nAB ? ABS[0].R : [0, 0, 0, 0]);
      e.artboard = idx >= 0 ? ABS[idx].name : null;
      e.layer = ctx.path;
      e.prints = prints;
      try { e.uuid = it.uuid; } catch (x) {}
      if (b) {
        e.x = round2((b[0] - R[0]) / MM2PT); e.y = round2((R[1] - b[1]) / MM2PT);
        e.w = round2((b[2] - b[0]) / MM2PT); e.h = round2((b[1] - b[3]) / MM2PT);
      }
      if (hid) e.hidden = true;
      if (lck) e.locked = true;
      links.push(e);
    }

    // 點狀文字貼邊不算出血問題（文字不會做出血；1.2.1 起不報）
    function isPointText(it, tn) {
      if (tn !== "TextFrame") return false;
      try { return it.kind === TextType.POINTTEXT; } catch (e) { return false; }
    }

    function bleedCheck(it, vb, hits, ctx, hid, lck) {
      var tol = 0.05 * MM2PT;
      for (var i = 0; i < hits.length; i++) {
        var R = ABS[hits[i]].R;
        // 每邊超出裁切線多少（pt，往外為正）
        var sides = [["上", vb[1] - R[1]], ["下", R[3] - vb[3]], ["左", R[0] - vb[0]], ["右", vb[2] - R[2]]];
        var flush = [], shortSides = [];
        for (var s = 0; s < 4; s++) {
          var o = sides[s][1];
          if (o < -EDGE || o >= bleedPt - tol) continue;     // 離邊緣有距離（不是滿版元素），或出血夠
          if (o <= EDGE) flush.push(sides[s][0]);
          else if (bleedStrict) shortSides.push(sides[s][0] + " " + round2(o / MM2PT) + "mm");
        }
        if (flush.length || shortSides.length) {
          (function (abIdx, fl, sh) {
            add("bleed", "warn", function () {
              var x = {};
              if (fl.length) x.flushEdges = fl.join("");
              if (sh.length) x.shortBleed = sh.join("、");
              return entry(it, vb, abIdx, ctx, hid, lck, x);
            });
          })(hits[i], flush, shortSides);
        }
      }
    }

    function visit(it, ctx, top) {
      if (timeUp()) return false;
      st.visited++;
      ctx.ls.objects++;
      var tn;
      try { tn = it.typename; } catch (e) { return true; }
      var ownH = false, ownL = false;
      try { ownH = it.hidden; } catch (e) {}
      try { ownL = it.locked; } catch (e) {}
      if (ownH && !ctx.hidden) hiddenObjects++;
      if (ownL && !ctx.locked) lockedObjects++;
      var hid = ctx.hidden || ownH, lck = ctx.locked || ownL;
      var prints = !hid && !ctx.noPrint;
      if (tn === "PathItem") { var gd = false; try { gd = it.guides; } catch (e) {} if (gd) return true; }

      if (top && (on("clutter") || (on("bleed") && bleedPt > 0))) {
        var vb = null;
        try { vb = itemBounds(it, true); } catch (e) {}
        if (vb) {
          var hits = abHits(vb);
          if (!hits.length) {
            if (on("clutter")) add("offArtboard", "info", function () { return entry(it, vb, -1, ctx, hid, lck); });
          } else if (prints && bleedPt > 0 && on("bleed") && ctx.path !== "出血參考" && !isPointText(it, tn)) {
            bleedCheck(it, vb, hits, ctx, hid, lck);
          }
        }
      }

      switch (tn) {
        case "GroupItem":
          var sub = { path: ctx.path, hidden: hid, locked: lck, noPrint: ctx.noPrint, ls: ctx.ls };
          var gp = it.pageItems, ng = gp.length;
          for (var k = 0; k < ng; k++) if (!visit(gp[k], sub, false)) return false;
          break;
        case "CompoundPathItem":
          var first = null;
          try { if (it.pathItems.length) first = it.pathItems[0]; } catch (e) {}
          var clipC = false;
          try { clipC = first && first.clipping; } catch (e) {}
          if (first && !clipC) pathPaint(it, first, ctx, hid, lck, prints);
          break;
        case "PathItem":
          if (on("clutter")) {
            var np = 0;
            try { np = it.pathPoints.length; } catch (e) {}
            if (np === 1) add("strayPoints", "warn", function () { return entry(it, boundsOf(it), null, ctx, hid, lck); });
          }
          var clip = false;
          try { clip = it.clipping; } catch (e) {}
          if (!clip) pathPaint(it, it, ctx, hid, lck, prints);
          break;
        case "TextFrame":
          textCheck(it, ctx, hid, lck, prints);
          break;
        case "PlacedItem":
        case "RasterItem":
          if (on("links") || on("color")) linkFact(it, tn, ctx, hid, lck, prints);
          break;
        default:
          st.notChecked[tn] = (st.notChecked[tn] || 0) + 1;   // 符號、外掛物件（即時效果）、網格、圖表…
      }
      return true;
    }

    function walkLayer(L, parentPath, pH, pL, pNP) {
      var path = parentPath ? parentPath + "/" + L.name : L.name;
      var printable = true;
      try { printable = L.printable !== false; } catch (e) {}
      var hidden = pH || !L.visible, locked = pL || L.locked, noPrint = pNP || !printable;
      var ls = { layer: path, hidden: hidden, locked: locked, printable: !noPrint, objects: 0 };
      layerStats.push(ls);
      var ctx = { path: path, hidden: hidden, locked: locked, noPrint: noPrint, ls: ls };
      var pi = L.pageItems, n = pi.length;
      for (var i = 0; i < n; i++) if (!visit(pi[i], ctx, true)) return false;
      for (var j = 0; j < L.layers.length; j++) if (walkLayer(L.layers[j], path, hidden, locked, noPrint) === false) return false;
      return true;
    }
    for (var l = 0; l < doc.layers.length; l++) if (walkLayer(doc.layers[l], "", false, false, false) === false) break;

    // ---- 文件層級的項目 ----
    if (on("color")) {
      if (!isCMYK) {
        report.rgbDocument = { level: "warn", count: 1, items: [{
          message: "這是 RGB 文件。要交印的話，先在「檔案 → 文件色彩模式」轉成 CMYK 並檢查顏色（轉色會改變顏色；RGB 裡的 K100 轉過去會變四色黑）。只做螢幕用途可忽略。"
        }] };
      }
      var SP = doc.spots, spots = [], unused = [];
      for (var t = 0; t < SP.length; t++) {
        var sp = SP[t], kd;
        try { kd = spotKind(sp); } catch (e) { continue; }
        if (kd !== "特別色") continue;
        var se = { name: sp.name, model: enumName(sp.spotKind, "SpotColorKind.").replace("SPOT", ""), values: colorValues(sp.color), uses: spotUse["$" + sp.name] || 0 };
        spots.push(se);
        if (!se.uses) unused.push(se);
      }
      if (spots.length) report.spots = { level: "info", count: spots.length, items: spots.slice(0, LIMIT),
                       note: "uses＝填色／筆畫／漸層色標用到它的物件數（含隱藏物件；符號、筆刷、圖樣、效果、置入檔裡的不算）" };
      if (unused.length) report.unusedSpots = { level: "info", count: unused.length, items: unused.slice(0, LIMIT),
                       note: "文件裡沒有物件直接用到；可能用在符號、筆刷、圖樣或置入的檔案裡，刪之前先確認" };
    }
    if (on("text") && report.liveText) {
      var by = [];
      for (var q = 0; q < nAB; q++) if (liveByAb[q]) by.push({ index: q, artboard: ABS[q].name, frames: liveByAb[q] });
      if (liveOff) by.push({ index: null, artboard: null, frames: liveOff, note: "不在工作區域上" });
      report.liveText.byArtboard = by.slice(0, 200);
      report.liveText.note = "未轉外框的文字框，只列出不判對錯：使用者的流程是封面等特定檔才轉外框（而且在複本上轉），內頁不轉";
    }
    if (on("clutter")) {
      var hl = 0, ll = 0, np2 = 0, lst = [];
      for (var r = 0; r < layerStats.length; r++) {
        var x = layerStats[r];
        if (!x.objects || !(x.hidden || x.locked || !x.printable)) continue;
        if (x.hidden) hl += x.objects;
        if (x.locked) ll += x.objects;
        if (!x.printable) np2 += x.objects;
        lst.push(x);
      }
      if (lst.length || hiddenObjects || lockedObjects) {
        report.hiddenLocked = { level: "info", count: hl + ll + hiddenObjects + lockedObjects,
          hiddenLayerObjects: hl, lockedLayerObjects: ll, nonPrintingLayerObjects: np2,
          hiddenObjects: hiddenObjects, lockedObjects: lockedObjects, items: lst.slice(0, LIMIT),
          note: "items 是有物件的隱藏／鎖定／不列印圖層（objects 含群組內的物件）；hiddenObjects／lockedObjects 是在可見、未鎖定圖層裡自己被隱藏／鎖定的物件" };
      }
    }

    var out = {
      ok: true,
      doc: { name: doc.name, fullName: savedPath(doc), colorSpace: isCMYK ? "CMYK" : "RGB", artboards: nAB, layers: countLayers(doc.layers) },
      params: { only: only, limit: LIMIT, bleed: bleedMM, bleedStrict: bleedStrict, minStroke: minStroke },
      report: report,
      scan: { visited: st.visited, notChecked: st.notChecked }
    };
    if (st.truncated) out.scan.truncated = st.truncated;
    if (on("links") || on("color")) {
      out.links = { items: links };
      if (linkOverflow) out.links.overflow = linkOverflow;
      var anyMissing = false;
      for (var m = 0; m < links.length; m++) if (links[m].missing) { anyMissing = true; break; }
      if (anyMissing) { var mp = manifestPaths(doc); if (mp) out.links.manifestPaths = mp; }
    }
    var selAfter = -1;
    try { selAfter = doc.selection.length; } catch (e) {}
    out.state = { savedBefore: savedBefore, savedAfter: doc.saved,
                  unchanged: savedBefore === doc.saved && abBefore === doc.artboards.getActiveArtboardIndex() && selBefore === selAfter };
    out.scan.ms = new Date().getTime() - t0;
    return out;
  }

  // ---------- 執行外部指令碼（run_script）----------
  // node 端已把 .jsx 讀成字串（UTF-8、去掉 BOM、#target 行改成註解）放進 payload，
  // payload 的非 ASCII 全是 \uXXXX，所以不經 $.evalFile、檔案有沒有 BOM 都不會亂碼。
  // eval 放在獨立的函式裡：指令碼頂層的 var／function 落在這個函式範圍，
  // 不會蓋掉引擎的 J 等函式，也不會殘留在 $.global（Illustrator 的 $.global 會留到關閉程式）。
  function evalUserScript(__aibPrelude, __aibSource) {
    if (__aibPrelude) eval(__aibPrelude);
    return eval(__aibSource);
  }

  function actionScript(P) {
    var g = P.configGlobal || null, prev;
    // 設定物件放在指令碼約定的全域變數（例如 $.global.GRID_CONFIG），結束後一定還原：
    // grid-guides／GlyphParts 不會自己清，留著的話使用者下次從選單執行會直接跳過對話框
    if (g) { prev = $.global[g]; $.global[g] = P.config === undefined ? {} : P.config; }
    var t0 = new Date().getTime(), value, err = null;
    try { value = evalUserScript(P.prelude || "", P.source || ""); }
    catch (e) { err = e; }
    finally { if (g) { try { $.global[g] = prev; } catch (x) {} } }
    var out = { ok: !err, ms: new Date().getTime() - t0, configCleared: g ? (typeof $.global[g] === "undefined") : null };
    if (err) { out.error = String(err); out.line = err.line || null; }
    else out.result = (value === undefined || value === null) ? null : String(value);
    try { out.activeDocument = app.documents.length ? { name: app.activeDocument.name, fullName: savedPath(app.activeDocument), saved: app.activeDocument.saved } : null; } catch (x) {}
    return out;
  }

  function actionInfo(P) {
    if (app.documents.length === 0) return { ok: true, hasDocument: false, message: "Illustrator 目前沒有開啟文件" };
    var doc = app.activeDocument;
    // lite：只要工作區域（connection_status 用，最快）
    if (P && P.lite) return { ok: true, hasDocument: true, document: docInfo(doc) };
    var t0 = new Date().getTime();
    var d = actionInfoFull(doc, P || {});
    d.ms = new Date().getTime() - t0;
    return { ok: true, hasDocument: true, documentCount: app.documents.length, document: d };
  }

  function actionCreate(P) {
    var hasDoc = app.documents.length > 0;
    // 預設單位：有給 unit 照給的；沒給看目標文件色彩模式（CMYK → mm、RGB → px）
    var cu = createUnit(P, !hasDoc || P.target === "new_document", hasDoc ? app.activeDocument.documentColorSpace : null);
    var defaults = { unit: cu.unit, nameTemplate: P.nameTemplate };
    var ex = expand(P.items || [], defaults);
    if (ex.list.length === 0) {
      return { ok: false, error: "沒有可建立的工作區域", details: ex.errors, unitUsed: cu.unit, unitSource: cu.source };
    }
    // 回傳的開頭放實際採用的單位與原因（ok 之後），讓 Claude 一眼看到
    function withUnits(u, r) {
      var o = { ok: r.ok };
      for (var k1 in u) if (u.hasOwnProperty(k1)) o[k1] = u[k1];
      for (var k2 in r) if (r.hasOwnProperty(k2) && k2 !== "ok") o[k2] = r[k2];
      return o;
    }

    var created = 0, doc = null, reuseFirst = false;
    var lay = P.layout || {};
    // 間距單位：layout.unit ＞ 最外層 unit（沒給時是上面的預設單位）（gutterUnit 是舊的內部參數名，仍相容）
    lay.gutterUnit = lay.unit || lay.gutterUnit || cu.unit;
    var gapPt = gapToPt(lay.groupGap, lay.gutterUnit, 20);
    // 出血跟著最外層 unit（沒給時是預設單位）
    var bleedUnit = P.bleedUnit || cu.unit;
    var units = { unitUsed: cu.unit, unitSource: cu.source, gapUnit: lay.gutterUnit };
    if (P.bleed) units.bleedUnit = bleedUnit;
    var own = 0;
    for (var ou = 0; ou < (P.items || []).length; ou++) if (P.items[ou].unit && P.items[ou].unit !== cu.unit) own++;
    if (own) units.itemsWithOwnUnit = own;

    // ---- 試算模式：只算不動，先給人看排出來會長怎樣 ----
    if (P.dryRun) {
      var refDoc = hasDoc ? app.activeDocument : null;
      if (refDoc && P.target !== "new_document" && refDoc.artboards.length > 0 && P.originMode !== "absolute") {
        var b0 = stackBelow(refDoc, gapPt);
        lay.originX = b0.x; lay.originY = b0.y;
      }
      var dry = layout(ex.list, lay);
      var preview = [];
      for (var d = 0; d < dry.length; d++) {
        preview.push({
          name: dry[d].name,
          widthMM: pt2mm(dry[d].w),
          heightMM: pt2mm(dry[d].h),
          leftPt: round2(dry[d].rect[0]),
          topPt: round2(dry[d].rect[1])
        });
      }
      return withUnits(units, {
        ok: true,
        dryRun: true,
        willCreate: dry.length,
        existingArtboards: refDoc ? refDoc.artboards.length : 0,
        note: hasDoc
          ? (P.target === "new_document" ? "實際執行時會另開新文件" : "實際執行時會接在現有工作區域下方")
          : "目前沒有開啟文件，實際執行時會新建文件",
        warnings: ex.errors,
        preview: preview
      });
    }

    // ---- 實際建立 ----
    var wantNew = (!hasDoc) || P.target === "new_document";
    if (!hasDoc && P.target === "append") {
      return { ok: false, error: "目前沒有開啟文件，無法附加。請先開啟文件，或改用 target=new_document" };
    }
    if (wantNew) {
      var cs = (String(P.documentColorSpace || "CMYK").toUpperCase() === "RGB")
        ? DocumentColorSpace.RGB : DocumentColorSpace.CMYK;
      doc = app.documents.add(cs, ex.list[0].w, ex.list[0].h);
      reuseFirst = true;                       // 新文件自帶一個工作區域，拿來當第一個
    } else {
      doc = app.activeDocument;
    }

    // 附加到既有文件時，從既有工作區域下方接著排，不會壓到舊的
    if (!reuseFirst && doc.artboards.length > 0 && P.originMode !== "absolute") {
      var base = stackBelow(doc, gapPt);
      lay.originX = base.x;
      lay.originY = base.y;
    }

    var placed = layout(ex.list, lay);

    if (doc.artboards.length + placed.length > 1000) {
      return { ok: false, error: "超過 Illustrator 上限：一份文件最多 1000 個工作區域（現有 " + doc.artboards.length + "，欲新增 " + placed.length + "）" };
    }

    // 既有名稱先納入去重表
    var used = {};
    for (var u = 0; u < doc.artboards.length; u++) used[doc.artboards[u].name] = 1;

    var bleedPt = P.bleed ? toPt(Number(P.bleed), bleedUnit) : 0;
    var bl = null;
    if (bleedPt > 0) bl = bleedLayer(doc);

    for (var i = 0; i < placed.length; i++) {
      var it = placed[i];
      var ab;
      if (reuseFirst && i === 0) {
        ab = doc.artboards[0];
      } else {
        ab = doc.artboards.add(it.rect);
      }
      ab.artboardRect = it.rect;
      var nm = (P.dedupeNames === false) ? it.name : uniqueName(used, it.name);
      ab.name = nm;
      it.finalName = nm;
      created++;
      if (bl) drawBleed(doc, bl, it.rect, bleedPt);
    }

    if (bl) { bl.locked = true; }

    try { doc.artboards.setActiveArtboardIndex(0); } catch (e) {}
    try { app.executeMenuCommand("fitall"); } catch (e) {}

    return withUnits(units, {
      ok: true,
      created: created,
      warnings: ex.errors,
      document: docInfo(doc)
    });
  }

  function actionRename(P) {
    if (app.documents.length === 0) return { ok: false, error: "目前沒有開啟文件" };
    var doc = app.activeDocument, done = [], errs = [];
    var pairs = P.renames || [];
    for (var i = 0; i < pairs.length; i++) {
      var idx = Number(pairs[i].index);
      if (!(idx >= 0 && idx < doc.artboards.length)) { errs.push("索引 " + idx + " 超出範圍"); continue; }
      var nm = cleanName(pairs[i].name);
      if (nm === "") { errs.push("索引 " + idx + " 的新名稱是空的（Illustrator 會改回預設名稱），已跳過"); continue; }
      doc.artboards[idx].name = nm;
      done.push({ index: idx, name: nm });
    }
    return { ok: errs.length === 0, renamed: done, errors: errs, document: docInfo(doc) };
  }

  // ---------- 分派 ----------

  var P = $.global.AI_PAYLOAD || {};
  var result;

  // 對話框鎖死防護：Illustrator 自己的警告（缺字型、連結遺失、存檔確認…）
  // 一跳出來 do javascript 就不會返回。執行期間一律關掉，結束後（含例外）還原。
  // 使用者腳本若自己改了 userInteractionLevel，也一樣會被改回原值。
  var prevUIL = null;
  try { prevUIL = app.userInteractionLevel; } catch (e0) {}
  try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (e1) {}

  try {
    switch (P.action) {
      case "info":   result = actionInfo(P); break;
      case "docState": result = actionDocState(); break;
      case "artboardSize": result = actionArtboardSize(P); break;
      case "snapshot": result = actionSnapshot(P); break;
      case "artboardItems": result = actionArtboardItems(P); break;
      case "check":  result = actionCheck(P); break;
      case "script": result = actionScript(P); break;
      case "create": result = actionCreate(P); break;
      case "rename": result = actionRename(P); break;
      case "cardScan":  result = actionCardScan(P); break;
      case "cardBuild": result = actionCardBuild(P); break;
      case "raw":    result = { ok: true, result: String(eval(P.code)) }; break;
      default:       result = { ok: false, error: "未知的 action：" + P.action };
    }
  } catch (e) {
    result = { ok: false, error: String(e), line: (e.line || null) };
  } finally {
    if (prevUIL !== null) { try { app.userInteractionLevel = prevUIL; } catch (e2) {} }
  }
  return J(result);

})();
