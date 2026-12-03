/**
 * Site data and models. The deployed site holds them only encrypted (site/<name>.enc, AES-GCM, the key from the password page:
 * tools/secure/loader.html sets `window.__afilKey`). In development (vite dev) the plain files are read from secret/site/,
 * which is not in git.
 */
export async function siteFetch(name: string): Promise<Response> {
  if (import.meta.env.DEV) return fetch('/secret/site/' + name);
  const key = (window as unknown as { __afilKey?: CryptoKey }).__afilKey;
  if (!key) throw new Error('locked: open the site with the password');
  const r = await fetch(import.meta.env.BASE_URL + 'site/' + name + '.enc');
  if (!r.ok) return new Response(null, { status: r.status });
  const buf = new Uint8Array(await r.arrayBuffer());
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  return new Response(plain);
}
