import Link from "next/link";
import { ArrowRight, Radio, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isPublicWorkspace } from "@/lib/public-workspace.mjs";
import Overview from "./private-overview";

export default function Home() {
  if (!isPublicWorkspace()) return <Overview />;
  return (
    <section className="panel relative overflow-hidden p-6 sm:p-10">
      <div className="mb-7 inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
        <Radio size={15} /> 公开版现已可用
      </div>
      <h1 className="max-w-2xl text-[32px] font-bold leading-tight tracking-tight sm:text-[44px]">今天，有什么值得做成选题？</h1>
      <p className="mb-7 mt-4 max-w-xl text-[15px] leading-7 text-slate-600">在选题雷达浏览来自公开订阅源的科技资讯、开发者讨论与产品更新。无需登录，点开即可阅读原文。</p>
      <Button asChild><Link href="/radar">打开公开选题雷达 <ArrowRight /></Link></Button>
      <p className="mt-8 flex items-start gap-2 text-sm leading-6 text-slate-500"><ShieldCheck size={17} className="mt-0.5 shrink-0" /> 账号、保存、创作和排期属于私有工作台，不在此公开。</p>
    </section>
  );
}
