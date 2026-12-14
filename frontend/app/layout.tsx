import "./globals.css";
import Shell from "@/components/shell";
export const metadata = { title: "OmniMedia · 矩阵工作台" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
