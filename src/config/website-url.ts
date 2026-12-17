export function getAppUrl() {
  return (process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in").replace(/\/+$/, "");
}

export function websiteUrl(hostname: string) {
  if (hostname === "localhost" || hostname === "127.0.0.1") return "http://localhost:3000";
  return getAppUrl();
}
