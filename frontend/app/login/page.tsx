import { redirect } from "next/navigation";
import { connection } from "next/server";
import { operatorConfig } from "@/lib/operator.mjs";
import { SignIn } from "./sign-in";

export default async function Login() {
  await connection();
  if (operatorConfig().mode !== "private") redirect("/");
  return <SignIn />;
}
