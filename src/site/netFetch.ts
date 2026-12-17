import { siteFetch } from './siteFetch';

/** Gzipped JSON from secret/net (under `npm run dev` with plain files) or its encrypted copy in public/site. */
export async function netFetch<T>(name: string): Promise<T> {
  const plain = import.meta.env.DEV && (window as unknown as { __afilPlain?: boolean }).__afilPlain;
  const res = plain ? await fetch('/secret/net/' + name) : await siteFetch(name);
  if (!res.ok) throw new Error(`${name} HTTP ${res.status}`);
  return (await new Response(res.body!.pipeThrough(new DecompressionStream('gzip'))).json()) as T;
}
