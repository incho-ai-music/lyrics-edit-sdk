import { Agent } from 'undici'

// Long inference can exceed Node's default 300s wait for response headers.
// Only these requests use this pool. Their AbortSignals cover the entire transfer.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })
export const platformFetch = (input, init) => globalThis.fetch(input, { ...init, dispatcher })
