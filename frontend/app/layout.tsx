import { connection } from "next/server";
import type { Metadata } from "next";
import "./globals.css";
import { Shell } from "@/components/shell";
import { isPublicWorkspace } from "@/lib/public-workspace.mjs";
export const metadata: Metadata = {
  title: "OmniMedia · 矩阵工作台",
  description: "集中管理账号、内容与 AI 模型。",
  icons: { icon: "/mark.svg" },
  robots: { index: false, follow: false },
};
export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  return (
    <html lang="zh-CN">
      <body>
        <Shell privateMode={!!process.env.OPERATOR_ORIGIN} publicMode={isPublicWorkspace()}>{children}</Shell>
      </body>
    </html>
  );
}
