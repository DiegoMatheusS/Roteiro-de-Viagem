import { useEffect, useRef, useState } from 'react';
import { fuelApi } from '../services/fuelApi';
import { isNativeApp, TravelNative } from '../services/nativeApp';

type GoogleAuthResponse = { credential?: string };
type GoogleWindow = Window & {
  google?: { accounts?: { id?: {
    initialize: (options: { client_id: string; callback: (data: GoogleAuthResponse) => void; auto_select: boolean }) => void;
    renderButton: (container: HTMLElement, options: Record<string, string | number>) => void;
  } } }
};

let scriptPromise: Promise<void> | null = null;
function loadGoogleScript(): Promise<void> {
  const sdk = window as GoogleWindow;
  if (sdk.google?.accounts?.id) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('O login do Google não pôde ser carregado.'));
    document.head.appendChild(script);
  }).catch(error => { scriptPromise = null; throw error; });
  return scriptPromise;
}

const NOT_CONFIGURED_MESSAGE = 'O login com Google está indisponível no momento. Entre com e-mail e senha.';

export function GoogleSignInButton({ onCredential, onError, disabled = false }: {
  onCredential: (credential: string) => void; onError: (message: string) => void; disabled?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const onCredentialRef = useRef(onCredential);
  const onErrorRef = useRef(onError);
  const [enabled, setEnabled] = useState(false);
  const [nativeClientId,setNativeClientId] = useState<string|null>(null);
  const [nativeBusy,setNativeBusy] = useState(false);
  const [configMessage,setConfigMessage] = useState('');
  onCredentialRef.current = onCredential;
  onErrorRef.current = onError;

  const mountedRef = useRef(true);
  const loadNativeClientId = async (): Promise<string|null> => {
    const config = await fuelApi<{googleClientId?:string|null}>('/public-config');
    const clientId = config.googleClientId || null;
    if (mountedRef.current) {
      setNativeClientId(clientId);
      setConfigMessage(clientId ? '' : NOT_CONFIGURED_MESSAGE);
    }
    return clientId;
  };

  useEffect(() => {
    mountedRef.current = true;
    if (isNativeApp()) {
      // Preload only; a failure here is not final, because tapping the button asks again.
      void loadNativeClientId().catch(() => {});
      return () => { mountedRef.current = false; };
    }
    let cancelled = false;
    void (async () => {
      try {
        const config = await fuelApi<{ googleClientId?: string | null }>('/public-config');
        if (!config.googleClientId || cancelled) return;
        await loadGoogleScript();
        const google = (window as GoogleWindow).google?.accounts?.id;
        if (!google || cancelled || !container.current) throw new Error('O botão do Google não está disponível.');
        google.initialize({
          client_id: config.googleClientId,
          auto_select: false,
          callback: value => {
            if (cancelled) return;
            if (!value.credential) { onErrorRef.current('Não foi possível receber a autenticação do Google.'); return; }
            onCredentialRef.current(value.credential);
          }
        });
        google.renderButton(container.current, { theme: 'outline', size: 'large', type: 'standard', text: 'continue_with', width: 288 });
        setEnabled(true);
      } catch (error) { if (!cancelled) onErrorRef.current((error as Error).message); }
    })();
    return () => { cancelled = true; };
  }, []);

  const signInNative = async () => {
    setNativeBusy(true);
    setConfigMessage('');
    try {
      let clientId = nativeClientId;
      if (!clientId) {
        try { clientId = await loadNativeClientId(); }
        catch { if (mountedRef.current) setConfigMessage('Sem conexão com o servidor. Toque de novo para tentar.'); return; }
      }
      if (!clientId || !mountedRef.current) return;
      const { credential } = await TravelNative.signInGoogle({ clientId });
      onCredentialRef.current(credential);
    } catch (error) { onErrorRef.current((error as Error).message); }
    finally { if (mountedRef.current) setNativeBusy(false); }
  };

  if (isNativeApp()) return <div className="flex flex-col items-center gap-2 w-full">
    <button type="button" aria-label="Continuar com Google" disabled={disabled || nativeBusy}
      onClick={()=>void signInNative()}
      className="flex items-center justify-center gap-3 w-full min-h-12 bg-white border border-slate-200 rounded-2xl text-[15px] font-semibold text-slate-800 shadow-sm active:scale-[.98] transition-transform disabled:opacity-60">
      <span aria-hidden="true" className="font-bold text-blue-600 text-[19px]">G</span>
      {nativeBusy?'Entrando com Google...':'Continuar com Google'}
    </button>
    {configMessage && <p role="status" className="text-xs text-slate-500 text-center">{configMessage}</p>}
  </div>;
  return <div className="flex flex-col items-center gap-2">
    <div ref={container} aria-label="Continuar com Google" className={disabled ? 'pointer-events-none opacity-50' : ''} />
    {enabled && <p className="text-[11px] text-slate-500">Use sua conta Google para entrar ou criar seu cadastro.</p>}
  </div>;
}
