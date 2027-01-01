const PIN_KEY = 'rpg_host_pin';
export const HOST_PIN_EVENT = 'rpg:host-pin';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const read = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Navegação privada: a preferência vale só para esta visita.
  }
};

export const storage = { read, write };
export const getHostPin = (): string => read(PIN_KEY);
export const setHostPin = (pin: string): void => write(PIN_KEY, pin);

/** fetch com a credencial do anfitrião. No próprio PC do servidor ela é dispensável. */
export const hostFetch = (url: string, init: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(init.headers);
  const pin = getHostPin();
  if (pin) headers.set('x-admin-token', pin);
  return fetch(url, { ...init, headers });
};

export async function api<T>(url: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await hostFetch(url, {
      method: options.method,
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError('Sem conexão com o servidor. Confira se ele está ligado e na mesma rede.', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || 'O servidor não conseguiu concluir o pedido.', res.status);
  return data as T;
}

/** Abre o pedido de PIN e resolve quando o anfitrião é confirmado (ou desiste). */
export const askHostPin = (): Promise<boolean> =>
  new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent(HOST_PIN_EVENT, { detail: resolve }));
  });

/** Executa uma ação de anfitrião; se faltar permissão, pede o PIN e tenta mais uma vez. */
export async function asHost<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) throw err;
    return (await askHostPin()) ? action() : undefined;
  }
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : 'Algo deu errado.');
