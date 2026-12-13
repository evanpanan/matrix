import type { Config } from "tailwindcss";
const config: Config = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "#F8FAFC",
        foreground: "#0F172A",
        border: "#E2E8F0",
        card: "#FFFFFF",
        primary: { DEFAULT: "#10B981", foreground: "#022C22" },
        muted: { DEFAULT: "#F1F5F9", foreground: "#526177" },
        destructive: { DEFAULT: "#BE123C", foreground: "#FFFFFF" },
      },
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "PingFang SC",
          "Microsoft YaHei",
          "Noto Sans CJK SC",
          "sans-serif",
        ],
      },
      boxShadow: { card: "0 1px 2px 0 rgb(15 23 42 / 0.025)" },
    },
  },
  plugins: [],
};
export default config;
