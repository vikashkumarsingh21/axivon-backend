import type { Request } from "express";
import { getAppReleaseConfig } from "@/features/app-mode/release";

export async function GET(_req: Request) {
  const releaseInfo = await getAppReleaseConfig();

  const responsePayload = {
    appName: "AxivonTech",
    packageName: "com.axivon.app",
    version: releaseInfo.latestVersion || "1.0.1",
    latestVersion: releaseInfo.latestVersion || "1.0.1",
    minVersion: releaseInfo.minVersion || "1.0.0",
    versionCode: 101,
    releaseDate: releaseInfo.updatedAt
      ? releaseInfo.updatedAt.slice(0, 10)
      : "2026-11-05",
    apkUrl: releaseInfo.apkUrl || "/downloads/axivon-app.apk",
    downloadUrl: releaseInfo.apkUrl || "/downloads/axivon-app.apk",
    apkSizeBytes: Math.round((releaseInfo.sizeMb || 5.1) * 1024 * 1024),
    sizeMb: releaseInfo.sizeMb || 5.1,
    sha256: releaseInfo.sha256,
    mandatoryUpdate: false,
    forceUpdate: false,
    popupEnabled: releaseInfo.popupEnabled !== false,
    enabled: releaseInfo.enabled !== false,
    releaseNotes: [
      "Complete enterprise light mobile UI/UX redesign",
      "Role-tailored dashboards for Admin, Executive, Employee, Broker, and Manager",
      "Biometric authentication support with native platform credentials",
      "Offline network awareness and pull-to-refresh synchronization",
      "Hardware back-button lifecycle navigation",
    ],
  };

  return Response.json(
    {
      success: true,
      data: responsePayload,
      ...responsePayload,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    },
  );
}
