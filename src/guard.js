/*
  guard.js — execute_jsx 的對話框防護（node 端，不需要 Illustrator 就能測）

  alert()／confirm()／prompt()、ScriptUI 視窗、檔案選擇對話框在 Illustrator 裡
  都是「強制回應」的：開出來之後 do javascript 不會返回，整條 osascript 通道
  卡到有人手動按掉為止。userInteractionLevel 擋得住 Illustrator 自己的警告，
  但擋不住腳本主動開的這些，所以只能在送出前先攔。
*/

// 會開出強制回應視窗的呼叫。名稱後面接「(」才算，避免誤判變數名。
const DIALOG_PATTERNS = [
  { re: /\b(alert|confirm|prompt)\s*\(/, label: (m) => `${m[1]}()` },
  { re: /\bnew\s+Window\s*\(/, label: () => "new Window()（ScriptUI 視窗）" },
  { re: /\b(openDialog|saveDialog|selectDialog|openDlg|saveDlg|selectDlg)\s*\(/, label: (m) => `${m[1]}()（檔案選擇對話框）` },
];

/**
 * 把註解換成空白（字串內容保留），讓「// 不要用 alert()」這種註解不會被誤擋。
 * 只是給偵測用的粗略斷詞，不負責正確解析整份 JavaScript。
 */
export function stripComments(code) {
  const s = String(code);
  let out = "";
  let i = 0;
  let quote = null; // 目前所在字串的引號
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < s.length) { out += n; i += 2; continue; }
      if (c === quote || c === "\n") quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += c; i++; continue; }
    if (c === "/" && n === "/") {
      while (i < s.length && s[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  ";
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) { out += s[i] === "\n" ? "\n" : " "; i++; }
      if (i < s.length) { out += "  "; i += 2; }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * 找出程式碼裡會開對話框的呼叫。回傳找到的項目清單（空陣列＝安全）。
 * 字串裡的「alert(」也算：那段字串很可能被 eval 掉，寧可多擋。
 */
export function findDialogCalls(code) {
  const body = stripComments(code);
  const hits = [];
  for (const p of DIALOG_PATTERNS) {
    const re = new RegExp(p.re.source, "g");
    let m;
    while ((m = re.exec(body))) {
      const label = p.label(m);
      if (!hits.includes(label)) hits.push(label);
    }
  }
  return hits;
}

export function dialogCallError(hits) {
  return (
    `程式碼含會開對話框的呼叫：${hits.join("、")}。` +
    "這類視窗在 Illustrator 裡是強制回應的，開出來之後整條通道會鎖死，直到有人手動關掉，" +
    "所以已拒絕執行（沒有送進 Illustrator）。要傳訊息請改用回傳值（程式碼最後一個運算式）。"
  );
}
