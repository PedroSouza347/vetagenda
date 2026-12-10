import { createBrowserClient } from "@supabase/ssr";

/** Browser client, used only for sign-in on the dashboard login page. */
export function supabaseBrowser() {
  return createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
}
