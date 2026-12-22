import type { Provider } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';

export function registerPiNativeProvider(runtime: ModelRuntime, provider: Provider): void {
  const refresh = runtime.refresh;
  runtime.refresh = async () => ({ aborted: false, errors: new Map() });
  try { runtime.registerNativeProvider(provider); }
  finally { runtime.refresh = refresh; }
}

export function unregisterPiNativeProvider(runtime: ModelRuntime, providerId: string): void {
  const refresh = runtime.refresh;
  runtime.refresh = async () => ({ aborted: false, errors: new Map() });
  try { runtime.unregisterProvider(providerId); }
  finally { runtime.refresh = refresh; }
}
