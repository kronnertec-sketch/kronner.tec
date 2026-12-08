'use client';
import HolidayPrompt from '@/components/HolidayPrompt';
import {pendingHolidays} from '@/lib/holidays';
import ShareGuide from '@/components/share-guide';
import {BrandLogo} from '@/components/BrandLogo';
import {KronnerEntrance} from '@/components/painel/KronnerEntrance';
import {ClientsPanel,toWhatsAppDigits} from '@/components/painel/ClientsPanel';
import {FinancePanel} from '@/components/painel/FinancePanel';
import {ReportsPanel} from '@/components/painel/ReportsPanel';
import {EmployeesPanel} from '@/components/painel/EmployeesPanel';
import {SettingsHub} from '@/components/painel/SettingsHub';
import {InstallPushCard} from '@/components/painel/InstallPushCard';
import {PartnerPanel} from '@/components/painel/PartnerPanel';
import {PlatformAdminDashboard} from '@/components/painel/PlatformAdminDashboard';
import {WhatsappShortcutCard,WhatsappShortcutPrompt} from '@/components/painel/WhatsappShortcutCard';
import {registerKronnerServiceWorker} from '@/lib/push-client';
import {ROLE_LABELS,type IdentityInfo,type ShopConfig,type ChargeRow} from '@/components/painel/types';
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,CalendarDays,Users,Wallet,Bell,Settings,LogOut,Plus,
  ArrowUpRight,Copy,ChevronRight,ChevronLeft,Check,Scissors,Menu,FileBarChart,
  Repeat,HelpCircle,User,Clock,Tag,Coffee,X,CheckCircle2,XCircle,MessageCircle,
  RefreshCw,Trash2,Lock,UserCog,CalendarPlus,CalendarX2,Sun,Sunset,Moon,Award,Maximize2,Minimize2,GripVertical
} from 'lucide-react';
import {useApi} from '@/lib/supabase';
import {useAuth,useClerk,useSession,useUser} from '@clerk/react';
import {cents,money,phone,today,days,debtStatus,settingsDraft,settingsValues} from '@/lib/domain';
import {defaults,type Workspace,type Row} from '@/lib/types';
import {fromZonedTime,formatInTimeZone} from 'date-fns-tz';

const tabs=[
  ['overview','Visão geral',LayoutDashboard],
  ['agenda','Agenda',CalendarDays],
  ['clients','Clientes',Users],
  ['monthly','Mensalistas',Repeat],
  ['team','Funcionários',UserCog],
  ['finance','Financeiro',Wallet],
  ['reports','Relatórios',FileBarChart],
  ['notices','Avisos',Bell],
  ['share','Divulgue sua agenda',Copy],
  ['partner','Parceiro',Award],
  ['settings','Configurações',Settings]
] as const;

const methods=[['pix','Pix'],['cash','Dinheiro'],['credit','Crédito'],['debit','Débito']];

const descriptions:Record<string,string>={
  share:'Seu link e orientações para facilitar o atendimento no WhatsApp.',
  partner:'Seu link exclusivo de indicação, desempenho e comissões semestrais.',
  overview:'Seu dia e os números que merecem atenção.',
  agenda:'Organize seus horários, encaixes e pausas.',
  clients:'Base geral da barbearia, pendências, atrasos e follow-up.',
  monthly:'Rotina fixa, relacionamento duradouro.',
  team:'Profissionais, permissões, comissões individuais e folgas.',
  finance:'Clareza sobre cada entrada, taxa e saída de serviços.',
  reports:'Desempenho da barbearia e apuração individual de comissões.',
  notices:'O que precisa da sua atenção.',
  settings:'A Kronner funcionando do seu jeito.'
};

function Field({label,name,type='text',value,required=true,...rest}:{label:string;name:string;type?:string;value?:any;required?:boolean;[k:string]:any}){
  return <label>{label}<input name={name} type={type} defaultValue={value} required={required} {...rest}/></label>;
}

function Select({label,name,options,value}:{label:string;name:string;options:(string[]|Row)[];value?:string}){
  return <label>{label}<select name={name} defaultValue={value}>{options.map((x:any)=><option value={x[0]} key={x[0]}>{x[1]}</option>)}</select></label>;
}

function Empty({title,text}:{title:string;text:string}){
  return <div className="empty"><span className="empty-icon" aria-hidden="true"><Scissors size={22} strokeWidth={1.85}/></span><h3>{title}</h3><p>{text}</p></div>;
}

function shiftIsoDay(dayStr:string,deltaDays:number){
  const dt=new Date(dayStr+'T12:00:00Z');
  dt.setUTCDate(dt.getUTCDate()+deltaDays);
  return dt.toISOString().slice(0,10);
}

function formatLongDayPt(dayStr:string){
  try{
    const dt=new Date(dayStr+'T12:00:00Z');
    const formatted=new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC',weekday:'short',day:'2-digit',month:'long',year:'numeric'}).format(dt);
    return formatted.charAt(0).toUpperCase()+formatted.slice(1);
  }catch{
    return dayStr.split('-').reverse().join('/');
  }
}

