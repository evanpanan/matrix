// Keep this fixed style in sync with backend/app/wechat_article.py. The title
// belongs in a separate WeChat field, not in the clipboard's body fragment.
const bodyStyle =
  "margin:0;color:#263448;font-size:16px;line-height:1.85;" +
  "letter-spacing:.035em;white-space:pre-wrap;overflow-wrap:anywhere;" +
  "word-break:break-word;text-align:left";

/** @param {string} body */
export function articleFragment(body) {
  if (typeof body !== "string") throw new TypeError("审核稿正文不可用。");
  const escaped = body
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;")
    .replace(/\r\n?|\n/g, "<br>");
  return '<p style="' + bodyStyle + '">' + escaped + "</p>";
}

/**
 * Call directly from the operator's click handler, passing a fresh, version-
 * checked body promise. WebKit requires write() during the user gesture.
 * Rejection must NOT result in copying a cached draft.
 * @param {string | Promise<string>} body
 * @returns {Promise<void>}
 */
export async function copyArticle(body) {
  const approved = Promise.resolve(body).then((value) => {
    if (typeof value !== "string" || !value.trim())
      throw new TypeError("审核稿正文不可用。");
    return value;
  });
  const html = approved.then(
    (value) => new Blob([articleFragment(value)], { type: "text/html" }),
  );
  const plain = approved.then(
    (value) => new Blob([value], { type: "text/plain" }),
  );
  // A browser may reject write() before consuming either representation.
  // Mark both promises handled, while still surfacing a failed recheck.
  const checked = Promise.all([html, plain]);
  checked.catch(() => {});
  try {
    if (!globalThis.navigator?.clipboard?.write || !globalThis.ClipboardItem)
      throw Error("请复制纯文本或下载交接包。");
    const item = new ClipboardItem({ "text/html": html, "text/plain": plain });
    await navigator.clipboard.write([item]);
  } finally {
    await checked;
  }
}
