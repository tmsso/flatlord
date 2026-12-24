import type { SupabaseClient } from "@supabase/supabase-js";

const TTL_SECONDS = 600;

/**
 * Short-lived URLs for private files. A failure is logged, not thrown, unlike
 * page queries (B-11): the page is still useful without a thumbnail or a
 * download link, and every caller already renders a missing URL.
 */
export async function signUrls(supabase: SupabaseClient, bucket: string, paths: string[]) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrls(paths, TTL_SECONDS);
  if (error) console.error(`[signUrls] ${bucket}: ${paths.length} file(s) failed`, error.message);
  return { data: data ?? [] };
}
