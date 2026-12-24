export function formBody(values:Record<string,unknown>):string { const body=new URLSearchParams(); for(const [k,v] of Object.entries(values)) if(v!==undefined&&v!==null) body.set(k,String(v)); return body.toString(); }
export class GatewayError extends Error {
  constructor(readonly status: number) { super(`payment gateway request failed (${status})`); this.name = 'GatewayError'; }
  /** The provider rejected the request itself, so nothing was created. Any other failure leaves the outcome unknown. */
  get definitive(): boolean { return this.status === 400 || this.status === 404; }
}
export async function gatewayFetch<T=unknown>(url:string,init:RequestInit={}):Promise<T>{
  // A timeout is an ambiguous write outcome, never permission to retry with a new key.
  const timeout=AbortSignal.timeout(15_000);
  const signal=init.signal?AbortSignal.any([init.signal,timeout]):timeout;
  const r=await fetch(url,{...init,signal});
  if(!r.ok)throw new GatewayError(r.status);
  if(r.status===204)return undefined as T;
  return await r.json() as T;
}
