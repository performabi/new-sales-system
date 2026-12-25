import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type AnySchemaClient = SupabaseClient<any, any, any>;

let client: AnySchemaClient | null = null;

/** One shared login for the whole app. Pass a company's schema to read its tables. */
export function getSupabaseClient(schema?: string): AnySchemaClient {
  if (!client) {
    const url = import.meta.env.VITE_SUPABASE_URL ?? '';
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';
    if (!url || !anonKey) throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Check your .env file.');
    client = createClient(url, anonKey);
  }
  return schema ? (client.schema(schema) as unknown as AnySchemaClient) : client;
}