export default function Dashboard(){
  const [ownerChair,setOwnerChair]=useState('');
  const [role,setRole]=useState<'owner'|'partner'|'employee'>('owner');
  const [identity,setIdentity]=useState<IdentityInfo>({
    role:'owner',shop:'',id:'',finance:true,commission_enabled:false,commission_bps:0,
    can_manage_memberships:true,can_register_payment:true,can_share_link:true
  });
  const [waveReady,setWaveReady]=useState(false);
  const [dashScope,setDashScope]=useState<string>('all');
  const [settingsDirty,setSettingsDirty]=useState(false);
  const [onboarding,setOnboarding]=useState(false);
  const [platformAdmin,setPlatformAdmin]=useState<{email:string}|null>(null);
  const [isPartner,setIsPartner]=useState(false);
  const [holidayConfirm,setHolidayConfirm]=useState<{date:string;conflicts:number}|null>(null);
  const call=useApi();
  const {isLoaded,isSignedIn}=useAuth();
  const {session,isLoaded:sessionLoaded}=useSession();
  const {user}=useUser();
  const {signOut}=useClerk();
  const handleEntranceDone=useCallback(()=>setWaveReady(true),[]);
  const [data,S]=useState<Workspace|null>(null),
    [tab,T]=useState('overview'),
    [loading,L]=useState(true),
    [busy,B]=useState(false),
    [error,E]=useState(''),
    [toast,Toast]=useState(''),
    [modal,M]=useState<Row|null>(null),
    [cfg,C]=useState<Row>(defaults),
    [name,N]=useState(''),
    [step,ST]=useState(0),
    [tour,TO]=useState(-1),
    [menu,MENU]=useState(false),
    [date,D]=useState(today()),
    [agendaRange,setAgendaRange]=useState<'day'|'week'|'month'>('day'),
    [agendaChair,setAgendaChair]=useState<string>('all'),
    [selectedAptId,setSelectedAptId]=useState<string>(''),
    [finishPayment,setFinishPayment]=useState<'full'|'partial'|'none'|'monthly'>('full'),
    [from,F]=useState(today().slice(0,8)+'01'),
    [to,TT]=useState(today()),
    [booking,BO]=useState<Row>({services:[],day:today(),period:'afternoon',start:'',client:'',name:'',phone:''}),
    [slots,SL]=useState<Row[]>([]),
    [manualDates,setManualDates]=useState<Array<{day:string;slots:Row[]}>>([]),
    [manualBusy,setManualBusy]=useState<boolean>(false),
    [dragAptId,setDragAptId]=useState<string>(''),
    [dragOverAptId,setDragOverAptId]=useState<string>(''),
    [dragPreview,setDragPreview]=useState<{label:string;x:number;y:number}|null>(null),
    [agendaExpanded,setAgendaExpanded]=useState<boolean>(false),
    [autoCenter,setAutoCenter]=useState<boolean>(true),
    touchSwapTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null),
    dragPendingRef=useRef<{id:string;label:string;x:number;y:number;pointerType:string}|null>(null),
    dragActiveRef=useRef<string>(''),
    dragOverRef=useRef<string>(''),
    suppressClickUntilRef=useRef<number>(0),
    mutateRef=useRef<((action:string,payload:Row,close?:boolean)=>Promise<boolean>)|null>(null),
    refreshInFlightRef=useRef<boolean>(false),
    timelineRef=useRef<HTMLDivElement|null>(null),
    lastManualScrollRef=useRef<number>(0),
    autoScrollingRef=useRef<boolean>(false),
    wasInteractingRef=useRef<boolean>(false),
    [memDraft,setMemDraft]=useState<Row>({professional:'',client:'',name:'',phone:'',frequency:'weekly',billing_mode:'after_cuts',due_day:'5',price:'',services:[],period:'morning',day:today(),time:''}),
    [storedNotices,setStoredNotices]=useState<Row[]>([]),
    [releasedBuffers,setReleasedBuffers]=useState<Record<string,boolean>>({}),
    [whatsappShortcutDone,setWhatsappShortcutDone]=useState<boolean>(true),
    [showAutopilotStep,setShowAutopilotStep]=useState<boolean>(false),
    [autopilotSubStep,setAutopilotSubStep]=useState<1|2|3>(1),
    [autopilotHasBusiness,setAutopilotHasBusiness]=useState<boolean|null>(null);
  const bookingDayRef=useRef(today());
  bookingDayRef.current=booking.day;

  const loadNotifications=useCallback(async()=>{
    try{
      const res=await call('notify:list');
      if(Array.isArray(res?.items))setStoredNotices(res.items);
    }catch{
      // Non-blocking until DB migration is live
    }
  },[call]);

  const getClerkToken=useCallback(async()=>{
    if(!session)return null;
    return session.getToken({template:'kroner_claims'}).catch(()=>session.getToken());
  },[session]);

  const showToast=useCallback((msg:string)=>{
    Toast(msg);
    setTimeout(()=>Toast(''),4500);
  },[]);

  useEffect(()=>{
    void registerKronnerServiceWorker();
    const captureInstall=(e:Event)=>{
      e.preventDefault();
      (window as any).__kronnerInstallPrompt=e;
    };
    const clearInstall=()=>{(window as any).__kronnerInstallPrompt=null;};
    window.addEventListener('beforeinstallprompt',captureInstall);
    window.addEventListener('appinstalled',clearInstall);
    try{
      const initialTab=new URLSearchParams(window.location.search).get('tab');
      if(initialTab && ['overview','agenda','clients','monthly','team','finance','reports','notices','share','settings'].includes(initialTab)){
        T(initialTab);
      }
    }catch{}
    return()=>{
      window.removeEventListener('beforeinstallprompt',captureInstall);
      window.removeEventListener('appinstalled',clearInstall);
    };
  },[]);

  async function load(){
    try{
      if(!isSignedIn){location.assign('/entrar?next=/painel');return;}
      const membership=await call('team:identity');
      if(!membership.role && membership.revoked){
        location.replace('/equipe');
        return;
      }
      const nextRole=(membership.role||'owner') as 'owner'|'partner'|'employee';
      setOwnerChair(membership.id||'');
      setRole(nextRole);
      setIdentity({
        role:nextRole,
        shop:membership.shop||'',
        id:membership.id||'',
        name:membership.name||'',
        finance:nextRole!=='employee'||!!membership.finance,
        commission_enabled:!!membership.commission_enabled,
        commission_bps:Number(membership.commission_bps||0),
        can_manage_memberships:nextRole!=='employee'||!!membership.can_manage_memberships,
        can_register_payment:nextRole!=='employee'||membership.can_register_payment!==false,
        can_share_link:nextRole!=='employee'||membership.can_share_link!==false,
        revoked:!!membership.revoked
      });
      if(nextRole==='employee'){
        setDashScope(membership.id||'all');
      }
      const d=await call('workspace');
      if(d.admin===true){
        setPlatformAdmin({email:String(d.email||'kronner.tec@gmail.com')});
        setOnboarding(false);
        S(null);
        return;
      }
      setPlatformAdmin(null);
      setIsPartner(Boolean(d.isPartner));
      if(d.onboarding){setOnboarding(true);return;}
      setOnboarding(false);
      S(d);
      C(settingsDraft({...defaults,...d.shop.cfg}));
      N(d.shop.name);
      setSettingsDirty(false);
      ST(Math.min(d.shop.cfg.setupStep||0,5));
      void loadNotifications();
      if(!d.shop.active){
        T('settings');
        const tourKey='kroner:tour-seen:'+d.shop.id;
        const seen=sessionStorage.getItem('tour-seen')||(typeof localStorage!=='undefined'&&localStorage.getItem(tourKey));
        if(!seen){
          sessionStorage.setItem('tour-seen','1');
          try{localStorage.setItem(tourKey,'1');}catch{}
          TO(0);
        }
      }
    }catch(e){
      E((e as Error).message);
    }finally{
      L(false);
    }
  }

  const silentRefresh=useCallback(async()=>{
    if(!isSignedIn||!session||onboarding||platformAdmin||refreshInFlightRef.current)return;
    refreshInFlightRef.current=true;
    try{
      const d=await call('workspace') as Workspace&{admin?:boolean;onboarding?:boolean;email?:string};
      if(!d||d.admin||d.onboarding)return;
      S(d);
      void loadNotifications();
    }catch{
      // Non-blocking background sync
    }finally{
      refreshInFlightRef.current=false;
    }
  },[isSignedIn,session,onboarding,platformAdmin,call,loadNotifications]);

  useEffect(()=>{
    if(!isLoaded||!sessionLoaded||!isSignedIn||!session||!data?.shop?.active)return;
    const onFocus=()=>{if(document.visibilityState==='visible')void silentRefresh();};
    window.addEventListener('focus',onFocus);
    window.addEventListener('online',onFocus);
    document.addEventListener('visibilitychange',onFocus);
    const iv=setInterval(()=>{
      if(document.visibilityState==='visible'&&!modal&&!dragAptId){
        void silentRefresh();
      }
    },5000);
    return()=>{
      window.removeEventListener('focus',onFocus);
      window.removeEventListener('online',onFocus);
      document.removeEventListener('visibilitychange',onFocus);
      clearInterval(iv);
    };
  },[isLoaded,sessionLoaded,isSignedIn,session,data?.shop?.active,modal,dragAptId,silentRefresh]);

  // Unified pointer-based drag-and-drop for agenda cards (works on desktop mouse, mobile touch, and tablet)
  useEffect(()=>{
    const cancelPending=()=>{
      if(touchSwapTimerRef.current){clearTimeout(touchSwapTimerRef.current);touchSwapTimerRef.current=null;}
      dragPendingRef.current=null;
    };
    const onPointerMove=(e:PointerEvent)=>{
      const pending=dragPendingRef.current;
      if(pending&&!dragActiveRef.current){
        const dx=Math.abs(e.clientX-pending.x);
        const dy=Math.abs(e.clientY-pending.y);
        if(pending.pointerType==='mouse'&&(dx>6||dy>6)){
          if(touchSwapTimerRef.current){clearTimeout(touchSwapTimerRef.current);touchSwapTimerRef.current=null;}
          dragActiveRef.current=pending.id;
          setDragAptId(pending.id);
          setDragPreview({label:pending.label,x:e.clientX,y:e.clientY});
        }else if(pending.pointerType!=='mouse'&&(dx>10||dy>10)){
          cancelPending();
          return;
        }
      }
      if(!dragActiveRef.current)return;
      setDragPreview(prev=>prev?{...prev,x:e.clientX,y:e.clientY}:null);
      const container=timelineRef.current;
      if(container){
        const rect=container.getBoundingClientRect();
        if(e.clientY<rect.top+48)container.scrollTop-=12;
        else if(e.clientY>rect.bottom-48)container.scrollTop+=12;
      }
      const el=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-apt-id]') as HTMLElement|null;
      const tid=el?.getAttribute('data-apt-id')||'';
      const isBooked=el?.getAttribute('data-apt-booked')==='1';
      if(tid&&isBooked&&tid!==dragActiveRef.current){
        if(dragOverRef.current!==tid){
          dragOverRef.current=tid;
          setDragOverAptId(tid);
        }
      }else if(dragOverRef.current){
        dragOverRef.current='';
        setDragOverAptId('');
      }
    };
    const onTouchMove=(e:TouchEvent)=>{
      if(dragActiveRef.current){
        e.preventDefault();
      }
    };
    const onPointerEnd=()=>{
      cancelPending();
      if(!dragActiveRef.current)return;
      const src=dragActiveRef.current;
      const dst=dragOverRef.current;
      dragActiveRef.current='';
      dragOverRef.current='';
      setDragPreview(null);
      suppressClickUntilRef.current=Date.now()+400;
      if(dst&&dst!==src){
        setDragAptId('');
        setDragOverAptId('');
        void mutateRef.current?.('swap_appointments',{id1:src,id2:dst},false);
      }
    };
    window.addEventListener('pointermove',onPointerMove);
    window.addEventListener('touchmove',onTouchMove,{passive:false});
    window.addEventListener('pointerup',onPointerEnd);
    window.addEventListener('pointercancel',onPointerEnd);
    return()=>{
      window.removeEventListener('pointermove',onPointerMove);
      window.removeEventListener('touchmove',onTouchMove);
      window.removeEventListener('pointerup',onPointerEnd);
      window.removeEventListener('pointercancel',onPointerEnd);
    };
  },[]);

  // Auto-center the scrollable agenda timeline on the current/next appointment, pausing 30s after manual scroll
  useEffect(()=>{
    const isInteracting=Boolean(modal||selectedAptId||dragAptId);
    if(wasInteractingRef.current&&!isInteracting){
      lastManualScrollRef.current=0;
    }
    wasInteractingRef.current=isInteracting;
    if(!autoCenter||isInteracting||tab!=='agenda'||agendaRange!=='day'||!data?.shop?.active)return;
    const shopTz=data.shop.cfg?.timezone||'America/Sao_Paulo';
    if(date!==today(shopTz))return;

    const centerTimeline=()=>{
      const container=timelineRef.current;
      if(!container||modal||selectedAptId||dragAptId)return;
      if(Date.now()-lastManualScrollRef.current<30000)return;
      const nowMs=Date.now();
      const dayApts=(data.appointments||[])
        .filter((a:Row)=>localDay(a.starts)===date&&(agendaChair==='all'||!a.professional||a.professional===agendaChair)&&a.status!=='cancelled')
        .sort((a:Row,b:Row)=>a.starts.localeCompare(b.starts));
      if(!dayApts.length)return;
      const current=dayApts.find((a:Row)=>Date.parse(a.starts)<=nowMs&&Date.parse(a.ends)>=nowMs)
        || dayApts.find((a:Row)=>Date.parse(a.starts)>nowMs)
        || dayApts[dayApts.length-1];
      if(!current)return;
      const el=container.querySelector(`[data-apt-id="${current.id}"]`) as HTMLElement|null;
      if(!el)return;
      const targetTop=Math.max(0,el.offsetTop-container.clientHeight/2+el.clientHeight/2);
      autoScrollingRef.current=true;
      container.scrollTo({top:targetTop,behavior:'smooth'});
      setTimeout(()=>{autoScrollingRef.current=false;},600);
    };

    const t0=setTimeout(centerTimeline,180);
    const iv=setInterval(centerTimeline,10000);
    return()=>{clearTimeout(t0);clearInterval(iv);};
  },[autoCenter,tab,agendaRange,date,agendaChair,agendaExpanded,data?.appointments,data?.shop?.active,data?.shop?.cfg?.timezone,modal,selectedAptId,dragAptId]);

  useEffect(()=>{
    if(!isLoaded||!sessionLoaded)return;
    if(isSignedIn&&session)load();
    else if(!isSignedIn)location.assign('/entrar?next=/painel');
  },[isLoaded,sessionLoaded,isSignedIn,session?.id]);

  useEffect(()=>{
    if(!data?.shop.active)return;
    const tick=()=>{if(document.visibilityState==='visible')void loadNotifications();};
    const timer=window.setInterval(tick,45000);
    document.addEventListener('visibilitychange',tick);
    return()=>{
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',tick);
    };
  },[data?.shop.active,loadNotifications]);

  useEffect(()=>{
    if(!data?.shop.id)return;
    const key=`kroner:whatsapp-shortcut-done:${data.shop.id}:${identity.id||'owner'}`;
    try{
      setWhatsappShortcutDone(localStorage.getItem(key)==='1');
    }catch{
      setWhatsappShortcutDone(false);
    }
  },[data?.shop.id,identity.id]);

  const markWhatsappShortcutDone=useCallback(()=>{
    if(data?.shop.id){
      const key=`kroner:whatsapp-shortcut-done:${data.shop.id}:${identity.id||'owner'}`;
      try{localStorage.setItem(key,'1');}catch{}
    }
    setWhatsappShortcutDone(true);
    showToast('Atalho rápido do WhatsApp marcado como configurado!');
  },[data?.shop.id,identity.id,showToast]);

  useEffect(()=>{
    if(!selectedAptId||modal)return;
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape')setSelectedAptId('');
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[selectedAptId,modal]);

  useEffect(()=>{
    const isMem=modal?.type==='membership';
    const activeSvcs=isMem?memDraft.services:booking.services;
    const activePeriod=isMem?memDraft.period:booking.period;
    const activeDay=isMem?memDraft.day:booking.day;
    const prof=(role==='employee'&&modal?.type==='booking')?(identity.id||ownerChair):((isMem?memDraft.professional:booking.professional)||ownerChair||data?.professionals?.[0]?.id);
    if(!modal||!['booking','move','membership'].includes(modal.type)||!data||!activeSvcs?.length||!prof){
      SL([]);
      setManualDates([]);
      return;
    }
    let active=true;
    if(modal.type==='move'){
      setManualBusy(true);
      call('team:slots',{professional:prof,services:activeSvcs,day:activeDay,period:activePeriod})
        .then(s=>{if(active){SL(Array.isArray(s)?s:[]);}})
        .catch(e=>{if(active)E(e.message);})
        .finally(()=>{if(active)setManualBusy(false);});
      return()=>{active=false;};
    }
    // For manual booking & membership: load calendar availability across upcoming days just like client /b/[slug]
    setManualBusy(true);
    setManualDates([]);
    SL([]);
    const tzName=data.shop?.cfg?.timezone||'America/Sao_Paulo';
    const base=new Date(today(tzName)+'T12:00:00Z');
    const maxHorizon=Math.min(Number(data.shop?.cfg?.maxDays||21),30);
    const allDays=Array.from({length:maxHorizon+1},(_,i)=>{
      const d=new Date(base);
      d.setUTCDate(d.getUTCDate()+i);
      return d.toISOString().slice(0,10);
    });
    (async()=>{
      const collected:Array<{day:string;slots:Row[]}>=[];
      for(let i=0;i<allDays.length;i+=7){
        if(!active)return;
        const batch=await Promise.all(
          allDays.slice(i,i+7).map(async(d)=>{
            try{
              const res=await call('team:slots',{professional:prof,services:activeSvcs,day:d,period:activePeriod});
              return{day:d,slots:Array.isArray(res)?res:[]};
            }catch{
              return{day:d,slots:[]};
            }
          })
        );
        collected.push(...batch);
        if(active){
          setManualDates([...collected]);
          const matched=collected.find(x=>x.day===(isMem?memDraft.day:bookingDayRef.current));
          if(matched)SL(matched.slots);
        }
      }
    })()
      .catch(e=>{if(active)E((e as Error).message);})
      .finally(()=>{if(active)setManualBusy(false);});
    return()=>{active=false;};
  },[modal?.type,booking.professional,booking.period,booking.services,memDraft.professional,memDraft.period,memDraft.services,modal?.type==='move'?booking.day:'',data?.shop.slug,ownerChair,role,identity.id,call]);

  const mutate=async(action:string,payload:Row,close=true)=>{
    B(true);E('');
    try{
      await call(action,{...payload,request_id:crypto.randomUUID()});
      if(close)M(null);
      await load();
      Toast('Salvo com sucesso.');
      setTimeout(()=>Toast(''),4000);
      return true;
    }catch(e){
      E((e as Error).message);
      return false;
    }finally{
      B(false);
    }
  };
  mutateRef.current=mutate;

  const clientObj=(id:string)=>data?.clients.find(c=>c.id===id);
  const client=(id:string,fallbackName?:string|null)=>clientObj(id)?.name||fallbackName||'Cliente';
  const clientPhone=(id:string)=>clientObj(id)?.phone||'';
  const paid=(id:string)=>data?.payments.filter(p=>p.charge===id).reduce((n,p)=>n+p.amount,0)||0;
  const tz=cfg.timezone||'America/Sao_Paulo';
  const at=(value:string)=>formatInTimeZone(value,tz,'HH:mm');
  const localDay=(value:string)=>formatInTimeZone(value,tz,'yyyy-MM-dd');

  const filteredAppointments=(data?.appointments||[])
    .filter(a=>{
      const d=localDay(a.starts);
      if(agendaRange==='day' && d!==date)return false;
      if(agendaRange==='week'){
        const end=shiftIsoDay(date,6);
        if(d<date||d>end)return false;
      }
      if(agendaRange==='month' && d.slice(0,7)!==date.slice(0,7))return false;
      if(agendaChair!=='all' && a.professional && a.professional!==agendaChair)return false;
      return true;
    })
    .sort((a,b)=>a.starts.localeCompare(b.starts));

  const dayAllAppointments=(data?.appointments||[])
    .filter(a=>localDay(a.starts)===date && (agendaChair==='all'||!a.professional||a.professional===agendaChair));

  const selectedApt=selectedAptId?(filteredAppointments.find(a=>a.id===selectedAptId)||null):null;
  const selectedAptCharge=selectedApt?data?.charges.find(c=>c.appointment===selectedApt.id):null;
  const selectedAptPaid=selectedAptCharge?paid(selectedAptCharge.id):0;

  const pending=data?.charges.filter(c=>c.direction==='in'&&paid(c.id)<c.amount)||[];
  const reportPayments=data?.payments.filter(p=>p.settles_on>=from&&p.settles_on<=to)||[];
  const total=(direction:string,rows:Row[],exclude=false)=>rows.reduce((n,p)=>{
    const c=data?.charges.find(c=>c.id===p.charge);
    return c?.direction===direction&&(!exclude||c?.category!=='injection')?n+p.amount-p.fee:n;
  },0);
  const allDue=data?.charges.filter(c=>c.due>=from&&c.due<=to)||[];

  const notices:Row[]=[];
  const shopDisplayLabel=(name||data?.shop.name||'nossa barbearia').trim();
  const baseBookingLink=data?.shop.slug&&typeof window!=='undefined'
    ? (role==='employee'&&identity.id?`${location.origin}/b/${data.shop.slug}?p=${identity.id}`:`${location.origin}/b/${data.shop.slug}`)
    : '';
  pending.filter(c=>debtStatus(c.amount,paid(c.id),c.due,cfg.grace)==='Atrasado').forEach(c=>{
    const remaining=c.amount-paid(c.id);
    const clName=client(c.client);
    const first=clName.trim().split(/\s+/)[0]||'parceiro';
    const digits=toWhatsAppDigits(clientPhone(c.client));
    const dueBr=(c.due||'').slice(0,10).split('-').reverse().join('/');
    const waMsg=digits
      ? `https://wa.me/${digits}?text=${encodeURIComponent(`Fala, ${first}! Tudo bem? Passando aqui da ${shopDisplayLabel} só para lembrar gentilmente que ficou uma pendência em aberto de ${money(remaining)} referente a "${c.description}"${dueBr?` (vencimento em ${dueBr})`:''}. Assim que puder me dar um retorno para acertarmos, agradeço demais! Valeu! 🤝`)}`
      : '';
    notices.push({
      title:c.category==='monthly'?'Mensalidade em atraso':'Pagamento em atraso',
      text:`${clName} · ${c.description} · ${money(remaining)}`,
      tab:'clients',
      danger:true,
      whatsappHref:waMsg,
      whatsappLabel:'Lembrar no WhatsApp'
    });
  });

  const registeredClients=data?data.clients.filter(c=>(c as Row).is_registered??Boolean(c.user_id)):[];
  registeredClients.forEach(c=>{
    const last=data?.appointments.filter(a=>a.client===c.id&&a.status==='done').sort((a,b)=>b.starts.localeCompare(a.starts))[0];
    const diffDays=last?Math.floor((Date.now()-Date.parse(last.starts))/86400000):0;
    if(last&&diffDays>(cfg.returnDays||30)){
      const first=(c.name||'').trim().split(/\s+/)[0]||'parceiro';
      const digits=toWhatsAppDigits(c.phone);
      const canShare=role==='owner'||role==='partner'||identity.can_share_link;
      const linkPart=canShare&&baseBookingLink?` Se quiser já escolher o melhor horário direto na nossa agenda: ${baseBookingLink}`:' Me chama aqui que já separo um horário top pra você!';
      const waMsg=digits
        ? `https://wa.me/${digits}?text=${encodeURIComponent(`Fala, ${first}! Tudo certo, parceiro? Já faz ${diffDays} dias desde o seu último corte aqui na ${shopDisplayLabel}! Bora dar um talento no visual essa semana?${linkPart} 💈`)}`
        : '';
      notices.push({
        title:`Cliente há +${cfg.returnDays||30} dias sem cortar`,
        text:`${c.name} · há ${diffDays} dias (último em ${localDay(last.starts).split('-').reverse().join('/')})`,
        tab:'clients',
        whatsappHref:waMsg,
        whatsappLabel:'Chamar no WhatsApp'
      });
    }
  });

  data?.recurring.filter(r=>r.variable&&r.active).forEach(r=>notices.push({title:'Confira o valor deste mês',text:r.name+' · vencimento dia '+r.day,tab:'finance'}));

  const shopDay=formatInTimeZone(new Date(),data?.shop.cfg.timezone||'America/Sao_Paulo','yyyy-MM-dd');
  const calendarEvents=(data?.calendar||[]).map((ev:Row)=>({date:ev.day,name:ev.name,scope:ev.scope}));
  const myHolidayDecisions:Record<string,string>=(data as any)?.myHolidayDecisions||cfg.holidayDecisions||{};
  const holidays=pendingHolidays(shopDay,myHolidayDecisions,cfg.state,calendarEvents);
  const allUpcomingHolidays=pendingHolidays(shopDay,{},cfg.state,calendarEvents);
  for(const item of allUpcomingHolidays){
    const decision=myHolidayDecisions?.[item.date]||null;
    const statusText=decision==='open'
      ?' · Decisão atual: Vou trabalhar (você pode alterar a qualquer momento)'
      :decision==='closed'
        ?' · Decisão atual: Não vou trabalhar (agenda fechada nesta data)'
        :'';
    notices.push({
      title:item.stage===7?'Feriado nesta semana':item.stage===14?'Feriado nas próximas duas semanas':'Feriado nos próximos 30 dias',
      text:item.name+' · '+item.date.split('-').reverse().join('/')+' · '+item.scope+statusText,
      tab:'notices',
      holiday:item.date,
      holidayName:item.name,
      holidayDecision:decision
    });
  }
  const unreadStoredCount=storedNotices.filter(n=>!n.readAt).length;
  const showWhatsappShortcutNotice=Boolean(data?.shop.active&&(role==='owner'||role==='partner'||identity.can_share_link)&&!whatsappShortcutDone);
  const unreadNoticesCount=notices.filter(n=>!n.holidayDecision).length+unreadStoredCount+(showWhatsappShortcutNotice?1:0);

  async function markStoredNoticeRead(id:string,targetTab?:string){
    setStoredNotices(prev=>prev.map(n=>n.id===id?{...n,readAt:n.readAt||new Date().toISOString()}:n));
    try{await call('notify:mark_read',{id});}catch{}
    if(targetTab && targetTab!=='notices')T(targetTab);
  }

  async function markAllStoredNoticesRead(){
    const nowIso=new Date().toISOString();
    setStoredNotices(prev=>prev.map(n=>({...n,readAt:n.readAt||nowIso})));
    try{await call('notify:mark_all_read');}catch{}
  }

  async function decideHoliday(holidayDate:string,decision:'open'|'closed',confirmConflicts=false){
    const msg=decision==='open'
      ?'Salvo: você vai trabalhar. O feriado continua na aba de Avisos caso queira mudar de ideia, sem novos alertas.'
      :'Salvo: agenda fechada no feriado. Lembre-se de avisar clientes que já estavam agendados, caso haja.';
    try{
      if(decision==='closed'&&!confirmConflicts){
        const checkRes=await call('team:holiday',{date:holidayDate,decision,confirm_conflicts:false}) as {ok?:boolean;needsConfirmation?:boolean;conflicts?:number};
        if(checkRes?.needsConfirmation){
          setHolidayConfirm({date:holidayDate,conflicts:Number(checkRes.conflicts||1)});
          return;
        }
      }
      if(role!=='owner'){
        const ok=await mutate('team:holiday',{date:holidayDate,decision,confirm_conflicts:confirmConflicts},false);
        if(ok){setHolidayConfirm(null);Toast(msg);setTimeout(()=>Toast(''),5000);}
        return;
      }
      const nextCfg:Row={...cfg,holidayDecisions:{...(cfg.holidayDecisions||{}),[holidayDate]:decision}};
      C(nextCfg);
      if(data?.shop.active){
        const normalized=phone(nextCfg.phone||data.shop.cfg.phone||'34999990000');
        const ok=await mutate('settings',{name,cfg:{...settingsValues(nextCfg),phone:normalized,setupStep:step},activate:true},false);
        if(ok){
          await call('team:holiday',{date:holidayDate,decision,confirm_conflicts:true});
          setHolidayConfirm(null);
          Toast(msg);
          setTimeout(()=>Toast(''),5000);
        }
      }else{
        setHolidayConfirm(null);
        Toast(msg);
        setTimeout(()=>Toast(''),5000);
      }
    }catch(e){
      E((e as Error).message);
    }
  }

  async function lookupCep(rawCep:string){
    const postal=String(rawCep||'').replace(/\D/g,'');
    if(postal.length!==8)return;
    try{
      const response=await fetch('https://viacep.com.br/ws/'+postal+'/json/');
      if(!response.ok)return;
      const address=await response.json();
      if(address.erro)return;
      C(prev=>({
        ...prev,
        cep:postal,
        city:address.localidade||prev.city,
        state:(address.uf||prev.state||'').toUpperCase(),
        ibge:address.ibge||prev.ibge,
        address:address.logradouro||prev.address,
        district:address.bairro||prev.district
      }));
      Toast('Cidade e endereço preenchidos pelo CEP.');
      setTimeout(()=>Toast(''),3500);
    }catch{}
  }

  async function saveSettings(activate=false,nextStep=step):Promise<boolean>{
    try{
      const normalized=phone(cfg.phone);
      const ok=await mutate('settings',{name,cfg:{...settingsValues(cfg),phone:normalized,setupStep:nextStep},activate},false);
      if(ok){
        ST(nextStep);
        if(activate){
          if(!whatsappShortcutDone&&nextStep===5){
            setAutopilotSubStep(1);
            setAutopilotHasBusiness(null);
            setShowAutopilotStep(true);
            T('settings');
          }else{
            setShowAutopilotStep(false);
            T('overview');
          }
        }
      }
      return ok;
    }catch(e){
      E((e as Error).message);
      return false;
    }
  }

  function openBooking(a?:Row){
    const existingClient=a?clientObj(a.client):null;
    const activeServices=(data?.services||[]).filter((s:Row)=>s.active);
    BO({
      client:a?.client||'',
      name:existingClient?.name||a?.client_name||'',
      phone:existingClient?.phone||'',
      professional:a?.professional||(agendaChair!=='all'?agendaChair:ownerChair)||data?.professionals?.[0]?.id||'',
      services:a?a.services.map((s:Row)=>s.id):(activeServices.length===1?[activeServices[0].id]:[]),
      day:a?localDay(a.starts):date,
      period:'morning',
      start:'',
      id:a?.id
    });
    SL([]);
    setManualDates([]);
    M({type:a?'move':'booking'});
  }

  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();
    const f=Object.fromEntries(new FormData(e.currentTarget));
    const p:Row={...f};
    try{
      switch(modal?.type){
        case 'client':
          p.phone=phone(String(p.phone));
          await mutate('client',p);
          break;
        case 'service':
          p.price=cents(p.price);
          p.duration=Number(p.duration);
          await mutate('service',{...p,id:modal.item?.id,active:p.active!=='false'});
          break;
        case 'finish':
          p.amount=cents(p.amount||0);
          await mutate('finish',{...p,id:modal.item.id});
          break;
        case 'pay':
          p.amount=cents(p.amount);
          await mutate('pay',{...p,charge:modal.item.id});
          break;
        case 'charge':
          p.amount=cents(p.amount);
          p.paid=p.paid==='on';
          await mutate('charge',p);
          break;
        case 'product':
          p.cost=cents(p.cost);
          p.price=cents(p.price);
          p.minimum=Number(p.minimum);
          await mutate('product',p);
          break;
        case 'stock':
          p.quantity=Number(p.quantity);
          p.paid=p.paid==='on';
          await mutate('stock',{...p,id:modal.item.id});
          break;
        case 'block':
          p.start=fromZonedTime(String(p.start),tz).toISOString();
          p.end=fromZonedTime(String(p.end),tz).toISOString();
          await mutate('block',p);
          break;
        case 'recurring':
          p.amount=cents(p.amount||0);
          p.variable=p.variable==='on';
          p.day=Number(p.day);
          await mutate('recurring',p);
          break;
        case 'membership': {
          const prof=memDraft.professional||ownerChair||data?.professionals?.[0]?.id||'';
          const rawPhone=String(memDraft.phone||'').trim();
          const weekday=new Date((memDraft.day||today())+'T12:00:00Z').getUTCDay();
          await mutate('membership',{
            professional:prof,
            client:String(memDraft.client||''),
            name:String(memDraft.name||'').trim(),
            phone:rawPhone?phone(rawPhone):'',
            frequency:memDraft.frequency||'weekly',
            billing_timing:memDraft.billing_mode==='fixed_day'?'before':'after',
            due_day:memDraft.billing_mode==='fixed_day'?Math.max(1,Math.min(28,Number(memDraft.due_day||5))):0,
            price:cents(memDraft.price),
            weekday,
            time:memDraft.time,
            services:memDraft.services,
          });
          break;
        }
        case 'booking':
        case 'move': {
          const prof=(role==='employee'&&modal.type==='booking')?(identity.id||ownerChair):(booking.professional||ownerChair||data?.professionals?.[0]?.id);
          const payload:Row={...booking,professional:prof};
          if(modal.type==='booking'){
            const rawPhone=String(booking.phone||'').trim();
            payload.client=String(booking.client||'');
            payload.name=String(booking.name||'').trim();
            payload.phone=rawPhone?phone(rawPhone):'';
          }
          await mutate(modal.type==='move'?'move':'manual_book',payload);
          break;
        }
      }
    }catch(e){
      E((e as Error).message);
    }
  }

  async function copy(text:string){
    try{
      await navigator.clipboard.writeText(text);
      Toast('Copiado!');
      setTimeout(()=>Toast(''),3000);
      if(data?.shop?.slug && text.includes(data.shop.slug)){
        void call('share_ping').catch(()=>{});
      }
    }catch{
      E('Não foi possível copiar. Selecione o link e copie manualmente.');
    }
  }

  const handleSignOut=async()=>{
    try{
      sessionStorage.removeItem('kroner:convite');
      for(const k of Object.keys(sessionStorage)){
        if(k.startsWith('booking:'))sessionStorage.removeItem(k);
      }
    }catch{}
    await signOut();
    location.assign('/entrar');
  };

  if(loading)return (
    <>
      <KronnerEntrance loading={true} onComplete={handleEntranceDone} hasError={!!error}/>
      <div style={{minHeight:'100vh',background:'#0D6E52'}} aria-busy="true"/>
    </>
  );
  const currentEmail=user?.primaryEmailAddress?.emailAddress||'';
  if(platformAdmin)return (
    <>
      <KronnerEntrance loading={false} onComplete={handleEntranceDone} hasError={!!error}/>
      <PlatformAdminDashboard
        email={platformAdmin.email}
        call={call}
        onSignOut={handleSignOut}
      />
    </>
  );
  if(onboarding)return (
    <>
      <KronnerEntrance loading={false} onComplete={handleEntranceDone} hasError={!!error}/>
      <main className="login">
        <Link href="/" className="brand"><BrandLogo variant="dark" height={34}/></Link>
        <section className="login-card">
          <h1>Abrir minha barbearia</h1>
          <p>Você será o titular e terá a primeira cadeira. Se recebeu um convite de equipe, abra o link enviado pelo responsável.</p>
          {currentEmail&&(
            <p className="notice" style={{fontSize:13}}>
              Conta conectada: <strong>{currentEmail}</strong>. Se sua barbearia já existe em outro e-mail ou método de login (ex.: Google vs. código), troque de conta abaixo antes de criar uma nova.
            </p>
          )}
          {error&&<p role="alert" className="notice danger">{error}</p>}
          <div className="actions" style={{marginTop:12}}>
            <button disabled={busy} className="btn primary" onClick={async()=>{B(true);try{let ref='';try{const ts=Number(localStorage.getItem('kroner:ref_ts')||0);if(Date.now()-ts<30*86400*1000)ref=localStorage.getItem('kroner:ref')||'';}catch{}await call('create_shop',ref?{ref}:{});try{localStorage.removeItem('kroner:ref');localStorage.removeItem('kroner:ref_ts');}catch{}await load();}catch(e){E((e as Error).message);}finally{B(false);}}}>Criar minha barbearia</button>
            <button type="button" className="btn" onClick={async()=>{try{sessionStorage.removeItem('kroner:convite');for(const k of Object.keys(sessionStorage)){if(k.startsWith('booking:'))sessionStorage.removeItem(k);}}catch{}await signOut();location.assign('/entrar?next=/painel');}}>Entrar com outra conta</button>
          </div>
        </section>
      </main>
    </>
  );
  if(!data)return <div className="card"><h1>Não foi possível abrir o painel.</h1><p>{error}</p><button className="btn" onClick={load}>Tentar novamente</button></div>;

  const url=typeof window!=='undefined'?location.origin+'/b/'+data.shop.slug:'';
  const title=tabs.find(x=>x[0]===tab)?.[1];
  const paymentFields=<><Select label="Método" name="method" options={methods}/><div className="form-grid"><Field label="Data do pagamento" name="paid_on" type="date" value={today()}/><Field label="Disponível no caixa em" name="settles_on" type="date" value={today()}/></div><small>Taxas de cartão calculadas conforme as configurações. Pix e dinheiro sem desconto.</small></>;

  const dayReceived=total('in',data.payments.filter(p=>p.settles_on===date),true);
  async function releaseSafetyBuffer(aptId:string){
    setReleasedBuffers(prev=>({...prev,[aptId]:true}));
    try{
      await call('release_buffer',{p_appointment:aptId});
      await load();
      showToast('Intervalo de segurança liberado na agenda.');
    }catch(e){
      setReleasedBuffers(prev=>{const next={...prev};delete next[aptId];return next;});
      E((e as Error).message||'Não foi possível liberar o intervalo de segurança.');
    }
  }

  const bufferMinutes=Number(cfg.buffer??10);

  const isTeam=data.professionals.length>1;
  const isManager=role==='owner'||role==='partner';
  const canPay=isManager||identity.can_register_payment;
  const canSeeFinance=isManager||identity.finance;
  const visibleTabs=tabs.filter(([id])=>{
    if(id==='partner')return role==='owner'&&isPartner&&!cfg.hidePartnerTab;
    if(isManager)return true;
    if(id==='monthly')return identity.can_manage_memberships;
    if(id==='finance')return identity.finance;
    if(id==='reports')return identity.commission_enabled;
    if(id==='share')return identity.can_share_link;
    return true;
  });
  const effectiveDashScope=!isTeam?'all':isManager?dashScope:identity.id;
  const dashAppointments=effectiveDashScope==='all'?data.appointments:data.appointments.filter(a=>a.professional===effectiveDashScope);
  const shareUrl=role==='employee'&&identity.id?`${url}?p=${identity.id}`:url;
  const canEditSelectedApt=selectedApt&&(isManager||selectedApt.professional===identity.id);

  const navigateTab=(id:string)=>{
    if(!data.shop.active&&id!=='settings'){
      Toast('Conclua e ative as configurações da barbearia para liberar esta área.');
      setTimeout(()=>Toast(''),4000);
      MENU(false);
      return;
    }
    T(id);
    MENU(false);
  };

  const topPillTabs=visibleTabs.filter(([id])=>['overview','agenda','clients','finance','reports'].includes(id));
  const railGroup1=visibleTabs.filter(([id])=>['overview','agenda','clients','monthly'].includes(id));
  const railGroup2=visibleTabs.filter(([id])=>['team','finance','reports','share','partner','notices'].includes(id));
  const railGroup3=visibleTabs.filter(([id])=>['settings'].includes(id));

  // Real 6-day activity bars from dashAppointments (zero mock data)
  const sixDays=Array.from({length:6},(_,idx)=>{
    const dStr=shiftIsoDay(today(),-(5-idx));
    const count=dashAppointments.filter(a=>localDay(a.starts)===dStr&&a.status!=='cancelled').length;
    const label=new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC',weekday:'short'}).format(new Date(dStr+'T12:00:00Z')).replace('.','').slice(0,3);
    return {day:dStr,label,count};
  });
  const maxBar=Math.max(1,...sixDays.map(x=>x.count));
  const firstName=(identity.name||cfg.professional||name||'Kronner').trim().split(' ')[0];

  return (
    <>
      <KronnerEntrance loading={false} onComplete={handleEntranceDone} hasError={!!error}/>
      <div className={'kr-shell '+(waveReady?'kr-wave-ready':'')}>
      <a className="kl-skip" href="#painel-conteudo">Ir para o conteúdo principal</a>
      {data.shop.active&&tour<0&&!modal&&<HolidayPrompt items={holidays} identity={data.shop.id} day={shopDay} review={()=>T('notices')}/>}
      {showWhatsappShortcutNotice&&(
        <WhatsappShortcutPrompt
          identity={`${data.shop.id}:${identity.id||'owner'}`}
          day={shopDay}
          done={whatsappShortcutDone}
          blocked={tour>=0||Boolean(modal)||holidays.some(item=>item.days<=14)}
          onOpenTutorial={()=>T('share')}
          onMarkDone={markWhatsappShortcutDone}
        />
      )}
      {menu&&<div className="sidebar-backdrop" onClick={()=>MENU(false)} aria-hidden="true"/>}

      {/* Mobile Slide-Over Drawer */}
      <aside className={'kr-mobile-drawer '+(menu?'open':'')} aria-label="Menu mobile">
        <div className="split">
          <Link className="kr-topnav-brand" href="/"><BrandLogo variant="dark" height={28}/></Link>
          <button type="button" className="kr-icon-circle" aria-label="Fechar menu" onClick={()=>MENU(false)}><X size={18}/></button>
        </div>
        <div className="kr-mini-metric" style={{padding:'10px 12px'}}>
          <div>
            <strong>{name}</strong>
            <span>{ROLE_LABELS[role]}</span>
          </div>
        </div>
        <nav>
          {visibleTabs.map(([id,label,Icon])=>(
            <button key={id} type="button" className={tab===id?'active':''} onClick={()=>navigateTab(id)}>
              <Icon size={18}/>{label}
              {id==='notices'&&unreadNoticesCount>0&&<span className="kr-badge danger" style={{marginLeft:'auto'}}>{unreadNoticesCount}</span>}
            </button>
          ))}
        </nav>
        <div className="kr-actions-row">
          <button type="button" className="btn small" onClick={()=>{MENU(false);TO(0);}}><HelpCircle size={15}/> Ajuda</button>
          <button type="button" className="btn small" onClick={handleSignOut}><LogOut size={15}/> Sair</button>
        </div>
      </aside>

      {/* Floating Top Pill Navigation Bar (inside sticky backdrop so scrolling content never peeks above) */}
      <div className="kr-topnav-sticky">
      <header className="kr-topnav">
        <div className="kr-topnav-left">
          <button type="button" className="kr-mobile-trigger" onClick={()=>MENU(!menu)} aria-label="Abrir menu">
            <Menu size={19}/>
          </button>
          <Link className="kr-topnav-brand" href="/"><BrandLogo variant="dark" height={28}/></Link>
        </div>

        <nav className="kr-topnav-pills" aria-label="Navegação principal">
          {topPillTabs.map(([id,label])=>(
            <button
              key={id}
              type="button"
              className={'kr-topnav-pill '+(tab===id?'active':'')}
              onClick={()=>navigateTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="kr-topnav-right">
          <button type="button" className="kr-icon-circle" aria-label="Avisos" onClick={()=>navigateTab('notices')}>
            <Bell size={18}/>
            {unreadNoticesCount>0&&<span className="kr-icon-dot"/>}
          </button>
          <button type="button" className="kr-icon-circle" aria-label="Conhecer o sistema" onClick={()=>TO(0)}>
            <HelpCircle size={18}/>
          </button>
          <div className="kr-user-chip">
            <span className="kr-user-avatar">{firstName.slice(0,1).toUpperCase()}</span>
            <span className="kr-user-meta">
              <strong>{name}</strong>
              <small>{ROLE_LABELS[role]}</small>
            </span>
          </div>
        </div>
      </header>
      </div>

      <div className="kr-body-grid">
        {/* 3-Group Floating Left Icon Rail */}
        <aside className="kr-rail" aria-label="Atalhos laterais">
          <div className="kr-rail-group">
            {railGroup1.map(([id,label,Icon])=>(
              <button
                key={id}
                type="button"
                aria-label={label}
                data-tip={label}
                className={'kr-rail-btn '+(tab===id?'active':'')}
                onClick={()=>navigateTab(id)}
              >
                <Icon size={19}/>
              </button>
            ))}
          </div>
          {railGroup2.length>0&&(
            <div className="kr-rail-group">
              {railGroup2.map(([id,label,Icon])=>(
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  data-tip={label}
                  className={'kr-rail-btn '+(tab===id?'active':'')}
                  onClick={()=>navigateTab(id)}
                >
                  <Icon size={19}/>
                  {id==='notices'&&unreadNoticesCount>0&&<span className="kr-rail-badge">{unreadNoticesCount}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="kr-rail-group">
            {railGroup3.map(([id,label,Icon])=>(
              <button
                key={id}
                type="button"
                aria-label={label}
                data-tip={label}
                className={'kr-rail-btn '+(tab===id?'active':'')}
                onClick={()=>navigateTab(id)}
              >
                <Icon size={19}/>
              </button>
            ))}
            <button type="button" aria-label="Sair da conta" data-tip="Sair da conta" className="kr-rail-btn" onClick={handleSignOut}>
              <LogOut size={18}/>
            </button>
          </div>
        </aside>

        <main id="painel-conteudo" className="kr-main">
          {tab!=='overview'&&(
            <div className="kr-greeting-row">
              <div>
                <h1>{title}</h1>
                <p className="kr-sub">{descriptions[tab]}</p>
              </div>
              {data.shop.active&&tab!=='agenda'&&(
                <button type="button" className="kr-pill-cta primary" onClick={()=>openBooking()}>
                  <Plus size={17}/> Novo agendamento
                </button>
              )}
            </div>
          )}

          {error&&!modal&&<div role="alert" className="notice danger">{error}<button onClick={()=>E('')}>×</button></div>}
          {toast&&<div role="status" className="toast"><Check size={17}/>{toast}</div>}

          {tab==='overview'&&(
            <>
              <div className="kr-greeting-row">
                <h1>Bem-vindo de volta, <span>{firstName}</span></h1>
                <div className="kr-greeting-actions">
                  {isTeam&&isManager&&(
                    <label className="kr-inline-select">
                      <select aria-label="Escopo da dashboard" value={dashScope} onChange={e=>setDashScope(e.target.value)}>
                        <option value="all">Visão geral da barbearia</option>
                        <option value={identity.id}>Minha dashboard</option>
                        {data.professionals.filter(p=>p.id!==identity.id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                  )}
                  {data.shop.active&&(
                    <button type="button" className="kr-pill-cta primary" onClick={()=>openBooking()}>
                      <Plus size={17}/> Novo agendamento
                    </button>
                  )}
                </div>
              </div>

              <div className="kr-bento">
                {/* Focal Emerald Metric Card */}
                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>{canSeeFinance?'Resumo financeiro':'Resumo da agenda'}</h2>
                      <small>{effectiveDashScope==='all'?'Toda a barbearia':'Perfil selecionado'}</small>
                    </div>
                    <button type="button" className="kr-corner-btn" aria-label="Abrir detalhes" onClick={()=>T(canSeeFinance?'finance':'agenda')}>
                      <ArrowUpRight size={16}/>
                    </button>
                  </div>
                  <div className="kr-emerald-card">
                    <div className="kr-emerald-top">
                      <span>{canSeeFinance?'Recebido hoje (líquido)':'Agendamentos hoje'}</span>
                      {canSeeFinance?<Wallet size={17}/>:<CalendarDays size={17}/>}
                    </div>
                    <div className="kr-emerald-val">
                      {canSeeFinance
                        ? money(total('in',data.payments.filter(p=>p.settles_on===today()),true))
                        : dashAppointments.filter(a=>localDay(a.starts)===today()&&a.status==='booked').length}
                    </div>
                    <div className="kr-emerald-foot">
                      <span>{name}</span>
                      <span>{dashAppointments.filter(a=>a.status==='done').length} concluídos</span>
                    </div>
                  </div>
                  <div className="kr-mini-metric">
                    <div>
                      <span>{canSeeFinance?'A receber em aberto':'Hoje na agenda'}</span>
                      <strong>
                        {canSeeFinance
                          ? money(pending.reduce((n,c)=>n+c.amount-paid(c.id),0))
                          : dashAppointments.filter(a=>localDay(a.starts)===today()&&a.status==='booked').length}
                      </strong>
                    </div>
                    <span className="kr-tag emerald">
                      {canSeeFinance?`${pending.length} aberto(s)`:'Ativo'}
                    </span>
                  </div>
                </section>

                {/* Real 6-Day Hatched Emerald Activity Bar Chart */}
                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Movimento da semana</h2>
                      <small>Atendimentos confirmados nos últimos 6 dias</small>
                    </div>
                    <button type="button" className="kr-corner-btn" aria-label="Ver relatórios" onClick={()=>T(isManager||identity.commission_enabled?'reports':'agenda')}>
                      <ArrowUpRight size={16}/>
                    </button>
                  </div>
                  <div className="kr-bars" aria-label="Gráfico de atendimentos dos últimos 6 dias">
                    {sixDays.map(item=>{
                      const pct=Math.max(14,Math.round((item.count/maxBar)*100));
                      const isPeak=item.count>0&&item.count===maxBar;
                      return (
                        <div className="kr-bar-col" key={item.day}>
                          <div className="kr-bar-wrap">
                            {isPeak&&<span className="kr-bar-pill">{item.count}</span>}
                            <div
                              className={'kr-bar-fill '+(isPeak?'peak':'')}
                              style={{height:`${pct}%`}}
                              title={`${item.label}: ${item.count} atendimento(s)`}
                            />
                          </div>
                          <span className="kr-bar-label">{item.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Quick Share / Productivity Bento Card */}
                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>{isManager||identity.can_share_link?'Link de agendamento':'Sua produtividade'}</h2>
                      <small>{isManager||identity.can_share_link?'Compartilhe com seus clientes':'Resumo da sua cadeira'}</small>
                    </div>
                    <button type="button" className="kr-corner-btn" aria-label="Abrir" onClick={()=>T(isManager||identity.can_share_link?'share':'agenda')}>
                      <ArrowUpRight size={16}/>
                    </button>
                  </div>
                  <div className="kr-mini-metric">
                    <div>
                      <span>Hoje na agenda</span>
                      <strong>{dashAppointments.filter(a=>localDay(a.starts)===today()&&a.status==='booked').length}</strong>
                    </div>
                    <span className="kr-tag neutral">{registeredClients.length} clientes</span>
                  </div>
                  {(isManager||identity.can_share_link)&&(
                    <>
                      <div className="link-box" style={{margin:0,fontSize:'0.78rem'}}>{shareUrl}</div>
                      <div className="kr-actions-row">
                        <button type="button" className="btn primary small" onClick={()=>copy(shareUrl)}><Copy size={14}/> Copiar</button>
                        <a href={shareUrl} target="_blank" rel="noreferrer" className="btn small">Abrir <ArrowUpRight size={13}/></a>
                      </div>
                    </>
                  )}
                </section>
              </div>

              <div className="kr-bento-wide">
                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Próximos horários</h2>
                      <small>Clique em um atendimento para abrir na agenda</small>
                    </div>
                    <button type="button" className="text-btn" onClick={()=>T('agenda')}>Ver agenda →</button>
                  </div>
                  {dashAppointments.filter(a=>a.status==='booked'&&a.starts>=new Date().toISOString()).slice(0,5).map(a=>(
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={()=>{D(localDay(a.starts));setSelectedAptId(a.id);T('agenda');}}
                      onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){D(localDay(a.starts));setSelectedAptId(a.id);T('agenda');}}}
                      className="appointment-preview clickable-preview"
                      key={a.id}
                    >
                      <b>{at(a.starts)}</b>
                      <span>
                        <strong>{client(a.client,a.client_name)}</strong>
                        <small>{localDay(a.starts).split('-').reverse().join('/')} · {a.services.map((s:Row)=>s.name).join(' + ')}{isTeam&&effectiveDashScope==='all'?' · '+(data.professionals.find(p=>p.id===a.professional)?.name||''):''}</small>
                      </span>
                      <span className="badge">Agendado</span>
                    </div>
                  ))}
                  {!dashAppointments.some(a=>a.status==='booked'&&a.starts>=new Date().toISOString())&&<Empty title="Agenda pronta para receber." text="Compartilhe seu link ou cadastre o primeiro atendimento."/>}
                </section>

                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Avisos e atenção</h2>
                      <small>{unreadNoticesCount>0?`${unreadNoticesCount} pendência(s) para revisar`:'Tudo em dia por aqui'}</small>
                    </div>
                    <button type="button" className="kr-corner-btn" aria-label="Ver avisos" onClick={()=>T('notices')}>
                      <ArrowUpRight size={16}/>
                    </button>
                  </div>
                  {[
                    ...(showWhatsappShortcutNotice?[{title:'Atalho rápido no WhatsApp',text:'Configure /agendamento ou @@agendar para enviar seu link em segundos',tab:'share',id:''}]:[]),
                    ...storedNotices.filter(n=>!n.readAt).map(n=>({title:n.title,text:n.body,tab:n.tab||'notices',id:n.id})),
                    ...notices.map(n=>({title:n.title,text:n.text,tab:n.tab,id:''})),
                  ].slice(0,3).map((n,i)=>(
                    <div key={n.id||i} className="kr-mini-metric" style={{cursor:'pointer'}} onClick={()=>n.id?markStoredNoticeRead(n.id,n.tab):T(n.tab)}>
                      <div>
                        <strong style={{fontSize:'0.88rem'}}>{n.title}</strong>
                        <span>{n.text}</span>
                      </div>
                    </div>
                  ))}
                  {!notices.length&&!unreadStoredCount&&!showWhatsappShortcutNotice&&<p className="kr-sub">Nenhum aviso pendente no momento.</p>}
                </section>
              </div>
            </>
          )}

          {tab==='share'&&(isManager||identity.can_share_link)&&(
            <div className="kr-module">
              <ShareGuide
                url={shareUrl}
                shortcutDone={whatsappShortcutDone}
                onMarkShortcutDone={markWhatsappShortcutDone}
                onShared={()=>{void call('share_ping').catch(()=>{});}}
              />
              {isTeam&&isManager&&(
                <section className="card kr-list-card">
                  <h3>Links individuais por profissional</h3>
                  <div className="kr-service-list">
                    {data.professionals.map(p=>{
                      const pUrl=`${url}?p=${p.id}`;
                      return (
                        <article className="kr-service-row" key={p.id}>
                          <div>
                            <strong>{p.name}</strong>
                            <div className="kr-cell-sub mono">{pUrl}</div>
                          </div>
                          <button type="button" className="btn small" onClick={()=>copy(pUrl)}><Copy size={13}/> Copiar link</button>
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

          {tab==='agenda'&&(
            <div className={agendaExpanded?'agenda-fullscreen':undefined}>
              {agendaExpanded&&(
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8,gap:8}}>
                  <strong style={{fontSize:16}}>Agenda ampliada</strong>
                  <button type="button" className="btn small" onClick={()=>setAgendaExpanded(false)}>
                    <Minimize2 size={14}/> Voltar
                  </button>
                </div>
              )}
              <div className="agenda-header-bar" style={{marginBottom:8}}>
                <div className="agenda-date-nav">
                  <button type="button" className="icon-btn" aria-label="Dia anterior" onClick={()=>D(shiftIsoDay(date,-1))}><ChevronLeft size={18}/></button>
                  <label className="agenda-date-picker" aria-label="Dia da agenda">
                    <CalendarDays size={16}/>
                    <span>{formatLongDayPt(date)}</span>
                    <input type="date" value={date} onChange={e=>D(e.target.value)} aria-label="Selecionar data"/>
                  </label>
                  <button type="button" className="icon-btn" aria-label="Próximo dia" onClick={()=>D(shiftIsoDay(date,1))}><ChevronRight size={18}/></button>
                </div>

                <div className="agenda-view-pills" role="group" aria-label="Modo de visualização">
                  <button type="button" className={agendaRange==='day'?'active':''} onClick={()=>setAgendaRange('day')}>Dia</button>
                  <button type="button" className={agendaRange==='week'?'active':''} onClick={()=>setAgendaRange('week')}>Semana</button>
                  <button type="button" className={agendaRange==='month'?'active':''} onClick={()=>setAgendaRange('month')}>Mês</button>
                </div>
              </div>

              <div className="agenda-subbar">
                <div className="actions" style={{margin:0}}>
                  {isTeam&&(
                    <label className="agenda-chair-filter" aria-label="Filtrar profissional">
                      <User size={16}/>
                      <select value={agendaChair} onChange={e=>setAgendaChair(e.target.value)}>
                        <option value="all">Toda a equipe</option>
                        {data.professionals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                  )}
                  {isManager&&<button type="button" className="btn" onClick={()=>M({type:'block'})}><Lock size={15}/> Bloquear período</button>}
                </div>
                <button type="button" className="btn primary" onClick={()=>openBooking()}><Plus size={17}/> Novo agendamento</button>
              </div>

              {!agendaExpanded&&(
              <div className="agenda-kpis" style={{marginBottom:10}}>
                <article className="agenda-kpi">
                  <span className="agenda-kpi-icon"><CalendarDays size={18}/></span>
                  <div>
                    <strong>{dayAllAppointments.filter(a=>a.status!=='cancelled').length}</strong>
                    <small>Agendamentos</small>
                  </div>
                </article>
                <article className="agenda-kpi">
                  <span className="agenda-kpi-icon green"><CheckCircle2 size={18}/></span>
                  <div>
                    <strong>{dayAllAppointments.filter(a=>a.status==='done').length}</strong>
                    <small>Concluídos</small>
                  </div>
                </article>
                <article className="agenda-kpi">
                  <span className="agenda-kpi-icon red"><XCircle size={18}/></span>
                  <div>
                    <strong>{dayAllAppointments.filter(a=>a.status==='absent').length}</strong>
                    <small>Não compareceu</small>
                  </div>
                </article>
                {canSeeFinance&&(
                <article className="agenda-kpi">
                  <span className="agenda-kpi-icon copper"><Wallet size={18}/></span>
                  <div>
                    <strong>{money(dayReceived)}</strong>
                    <small>Recebidos no dia</small>
                  </div>
                </article>
                )}
              </div>
              )}

              <div className="agenda-workspace full-width">
                <section className="card" style={{marginBottom:0,padding:'12px 14px'}}>
                  <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,marginBottom:8,flexWrap:'wrap'}}>
                    <small style={{color:'var(--muted)',flex:1,minWidth:180}}>
                      {dragAptId
                        ? 'Modo troca ativo: toque ou solte sobre outro horário em aberto para trocar.'
                        : 'Toque em um horário para abrir os detalhes ou segure e arraste sobre outro para trocar.'}
                    </small>
                    <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                      <label className="agenda-switch">
                        <input type="checkbox" checked={autoCenter} onChange={e=>{const v=e.target.checked;if(v)lastManualScrollRef.current=0;setAutoCenter(v);}}/>
                        <span className="agenda-switch-track" aria-hidden="true"/>
                        <span>Auto-centralizar</span>
                      </label>
                      {dragAptId&&(
                        <button type="button" className="btn small" onClick={()=>{setDragAptId('');setDragOverAptId('');}}>
                          Cancelar troca
                        </button>
                      )}
                      {!agendaExpanded&&(
                        <button type="button" className="btn small" onClick={()=>setAgendaExpanded(true)} title="Ampliar agenda">
                          <Maximize2 size={13}/> Ampliar
                        </button>
                      )}
                    </div>
                  </div>
                  {!filteredAppointments.length?(
                    <Empty title="Um dia com espaço para novos clientes." text="Os horários livres aparecem automaticamente no link de agendamento ou você pode criar um agendamento manual apenas com nome e telefone."/>
                  ):(
                    <>
                      <div
                        className={'agenda-timeline'+(dragPreview?' is-dragging':'')}
                        ref={timelineRef}
                        onScroll={()=>{if(!autoScrollingRef.current)lastManualScrollRef.current=Date.now();}}
                        onTouchStart={()=>{lastManualScrollRef.current=Date.now();}}
                      >
                      {dragPreview&&(
                        <div className="agenda-drag-ghost" style={{left:dragPreview.x,top:dragPreview.y}}>
                          Trocar: {dragPreview.label}
                        </div>
                      )}
                      {filteredAppointments.map((a)=>{
                        const durationMins=Math.max(5,Math.round((Date.parse(a.ends)-Date.parse(a.starts))/60000));
                        const isSelected=selectedApt?.id===a.id;
                        const statusMap:Record<string,{label:string;cls:string}>={
                          booked:{label:'Agendado',cls:''},
                          done:{label:'Concluído',cls:'green'},
                          absent:{label:'Não compareceu',cls:'red'},
                          cancelled:{label:'Cancelado',cls:'warn'}
                        };
                        const st=statusMap[a.status]||statusMap.booked;
                        const canReleaseBuffer=isManager||a.professional===identity.id;
                        const aptProf=data.professionals.find(p=>p.id===a.professional);
                        const aptBufferMinutes=aptProf?.preferences?.buffer!==undefined&&aptProf?.preferences?.buffer!==null
                          ? Number(aptProf.preferences.buffer)
                          : bufferMinutes;
                        const showBuffer=
                          (a.status==='booked'||a.status==='done') &&
                          aptBufferMinutes>0 &&
                          !a.buffer_released &&
                          !releasedBuffers[a.id];
                        const bufferEndIso=showBuffer
                          ?new Date(Date.parse(a.ends)+aptBufferMinutes*60000).toISOString()
                          :'';
                        const isDragTarget=dragOverAptId===a.id&&dragAptId!==a.id;
                        return (
                          <div key={a.id}>
                            <div className="agenda-slot-item">
                              <div className="agenda-time-col">{at(a.starts)}</div>
                                <div
                                role="button"
                                tabIndex={0}
                                data-apt-id={a.id}
                                data-apt-booked={a.status==='booked'?'1':'0'}
                                onContextMenu={e=>{if(a.status==='booked'&&canReleaseBuffer)e.preventDefault();}}
                                onPointerDown={e=>{
                                  if(a.status!=='booked'||!canReleaseBuffer)return;
                                  if(e.pointerType==='mouse'&&e.button!==0)return;
                                  if((e.target as HTMLElement).closest('button'))return;
                                  if(e.pointerType==='mouse')e.preventDefault();
                                  const label=`${at(a.starts)} · ${client(a.client,a.client_name)}`;
                                  dragPendingRef.current={id:a.id,label,x:e.clientX,y:e.clientY,pointerType:e.pointerType};
                                  if(touchSwapTimerRef.current)clearTimeout(touchSwapTimerRef.current);
                                  touchSwapTimerRef.current=setTimeout(()=>{
                                    if(!dragPendingRef.current||dragPendingRef.current.id!==a.id)return;
                                    dragActiveRef.current=a.id;
                                    setDragAptId(a.id);
                                    setDragPreview({label,x:dragPendingRef.current.x,y:dragPendingRef.current.y});
                                    try{navigator.vibrate?.(25);}catch{}
                                  },250);
                                }}
                                onClick={()=>{
                                  if(Date.now()<suppressClickUntilRef.current)return;
                                  if(dragAptId){
                                    if(dragAptId!==a.id&&a.status==='booked'){
                                      const src=dragAptId;
                                      setDragAptId('');
                                      setDragOverAptId('');
                                      void mutate('swap_appointments',{id1:src,id2:a.id},false);
                                    }else{
                                      setDragAptId('');
                                      setDragOverAptId('');
                                    }
                                    return;
                                  }
                                  setSelectedAptId(isSelected?'':a.id);
                                }}
                                onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelectedAptId(isSelected?'':a.id);}}}
                                className={'agenda-card status-'+a.status+(isSelected?' selected-apt':'')+(a.status==='booked'&&canReleaseBuffer?' can-drag':'')+(dragAptId===a.id?' is-dragging-source':'')+(isDragTarget?' is-drag-target':'')}
                              >
                                <div className="agenda-card-main">
                                  <span className="agenda-card-avatar"><User size={16}/></span>
                                  <div className="agenda-card-info">
                                    <strong>{client(a.client,a.client_name)}</strong>
                                    <p>{a.services.map((s:Row)=>s.name).join(' + ')}</p>
                                    <div className="agenda-card-meta">
                                      <Clock size={13}/>
                                      <span>{agendaRange!=='day'?localDay(a.starts).split('-').reverse().join('/')+' · ':''}{at(a.starts)} às {at(a.ends)} · {durationMins} min</span>
                                    </div>
                                  </div>
                                </div>
                                <div className="agenda-card-right">
                                  <span className={'badge '+st.cls}>{st.label}{a.membership?' · Mensalista':''}</span>
                                  <span className="badge neutral">{a.membership?'Incluído':money(a.price)}</span>
                                  {a.status==='booked'&&canReleaseBuffer&&(
                                    <button
                                      type="button"
                                      className="btn small"
                                      title="Trocar horário com outro agendamento"
                                      aria-label="Trocar horário"
                                      style={{padding:'2px 6px',touchAction:'none'}}
                                      onClick={e=>{
                                        e.stopPropagation();
                                        if(dragAptId===a.id){setDragAptId('');setDragOverAptId('');return;}
                                        if(dragAptId&&dragAptId!==a.id){
                                          const src=dragAptId;
                                          setDragAptId('');
                                          setDragOverAptId('');
                                          void mutate('swap_appointments',{id1:src,id2:a.id},false);
                                          return;
                                        }
                                        setDragAptId(a.id);
                                        try{navigator.vibrate?.(20);}catch{}
                                      }}
                                    >
                                      <GripVertical size={13}/> Trocar
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                            {showBuffer&&(
                              <div className="agenda-interval-row" style={{marginTop:8}}>
                                <div className="agenda-time-col" style={{paddingTop:0,fontSize:11,color:'var(--muted)'}}>{at(a.ends)}</div>
                                <div className="agenda-interval-pill">
                                  <span className="agenda-interval-info">
                                    <Coffee size={14}/> Intervalo de segurança · {at(a.ends)} às {at(bufferEndIso)} ({aptBufferMinutes} min)
                                  </span>
                                  {canReleaseBuffer&&(
                                    <button
                                      type="button"
                                      className="agenda-interval-release-btn"
                                      title="Liberar intervalo de segurança na agenda"
                                      aria-label="Excluir intervalo de segurança"
                                      disabled={busy}
                                      onClick={()=>releaseSafetyBuffer(a.id)}
                                    >
                                      <X size={13}/> Liberar
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    </>
                  )}
                </section>

                {selectedApt&&(
                  <div className="overlay" onClick={()=>setSelectedAptId('')}>
                    <aside
                      className="agenda-inspector"
                      role="dialog"
                      aria-modal="true"
                      aria-label="Detalhes do agendamento"
                      onClick={e=>e.stopPropagation()}
                      style={{maxWidth:460,width:'100%',maxHeight:'90dvh',overflowY:'auto'}}
                    >
                    <div className="agenda-inspector-head">
                      <h2>{client(selectedApt.client,selectedApt.client_name)}</h2>
                      <button type="button" className="close" aria-label="Fechar detalhes" onClick={()=>setSelectedAptId('')}><X size={16}/></button>
                    </div>

                    <div className="agenda-client-box">
                      <div className="agenda-client-box-left">
                        <span className="agenda-card-avatar"><User size={16}/></span>
                        <div>
                          <strong>{client(selectedApt.client,selectedApt.client_name)}</strong>
                          <small>{clientPhone(selectedApt.client)||'Telefone não informado'}</small>
                        </div>
                      </div>
                      {toWhatsAppDigits(clientPhone(selectedApt.client))&&(
                        <a
                          className="whatsapp-pill"
                          href={'https://wa.me/'+toWhatsAppDigits(clientPhone(selectedApt.client))}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="Conversar no WhatsApp"
                          title="Abrir no WhatsApp"
                        >
                          <MessageCircle size={17}/>
                        </a>
                      )}
                    </div>

                    <div className="agenda-detail-list">
                      <div className="agenda-detail-item">
                        <CalendarDays size={15}/>
                        <span>{formatLongDayPt(localDay(selectedApt.starts))}</span>
                      </div>
                      <div className="agenda-detail-item">
                        <Clock size={15}/>
                        <span>{at(selectedApt.starts)} às {at(selectedApt.ends)} ({Math.max(5,Math.round((Date.parse(selectedApt.ends)-Date.parse(selectedApt.starts))/60000))} min)</span>
                      </div>
                      <div className="agenda-detail-item">
                        <Scissors size={15}/>
                        <span>{selectedApt.services.map((s:Row)=>s.name).join(' + ')}</span>
                      </div>
                      <div className="agenda-detail-item">
                        <Tag size={15}/>
                        <strong>{selectedApt.membership?'Incluído no plano mensalista':money(selectedApt.price)}</strong>
                      </div>
                    </div>

                    {selectedApt.status==='booked'?(
                      canEditSelectedApt?(
                        <div style={{marginTop:4,display:'grid',gap:10}}>
                          <button
                            type="button"
                            className="btn primary"
                            style={{width:'100%',justifyContent:'center'}}
                            disabled={busy}
                            onClick={()=>{
                              setFinishPayment(selectedApt.membership?'monthly':canPay?'full':'none');
                              M({type:'finish',item:selectedApt});
                            }}
                          >
                            <Check size={16}/> Concluiu
                          </button>

                          <div className="agenda-status-grid">
                            <button
                              type="button"
                              className="agenda-status-btn"
                              disabled={busy}
                              onClick={()=>openBooking(selectedApt)}
                              style={{gridColumn:'1 / -1'}}
                            >
                              <RefreshCw size={14}/> Remarcar / Transferir
                            </button>
                            <button
                              type="button"
                              className="agenda-status-btn"
                              disabled={busy}
                              onClick={()=>{if(confirm('Registrar que o cliente não compareceu?'))mutate('cancel',{id:selectedApt.id,status:'absent'});}}
                            >
                              <X size={14}/> Não compareceu
                            </button>
                            <button
                              type="button"
                              className="agenda-status-btn"
                              disabled={busy}
                              onClick={()=>{if(confirm('Cancelar este agendamento?'))mutate('cancel',{id:selectedApt.id});}}
                            >
                              <Trash2 size={14}/> Cancelou
                            </button>
                          </div>
                        </div>
                      ):(
                        <p className="kr-sub" style={{marginTop:10}}>Visualização somente leitura — atendimento pertencente a outro profissional.</p>
                      )
                    ):(
                      <div style={{marginTop:8,display:'grid',gap:8}}>
                        <span className={`kr-tag ${selectedApt.status==='done'?'emerald':selectedApt.status==='absent'?'warn':'danger'}`} style={{justifySelf:'start'}}>
                          {selectedApt.status==='done'?'Concluído':selectedApt.status==='absent'?'Não compareceu':'Cancelado'}
                        </span>
                        {canEditSelectedApt&&selectedApt.status==='done'&&canPay&&selectedAptCharge&&selectedAptPaid<selectedAptCharge.amount&&(
                          <button
                            type="button"
                            className="btn primary"
                            style={{width:'100%'}}
                            onClick={()=>M({type:'pay',item:selectedAptCharge})}
                          >
                            Receber saldo pendente ({money(selectedAptCharge.amount-selectedAptPaid)})
                          </button>
                        )}
                      </div>
                    )}
                  </aside>
                  </div>
                )}
              </div>

              {data.blocks.length>0&&(
                <section className="card" style={{marginTop:20}}>
                  <h2>Pausas e bloqueios</h2>
                  {data.blocks.map(b=>(
                    <div className="line" key={b.id}>
                      <span>{localDay(b.starts).split('-').reverse().join('/')} · {at(b.starts)}–{at(b.ends)} · {b.reason}</span>
                      {isManager&&<button className="text-btn" onClick={()=>mutate('unblock',{id:b.id})}>Liberar</button>}
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}

          {tab==='clients'&&(
            <ClientsPanel
              clients={data.clients as any}
              appointments={data.appointments as any}
              charges={data.charges as any}
              payments={data.payments as any}
              memberships={data.memberships as any}
              professionals={data.professionals as any}
              cfg={data.shop.cfg as unknown as ShopConfig}
              identity={identity}
              shopName={name||data.shop.name}
              bookingUrl={shareUrl}
              onNewClient={()=>M({type:'client'})}
              onReceiveCharge={(ch:ChargeRow)=>M({type:'pay',item:ch})}
            />
          )}

          {tab==='team'&&(
            <EmployeesPanel
              identity={identity}
              call={call}
              onTeamChanged={load}
            />
          )}

          {tab==='monthly'&&(
            <>
              <div className="toolbar">
                <p>Escolha se o mensalista paga antes (pré-pago) ou após os cortes do mês, e valide o pagamento direto por aqui ou na aba Clientes.</p>
                <button className="btn primary" onClick={()=>M({type:'membership'})}>Cadastrar mensalista</button>
              </div>
              {data.memberships.map(m=>{
                const memCharges=data.charges.filter(c=>c.membership===m.id).sort((a,b)=>String(b.due||'').localeCompare(String(a.due||'')));
                return (
                  <section className="card" key={m.id}>
                    <div className="split">
                      <div>
                        <h2>{client(m.client)}</h2>
                        <p>{data.professionals.find(p=>p.id===m.professional)?.name} · {days[m.weekday]} · {m.at_time.slice(0,5)} · {money(m.price)}/mês</p>
                        <div className="kr-tags" style={{margin:'6px 0'}}>
                          <span className="kr-tag neutral">{m.frequency==='biweekly'?'Quinzenal':'Semanal'}</span>
                          <span className="kr-tag emerald">{m.billing_timing==='before'?'Cobra antes (pré-pago)':'Cobra após os cortes'}</span>
                        </div>
                        <small>Vencimento: {m.due_day?'dia '+m.due_day:(m.billing_timing==='before'?'imediato ao gerar o mês':'último atendimento previsto do mês')}</small>
                      </div>
                      <span className="badge">{m.active?'Ativo':'Suspenso'}</span>
                    </div>
                    {memCharges.length>0&&(
                      <div style={{marginTop:12,paddingTop:12,borderTop:'1px solid var(--line)'}}>
                        <strong style={{fontSize:13,display:'block',marginBottom:8}}>Comprovantes e validação de pagamento</strong>
                        <div className="kr-service-list">
                          {memCharges.map(ch=>{
                            const chPaid=paid(ch.id);
                            const remaining=ch.amount-chPaid;
                            const chPayments=data.payments.filter(py=>py.charge===ch.id);
                            return (
                              <div className="kr-service-row" key={ch.id}>
                                <div>
                                  <strong>{ch.description}</strong>
                                  <div className="kr-cell-sub">
                                    {money(ch.amount)} · Venc.: {String(ch.due||'').slice(0,10).split('-').reverse().join('/')}
                                  </div>
                                  {chPayments.length>0&&(
                                    <div className="kr-cell-sub">
                                      Comprovante: {chPayments.map(py=>`${money(py.amount)} (${String(py.method).toUpperCase()} em ${String(py.paid_on).slice(0,10).split('-').reverse().join('/')})`).join(', ')}
                                    </div>
                                  )}
                                </div>
                                {remaining<=0?(
                                  <span className="kr-tag emerald">Pago · Comprovante validado</span>
                                ):canPay?(
                                  <button type="button" className="btn primary small" onClick={()=>M({type:'pay',item:ch})}>
                                    Validar pagamento ({money(remaining)})
                                  </button>
                                ):(
                                  <span className="kr-tag warn">Aguardando ({money(remaining)})</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {m.active&&(
                      <form className="actions" style={{marginTop:12}} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);mutate('monthly_generate',{id:m.id,month:String(f.get('month'))+'-01'});}}>
                        <Field label="Mês a reservar" name="month" type="month" value={today().slice(0,7)}/>
                        <button className="btn primary" disabled={busy}>Gerar agenda e mensalidade</button>
                        <button type="button" className="text-btn" onClick={()=>{if(confirm('Suspender e liberar todos os horários futuros deste plano? As dívidas permanecem.'))mutate('monthly_stop',{id:m.id});}}>Suspender plano</button>
                      </form>
                    )}
                  </section>
                );
              })}
              {!data.memberships.length&&<div className="card"><Empty title="Horário fixo, todo mês." text="Cadastre o cliente, escolha se cobra antes ou após os cortes e gere cada mês com conferência de conflitos."/></div>}
            </>
          )}

          {tab==='finance'&&canSeeFinance&&(
            <FinancePanel
              charges={data.charges as any}
              payments={data.payments as any}
              appointments={data.appointments as any}
              memberships={data.memberships as any}
              clients={data.clients as any}
              professionals={data.professionals as any}
              cfg={data.shop.cfg as unknown as ShopConfig}
              identity={identity}
              isTeam={isTeam}
              onNewCharge={()=>M({type:'charge'})}
              onNewRecurring={()=>M({type:'recurring'})}
              onGenerateExpenses={()=>mutate('generate_expenses',{month:today(tz)})}
              onReceiveCharge={(ch:ChargeRow)=>M({type:'pay',item:ch})}
            />
          )}

          {tab==='reports'&&(isManager||identity.commission_enabled)&&(
            <ReportsPanel
              appointments={data.appointments as any}
              charges={data.charges as any}
              payments={data.payments as any}
              professionals={data.professionals as any}
              cfg={data.shop.cfg as unknown as ShopConfig}
              identity={identity}
              isTeam={isTeam}
              call={call}
            />
          )}

          {tab==='notices'&&(
            <div className="kr-notices-stack">
              <InstallPushCard
                call={call}
                getToken={getClerkToken}
                onToast={showToast}
              />
              <WhatsappShortcutCard
                done={!showWhatsappShortcutNotice}
                onOpenTutorial={()=>T('share')}
                onMarkDone={markWhatsappShortcutDone}
              />

              {storedNotices.length>0&&(
                <div className="kr-notices-section">
                  <div className="kr-notices-section-head">
                    <h3>Agendamentos e resumo diário</h3>
                    {unreadStoredCount>0&&(
                      <button type="button" className="btn small" onClick={markAllStoredNoticesRead}>
                        <Check size={14}/> Marcar todas como lidas
                      </button>
                    )}
                  </div>
                  {storedNotices.map((n)=>{
                    const isUnread=!n.readAt;
                    const Icon=
                      n.kind==='booking_created'?CalendarPlus
                      :n.kind==='booking_cancelled'?CalendarX2
                      :n.kind==='booking_rescheduled'?RefreshCw
                      :Sun;
                    const toneCls=
                      n.kind==='booking_cancelled'?'warning'
                      :n.kind==='booking_rescheduled'?'info'
                      :'';
                    const whenLabel=n.createdAt
                      ?formatInTimeZone(n.createdAt,tz,'dd/MM · HH:mm')
                      :'';
                    return(
                      <div className={`card notification ${toneCls} ${isUnread?'is-unread':''}`} key={n.id}>
                        <Icon size={21}/>
                        <div>
                          <h3>
                            {isUnread&&<i className="kr-notice-unread-dot" aria-hidden="true"/>}
                            {n.title}
                            {whenLabel&&<span className="kr-notice-time">{whenLabel}</span>}
                          </h3>
                          <p>{n.body}</p>
                        </div>
                        <button
                          type="button"
                          className={'btn '+(isUnread?'primary':'')}
                          onClick={()=>markStoredNoticeRead(n.id,n.tab||'agenda')}
                        >
                          {n.tab==='agenda'?'Ver agenda':'Conferir'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="kr-notices-section">
                <div className="kr-notices-section-head">
                  <h3>Feriados e pendências da barbearia</h3>
                </div>
                <p style={{margin:'0 0 8px',color:'var(--muted)',fontSize:13.5}}>
                  Os feriados permanecem listados aqui para você consultar ou alterar sua decisão quando precisar, sem repetir alertas na tela.
                </p>
                {notices.map((n,i)=>(
                  <div className={'card notification '+(n.danger?'warning':'')} key={i}>
                    <Bell size={22}/>
                    <div>
                      <h3>{n.title}</h3>
                      <p>{n.text}</p>
                    </div>
                    {n.holiday?(
                      <div className="actions" style={{margin:0}}>
                        <button
                          type="button"
                          className={'btn '+(n.holidayDecision==='open'?'primary':'')}
                          disabled={busy}
                          onClick={()=>decideHoliday(n.holiday,'open')}
                        >
                          {n.holidayDecision==='open'?'✓ Vou trabalhar':'Vou trabalhar'}
                        </button>
                        <button
                          type="button"
                          className={'btn '+(n.holidayDecision==='closed'?'primary':'')}
                          disabled={busy}
                          onClick={()=>decideHoliday(n.holiday,'closed')}
                        >
                          {n.holidayDecision==='closed'?'✓ Não vou trabalhar':'Não vou trabalhar'}
                        </button>
                      </div>
                    ):(
                      <div className="actions" style={{margin:0}}>
                        {n.whatsappHref&&(
                          <a
                            className="btn primary"
                            href={n.whatsappHref}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <MessageCircle size={15}/> {n.whatsappLabel||'WhatsApp'}
                          </a>
                        )}
                        <button className="btn" onClick={()=>T(n.tab)}>Conferir</button>
                      </div>
                    )}
                  </div>
                ))}
                {!notices.length&&!storedNotices.length&&<div className="card"><Empty title="Tudo em dia por aqui." text="Quando houver novos agendamentos, cancelamentos, feriados ou pendências, você verá nesta área."/></div>}
              </div>
            </div>
          )}

          {tab==='partner'&&role==='owner'&&isPartner&&!cfg.hidePartnerTab&&(
            <PartnerPanel call={call} onCopy={copy}/>
          )}

          {tab==='settings'&&data.shop.active&&!showAutopilotStep&&(
            <SettingsHub
              shop={data.shop as any}
              cfg={{
                ...(data.shop.cfg as unknown as ShopConfig),
                ...cfg,
                creditFee:typeof cfg.creditFee==='number'?cfg.creditFee:Math.round((Number(String(cfg.creditFee||'0').replace(',','.'))||0)*100),
                debitFee:typeof cfg.debitFee==='number'?cfg.debitFee:Math.round((Number(String(cfg.debitFee||'0').replace(',','.'))||0)*100),
                maxDays:Number(cfg.maxDays??21),
                grid:Number(cfg.grid??15),
                notice:Number(cfg.notice??10),
                buffer:Number(cfg.buffer??10),
                overtimeMinutes:Number(cfg.overtimeMinutes??0),
                cancelMinutes:Number(cfg.cancelMinutes??120),
                grace:Number(cfg.grace??5),
              }}
              setCfg={(next)=>{C({...next,creditFee:(next.creditFee/100).toString(),debitFee:(next.debitFee/100).toString()});setSettingsDirty(true);}}
              shopName={name}
              setShopName={(v)=>{N(v);setSettingsDirty(true);}}
              services={data.services as any}
              professionals={data.professionals as any}
              appointments={data.appointments as any}
              identity={identity}
              isPartner={isPartner}
              dirty={settingsDirty}
              saving={busy}
              onSaveSettings={async()=>{const ok=await saveSettings(false,step);if(ok)setSettingsDirty(false);return ok;}}
              onLookupCep={lookupCep}
              onOpenNewService={()=>M({type:'service'})}
              onOpenEditService={(svc)=>M({type:'service',item:svc})}
              onToggleService={async(svc)=>{await mutate('service',{id:svc.id,name:svc.name,price:svc.price,duration:svc.duration,active:!svc.active},false);}}
              onGoToEmployees={()=>T('team')}
              onReloadWorkspace={load}
              onGoToAgendaDay={(d)=>{D(d);T('agenda');}}
              showWhatsappShortcutAlert={showWhatsappShortcutNotice}
              onOpenWhatsappTutorial={()=>T('share')}
              onMarkWhatsappShortcutDone={markWhatsappShortcutDone}
              call={call}
            />
          )}

          {tab==='settings'&&(!data.shop.active||showAutopilotStep)&&(
            <>
              <div className="setup-progress">
                {['Identificação','Expediente','Serviços','Financeiro','Revisão','WhatsApp (Opcional)'].map((x,i)=>(
                  <button key={x} className={step===i?'active':''} disabled={!data.shop.active&&i>step} onClick={()=>ST(i)}>
                    <span>{i+1}</span>{x}
                  </button>
                ))}
              </div>
              <section className="card settings">
                <span className="eyebrow">{step===5?'PILOTO AUTOMÁTICO WHATSAPP · OPCIONAL (6 DE 6)':'PRIMEIRO ACESSO · '+(step+1)+' DE 6'}</span>
                <h2>{['Sua barbearia começa aqui.','Qual é o seu horário?','O que você oferece?','Dinheiro organizado desde o início.','Confira antes de começar.','Ative seu piloto automático no WhatsApp em 2 minutos'][step]}</h2>
                <p>{step===5?'Este passo é opcional — sua barbearia já está ativa! Você pode concluir agora em poucos toques ou pular e fazer depois.':'Campos essenciais precisam ser preenchidos. Produtos e mensalistas podem ficar para depois.'}</p>

                {step===0&&(
                  <div className="form-grid">
                    <label>Nome da barbearia *<input value={name} onChange={e=>N(e.target.value)} required/></label>
                    <label>Profissional responsável *<input value={cfg.professional} onChange={e=>C({...cfg,professional:e.target.value})}/></label>
                    <label>Telefone de contato com DDD *<input type="tel" placeholder="(34) 99999-0000" value={cfg.phone} onChange={e=>C({...cfg,phone:e.target.value})}/></label>
                    <label>CEP *<input inputMode="numeric" placeholder="00000-000" value={cfg.cep||''} onChange={e=>{const val=e.target.value;C({...cfg,cep:val});if(val.replace(/\D/g,'').length===8)lookupCep(val);}}/></label>
                    <label>Cidade *<input value={cfg.city} onChange={e=>C({...cfg,city:e.target.value})}/></label>
                    <label>UF *<input maxLength={2} value={cfg.state} onChange={e=>C({...cfg,state:e.target.value.toUpperCase()})}/></label>
                    <label>Fuso horário *<select value={cfg.timezone} onChange={e=>C({...cfg,timezone:e.target.value})}>{['America/Sao_Paulo','America/Manaus','America/Rio_Branco','America/Noronha'].map(x=><option key={x}>{x}</option>)}</select></label>
                    {([['address','Logradouro *'],['number','Número *'],['complement','Complemento (opcional)'],['district','Bairro *'],['ibge','Código IBGE (opcional)']] as const).map(([key,label])=>(
                      <label key={key}>{label}<input value={cfg[key]||''} onChange={e=>C({...cfg,[key]:e.target.value})}/></label>
                    ))}
                    <label>País<input readOnly value="Brasil"/></label>
                    <button type="button" className="btn" onClick={()=>lookupCep(cfg.cep||'')}>Consultar CEP e preencher cidade</button>
                  </div>
                )}

                {step===1&&(
                  <>
                    <div className="table-wrap">
                      <table className="hours">
                        <thead><tr><th>Dia</th><th>Atende?</th><th>Abre</th><th>Encerra</th><th>Faz pausa?</th><th>Início pausa</th><th>Fim pausa</th></tr></thead>
                        <tbody>
                          {cfg.week.map((w:Row,i:number)=>{
                            const set=(k:string,v:any)=>C({...cfg,week:cfg.week.map((a:Row,j:number)=>j===i?{...a,[k]:v}:a)});
                            return (
                              <tr key={i}>
                                <td>{days[i]}</td>
                                <td><input type="checkbox" checked={w.enabled} onChange={e=>set('enabled',e.target.checked)} aria-label={'Atende '+days[i]}/></td>
                                <td><input type="time" value={w.open} onChange={e=>set('open',e.target.value)} disabled={!w.enabled}/></td>
                                <td><input type="time" value={w.close} onChange={e=>set('close',e.target.value)} disabled={!w.enabled}/></td>
                                <td><input type="checkbox" checked={!!w.lunchStart} disabled={!w.enabled} aria-label={'Pausa '+days[i]} onChange={e=>C({...cfg,week:cfg.week.map((a:Row,j:number)=>j===i?{...a,lunchStart:e.target.checked?'12:00':'',lunchEnd:e.target.checked?'13:00':''}:a)})}/></td>
                                <td><input type="time" value={w.lunchStart} disabled={!w.lunchStart||!w.enabled} onChange={e=>set('lunchStart',e.target.value)}/></td>
                                <td><input type="time" value={w.lunchEnd} disabled={!w.lunchStart||!w.enabled} onChange={e=>set('lunchEnd',e.target.value)}/></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="form-grid">
                      {[['maxDays','Agendar até quantos dias à frente?'],['notice','Antecedência mínima (minutos)'],['grid','Intervalo entre opções (minutos)'],['cancelMinutes','Cancelar até quantos minutos antes?']].map(([key,label])=>(
                        <label key={key}>{label}<input type="number" min="0" value={cfg[key]} onChange={e=>C({...cfg,[key]:e.target.value})}/></label>
                      ))}
                    </div>
                    <div className="review" style={{marginBottom:16}}>
                      <label className="checkbox" style={{marginBottom:8}}>
                        <input
                          type="checkbox"
                          checked={cfg.buffer!==0&&cfg.buffer!=='0'}
                          onChange={e=>C({...cfg,buffer:e.target.checked?(Number(cfg.buffer)>0?cfg.buffer:10):0})}
                        />
                        <strong>Ativar intervalo de segurança entre atendimentos</strong>
                      </label>
                      <p style={{margin:'0 0 12px',fontSize:13}}>
                        Esse tempo extra fica reservado automaticamente após cada atendimento caso você gaste mais tempo do que o horário programado, evitando atrasar o próximo cliente.
                      </p>
                      {cfg.buffer!==0&&cfg.buffer!=='0'&&(
                        <label style={{maxWidth:280,marginBottom:0}}>
                          Tempo de segurança (minutos)
                          <input
                            type="number"
                            min="1"
                            max="180"
                            value={cfg.buffer??10}
                            onChange={e=>C({...cfg,buffer:e.target.value})}
                          />
                        </label>
                      )}
                    </div>
                    <div className="notice">O último atendimento deve terminar até o encerramento. Sem almoço, manhã termina às 11h; tarde vai até 18h; noite começa às 18h, respeitando o expediente.</div>
                    {data.shop.active&&<div className="notice">Mudanças no expediente não cancelam reservas existentes. Confira a agenda e remarque os atendimentos afetados.</div>}
                  </>
                )}

                {step===2&&(
                  <>
                    <div className="service-list">
                      {data.services.map(s=>(
                        <div className="line" key={s.id}>
                          <span><b>{s.name}</b> · {s.duration} min · {money(s.price)} {s.active?'':'(desativado)'}</span>
                          <button className="btn" onClick={()=>M({type:'service',item:s})}>Editar</button>
                        </div>
                      ))}
                    </div>
                    <button className="btn primary" onClick={()=>M({type:'service'})}>Adicionar serviço</button>
                    <p>Cadastre pelo menos um serviço. Corte, barba e sobrancelha podem ter durações diferentes.</p>
                  </>
                )}

                {step===3&&(
                  <>
                    <div className="form-grid">
                      {[['creditFee','Taxa de crédito (%)'],['debitFee','Taxa de débito (%)']].map(([key,label])=>(
                        <label key={key}>{label}<input type="text" inputMode="decimal" value={cfg[key]} onChange={e=>C({...cfg,[key]:e.target.value})}/></label>
                      ))}
                      <label>Carência até considerar atrasado (dias)<input type="number" min="0" max="90" value={cfg.grace} onChange={e=>C({...cfg,grace:e.target.value})}/></label>
                    </div>
                    <div className="notice">Pix e dinheiro entram sem taxa. Taxas zero precisam refletir o seu contrato. O sistema não calcula impostos. Ao salvar, você confirma os valores informados.</div>
                  </>
                )}

                {step===4&&(
                  <>
                    <div className="review">
                      <h3>{name}</h3>
                      <p>{cfg.professional} · {cfg.city}/{cfg.state} · {cfg.phone}</p>
                      <p>{data.services.filter(s=>s.active).length} serviços · {cfg.maxDays} dias de antecedência máxima · {cfg.grace} dias de carência</p>
                      <p>Fuso horário: {cfg.timezone}</p>
                    </div>
                    {data.shop.active&&(
                      <>
                        <h3>Seu link fixo</h3>
                        <div className="link-box">{url}</div>
                        <button className="btn" onClick={()=>copy(url)}>Copiar link</button>
                      </>
                    )}
                  </>
                )}

                {step===5&&(()=>{
                  const autoGreeting=`Olá! Bem-vindo(a) à ${name||data.shop.name}! 💈 Para agendar seu horário na hora sem precisar esperar resposta, toque no link da nossa agenda: ${url}\n\nSe precisar tirar alguma dúvida ou falar outro assunto, é só responder por aqui mesmo! 🤝`;
                  return (
                    <div className="review" style={{marginBottom:16}}>
                      {autopilotSubStep===1&&(
                        <>
                          <h3>1 de 3 · Você já utiliza o WhatsApp Business?</h3>
                          <p style={{fontSize:14,marginBottom:12}}>
                            O recurso de resposta automática de boas-vindas existe nativamente no aplicativo gratuito <strong>WhatsApp Business</strong>.
                          </p>
                          <div className="actions" style={{marginBottom:autopilotHasBusiness===false?14:0}}>
                            <button type="button" className="btn primary" onClick={()=>{setAutopilotHasBusiness(true);setAutopilotSubStep(2);}}>
                              OK · Sim, já uso WhatsApp Business
                            </button>
                            <button type="button" className="btn" onClick={()=>setAutopilotHasBusiness(false)}>
                              Não, uso o WhatsApp normal
                            </button>
                          </div>
                          {autopilotHasBusiness===false&&(
                            <div className="notice" style={{marginTop:12}}>
                              <strong>Como migrar em 1 minuto (sem perder conversas ou contatos):</strong>
                              <ol style={{margin:'8px 0 10px 18px',fontSize:13}}>
                                <li>Instale o app oficial <strong>WhatsApp Business</strong> na loja do seu celular.</li>
                                <li>Abra e confirme o mesmo número — ele transfere suas conversas e grupos automaticamente.</li>
                                <li>Depois volte aqui na Kronner e clique em continuar.</li>
                              </ol>
                              <div className="actions">
                                <a className="btn small" href="https://play.google.com/store/apps/details?id=com.whatsapp.w4b" target="_blank" rel="noreferrer">Baixar no Android (Play Store)</a>
                                <a className="btn small" href="https://apps.apple.com/br/app/whatsapp-business/id1386412985" target="_blank" rel="noreferrer">Baixar no iPhone (App Store)</a>
                                <button type="button" className="btn primary small" onClick={()=>setAutopilotSubStep(2)}>OK · Já instalei e migrei</button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      {autopilotSubStep===2&&(
                        <>
                          <h3>2 de 3 · Copie sua mensagem automática com o link</h3>
                          <p style={{fontSize:14}}>
                            Na <strong>Mensagem de saudação</strong> do WhatsApp Business, todo cliente novo (ou sem conversa nos últimos 14 dias) recebe seu link automaticamente. Caso ele não queira agendar na hora, ele continua conversando normalmente com você!
                          </p>
                          <div className="link-box" style={{margin:'10px 0'}}>{url}</div>
                          <label style={{marginTop:8}}>Mensagem de saudação pronta
                            <textarea readOnly rows={4} value={autoGreeting} style={{width:'100%'}}/>
                          </label>
                          <div className="actions" style={{marginTop:10}}>
                            <button type="button" className="btn" onClick={()=>copy(autoGreeting)}><Copy size={14}/> Copiar mensagem pronta</button>
                            <button type="button" className="btn primary" onClick={()=>setAutopilotSubStep(3)}>OK · Copiei a mensagem</button>
                          </div>
                        </>
                      )}
                      {autopilotSubStep===3&&(
                        <>
                          <h3>3 de 3 · Cole no WhatsApp Business e ative!</h3>
                          <ol style={{margin:'8px 0 14px 18px',fontSize:14,lineHeight:1.6}}>
                            <li>Abra o <strong>WhatsApp Business</strong> → toque em <strong>Ferramentas comerciais</strong>.</li>
                            <li>Toque em <strong>Mensagem de saudação</strong> e ative a chave <strong>Enviar mensagem de saudação</strong>.</li>
                            <li>Cole a mensagem copiada, mantenha destinatários em <strong>Todos</strong> e toque em <strong>Salvar</strong>.</li>
                          </ol>
                          <div className="actions">
                            <button type="button" className="btn primary" onClick={()=>{markWhatsappShortcutDone();setShowAutopilotStep(false);T('overview');}}>
                              <CheckCircle2 size={15}/> OK · Piloto automático ativado!
                            </button>
                            <button type="button" className="btn" onClick={()=>setAutopilotSubStep(2)}>Voltar e copiar de novo</button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                <div className="setup-footer">
                  {step>0&&step<5&&<button className="btn" onClick={()=>ST(step-1)}>Voltar</button>}
                  {step===5?(
                    <button type="button" className="btn" onClick={()=>{setShowAutopilotStep(false);T('overview');}}>
                      Pular esta etapa e ir ao painel
                    </button>
                  ):(
                    <button disabled={busy} className="btn primary" onClick={()=>{
                      if(step===0&&name.trim().length<2){E('Informe o nome da barbearia.');return;}
                      if(step===0&&(!/^\d{5}-?\d{3}$/.test(cfg.cep||'')||!cfg.address?.trim()||!cfg.number?.trim()||!cfg.district?.trim()||(cfg.ibge&&!/^\d{7}$/.test(cfg.ibge)))){E('Confira CEP, logradouro, número, bairro e código IBGE.');return;}
                      if(step===0&&(!cfg.professional||!cfg.city||cfg.state?.length!==2)){E('Preencha profissional, cidade e UF.');return;}
                      if(step===2&&!data.services.some(s=>s.active)){E('Cadastre ao menos um serviço ativo.');return;}
                      saveSettings(step===4,step===4?5:step+1);
                    }}>{busy?'Salvando…':step===4?(data.shop.active?'Salvar configurações':'Ativar minha barbearia'):'Salvar e continuar'} <ChevronRight size={17}/></button>
                  )}
                </div>
              </section>
            </>
          )}
        </main>
      </div>
      <footer className="app-footer">
          <span>Kronner · Tempo para o seu talento.</span>
          <nav className="app-footer-links" aria-label="Documentos legais">
            <Link href="/privacidade">Privacidade</Link>
            <Link href="/termos">Termos</Link>
            <Link href="/reembolso">Reembolso</Link>
            <Link href="/cookies">Cookies</Link>
          </nav>
        </footer>
        <nav className="mobile-bottom-nav" aria-label="Navegação rápida">
            {([
              ['overview','Início',LayoutDashboard],
              ['agenda','Agenda',CalendarDays],
              ['clients','Clientes',Users],
              ...(canSeeFinance?[['finance','Financeiro',Wallet]]:[['team','Equipe',UserCog]])
            ] as any[]).map(([id,lbl,Icon])=>(
              <button
                key={id}
                type="button"
                className={tab===id?'active':''}
                onClick={()=>{
                  if(!data.shop.active&&id!=='settings'){
                    Toast('Conclua e ative as configurações da barbearia para liberar esta área.');
                    setTimeout(()=>Toast(''),4000);
                    return;
                  }
                  T(id);
                }}
              >
                <Icon size={18}/>
                <span>{lbl}</span>
              </button>
            ))}
            <button type="button" onClick={()=>MENU(true)}>
              <Menu size={18}/>
              <span>Mais</span>
            </button>
          </nav>

      {holidayConfirm&&(()=>{
        const affected=data.appointments.filter(a=>a.status==='booked'&&localDay(a.starts)===holidayConfirm.date&&(role!=='owner'?a.professional===identity.id:true));
        return (
          <div className="overlay" onClick={()=>setHolidayConfirm(null)}>
            <section className="modal" role="dialog" aria-modal="true" aria-label="Aviso de clientes no feriado" onClick={e=>e.stopPropagation()}>
              <div className="split">
                <h2>Atenção: clientes marcados neste feriado</h2>
                <button type="button" className="close" aria-label="Fechar" onClick={()=>setHolidayConfirm(null)}>×</button>
              </div>
              <p>
                Existem <strong>{holidayConfirm.conflicts}</strong> atendimento(s) já agendado(s) em{' '}
                <strong>{holidayConfirm.date.split('-').reverse().join('/')}</strong>:
              </p>
              {affected.length>0&&(
                <ul style={{margin:'8px 0 12px 18px',fontSize:13}}>
                  {affected.slice(0,8).map(a=>(
                    <li key={a.id}>{client(a.client,a.client_name)} · {at(a.starts)}</li>
                  ))}
                </ul>
              )}
              <p className="kr-sub">
                Se confirmar, novos clientes não conseguirão agendar nesse feriado e você precisará entrar na Agenda do dia para se organizar com esses clientes.
              </p>
              <div className="actions">
                <button type="button" className="btn" onClick={()=>setHolidayConfirm(null)}>Voltar</button>
                <button type="button" className="btn" onClick={()=>{const d=holidayConfirm.date;setHolidayConfirm(null);D(d);T('agenda');}}>Abrir Agenda do dia</button>
                <button type="button" className="btn primary" disabled={busy} onClick={()=>void decideHoliday(holidayConfirm.date,'closed',true)}>
                  OK, não vou trabalhar
                </button>
              </div>
            </section>
          </div>
        );
      })()}

      {tour>=0&&visibleTabs[tour]&&(
        <div className="overlay">
          <section className="modal tour" role="dialog" aria-modal="true" aria-label="Apresentação do sistema">
            <div className="split">
              <span className="eyebrow">CONHEÇA A KRONNER · {tour+1} DE {visibleTabs.length}</span>
              <button type="button" className="close" aria-label="Fechar apresentação" onClick={()=>{TO(-1);sessionStorage.setItem('tour-seen','1');try{localStorage.setItem('kroner:tour-seen:'+data.shop.id,'1');}catch{}}}>×</button>
            </div>
            <h2>{visibleTabs[tour][1]}</h2>
            <p>{descriptions[visibleTabs[tour][0]]}</p>
            <p>{visibleTabs[tour][0]==='settings'?'Agora vamos configurar o essencial, etapa por etapa. Produtos e mensalistas são opcionais.':'Você poderá acessar esta área pelo menu lateral e rever esta apresentação quando quiser.'}</p>
            <div className="actions" style={{justifyContent:'space-between'}}>
              <button type="button" className="text-btn" onClick={()=>{TO(-1);sessionStorage.setItem('tour-seen','1');try{localStorage.setItem('kroner:tour-seen:'+data.shop.id,'1');}catch{}}}>Pular apresentação</button>
              <div className="actions" style={{marginTop:0}}>
                {tour>0&&<button type="button" className="btn" onClick={()=>TO(tour-1)}>← Anterior</button>}
                <button type="button" className="btn primary" onClick={()=>{
                  if(tour===visibleTabs.length-1){
                    TO(-1);
                    sessionStorage.setItem('tour-seen','1');
                    try{localStorage.setItem('kroner:tour-seen:'+data.shop.id,'1');}catch{}
                    if(!data.shop.active)T('settings');
                  }else TO(tour+1);
                }}>{tour===visibleTabs.length-1?(data.shop.active?'Concluir':'Ir às configurações'):'Próxima área'} →</button>
              </div>
            </div>
          </section>
        </div>
      )}

      {modal&&(
        <div className="overlay">
          <section className="modal" role="dialog" aria-modal="true" aria-label="Cadastro">
            <div className="split">
              <h2>{{
                client:'Novo cliente',
                service:'Serviço',
                finish:'Concluir atendimento',
                pay:'Registrar pagamento',
                charge:'Novo lançamento',
                product:'Cadastrar produto',
                stock:'Movimentar estoque',
                block:'Bloquear período',
                recurring:'Despesa recorrente',
                membership:'Cliente mensalista',
                booking:'Novo agendamento',
                move:'Remarcar com confirmação'
              }[modal.type as string]}</h2>
              <button className="close" onClick={()=>{M(null);E('');}} aria-label="Fechar">×</button>
            </div>
            <form onSubmit={submit}>
              {modal.type==='client'&&<><Field label="Nome" name="name"/><Field label="Telefone com DDD" name="phone" type="tel"/></>}
              {modal.type==='service'&&(
                <>
                  <Field label="Nome do serviço" name="name" value={modal.item?.name}/>
                  <div className="form-grid">
                    <Field label="Preço (R$)" name="price" type="number" min="0" step="0.01" value={modal.item?modal.item.price/100:''}/>
                    <Field label="Duração (minutos)" name="duration" type="number" min="5" max="480" value={modal.item?.duration||30}/>
                  </div>
                  {modal.item&&<Select label="Disponibilidade" name="active" value={String(modal.item.active)} options={[["true","Ativo"],["false","Desativado"]]}/>}
                  <small>Ao salvar preço zero, você confirma que o serviço é gratuito.</small>
                </>
              )}
              {modal.type==='finish'&&(
                <>
                  <p style={{marginBottom:12}}>
                    <strong>{client(modal.item.client,modal.item.client_name)}</strong> ·{' '}
                    <strong>{modal.item.membership?'Incluído na mensalidade':money(modal.item.price)}</strong>
                  </p>
                  <input type="hidden" name="payment" value={finishPayment}/>
                  {modal.item.membership?(
                    <div className="notice" style={{marginBottom:12}}>
                      Este atendimento faz parte do plano mensalista do cliente.
                    </div>
                  ):canPay?(
                    <>
                      <label style={{marginBottom:12}}>Como ficou o pagamento?
                        <div className="agenda-status-grid" style={{marginTop:6}}>
                          <button
                            type="button"
                            className={'agenda-status-btn'+(finishPayment==='full'?' active-done':'')}
                            onClick={()=>setFinishPayment('full')}
                          >
                            <Check size={14}/> Pagou integral
                          </button>
                          <button
                            type="button"
                            className={'agenda-status-btn'+(finishPayment==='none'?' active-absent':'')}
                            onClick={()=>setFinishPayment('none')}
                          >
                            <Clock size={14}/> Não pagou (pendente)
                          </button>
                          <button
                            type="button"
                            className={'agenda-status-btn'+(finishPayment==='partial'?' active-booked':'')}
                            style={{gridColumn:'1 / -1'}}
                            onClick={()=>setFinishPayment('partial')}
                          >
                            Pagamento parcial
                          </button>
                        </div>
                      </label>
                      {finishPayment==='partial'&&(
                        <Field label="Valor pago agora (R$)" name="amount" type="number" min="0.01" step="0.01"/>
                      )}
                      {finishPayment!=='none'&&(
                        paymentFields
                      )}
                      {finishPayment==='none'&&(
                        <div className="notice" style={{marginBottom:10}}>
                          O corte será concluído e o valor de <strong>{money(modal.item.price)}</strong> ficará em <strong>Pendentes</strong> para receber depois.
                        </div>
                      )}
                    </>
                  ):(
                    <div className="notice" style={{marginBottom:10}}>
                      O corte será marcado como concluído e o lançamento ficará pendente para conferência no caixa.
                    </div>
                  )}
                </>
              )}
              {modal.type==='pay'&&(
                <>
                  <p>{modal.item.description} · saldo {money(modal.item.amount-paid(modal.item.id))}</p>
                  <Field label="Valor (R$)" name="amount" type="number" min="0.01" step="0.01" value={(modal.item.amount-paid(modal.item.id))/100}/>
                  {paymentFields}
                </>
              )}
              {modal.type==='charge'&&(
                <>
                  <Field label="Descrição" name="description"/>
                  <div className="form-grid">
                    <Select label="Movimento" name="direction" options={[["out","Saída"],["in","Entrada"]]}/>
                    <Select label="Categoria" name="category" options={[["expense","Despesa"],["injection","Aporte do dono"],["withdrawal","Retirada"],["other","Outro"]]}/>
                    <Field label="Valor (R$)" name="amount" type="number" min="0.01" step="0.01"/>
                    <Field label="Data / vencimento" name="due" type="date" value={today()}/>
                  </div>
                  <label className="checkbox"><input type="checkbox" name="paid"/>Já pago / recebido</label>
                  <Select label="Método" name="method" options={methods}/>
                </>
              )}
              {modal.type==='product'&&(
                <>
                  <Field label="Nome do produto" name="name"/>
                  <div className="form-grid">
                    <Field label="Custo unitário (R$)" name="cost" type="number" min="0" step="0.01"/>
                    <Field label="Preço de venda (R$)" name="price" type="number" min="0" step="0.01"/>
                    <Field label="Estoque mínimo" name="minimum" type="number" min="0" value="2"/>
                    <Field label="Validade (opcional)" name="expires" type="date" required={false}/>
                  </div>
                  <small>Depois de cadastrar, registre uma compra para dar entrada na quantidade e no financeiro.</small>
                </>
              )}
              {modal.type==='stock'&&(
                <>
                  <p>{modal.item.name} · {modal.item.quantity} em estoque</p>
                  <Select label="Movimento" name="kind" options={[["purchase","Compra / entrada"],["sale","Venda"],["loss","Perda"],["internal","Uso interno"]]}/>
                  <Field label="Quantidade" name="quantity" type="number" min="1"/>
                  <Field label="Data" name="due" type="date" value={today()}/>
                  <Field label="Disponível no caixa em" name="settles_on" type="date" value={today()}/>
                  <Field label="Observação" name="note" required={false}/>
                  <label className="checkbox"><input type="checkbox" name="paid" defaultChecked/>Compra ou venda já paga</label>
                  <Select label="Método" name="method" options={methods}/>
                </>
              )}
              {modal.type==='block'&&(
                <>
                  <Field label="Motivo" name="reason"/>
                  <Field label="Início" name="start" type="datetime-local"/>
                  <Field label="Fim" name="end" type="datetime-local"/>
                  <small>Se houver reservas no intervalo, será necessário resolvê-las antes. Nada será cancelado automaticamente.</small>
                </>
              )}
              {modal.type==='recurring'&&(
                <>
                  <Field label="Descrição (ex.: aluguel, energia)" name="name"/>
                  <Field label="Valor previsto (R$)" name="amount" type="number" min="0" step="0.01" value="0"/>
                  <Field label="Dia de vencimento" name="day" type="number" min="1" max="28" value="5"/>
                  <label className="checkbox"><input type="checkbox" name="variable"/>Valor variável: lembrar de lançar manualmente</label>
                  <small>Despesas fixas são geradas como previsão e só saem do caixa quando pagas.</small>
                </>
              )}
              {modal.type==='membership'&&(()=>{
                const mNameQ=String(memDraft.name||'').trim().toLocaleLowerCase('pt-BR');
                const mPhoneQ=String(memDraft.phone||'').replace(/\D/g,'');
                const mMatches=!memDraft.client&&registeredClients.length>0&&(mNameQ.length>0||mPhoneQ.length>=3)
                  ? registeredClients.filter(c=>
                      (mNameQ&&c.name.toLocaleLowerCase('pt-BR').includes(mNameQ))||
                      (mPhoneQ.length>=3&&String(c.phone||'').replace(/\D/g,'').includes(mPhoneQ))
                    ).slice(0,5)
                  : !memDraft.client&&registeredClients.length>0&&!mNameQ&&!mPhoneQ
                    ? registeredClients.slice(0,4)
                    : [];
                const targetCuts=memDraft.frequency==='biweekly'?2:4;
                return (
                  <>
                    {data.professionals.length>1&&(
                      <label>Profissional responsável
                        <select value={memDraft.professional||ownerChair||data.professionals[0]?.id||''} onChange={e=>setMemDraft({...memDraft,professional:e.target.value,time:''})}>
                          {data.professionals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                    )}

                    <div style={{marginBottom:14}}>
                      <div className="form-grid">
                        <label>Nome do cliente *
                          <input
                            required
                            minLength={2}
                            placeholder="Digite para buscar ou novo cliente..."
                            value={memDraft.name||''}
                            onChange={e=>setMemDraft({...memDraft,client:'',name:e.target.value})}
                          />
                        </label>
                        <label>Telefone (opcional)
                          <input
                            type="tel"
                            placeholder="(34) 99999-9999 (opcional)"
                            value={memDraft.phone||''}
                            onChange={e=>setMemDraft({...memDraft,client:'',phone:e.target.value})}
                          />
                        </label>
                      </div>
                      {memDraft.client?(
                        <div className="notice success-notice" style={{margin:'8px 0 0',display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
                          <span>Cliente cadastrado selecionado: <strong>{memDraft.name}</strong></span>
                          <button type="button" className="btn small" onClick={()=>setMemDraft({...memDraft,client:'',name:'',phone:''})}>
                            Trocar / Digitar outro
                          </button>
                        </div>
                      ):mMatches.length>0?(
                        <div className="kr-autocomplete-box" role="listbox" aria-label="Clientes cadastrados">
                          <small className="kr-autocomplete-head">Clientes cadastrados (clique para importar, ou continue digitando):</small>
                          <div className="kr-autocomplete-list">
                            {mMatches.map(c=>(
                              <button
                                type="button"
                                key={c.id}
                                className="kr-autocomplete-item"
                                onClick={()=>setMemDraft({...memDraft,client:c.id,name:c.name,phone:c.phone})}
                              >
                                <span><strong>{c.name}</strong>{c.phone?` · ${c.phone}`:''}</span>
                                <span className="kr-tag emerald">Importar</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ):null}
                    </div>

                    <div className="form-grid" style={{marginBottom:12}}>
                      <label>Frequência dos cortes
                        <select value={memDraft.frequency} onChange={e=>setMemDraft({...memDraft,frequency:e.target.value})}>
                          <option value="weekly">Semanal (4 cortes/mês)</option>
                          <option value="biweekly">Quinzenal (2 cortes/mês)</option>
                        </select>
                      </label>
                      <label>Valor da mensalidade (R$) *
                        <input
                          required
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Ex.: 140,00"
                          value={memDraft.price}
                          onChange={e=>setMemDraft({...memDraft,price:e.target.value})}
                        />
                      </label>
                    </div>

                    <div style={{marginBottom:14}}>
                      <label style={{marginBottom:6}}>Modo de cobrança</label>
                      <div className="agenda-status-grid">
                        <button
                          type="button"
                          className={'agenda-status-btn'+(memDraft.billing_mode==='after_cuts'?' active-done':'')}
                          onClick={()=>setMemDraft({...memDraft,billing_mode:'after_cuts'})}
                        >
                          <Check size={14}/> Após concluir {targetCuts} cortes
                        </button>
                        <button
                          type="button"
                          className={'agenda-status-btn'+(memDraft.billing_mode==='fixed_day'?' active-booked':'')}
                          onClick={()=>setMemDraft({...memDraft,billing_mode:'fixed_day'})}
                        >
                          <CalendarDays size={14}/> Dia fixo no mês
                        </button>
                      </div>
                      {memDraft.billing_mode==='fixed_day'&&(
                        <label style={{marginTop:8,maxWidth:220}}>Dia fixo de vencimento (1 a 28)
                          <input
                            type="number"
                            required
                            min={1}
                            max={28}
                            value={memDraft.due_day}
                            onChange={e=>setMemDraft({...memDraft,due_day:e.target.value})}
                          />
                        </label>
                      )}
                    </div>

                    <div style={{marginBottom:14}}>
                      <h3 style={{marginBottom:8}}>1. Serviços incluídos em cada visita</h3>
                      <div className="service-list">
                        {data.services.filter(s=>s.active).map(s=>{
                          const isPicked=memDraft.services.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              className={'service '+(isPicked?'selected':'')}
                              onClick={()=>{
                                const next=isPicked
                                  ? memDraft.services.filter((id:string)=>id!==s.id)
                                  : [...memDraft.services,s.id];
                                setMemDraft({...memDraft,services:next,time:''});
                              }}
                            >
                              <span className="check">{isPicked?<Check size={13} strokeWidth={2.5}/>:<Plus size={13}/>}</span>
                              <span>
                                <strong>{s.name}</strong>
                                <small><Clock size={11} style={{verticalAlign:'-1px',marginRight:4}}/>{s.duration} min</small>
                              </span>
                              <b>{money(s.price)}</b>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {memDraft.services.length>0&&(
                      <div style={{marginBottom:14}}>
                        <h3 style={{marginBottom:8}}>2. Período</h3>
                        <div className="periods">
                          {([
                            {key:'morning',label:'Manhã',Icon:Sun},
                            {key:'afternoon',label:'Tarde',Icon:Sunset},
                            {key:'night',label:'Noite',Icon:Moon},
                          ] as const).map(({key,label,Icon})=>(
                            <button
                              key={key}
                              type="button"
                              className={'period '+(memDraft.period===key?'selected':'')}
                              onClick={()=>setMemDraft({...memDraft,period:key,time:''})}
                            >
                              <span className="period-icon"><Icon size={18} strokeWidth={1.85}/></span>
                              <strong>{label}</strong>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {memDraft.services.length>0&&(
                      <div>
                        <h3 style={{marginBottom:6}}>3. Escolha o dia e o horário fixo</h3>
                        <p className="kr-sub" style={{marginBottom:8}}>
                          {manualBusy?'Consultando horários disponíveis…':'Dias em verde têm horário livre. Ao escolher um dia e horário, o mensalista será marcado naquele dia da semana.'}
                        </p>
                        <div className="calendar">
                          {manualDates.map(d=>(
                            <button
                              key={d.day}
                              type="button"
                              disabled={!d.slots.length}
                              className={(d.slots.length?'available ':'')+(memDraft.day===d.day?'selected':'')}
                              onClick={()=>{
                                setMemDraft({...memDraft,day:d.day,time:''});
                                SL(d.slots);
                              }}
                            >
                              <small>{days[new Date(d.day+'T12:00:00Z').getUTCDay()].slice(0,3)}</small>
                              <strong>{d.day.slice(8)}</strong>
                              <small>{d.day.slice(5,7)}</small>
                            </button>
                          ))}
                        </div>
                        {memDraft.day&&(
                          <div className="booking-slots-block" style={{marginTop:12}}>
                            <h4 style={{margin:'0 0 8px'}}>Horários em {memDraft.day.split('-').reverse().join('/')}</h4>
                            {slots.length>0?(
                              <div className="slots">
                                {slots.map(s=>(
                                  <button
                                    key={s.start}
                                    type="button"
                                    className={'btn '+(memDraft.time===s.label?'primary':'')}
                                    onClick={()=>setMemDraft({...memDraft,time:s.label})}
                                  >
                                    {s.label}
                                  </button>
                                ))}
                              </div>
                            ):(
                              <small style={{display:'block'}}>
                                {manualBusy?'Buscando horários…':'Nenhum horário disponível neste dia e período.'}
                              </small>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
              {['booking','move'].includes(modal.type)&&(
                <>
                  {(isManager||modal.type==='move')&&data.professionals.length>1&&(
                    <label>Profissional
                      <select value={booking.professional} onChange={e=>BO({...booking,professional:e.target.value,start:''})}>
                        {data.professionals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                  )}
                  {modal.type==='booking'?(()=>{
                    const nameQuery=String(booking.name||'').trim().toLocaleLowerCase('pt-BR');
                    const phoneQuery=String(booking.phone||'').replace(/\D/g,'');
                    const matches=!booking.client&&registeredClients.length>0&&(nameQuery.length>0||phoneQuery.length>=3)
                      ? registeredClients.filter(c=>
                          (nameQuery&&c.name.toLocaleLowerCase('pt-BR').includes(nameQuery))||
                          (phoneQuery.length>=3&&String(c.phone||'').replace(/\D/g,'').includes(phoneQuery))
                        ).slice(0,6)
                      : !booking.client&&registeredClients.length>0&&!nameQuery&&!phoneQuery
                        ? registeredClients.slice(0,5)
                        : [];
                    return (
                      <div style={{marginBottom:14}}>
                        <div className="form-grid">
                          <label>Nome do cliente *
                            <input
                              required
                              minLength={2}
                              placeholder="Digite o nome para buscar ou avulso..."
                              value={booking.name||''}
                              onChange={e=>{
                                const nextName=e.target.value;
                                BO({...booking,client:'',name:nextName});
                              }}
                            />
                          </label>
                          <label>Telefone (opcional)
                            <input
                              type="tel"
                              placeholder="(34) 99999-0000 (opcional)"
                              value={booking.phone||''}
                              onChange={e=>BO({...booking,client:'',phone:e.target.value})}
                            />
                          </label>
                        </div>
                        {booking.client?(
                          <div className="notice success-notice" style={{margin:'8px 0 0',display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
                            <span>Cliente cadastrado selecionado: <strong>{booking.name}</strong></span>
                            <button type="button" className="btn small" onClick={()=>BO({...booking,client:'',name:'',phone:''})}>
                              Trocar / Digitar avulso
                            </button>
                          </div>
                        ):matches.length>0?(
                          <div className="kr-autocomplete-box" role="listbox" aria-label="Clientes cadastrados encontrados">
                            <small className="kr-autocomplete-head">
                              {nameQuery||phoneQuery?'Clientes cadastrados encontrados (clique para importar, ou ignore para seguir avulso):':'Clientes já cadastrados com e-mail (clique para importar ou digite qualquer nome avulso):'}
                            </small>
                            <div className="kr-autocomplete-list">
                              {matches.map(c=>(
                                <button
                                  type="button"
                                  key={c.id}
                                  className="kr-autocomplete-item"
                                  onClick={()=>BO({...booking,client:c.id,name:c.name,phone:c.phone})}
                                >
                                  <span><strong>{c.name}</strong>{c.phone?` · ${c.phone}`:''}</span>
                                  <span className="kr-tag emerald">Importar</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        ):(
                          <small style={{display:'block',marginTop:4}}>
                            Cliente avulso: não vai para a lista de clientes (só aparece em Pendentes/Atrasados se concluir sem pagar; ao receber o pagamento, é removido).
                          </small>
                        )}
                      </div>
                    );
                  })():(
                    <p>Cliente: <strong>{client(booking.client,booking.name)}</strong></p>
                  )}

                  <div style={{marginBottom:14}}>
                    <h3 style={{marginBottom:8}}>1. Escolha o(s) serviço(s)</h3>
                    <div className="service-list">
                      {data.services.filter(s=>s.active).map(s=>{
                        const isPicked=booking.services.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            disabled={modal.type==='move'}
                            className={'service '+(isPicked?'selected':'')}
                            onClick={()=>{
                              const nextServices=isPicked
                                ? booking.services.filter((id:string)=>id!==s.id)
                                : [...booking.services,s.id];
                              BO({...booking,services:nextServices,start:''});
                            }}
                          >
                            <span className="check">
                              {isPicked?<Check size={13} strokeWidth={2.5}/>:<Plus size={13}/>}
                            </span>
                            <span>
                              <strong>{s.name}</strong>
                              <small><Clock size={11} style={{verticalAlign:'-1px',marginRight:4}}/>{s.duration} min</small>
                            </span>
                            <b>{money(s.price)}</b>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {booking.services.length>0&&(
                    <div style={{marginBottom:14}}>
                      <h3 style={{marginBottom:8}}>2. Período</h3>
                      <div className="periods">
                        {([
                          {key:'morning',label:'Manhã',Icon:Sun},
                          {key:'afternoon',label:'Tarde',Icon:Sunset},
                          {key:'night',label:'Noite',Icon:Moon},
                        ] as const).map(({key,label,Icon})=>(
                          <button
                            key={key}
                            type="button"
                            className={'period '+(booking.period===key?'selected':'')}
                            onClick={()=>BO({...booking,period:key,start:''})}
                          >
                            <span className="period-icon"><Icon size={18} strokeWidth={1.85}/></span>
                            <strong>{label}</strong>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {booking.services.length>0&&(
                    <div>
                      <h3 style={{marginBottom:6}}>3. Escolha o dia e o horário</h3>
                      {modal.type==='booking'?(
                        <>
                          <p className="kr-sub" style={{marginBottom:8}}>
                            {manualBusy?'Consultando horários disponíveis…':'Dias em verde têm horário livre neste período. Toque no dia e depois no horário.'}
                          </p>
                          <div className="calendar">
                            {manualDates.map(d=>(
                              <button
                                key={d.day}
                                type="button"
                                disabled={!d.slots.length}
                                className={(d.slots.length?'available ':'')+(booking.day===d.day?'selected':'')}
                                onClick={()=>{
                                  BO({...booking,day:d.day,start:''});
                                  SL(d.slots);
                                }}
                              >
                                <small>{days[new Date(d.day+'T12:00:00Z').getUTCDay()].slice(0,3)}</small>
                                <strong>{d.day.slice(8)}</strong>
                                <small>{d.day.slice(5,7)}</small>
                              </button>
                            ))}
                          </div>
                          {!manualBusy&&manualDates.length>0&&!manualDates.some(d=>d.slots.length>0)&&(
                            <div className="notice" style={{marginTop:10}}>
                              Sem horários disponíveis nesse período. Tente escolher outro período acima (Manhã, Tarde ou Noite).
                            </div>
                          )}
                        </>
                      ):(
                        <label style={{marginBottom:10}}>Dia
                          <input type="date" value={booking.day} onChange={e=>BO({...booking,day:e.target.value,start:''})}/>
                        </label>
                      )}

                      {booking.day&&(
                        <div className="booking-slots-block" style={{marginTop:12}}>
                          <h4 style={{margin:'0 0 8px'}}>Horários em {booking.day.split('-').reverse().join('/')}</h4>
                          {slots.length>0?(
                            <div className="slots">
                              {slots.map(s=>(
                                <button
                                  key={s.start}
                                  type="button"
                                  className={'btn '+(booking.start===s.start?'primary':'')}
                                  onClick={()=>BO({...booking,start:s.start})}
                                >
                                  {s.label}
                                </button>
                              ))}
                            </div>
                          ):(
                            <small style={{display:'block'}}>
                              {manualBusy?'Buscando horários…':'Nenhum horário disponível neste dia e período. Escolha outro dia em verde ou outro período.'}
                            </small>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              {error&&<div role="alert" className="notice danger">{error}</div>}
              <div className="actions">
                <button className="btn" type="button" onClick={()=>{M(null);E('');}}>Voltar</button>
                <button
                  className="btn primary"
                  disabled={busy||(['booking','move'].includes(modal.type)&&(!booking.start||!booking.services.length))}
                >
                  {busy?'Salvando…':modal.type==='booking'?'Confirmar agendamento':'Salvar'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
    </>
  );
}
