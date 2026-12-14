import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertTriangle,ArrowLeft,CarFront,ChevronRight,CircleHelp,Download,Lightbulb,Lock,Mail,MapPin,MapPinPlus,
  Palette,ShieldAlert,Smartphone,UserRound,Users,Volume2
} from 'lucide-react';
import type {TravelerProfile} from '../types';
import {useMapAppearance} from '../hooks/useMapAppearance';
import {useMapIconDensity} from '../hooks/useMapIconDensity';
import {useVoicePreference} from '../hooks/useVoicePreference';
import type {MapAppearanceMode} from '../services/mapAppearance';
import type {MapIconDensity} from '../services/mapIconDensity';
import {clearAddressHistory} from '../services/addressMemory';
import {OfflineRegionsPanel} from './OfflineRegionsPanel';
import {PlaceSuggestionForm} from './PlaceSuggestionForm';
import {AdminAddPlaceSheet} from './AdminAddPlaceSheet';
import {AndroidStatus} from './AndroidStatus';
import {useAuth} from '../contexts/AuthContext';
import {isNativeApp,TravelNative} from '../services/nativeApp';
import '../ruavo-settings.css';

export const SUPPORT_EMAIL='contato@criabyte.com.br';

type SettingsPage='aparencia'|'icones'|'offline'|'alertas'|'conta'|'privacidade'|'permissoes'|'sugerir'|'ajuda';
const pageTitles:Record<SettingsPage,string>={
  aparencia:'Aparência do mapa',icones:'Ícones no mapa',offline:'Mapas offline',alertas:'Alertas na estrada',
  conta:'Minha conta',privacidade:'Privacidade',permissoes:'Permissões do celular',sugerir:'Sugerir um local',ajuda:'Ajuda e suporte'
};
const densityOptions:{id:MapIconDensity;label:string;detail:string;dots:number}[]=[
  {id:'less',label:'Menos',detail:'Mapa mais limpo',dots:2},
  {id:'moderate',label:'Moderado',detail:'Equilíbrio de informações',dots:4},
  {id:'more',label:'Mais',detail:'Mais locais visíveis',dots:6}
];
const appearanceLabels:Record<MapAppearanceMode,string>={light:'Claro',dark:'Escuro',system:'Seguir sistema',automatic:'Automático'};
const faq:{q:string;a:string}[]=[
  {q:'Como começo uma navegação?',a:'Na aba Início, toque em "Para onde?", escolha o destino e toque em Iniciar. A rota é recalculada sozinha se você sair do caminho.'},
  {q:'O RUAVO funciona sem internet?',a:'Sim, nas áreas baixadas. Em Configurações › Mapas offline você importa a região antes de viajar, e a rota já iniciada continua sendo exibida sem sinal.'},
  {q:'Como aviso um acidente, radar ou obra?',a:'Durante a navegação, toque no botão de alerta na lateral do mapa e escolha o tipo de ocorrência.'},
  {q:'Como uso o comboio?',a:'Quem cria a viagem compartilha o código. Os outros tocam em "Entrar em um comboio" e todos se veem no mapa durante o trajeto.'},
  {q:'Como funciona o SOS?',a:'No botão SOS você liga para os serviços de emergência, vê a delegacia mais próxima com rota e avisa seus contatos cadastrados em Segurança e SOS.'},
  {q:'O GPS está impreciso ou não aparece',a:'Confira em Permissões do celular se a localização está como "precisa" e se o GPS está ligado. Ao ar livre o sinal melhora em poucos segundos.'}
];

function Row({icon:Icon,color,title,detail,onClick,ariaLabel,trailing}:{
  icon:React.ComponentType<{size?:number;strokeWidth?:number;'aria-hidden'?:boolean|'true'}>;
  color:string;title:string;detail?:string;onClick?:()=>void;ariaLabel?:string;trailing?:React.ReactNode;
}){
  const body=<>
    <span className="rdv-settings-icon" style={{background:color}}><Icon size={19} strokeWidth={2.1} aria-hidden="true"/></span>
    <span className="rdv-settings-text"><strong>{title}</strong>{detail&&<small>{detail}</small>}</span>
    {trailing??<ChevronRight size={18} className="rdv-settings-chevron" aria-hidden="true"/>}
  </>;
  return onClick
    ?<button type="button" className="rdv-settings-row" onClick={onClick} aria-label={ariaLabel}>{body}</button>
    :<div className="rdv-settings-row">{body}</div>;
}

