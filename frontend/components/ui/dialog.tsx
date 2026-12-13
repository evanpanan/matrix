"use client";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;
export const DialogClose = DialogPrimitive.Close;
export function DialogContent({
  children,
  className,
  side = "center",
  locked = false,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  side?: "center" | "left" | "right";
  locked?: boolean;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fade-in fixed inset-0 z-40 bg-slate-950/30 backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        {...props}
        className={cn(
          "fixed z-50 bg-white shadow-2xl focus:outline-none focus:ring-0",
          side === "center"
            ? "fade-in left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-2xl p-6"
            : side === "left"
              ? "fade-in inset-y-0 left-0 flex w-[min(84vw,270px)] flex-col"
              : "sheet-in inset-y-0 right-0 flex w-full max-w-xl flex-col",
          className,
        )}
      >
        {children}
        <DialogPrimitive.Close asChild>
          <Button
            aria-label="关闭窗口"
            variant="ghost"
            size="icon"
            className="absolute right-3 top-3"
            disabled={locked}
          >
            <X />
          </Button>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
