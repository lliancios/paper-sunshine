/**
 * Cloud drive share links point at a viewer page, not at the file. Google
 * Drive ("/file/d/<id>/view", "open?id=", "uc?id=") has a documented direct
 * download address for files shared with "anyone with the link".
 * FETCH_PDF_DRIVE_BASE replaces Google's host in tests.
 */
export function directUrl(target: URL): URL {
  if (/(^|\.)drive\.google\.com$/.test(target.hostname) || target.hostname === "drive.usercontent.google.com") {
    const id = target.pathname.match(/\/file\/d\/([\w-]{10,})/)?.[1] ?? target.searchParams.get("id");
    if (id && /^[\w-]{10,}$/.test(id)) {
      const base = process.env.FETCH_PDF_DRIVE_BASE || "https://drive.usercontent.google.com";
      return new URL(`${base}/download?id=${id}&export=download&confirm=t`);
    }
  }
  // Dropbox: "?dl=0" shows a page, "?dl=1" sends the file.
  if (/(^|\.)dropbox\.com$/.test(target.hostname) && target.searchParams.has("dl")) {
    const u = new URL(target);
    u.searchParams.set("dl", "1");
    return u;
  }
  return target;
}