function Group({title,children,label}:{title:string;children:React.ReactNode;label?:string}){
  return <section className="rdv-settings-group" role={label?'region':undefined} aria-label={label}>
    <h3>{title}</h3>
    <div className="rdv-settings-card">{children}</div>
  </section>;
}

export function ProfileSettingsHub({profile,onUpdateProfile,accountLabel,onLogin,onLogout,onOpenProfile,onBack,onOpenGarage,onOpenSafety,onOpenConvoy}:{
  profile:TravelerProfile;
  onUpdateProfile:(profile:TravelerProfile)=>void;
  accountLabel?:string;
  onLogin:()=>void;
  onLogout:()=>void;
  onOpenProfile:()=>void;
  onBack?:()=>void;
  onOpenGarage?:()=>void;
  onOpenSafety?:()=>void;
  onOpenConvoy?:()=>void;
}){
  const [page,setPage]=useState<SettingsPage|null>(null);
  const [direction,setDirection]=useState<'forward'|'back'>('forward');
  const {mode:appearanceMode,setMode:setAppearanceMode}=useMapAppearance();
  const {mode:iconDensity,setMode:setIconDensity}=useMapIconDensity();
  const {enabled:voiceEnabled,setEnabled:setVoiceEnabled}=useVoicePreference();
  const [addressNotice,setAddressNotice]=useState('');
  const [clearingAddresses,setClearingAddresses]=useState(false);
  const auth=useAuth();
  const [addPlaceOpen,setAddPlaceOpen]=useState(false);
  const [addPlaceNotice,setAddPlaceNotice]=useState('');
  const [signedOutNotice,setSignedOutNotice]=useState(false);
  const [contactError,setContactError]=useState('');
  const [appVersion,setAppVersion]=useState('');
  const rootRef=useRef<HTMLElement>(null);
  // Field registration lives only in the Android app: the public website blocks /api/admin.
  // Only a real admin session sees it here; the backend still authorizes every request.
  const isAdmin=auth.user?.role==='admin'&&(isNativeApp()||import.meta.env.DEV);
  const native=isNativeApp();

  useEffect(()=>{if(native)void TravelNative.diagnostics().then(info=>setAppVersion(info.appVersion)).catch(()=>{});},[native]);
  const open=(next:SettingsPage)=>{setDirection('forward');setPage(next);rootRef.current?.parentElement?.scrollTo({top:0});};
  const back=()=>{setDirection('back');setPage(null);rootRef.current?.parentElement?.scrollTo({top:0});};
  const contactSupport=async()=>{
    setContactError('');
    const url=`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Suporte RUAVO')}`;
    try{if(native)await TravelNative.openExternal({url});else window.location.href=url;}
    catch{setContactError(`Não foi possível abrir o e-mail. Escreva para ${SUPPORT_EMAIL}.`);}
  };
  const initial=(profile.name.trim().charAt(0)||'V').toLocaleUpperCase('pt-BR');

  const list=<div className="rdv-settings-pane" data-direction={direction} key="list">
    <button type="button" className="rdv-settings-account" onClick={accountLabel?onOpenProfile:()=>{setSignedOutNotice(false);onLogin();}}
      aria-label={accountLabel?'Ver meu perfil':'Entrar ou criar conta'}>
      <span className="rdv-settings-avatar" aria-hidden="true">{profile.photoUrl?<img src={profile.photoUrl} alt=""/>:initial}</span>
      <span className="rdv-settings-text">
        <strong>{accountLabel||profile.name||'Viajante'}</strong>
        <small>{accountLabel?'Ver perfil e nível':'Entre para sincronizar suas viagens'}</small>
      </span>
      <span className="rdv-settings-pill">{accountLabel?'Ver perfil':'Entrar'}</span>
    </button>

    <Group title="Mapa">
      <Row icon={Palette} color="#6d5dfc" title="Aparência do mapa" detail={appearanceLabels[appearanceMode]} onClick={()=>open('aparencia')}/>
      <Row icon={MapPin} color="#0ea5e9" title="Ícones no mapa" detail={densityOptions.find(o=>o.id===iconDensity)?.label} onClick={()=>open('icones')}/>
      <Row icon={Download} color="#0f9f8f" title="Mapas offline" detail="Baixe regiões para viajar sem sinal" onClick={()=>open('offline')}/>
    </Group>

    <Group title="Direção">
      <label className="rdv-settings-row">
        <span className="rdv-settings-icon" style={{background:'#2563eb'}}><Volume2 size={19} strokeWidth={2.1} aria-hidden="true"/></span>
        <span className="rdv-settings-text"><strong>Orientações por voz</strong><small>{voiceEnabled?'Ligadas nas conversões':'Desligadas'}</small></span>
        <input type="checkbox" role="switch" className="rdv-settings-switch" aria-label="Ativar orientações por voz"
          checked={voiceEnabled} onChange={event=>setVoiceEnabled(event.target.checked)}/>
      </label>
      <Row icon={AlertTriangle} color="#f97316" title="Alertas na estrada" detail="Acidentes, obras e radares" onClick={()=>open('alertas')}/>
      {onOpenGarage&&<Row icon={CarFront} color="#0891b2" title="Meu veículo" detail="Consumo e tanque para calcular custos" onClick={onOpenGarage}/>}
      {onOpenSafety&&<Row icon={ShieldAlert} color="#e11d48" title="Segurança e SOS" detail="Contatos de emergência e endereço de casa" onClick={onOpenSafety}/>}
      {onOpenConvoy&&<Row icon={Users} color="#9333ea" title="Entrar em um comboio" ariaLabel="Entrar em um comboio por código" detail="Use o código de quem criou a viagem" onClick={onOpenConvoy}/>}
    </Group>

    <Group title="Conta e privacidade">
      <Row icon={UserRound} color="#16a34a" title="Minha conta" detail={accountLabel?`Conectado: ${accountLabel}`:'Não conectado'} onClick={()=>open('conta')}/>
      <Row icon={Lock} color="#475569" title="Privacidade" detail="Nível público e endereços recentes" onClick={()=>open('privacidade')}/>
      <Row icon={Smartphone} color="#d97706" title="Permissões do celular" detail="Localização, GPS e notificações" onClick={()=>open('permissoes')}/>
    </Group>

    <Group title="Comunidade e suporte">
      <Row icon={Lightbulb} color="#db2777" title="Sugerir um local" detail="Indique um estabelecimento que falta no mapa" onClick={()=>open('sugerir')}/>
      <Row icon={CircleHelp} color="#059669" title="Ajuda e suporte" detail="Dúvidas frequentes e fale conosco" onClick={()=>open('ajuda')}/>
    </Group>

    {isAdmin&&<Group title="Administrador" label="Administrador">
      <Row icon={MapPinPlus} color="#047857" title="Cadastrar estabelecimento" detail="GPS e rua preenchidos automaticamente"
        ariaLabel="Cadastrar estabelecimento" onClick={()=>{setAddPlaceNotice('');setAddPlaceOpen(true);}}/>
      {addPlaceNotice&&<p role="status" className="px-4 pb-3 text-xs font-semibold text-emerald-800">{addPlaceNotice}</p>}
    </Group>}
    <p className="rdv-settings-footer">RUAVO{appVersion?` · versão ${appVersion}`:''}</p>
  </div>;

  const detail=page&&<div className="rdv-settings-pane" data-direction={direction} key={page}>
    {page==='aparencia'&&<section role="region" aria-label="Preferências de aparência" className="rdv-settings-panel space-y-3">
      <label htmlFor="role-map-theme" className="block text-xs font-semibold text-slate-700">Tema do mapa</label>
      <select id="role-map-theme" value={appearanceMode}
        onChange={event=>setAppearanceMode(event.target.value as MapAppearanceMode)}
        className="w-full min-h-12 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800">
        <option value="light">Claro (padrão)</option>
        <option value="dark">Escuro</option>
        <option value="system">Seguir sistema</option>
        <option value="automatic">Automático (18h às 6h)</option>
      </select>
      <p className="text-xs text-slate-500">Salvo neste aparelho. O modo automático segue o horário local.</p>
    </section>}
    {page==='icones'&&<section role="region" aria-label="Preferências do mapa" className="rdv-settings-panel space-y-3">
      <p className="text-xs text-slate-600">Escolha a quantidade de locais exibidos no mapa inicial. O Explorar continua mostrando todos os ícones disponíveis.</p>
      <div role="group" aria-label="Densidade dos ícones" className="grid grid-cols-3 gap-2">
        {densityOptions.map(option=><button key={option.id} type="button"
          onClick={()=>setIconDensity(option.id)} aria-pressed={iconDensity===option.id}
          className={`rounded-xl border p-2 flex flex-col items-center gap-2 min-h-[105px] text-center transition-colors
            ${iconDensity===option.id?'border-blue-600 bg-blue-50 ring-1 ring-blue-600':'border-slate-200 bg-white'}`}>
          <span aria-hidden="true" className="grid grid-cols-3 gap-1 w-12 h-9 content-center">
            {Array.from({length:option.dots},(_,i)=><span key={i} className="w-2.5 h-2.5 rounded-full bg-blue-500 border border-white shadow-sm"/>)}
          </span>
          <strong className="text-xs text-slate-900">{option.label}</strong>
          <small className="text-[10px] leading-tight text-slate-500">{option.detail}</small>
        </button>)}
      </div>
      <p className="text-xs text-slate-500" role="status">Selecionado: {densityOptions.find(item=>item.id===iconDensity)?.label}. Salvo neste aparelho.</p>
    </section>}
    {page==='offline'&&<OfflineRegionsPanel/>}
    {page==='alertas'&&<section role="region" aria-label="Preferências de alertas" className="rdv-settings-panel space-y-3">
      <p className="text-xs text-slate-600">Ocorrências aprovadas aparecem no mapa inicial e durante a navegação, sem filtro de raio. Os alertas na área visualizada são priorizados pela gravidade.</p>
      <div className="space-y-2 text-xs">
        <div className="rounded-lg bg-red-50 border border-red-100 text-red-900 p-3">Críticos: acidentes, interdições e perigos imediatos</div>
        <div className="rounded-lg bg-amber-50 border border-amber-100 text-amber-900 p-3">Alta prioridade: obras, congestionamentos e obstáculos</div>
        <div className="rounded-lg bg-blue-50 border border-blue-100 text-blue-900 p-3">Informativos: radares e outras ocorrências</div>
      </div>
      <p className="text-xs text-slate-600">Para registrar um alerta, use o botão disponível somente durante a navegação ativa.</p>
    </section>}
    {page==='conta'&&<section role="region" aria-label="Configurações da conta" className="rdv-settings-panel space-y-3">
      <p className="text-xs text-slate-600">{accountLabel?`Conectado: ${accountLabel}`:'Entre na sua conta para sincronizar as viagens.'}</p>
      <button type="button" onClick={onOpenProfile}
        className="w-full rounded-xl border border-slate-200 px-3 py-3 flex items-center justify-between text-sm font-semibold">
        Meu perfil e nível <ChevronRight size={18}/>
      </button>
      <button type="button" onClick={()=>{if(accountLabel){setSignedOutNotice(true);onLogout();}else{setSignedOutNotice(false);onLogin();}}}
        className={`w-full rounded-xl px-3 py-3 font-semibold text-sm ${accountLabel?'border border-rose-200 bg-white text-rose-700':'bg-blue-600 text-white'}`}>
        {accountLabel?'Sair da conta':'Entrar / Criar conta'}
      </button>
      {signedOutNotice&&!accountLabel&&<p role="status" className="text-xs font-semibold text-emerald-800">Você saiu da conta.</p>}
    </section>}
    {page==='privacidade'&&<section role="region" aria-label="Configurações de Privacidade" className="rdv-settings-panel space-y-4">
      <h3 className="text-sm font-bold text-slate-900">Configurações de Privacidade</h3>
      <p className="text-xs text-slate-600">Controle o que aparece para outras pessoas e apague os endereços recentes armazenados para busca.</p>
      <label className="flex items-center justify-between gap-4 text-xs">
        <span><strong className="block text-slate-800">Exibir meu Nível do Viajante publicamente</strong>
          <small className="text-slate-500">Mostra sua medalha na comunidade.</small></span>
        <input type="checkbox" role="switch" className="rdv-settings-switch" checked={profile.showLevelPublicly}
          onChange={event=>onUpdateProfile({...profile,showLevelPublicly:event.target.checked})}/>
      </label>
      <label className="flex items-center justify-between gap-4 text-xs">
        <span><strong className="block text-slate-800">Exibir histórico de medalhas na comunidade</strong>
          <small className="text-slate-500">Permite que outros viajantes vejam suas conquistas.</small></span>
        <input type="checkbox" role="switch" className="rdv-settings-switch" checked={profile.showMedalsPublicly}
          onChange={event=>onUpdateProfile({...profile,showMedalsPublicly:event.target.checked})}/>
      </label>
      <label className="flex items-center justify-between gap-4 text-xs">
        <span><strong className="block text-slate-800">Proteger endereço de partida e chegada</strong>
          <small className="text-slate-500">Oculta os dados residenciais ao compartilhar rotas.</small></span>
        <input type="checkbox" role="switch" checked disabled className="rdv-settings-switch opacity-60"/>
      </label>
      <div className="pt-3 border-t border-slate-100 space-y-2">
        <h4 className="text-sm font-semibold">Endereços recentes</h4>
        <p className="text-xs text-slate-600">Os endereços de origem e destino ficam guardados para facilitar novas buscas.</p>
        <button type="button" disabled={clearingAddresses}
          className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 disabled:opacity-50"
          onClick={async()=>{
            setClearingAddresses(true);setAddressNotice('');
            try{await clearAddressHistory();setAddressNotice('Histórico de endereços limpo.');}
            catch{setAddressNotice('Não foi possível limpar agora. Tente novamente com conexão.');}
            finally{setClearingAddresses(false);}
          }}>{clearingAddresses?'Limpando…':'Limpar endereços recentes'}</button>
        {addressNotice&&<p role="status" className="text-xs text-slate-600">{addressNotice}</p>}
      </div>
    </section>}
    {page==='permissoes'&&(native
      ?<AndroidStatus/>
      :<section className="rdv-settings-panel space-y-2 text-xs text-slate-600">
        <p>No navegador, a localização é liberada pelo próprio navegador quando o RUAVO pede.</p>
        <p>No app Android, esta tela mostra a situação do GPS e das notificações e abre as permissões do celular.</p>
      </section>)}
    {page==='sugerir'&&<PlaceSuggestionForm initiallyOpen/>}
    {page==='ajuda'&&<section role="region" aria-label="Ajuda e suporte" className="space-y-4">
      <div className="rdv-settings-card">
        {faq.map(item=><details key={item.q} className="rdv-settings-faq">
          <summary>{item.q}<ChevronRight size={16} aria-hidden="true"/></summary>
          <p>{item.a}</p>
        </details>)}
      </div>
      <div className="rdv-settings-panel space-y-3">
        <h3 className="text-sm font-bold text-slate-900">Fale com a gente</h3>
        <p className="text-xs text-slate-600">Encontrou um problema ou tem uma sugestão? Mande um e-mail e responderemos o quanto antes.</p>
        <button type="button" onClick={()=>void contactSupport()}
          className="w-full min-h-12 rounded-xl bg-blue-600 px-3 text-sm font-bold text-white flex items-center justify-center gap-2 active:scale-[.98] transition-transform">
          <Mail size={18} aria-hidden="true"/>Enviar e-mail ao suporte
        </button>
        <p className="text-[11px] text-slate-500">{SUPPORT_EMAIL}</p>
        {contactError&&<p role="alert" className="text-xs text-rose-700">{contactError}</p>}
      </div>
      <p className="rdv-settings-footer">RUAVO{appVersion?` · versão ${appVersion}`:''}</p>
    </section>}
  </div>;

  return <section ref={rootRef} aria-label="Configurações do RUAVO" className="rdv-settings">
    <header className="rdv-settings-header">
      {page
        ?<button type="button" onClick={back} aria-label="Voltar às configurações"><ArrowLeft size={22} aria-hidden="true"/></button>
        :onBack&&<button type="button" onClick={onBack} aria-label="Voltar ao perfil"><ArrowLeft size={22} aria-hidden="true"/></button>}
      <h2 key={page??'root'} className="rdv-settings-title" data-direction={direction}>{page?pageTitles[page]:'Configurações'}</h2>
    </header>
    <div className="rdv-settings-body">
      {page?detail:list}
    </div>
    {/* Portal: the settings screen may sit inside transformed containers that would trap a fixed sheet. */}
    {addPlaceOpen&&createPortal(<AdminAddPlaceSheet onClose={()=>setAddPlaceOpen(false)}
      onSaved={message=>{setAddPlaceOpen(false);setAddPlaceNotice(message);}}/>,document.body)}
  </section>;
}
