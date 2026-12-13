// Do not navigate to a callback, a lookalike domain or an intermediary.
export function authorizationLink(platform, raw) {
  const allowed = new Map([
    ["x", "https://x.com/i/oauth2/authorize"],
    ["reddit", "https://www.reddit.com/api/v1/authorize"],
    ["youtube", "https://accounts.google.com/o/oauth2/v2/auth"],
  ]);
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.origin + url.pathname !== allowed.get(platform) ||
    !url.searchParams.get("state")
  )
    throw Error("授权地址无效，未离开工作台。");
  return url.href;
}
