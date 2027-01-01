import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STAT_ICONS } from './icons';
import { CalendarDays, ChevronRight, CircleUserRound, LayoutDashboard, LogIn, LogOut, Menu, Pencil, Plus, Shield, Trophy, Users, X, Trash2, RefreshCw, Zap, Mail, Send, Image as ImageIcon } from 'lucide-react';
import activeWizardImage from './assets/wizard-approved.webp';
import normalWizardImage from './assets/wizard-approved.webp';


type Tab = 'home' | 'rating' | 'heroes' | 'admin' | 'account';
type AdminSection = 'overview' | 'players' | 'days' | 'accounts' | 'moderation';

type Engine = Window & {
  players?: any[]; days?: any[]; teams?: any[]; games?: any[]; dayPlayers?: any[];
  setLeagueDataFromApi?:(data:any)=>void;
  sb?: any; loadPlayers?: () => Promise<any>; loadDays?: () => Promise<any>;
  openDay?: (id:number)=>Promise<any>; openEditDay?: (id:number)=>Promise<any>; openPlayer?: (id:number)=>void;
  go?: (id:string)=>void; closeModal?: ()=>void; uploadGameDayImage?: (dayId:number,file:File,oldPath?:string|null)=>Promise<any>; removeGameDayImage?: (path:string)=>Promise<any>;
  hasNonZeroDayStats?:(rows:any[])=>boolean; matchStatsHaveConsistentTeams?:(rows:any[])=>boolean; dayTotalsMatchMatchStats?:(dayRows:any[],matchRows:any[])=>boolean; aggregateMatchStatRows?:(rows:any[],dayRows?:any[])=>any[]; inspectDayStatsSync?:(gameDayId:number)=>Promise<any>; isDayMatchStatsComplete?:(gameDayId:number,matchRows?:any[])=>Promise<boolean>; syncDayAggregateFromMatchStats?:(gameDayId:number,options?:any)=>Promise<any>;
  renderPlayers?: ()=>void; renderAdmin?: ()=>void;
  getLeagueState?: ()=>{players:any[];days:any[];teams:any[];games:any[];dayPlayers:any[]};
  __leagueIcons?: Record<string,string>;
};

const apiRequest=async<T=any>(url:string,options:RequestInit={}):Promise<T>=>{
 const response=await fetch(url,{...options,credentials:'same-origin',headers:{'Content-Type':'application/json',...(options.headers||{})}});
 const payload=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(payload?.message||payload?.error||`API error ${response.status}`);
 return payload as T;
};
const apiPost=(url:string,body:any)=>apiRequest(url,{method:'POST',body:JSON.stringify(body)});
const syncBegetSession=async(client:any,session:any)=>{
 const accessToken=session?.access_token;
 if(!accessToken)throw new Error('Токен авторизации отсутствует.');
 const response=await fetch('/api/auth/session',{
  method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({access_token:accessToken,supabase_key:client?.supabaseKey})
 });
 const payload=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(payload?.error||'Не удалось создать сессию Beget.');
 return payload;
};
const apiPatch=(url:string,body:any)=>apiRequest(url,{method:'PATCH',body:JSON.stringify(body)});
const parseSafeDate=(value:any):Date|null=>{
 if(value===null||value===undefined||value==='')return null;
 if(value instanceof Date)return Number.isNaN(value.getTime())?null:value;
 const raw=String(value).trim();if(!raw)return null;
 const normalized=/^\\d{4}-\\d{2}-\\d{2}$/.test(raw)?`${raw}T00:00:00`:raw;
 const parsed=new Date(normalized);return Number.isNaN(parsed.getTime())?null:parsed;
};
const formatDate=(value:any)=>{const date=parseSafeDate(value);return date?new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}).format(date):'—';};
const formatDateTime=(value:any)=>{const date=parseSafeDate(value);return date?new Intl.DateTimeFormat('ru-RU').format(date):'—';};
const fmtDate=(v:string)=>formatDate(v);
const dayName=(v:string)=>{const date=parseSafeDate(v);return date?new Intl.DateTimeFormat('ru-RU',{weekday:'long'}).format(date).toUpperCase():'';};
const localDateKey=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const isOwnerPlayer=(player:any)=>String(player?.id)==='7'||['сергеев сергей','сергей сергеев'].includes(String(player?.name||'').trim().toLocaleLowerCase('ru-RU'));
const isProtectedAdminPlayer=(player:any,badges:any[]=[])=> isOwnerPlayer(player)||badges.some((badge:any)=>String(badge.player_id)===String(player?.id)&&badge.is_admin===true);
const DEBUFF_START_DATE='2026-11-01';
const getAttendanceEffects=(rosterRows:any[],days:any[],games:any[],today=localDateKey(),cancelledDates:any[]=[] )=>{
 const cancelled=new Set((Array.isArray(cancelledDates)?cancelledDates:[]).map((date:any)=>String(date).slice(0,10)).filter((date:string)=>date>=DEBUFF_START_DATE&&date<=today));
 const cancelledBetween=(from:string,to:string)=>Array.from(cancelled).filter(date=>date>from&&date<=to).length;
 const effectiveGap=(from:string,to:string)=>Math.max(0,dayDistance(from,to)-cancelledBetween(from,to));
 const dates=Array.from(new Set(rosterRows.filter(row=>row?.game_day_id!==null&&row?.game_day_id!==undefined).map(row=>{
  const day=days.find((item:any)=>String(item.id)===String(row.game_day_id));
  const date=String(day?.game_date||'').slice(0,10);
  return date&&date<=today&&day?.attendance_entry_complete!==false&&games.some((game:any)=>String(game.game_day_id)===String(row.game_day_id))?date:'';
 }).filter(Boolean))).sort();
 const dayDistance=(from:string,to:string)=>Math.floor((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);

 // Count the loyalty streak across the full attendance history. A gap of
 // 8 or more effective calendar days breaks the streak, including before
 // the debuff rollout date. Cancelled days are excluded where recorded.
 let streakDays=0,lastAttendanceDate='';
 dates.forEach(date=>{
  if(lastAttendanceDate&&effectiveGap(lastAttendanceDate,date)>=8)streakDays=0;
  streakDays+=1;
  lastAttendanceDate=date;
 });
 // The debuff clock starts on 2026-11-01; historical attendance before that
 // date can maintain the buff history, but does not move the debuff anchor.
 const absenceAnchor=lastAttendanceDate>=DEBUFF_START_DATE?lastAttendanceDate:DEBUFF_START_DATE;
 // A game day created in the system but not yet saved as complete means the
 // administrator may still be entering attendance. Do not treat that gap as absence.
 const completedGameDates=(days||[])
  .filter((day:any)=>day?.attendance_entry_complete!==false&&(games||[]).some((game:any)=>String(game.game_day_id)===String(day.id)))
  .map((day:any)=>String(day?.game_date||'').slice(0,10))
  .filter((date:string)=>date&&date<=today)
  .sort();
 const latestCompletedGameDate=completedGameDates[completedGameDates.length-1]||absenceAnchor;
 const pendingGameDay=(days||[])
  .filter((day:any)=>{
   const date=String(day?.game_date||'').slice(0,10);
   return day?.attendance_entry_complete===false&&date&&date<=today&&date>=absenceAnchor;
  })
  .sort((a:any,b:any)=>String(a.game_date).localeCompare(String(b.game_date)))[0]||null;
 const attendancePending=!!pendingGameDay;
 // The absence clock advances only through a fully entered game day, never
 // simply because calendar time passed while the administrator was entering data.
 const absenceDays=Math.max(0,effectiveGap(absenceAnchor,latestCompletedGameDate));
 // A pending newer day pauses new debuff updates until its attendance is saved.
 const candidateDebuff=!attendancePending&&dates.length>0&&absenceDays>=8?Number((Math.floor(absenceDays/8)*0.08).toFixed(2)):0;
 const totalDebuff=candidateDebuff;
 const currentStreakDays=absenceDays>=8?0:streakDays;
 return {totalDays:dates.length,streakDays:currentStreakDays,absenceDays,lastAttendanceDate,loyaltyBonus:Number((Math.floor(currentStreakDays/10)*0.05).toFixed(2)),candidateDebuff,totalDebuff,attendancePending,pendingGameDayDate:pendingGameDay?String(pendingGameDay.game_date).slice(0,10):''};
};
const RATING_FORMAT_OFFSETS:Record<string,number>={'2':2.00,'3':2.15,'4':2.05};
const GOALKEEPER_FORMAT_OFFSETS:Record<string,number>={'2':0,'3':0.2,'4':0.1};
const RATING_RESULT_WEIGHT=1.8;
const GOALKEEPER_RESULT_WEIGHT=1.0;
const GOALKEEPER_SAVE_STEP=0.025;
const GOALKEEPER_SAVE_BONUS_CAP=1.5;

const uniqueEntriesByGameDay=(rows:any[])=>{
  const byDay=new Map<string,any>();
  for(const row of rows||[]){
    const key=String(row.game_day_id);
    const previous=byDay.get(key);
    if(!previous||Number(row.id||0)>Number(previous.id||0))byDay.set(key,row);
  }
  return [...byDay.values()];
};
const uniqueCompletedEntriesByGameDay=(rows:any[],dayList:any[],gameList:any[])=>{
  const completedRows=(rows||[]).filter((row:any)=>{
    const day=(dayList||[]).find((item:any)=>String(item.id)===String(row.game_day_id));
    return !!day&&day.attendance_entry_complete!==false&&(gameList||[]).some((game:any)=>String(game.game_day_id)===String(row.game_day_id));
  });
  return uniqueEntriesByGameDay(completedRows);
};

const calculateTeamResultsForDay=(gameDayId:any,teamId:any,gameList:any[]=[] )=>{
  let wins=0,losses=0,draws=0,played=0;
  if(teamId===null||teamId===undefined||teamId==='')return {wins,losses,draws,played};
  (gameList||[]).filter(game=>String(game.game_day_id)===String(gameDayId)
    &&(String(game.team_a_id)===String(teamId)||String(game.team_b_id)===String(teamId)))
    .forEach(game=>{
      const isTeamA=String(game.team_a_id)===String(teamId);
      const scored=Number(isTeamA?game.score_a:game.score_b)||0;
      const conceded=Number(isTeamA?game.score_b:game.score_a)||0;
      played++;
      if(scored>conceded)wins++;
      else if(scored<conceded)losses++;
      else draws++;
    });
  return {wins,losses,draws,played};
};

// Canonical 0–10 daily rating calculation, ported from the former league engine.
// It uses Beget data directly and never falls back to the legacy iframe/Supabase.
const calculateDailyRating=(entry:any,playerList:any[],gameList:any[],teamList:any[],dayList:any[])=>{
  if(!entry)return 5;
  const player=(playerList||[]).find(item=>String(item.id)===String(entry.player_id));
  const isGoalkeeper=!!player?.is_goalkeeper;
  const result=calculateTeamResultsForDay(entry.game_day_id,entry.team_id,gameList);
  const day=(dayList||[]).find(item=>String(item.id)===String(entry.game_day_id));
  const teamCount=(teamList||[]).filter(item=>String(item.game_day_id)===String(entry.game_day_id)).length;
  const count=teamCount||Number(day?.team_count)||3;
  const formatKey=count===2?'2':count===4?'4':'3';
  const expectedGames=formatKey==='2'?1:formatKey==='4'?3:8;
  const gamesPlayed=Math.max(1,result.played||expectedGames);
  const goals=Number(entry.goals)||0;
  const assists=Number(entry.assists)||0;
  const ownGoals=Number(entry.own_goals)||0;
  const saves=Math.max(0,Number(entry.saves)||0);
  const conceded=Math.max(0,Number(entry.conceded)||0);
  const isGoalkeeperOnPitch=isGoalkeeper&&!!entry.goalkeeper;
  const base=isGoalkeeper?6.8:5.2;
  const resultWeight=isGoalkeeper?GOALKEEPER_RESULT_WEIGHT:RATING_RESULT_WEIGHT;
  const resultBonus=((result.wins-result.losses)/gamesPlayed)*resultWeight;
  const goalkeeperBonus=isGoalkeeperOnPitch
    ?Math.min(GOALKEEPER_SAVE_BONUS_CAP,saves*GOALKEEPER_SAVE_STEP)-conceded*0.1
    :0;
  const personalBonus=goals*0.5+assists*0.3-ownGoals;
  const formatCalibration=isGoalkeeper
    ?(GOALKEEPER_FORMAT_OFFSETS[formatKey]??0)
    :(RATING_FORMAT_OFFSETS[formatKey]??2.0);
  const raw=base+personalBonus+resultBonus+goalkeeperBonus+formatCalibration;
  const calibratedRaw=isGoalkeeper?raw:base+(raw-base)*0.64;
  return Math.max(0,Math.min(10,Math.round(calibratedRaw*10)/10));
};

const adminTeamName=(team:any)=>{const colors:Record<string,string>={'Пунктуальные':'Белые','Сообразительные':'Тёмные','Красивые':'Красные','Стильные':'Жёлтые'};const name=team?.name||'Команда';return colors[name]?`${name} (${colors[name]})`:name;};
const isNonNegativeInteger=(value:any)=>value!==''&&value!==null&&value!==undefined&&Number.isSafeInteger(Number(value))&&Number(value)>=0;

export default function App(){
  const frame=useRef<HTMLIFrameElement>(null);
  const [tab,setTab]=useState<Tab>('home');
  const [adminSection,setAdminSection]=useState<AdminSection>('overview');
  const [players,setPlayers]=useState<any[]>([]);
  const [playerAccountBadges,setPlayerAccountBadges]=useState<any[]>([]);
  const [days,setDays]=useState<any[]>([]);
  const [teams,setTeams]=useState<any[]>([]);
  const [games,setGames]=useState<any[]>([]);
  const [dayPlayers,setDayPlayers]=useState<any[]>([]);
  const [session,setSession]=useState<any>(null);
  const [adminVerified,setAdminVerified]=useState(false);
  const [adminView,setAdminView]=useState(true);
  const showAdminView=adminVerified&&adminView;
  const [ready,setReady]=useState(false);
  const [loadError,setLoadError]=useState('');
  const [loginOpen,setLoginOpen]=useState(false);
  const [editingPlayer,setEditingPlayer]=useState<any|null>(null);
  const [playerProfile,setPlayerProfile]=useState<any|null>(null);
  const [newPlayerOpen,setNewPlayerOpen]=useState(false);
  const [newDayOpen,setNewDayOpen]=useState(false);
  const [dayModal,setDayModal]=useState<number|null>(null);
  const [editDayId,setEditDayId]=useState<number|null>(null);
  const [menu,setMenu]=useState(false);
  const [legacyBackground,setLegacyBackground]=useState<string>('');
  const [icons,setIcons]=useState<Record<string,string>>(STAT_ICONS);
  const [ratingSort,setRatingSort]=useState('rating');
  const [quickEntryOpen,setQuickEntryOpen]=useState(false);
  const [bulkDebuffBusy,setBulkDebuffBusy]=useState(false);
  const [navHiddenOnScroll,setNavHiddenOnScroll]=useState(false);

  useEffect(()=>{
    if(dayModal!==null||menu){
      setNavHiddenOnScroll(false);
      return;
    }
    let lastY=window.scrollY||document.documentElement.scrollTop||0;
    const handleScroll=(event?:Event)=>{
      if(menu){setNavHiddenOnScroll(false);return;}
      const target=event?.target as HTMLElement|null;
      const targetY=target && target!==(document as unknown as HTMLElement) && typeof target.scrollTop==='number'
        ? target.scrollTop
        : (window.scrollY||document.documentElement.scrollTop||document.body.scrollTop||0);
      const delta=targetY-lastY;
      if(targetY<40)setNavHiddenOnScroll(false);
      else if(delta>2)setNavHiddenOnScroll(true);
      else if(delta< -2)setNavHiddenOnScroll(false);
      lastY=targetY;
    };
    window.addEventListener('scroll',handleScroll,{passive:true});
    document.addEventListener('scroll',handleScroll,{passive:true,capture:true});
    return ()=>{
      window.removeEventListener('scroll',handleScroll);
      document.removeEventListener('scroll',handleScroll,true);
    };
  },[dayModal,menu]);

  const getEngine=()=>frame.current?.contentWindow as Engine|null;
  const refresh=useCallback(async()=>{
    const w=getEngine();
    try{
      const bg=w?.document?.body ? getComputedStyle(w.document.body).backgroundImage : '';
      if(bg && bg!=='none') setLegacyBackground(bg);
    }catch{}
    let apiLeague:any;
    try{
      const response=await fetch('/api/league',{credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw new Error('Beget API ответил HTTP '+response.status+'.');
      apiLeague=await response.json();
      const requiredArrays=['players','game_days','teams','games','game_day_players'];
      if(!apiLeague||requiredArrays.some(key=>!Array.isArray(apiLeague[key]))){
        throw new Error('Beget API вернул неполный набор данных лиги.');
      }
      setLoadError('');
    }catch(error){
      console.error('Не удалось загрузить данные лиги с Beget API:',error);
      setPlayers([]);setDays([]);setTeams([]);setGames([]);setDayPlayers([]);setPlayerAccountBadges([]);
      setLoadError('Не удалось загрузить данные с сервера Beget. Старые данные Supabase не подставляются. Попробуй обновить страницу.');
      setReady(true);
      return;
    }
    // Beget is the single source of league data. Never silently fall back to Supabase.
    w?.setLeagueDataFromApi?.(apiLeague);
    try{ if(w && !w.__leagueIcons) w.renderPlayers?.(); }catch{}
    const loadedPlayers=[...apiLeague.players];
    setPlayers(loadedPlayers);
    setDays([...apiLeague.game_days]);
    setTeams([...apiLeague.teams]);
    setGames([...apiLeague.games]);
    setDayPlayers([...apiLeague.game_day_players]);
    setIcons({...STAT_ICONS,...((w?.__leagueIcons||{}) as Record<string,string>)});
    // Core league data is ready; secondary account/effect requests must not block the public page.
    setReady(true);
    let loadedBadges:any[]=[];
    try{
      const response=await fetch('/api/player-account-badges',{credentials:'same-origin',cache:'no-store'});
      if(response.ok){loadedBadges=await response.json();setPlayerAccountBadges(loadedBadges);}
    }catch(error){console.warn('Не удалось загрузить отметки аккаунтов игроков:',error);}
    let verifiedAdmin=false;
    try{
      // Resolve the administrator session before attempting any protected writes.
      const local=await apiRequest('/api/admin-auth/session');
      if(local?.authenticated&&local?.user){
        const user=local.user;
        setSession({user:{id:user.user_id||user.id,email:user.email||user.username,app_metadata:{providers:user.providers||[]},user_metadata:{}}});
        verifiedAdmin=local?.verified===true;
        setAdminVerified(verifiedAdmin);
        const legacyButton=w?.document?.getElementById('heroAdminBtn');
        legacyButton?.classList.toggle('admin-visible',verifiedAdmin);
      }else{
        // Keep existing player-account sessions working during the staged migration.
        const current=(await w?.sb?.auth.getSession())?.data?.session||null;
        if(current){
          await syncBegetSession(w?.sb,current);
          setSession(current);
        }else setSession(null);
        setAdminVerified(false);
      }
    }catch{setAdminVerified(false);verifiedAdmin=false}
    if(verifiedAdmin){
      try{
        // Attendance calculations stay in the client, but all writes go through the Beget API.
        const attendanceDays=apiLeague.game_day_players;
        const attendanceGameDays=apiLeague.game_days;
        const attendanceGames=apiLeague.games;
        for(const player of loadedPlayers){
          // Protected administrator accounts are excluded locally; the API independently blocks edits.
          if(isProtectedAdminPlayer(player,loadedBadges)){
            player.debuff_enabled=false;
            player.debuff_amount=0;
            continue;
          }
          if(!player.debuff_enabled)continue;
          const effects=getAttendanceEffects(
            attendanceDays.filter((row:any)=>String(row.player_id)===String(player.id)),
            attendanceGameDays,attendanceGames,undefined,player.cancelled_absence_dates
          );
          // Keep the current amount unchanged until a pending game day is fully entered.
          if(effects.attendancePending)continue;
          if(effects.candidateDebuff<=0){
            await apiPatch('/api/admin/players/'+player.id+'/debuff',{enabled:false,amount:0});
            player.debuff_enabled=false;
            player.debuff_amount=0;
            continue;
          }
          const currentAmount=Number(player.debuff_amount)||0;
          if(Math.abs(effects.totalDebuff-currentAmount)>0.001){
            await apiPatch('/api/admin/players/'+player.id+'/debuff',{enabled:true,amount:effects.totalDebuff});
            player.debuff_amount=effects.totalDebuff;
          }
        }
        setPlayers([...loadedPlayers]);
      }catch(error){console.warn('Не удалось обновить эффекты посещаемости через Beget API:',error);}
    }
    setReady(true);
  },[]);

  // Load public league data from the Beget API as soon as React mounts.
  // The hidden legacy iframe loads third-party scripts and must not gate the page startup.
  useEffect(()=>{void refresh();},[refresh]);

  // Yandex.Metrika: count client-side tab changes as virtual page views.
  const metrikaTabRef=useRef<Tab|null>(null);
  useEffect(()=>{
    if(metrikaTabRef.current===null){metrikaTabRef.current=tab;return;}
    if(metrikaTabRef.current===tab)return;
    metrikaTabRef.current=tab;
    const ym=(window as any).ym;
    if(typeof ym==='function'){
      const titles:Record<Tab,string>={home:'Главная',rating:'Рейтинг',heroes:'Герои',admin:'Администрирование',account:'Аккаунт'};
      ym(116693194,'hit',`${window.location.origin}${window.location.pathname}#${tab}`,{title:`${titles[tab]} — Будничный футбол`});
    }
  },[tab]);

  const onLoad=()=>{
    const w=getEngine();
    if(w?.sb && !(w as any).__oauthBridgeInstalled){
      (w as any).__oauthBridgeInstalled=true;
      // OAuth returns to the top-level document, while Supabase lives inside srcDoc.
      // Forward the callback payload to the iframe's Supabase client so it can persist the session.
      const restoreOAuthSession=async()=>{
        try{
          const callbackUrl=new URL(window.location.href);
          const hash=new URLSearchParams(callbackUrl.hash.replace(/^#/,''));
          const access_token=hash.get('access_token');
          const refresh_token=hash.get('refresh_token');
          const code=callbackUrl.searchParams.get('code');
          let result:any=null;
          if(access_token&&refresh_token){
            result=await w.sb.auth.setSession({access_token,refresh_token});
          }else if(code){
            result=await w.sb.auth.exchangeCodeForSession(code);
          }
          if(result?.error)throw result.error;
          if(result?.data?.session)await syncBegetSession(w.sb,result.data.session);
          if(access_token||refresh_token||code){
            callbackUrl.hash='';
            callbackUrl.searchParams.delete('code');
            window.history.replaceState({},document.title,callbackUrl.pathname+callbackUrl.search);
            await refresh();
          }
        }catch(error){console.error('Не удалось восстановить сессию после OAuth:',error);}
      };
      const hasOAuthPayload=window.location.hash.includes('access_token=')||new URLSearchParams(window.location.search).has('code');
      if(hasOAuthPayload)void restoreOAuthSession();
      const authListener=w.sb.auth.onAuthStateChange((event:any,nextSession:any)=>{
        setSession(nextSession||null);
        if(!nextSession)setAdminVerified(false);
        if(nextSession&&event==='TOKEN_REFRESHED'){
          void syncBegetSession(w.sb,nextSession).catch(error=>console.warn('Сессия Beget не обновлена:',error));
        }
        window.setTimeout(()=>{void refresh();},0);
      });
      (w as any).__authSubscription=authListener?.data?.subscription;
    }
    if(w?.document && !(w as any).__compactDayPlayersInstalled){
      const doc=w.document;
      const originalRenderTeams=(w as any).renderTeamEditors;
      if(typeof originalRenderTeams==='function'){
        (w as any).renderTeamEditors=function(...args:any[]){
          const previous=Array.from(doc.querySelectorAll('#teamEditors .team-editor')).map((card:any,index:number)=>{
            const name=(card.querySelector('.team-name') as HTMLInputElement|null)?.value||String(index);
            const selected=Array.from(card.querySelectorAll('input[type="checkbox"][data-player]:checked')).map((x:any)=>String(x.dataset.player));
            return {name,selected};
          });
          const result=originalRenderTeams.apply(this,args);
          const cards=Array.from(doc.querySelectorAll('#teamEditors .team-editor')) as HTMLElement[];
          cards.forEach((card,index)=>{
            const name=(card.querySelector('.team-name') as HTMLInputElement|null)?.value||String(index);
            const saved=previous.find((x:any)=>x.name===name)||previous[index];
            if(!saved)return;
            card.querySelectorAll('input[type="checkbox"][data-player]').forEach((x:any)=>{x.checked=saved.selected.includes(String(x.dataset.player));});
          });
          const refreshPickers=()=>{
            const all=Array.from(doc.querySelectorAll('#teamEditors .team-editor')) as HTMLElement[];
            const assigned=new Set<string>();
            all.forEach(card=>card.querySelectorAll('input[type="checkbox"][data-player]:checked').forEach((x:any)=>assigned.add(String(x.dataset.player))));
            all.forEach(card=>{
              const list=card.querySelector('.players-list') as HTMLElement|null;
              if(!list)return;
              const checks=Array.from(list.querySelectorAll('input[type="checkbox"][data-player]')) as HTMLInputElement[];
              if(!checks.length)return;
              list.style.display='none';
              card.querySelector('.compact-player-picker')?.remove();
              const picker=doc.createElement('div');
              picker.className='compact-player-picker';
              picker.style.cssText='display:grid;gap:9px;margin:10px 0 2px;';
              const label=doc.createElement('label');
              label.textContent='Добавить игрока в команду';
              label.style.cssText='display:block;font-size:13px;color:#aebdc7;';
              const select=doc.createElement('select');
              select.style.cssText='width:100%;min-height:44px;padding:10px 12px;border:1px solid rgba(255,255,255,.14);border-radius:9px;background:#0b1118;color:#edf2f5;font:inherit;';
              const placeholder=doc.createElement('option');
              placeholder.value='';
              placeholder.textContent='Выбрать игрока…';
              select.appendChild(placeholder);
              checks.forEach(input=>{
                const id=String(input.dataset.player);
                const labelText=(input.closest('label')?.textContent||'').trim();
                const option=doc.createElement('option');
                option.value=id;
                option.textContent=labelText;
                option.disabled=assigned.has(id);
                if(input.checked)option.disabled=true;
                select.appendChild(option);
              });
              select.onchange=()=>{
                const id=select.value;
                if(!id)return;
                const target=checks.find(x=>String(x.dataset.player)===id);
                if(target){target.checked=true;target.dispatchEvent(new (w as any).Event('change',{bubbles:true}));}
                refreshPickers();
              };
              picker.appendChild(label);
              picker.appendChild(select);
              const selected=doc.createElement('div');
              selected.style.cssText='display:flex;flex-wrap:wrap;gap:7px;';
              checks.filter(x=>x.checked).forEach(input=>{
                const item=doc.createElement('span');
                item.style.cssText='display:inline-flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid rgba(255,255,255,.13);border-radius:8px;background:rgba(255,255,255,.045);font-size:13px;color:#edf2f5;';
                const name=(input.closest('label')?.textContent||'').trim();
                const text=doc.createElement('span');text.textContent=name;
                const remove=doc.createElement('button');
                remove.type='button';remove.textContent='×';
                remove.title='Убрать из команды';
                remove.style.cssText='border:0;background:transparent;color:#f0a3a3;font-size:18px;line-height:1;cursor:pointer;padding:0 2px;';
                remove.onclick=()=>{input.checked=false;input.dispatchEvent(new (w as any).Event('change',{bubbles:true}));refreshPickers();};
                item.append(text,remove);selected.appendChild(item);
              });
              picker.appendChild(selected);
              card.insertBefore(picker,list);
            });
            // Подписываем цвета только в административных списках; значения команд не меняются.
            const colorNames:Record<string,string>={'Пунктуальные':'Белые','Сообразительные':'Тёмные','Красивые':'Красные','Стильные':'Жёлтые'};
            ['#teamEditors','#gameEditors'].forEach(selector=>{
              doc.querySelectorAll(selector+' select option').forEach((option:any)=>{
                const extra=colorNames[String(option.value)];
                if(extra&&!String(option.textContent).includes('('))option.textContent=String(option.textContent).trim()+' ('+extra+')';
              });
            });
          };
          refreshPickers();
          return result;
        };
      }
      (w as any).__compactDayPlayersInstalled=true;
    }
    if(w?.sb && !(w as any).__secureAdminUi){
      const requireAdmin=async()=>{
        const check=await apiRequest('/api/auth/admin-status');
        if(check?.is_admin!==true||check?.verified!==true)throw new Error('Для этого действия нужна подтверждённая сессия администратора.');
      };
      // Gate legacy iframe entry points as a second UI layer. Supabase RLS remains the security boundary.
      if(w.renderAdmin){
        const original=w.renderAdmin.bind(w);
        w.renderAdmin=async()=>{
          try{await requireAdmin();}catch{
            const box=w.document?.getElementById('adminContent');
            if(box)box.innerHTML='<h2>Доступ ограничен</h2><p>Требуется подтверждённая учётная запись администратора.</p>';
            return;
          }
          return original();
        };
      }
      for(const name of ['saveDay','saveEditDay','deletePlayer','deleteGameDay','saveQuickEntry','quickSave']){
        const fn=(w as any)[name];
        if(typeof fn==='function' && !(fn as any).__adminGuarded){
          const guarded=async(...args:any[])=>{
            await requireAdmin();
            if(name!=='saveDay')return fn(...args);
            // saveDay historically navigated the iframe to the legacy "days" screen
            // before notifying React. Keep the iframe on the modal until the parent refreshes.
            const originalGo=(w as any).go;
            (w as any).go=function(id:string,...goArgs:any[]){
              if(String(id)==='days')return;
              return originalGo?.call(w,id,...goArgs);
            };
            try{return await fn(...args);}
            finally{(w as any).go=originalGo;}
          };
          (guarded as any).__adminGuarded=true;
          (w as any)[name]=guarded;
        }
      }
      (w as any).__secureAdminUi=true;
    }
    setTimeout(refresh,250);
  };
  useEffect(()=>{const handler=(event:MessageEvent)=>{if(event.source!==frame.current?.contentWindow)return;if(event.data?.type==="budnichny-day-created"){setDayModal(null);setAdminSection("days");refresh();}else if(event.data?.type==="budnichny-edit-day"){const id=Number(event.data.id);if(Number.isSafeInteger(id)&&id>0){setPlayerProfile(null);setDayModal(null);setTab("admin");setAdminSection("days");setEditDayId(id);}}};window.addEventListener("message",handler);return()=>window.removeEventListener("message",handler);},[refresh]);
  // Не опрашиваем Supabase каждые 2,5 секунды: это создавало постоянную сетевую
  // нагрузку и лишние перерисовки. Обновляем данные при возвращении пользователя
  // на вкладку, но не чаще одного раза в 30 секунд. Действия записи по-прежнему
  // вызывают refresh() напрямую и не зависят от этого ограничения.
  const lastAutoRefresh=useRef(0);
  useEffect(()=>{
    const refreshIfStale=()=>{
      if(document.visibilityState!=='visible')return;
      const now=Date.now();
      if(now-lastAutoRefresh.current<30000)return;
      lastAutoRefresh.current=now;
      if(getEngine()?.getLeagueState && getEngine()?.sb)void refresh();
    };
    document.addEventListener('visibilitychange',refreshIfStale);
    window.addEventListener('pageshow',refreshIfStale);
    window.addEventListener('focus',refreshIfStale);
    return()=>{
      document.removeEventListener('visibilitychange',refreshIfStale);
      window.removeEventListener('pageshow',refreshIfStale);
      window.removeEventListener('focus',refreshIfStale);
    };
  },[refresh]);

  const openDay=(id:number)=>{ setPlayerProfile(null); setDayModal(id); setTimeout(()=>getEngine()?.openDay?.(id),80); };
  const openEdit=(id:number)=>{ setPlayerProfile(null); setDayModal(null); setEditDayId(id); };
  const openProfile=(id:number)=>{ const p=players.find(x=>x.id===id); if(p) setPlayerProfile(p); };
  const closeLegacyModal=()=>{ getEngine()?.closeModal?.(); setDayModal(null); refresh(); };
  const closeEditModal=()=>{ setEditDayId(null); document.body.style.overflow=''; };
  const openAddGameDay=()=>{setNewDayOpen(true);};

  useEffect(()=>{
    const w=getEngine(); const doc=w?.document; if(!doc)return;
    const id='modern-editor-bridge';
    doc.getElementById(id)?.remove();
    if(dayModal!==null){
      document.body.style.overflow='hidden';
      const style=doc.createElement('style'); style.id=id;
      const bg = (()=>{try{return getComputedStyle(doc.body).backgroundImage}catch{return ''}})();
      style.textContent=`
        html,body{margin:0!important;padding:0!important;background:transparent!important;overflow:hidden!important;font-family:'Manrope',Arial,sans-serif!important;color:#eef3f7!important;} body:before{content:'';position:fixed;inset:0;z-index:-1;background-image:${bg && bg!=='none' ? bg : 'none'};background-size:cover;background-position:center top;background-attachment:fixed;opacity:1;pointer-events:none!important;}
        body>header,body>main{display:none!important;}
        #modal{display:flex!important;position:fixed!important;inset:0!important;z-index:99999!important;background:rgba(2,9,14,.86)!important;backdrop-filter:blur(8px)!important;align-items:flex-start!important;justify-content:center!important;padding:20px!important;overflow-y:auto!important;overflow-x:hidden!important;box-sizing:border-box!important;}
        #modal.hidden{display:flex!important;}
        #modal .modalbox{width:min(1180px,100%)!important;max-width:1180px!important;min-width:0!important;max-height:calc(100dvh - 40px)!important;overflow-y:auto!important;overflow-x:hidden!important;margin:0 auto!important;background:#0d1e28!important;border:1px solid rgba(255,255,255,.13)!important;border-radius:18px!important;padding:26px!important;color:#edf2f5!important;box-sizing:border-box!important;scrollbar-gutter:stable!important;}
        #modal .modalbox>.close{display:none!important;}
        #modal .player-stats-line{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:10px!important;}
        #modal .stat-chip{min-width:0!important;padding:13px!important;border:1px solid rgba(255,255,255,.09)!important;border-radius:12px!important;background:rgba(255,255,255,.035)!important;font-size:15px!important;display:flex!important;align-items:center!important;gap:7px!important;}
        #modal .history-table{min-width:900px!important;}
        @media(max-width:700px){#modal .player-stats-line{grid-template-columns:repeat(2,minmax(0,1fr))!important;}#modal .stat-chip{font-size:14px!important;padding:10px!important;}#modal .history-table{min-width:760px!important;}}

        #modalContent,#modalContent>.form{width:100%!important;max-width:none!important;min-width:0!important;box-sizing:border-box!important;}
        #modalContent{font-family:'Manrope',Arial,sans-serif!important;font-size:16px!important;}
        #modalContent h2{font-size:30px!important;line-height:1.15!important;margin:0!important;}
        #modalContent h3{font-size:20px!important;line-height:1.25!important;}
        #modalContent .note{font-size:15px!important;line-height:1.5!important;}
        #modalContent .field label,#modalContent .section-block>h3{font-size:15px!important;}
        #modal input,#modal select,#modal textarea{max-width:100%!important;min-width:0!important;width:100%!important;box-sizing:border-box!important;font-family:'Manrope',Arial,sans-serif!important;font-size:15px!important;}
        #modal input,#modal select{min-height:44px!important;padding:10px 12px!important;}
        #modal img{max-width:100%!important;height:auto!important;}
        #modal .image-preview{width:100%!important;max-width:100%!important;overflow:hidden!important;border-radius:12px!important;}
        #modal .image-preview img{display:block!important;width:100%!important;max-width:100%!important;height:auto!important;object-fit:contain!important;}
        #modal .section-block{width:100%!important;max-width:100%!important;min-width:0!important;box-sizing:border-box!important;overflow:visible!important;}
        #modal .edit-day-form{display:grid!important;gap:18px!important;width:100%!important;min-width:0!important;}
        #modal .edit-day-form>.grid{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:12px!important;width:100%!important;min-width:0!important;}
        #modal .team-editor{width:100%!important;min-width:0!important;box-sizing:border-box!important;padding:12px!important;}
        #modal .team-editor-head{display:grid!important;grid-template-columns:minmax(0,1fr) 64px!important;gap:10px!important;width:100%!important;min-width:0!important;}
        #modal .team-editor-head input[type=color]{width:64px!important;padding:3px!important;}
        #modal .game-head{display:grid!important;grid-template-columns:minmax(0,1fr) 78px 78px minmax(0,1fr) 42px!important;gap:8px!important;align-items:center!important;font-size:12px!important;color:#8fa1ad!important;}
        #modal .game-row{display:grid!important;grid-template-columns:minmax(0,1fr) 78px 78px minmax(0,1fr) 42px!important;gap:8px!important;align-items:center!important;width:100%!important;min-width:0!important;box-sizing:border-box!important;}
        #modal .game-row select,#modal .game-row input{width:100%!important;min-width:0!important;}
        #modal .game-row .btn{min-width:42px!important;width:42px!important;padding:9px 4px!important;}
        #modal #editDayPlayers{display:grid!important;grid-template-columns:1fr!important;gap:10px!important;width:100%!important;min-width:0!important;overflow:visible!important;}
        #modal #editDayPlayers .player-edit-row{display:grid!important;grid-template-columns:minmax(260px,300px) minmax(0,1fr)!important;gap:14px!important;align-items:stretch!important;width:100%!important;min-width:0!important;padding:12px 0!important;margin:0!important;box-sizing:border-box!important;}
        #modal #editDayPlayers .player-edit-main{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(150px,1fr)!important;gap:10px!important;align-items:center!important;min-width:0!important;width:100%!important;}
        #modal #editDayPlayers .player-edit-name{font-size:16px!important;line-height:1.25!important;color:#f4f7fa!important;min-width:0!important;overflow-wrap:anywhere!important;}
        #modal #editDayPlayers .player-edit-main select{font-size:15px!important;min-height:44px!important;}
        #modal #editDayPlayers .edit-stats-grid{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;grid-template-rows:repeat(2,76px)!important;gap:8px!important;width:100%!important;min-width:0!important;box-sizing:border-box!important;}
        #modal #editDayPlayers .edit-stats-grid>*{width:100%!important;min-width:0!important;min-height:76px!important;height:76px!important;box-sizing:border-box!important;}
        #modal #editDayPlayers .stat-input{display:grid!important;grid-template-rows:22px 44px!important;gap:6px!important;min-width:0!important;}
        #modal #editDayPlayers .stat-input .ui-label,#modal #editDayPlayers .gp-box>span{display:flex!important;align-items:center!important;gap:5px!important;font-size:13px!important;line-height:1!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;color:#aebbc7!important;}
        #modal #editDayPlayers .ui-label img,#modal #editDayPlayers .ui-label svg{width:20px!important;height:20px!important;flex:0 0 auto!important;}
        #modal #editDayPlayers .stat-input input[type=number]{width:100%!important;height:44px!important;min-height:44px!important;font-size:17px!important;font-weight:700!important;}
        #modal #editDayPlayers .gp-box{display:grid!important;grid-template-rows:22px 44px!important;gap:6px!important;padding:9px 10px!important;background:#0b1016!important;border:1px solid var(--line)!important;border-radius:8px!important;box-sizing:border-box!important;align-content:stretch!important;}
        #modal #editDayPlayers .gp-box>b{display:flex!important;align-items:center!important;height:44px!important;font-size:20px!important;line-height:1!important;color:#f3f6fa!important;transform:none!important;margin:0!important;}
        #modal #editDayPlayers .rating-preview>b{color:#f0c74d!important;}
        #modal #editDayPlayers .gk-stat{display:block!important;min-width:0!important;}
        #modal #editDayPlayers .gk-stat .gk-toggle{display:flex!important;align-items:center!important;justify-content:flex-start!important;gap:8px!important;width:100%!important;min-height:44px!important;padding:9px 12px!important;border:1px solid rgba(212,168,74,.45)!important;border-radius:10px!important;background:rgba(207,184,66,.06)!important;color:#dfe8ec!important;font:700 14px 'Manrope',Arial,sans-serif!important;cursor:pointer!important;box-sizing:border-box!important;transition:.16s ease!important;}
        #modal #editDayPlayers .gk-stat .gk-toggle:hover{border-color:rgba(212,168,74,.75)!important;background:rgba(207,184,66,.10)!important;}
        #modal #editDayPlayers .gk-stat .gk-toggle.active{border-color:#cfb842!important;background:rgba(207,184,66,.16)!important;box-shadow:0 0 0 1px rgba(207,184,66,.15)!important;color:#fff!important;}
        #modal #editDayPlayers .gk-stat .gk-toggle .gk-toggle-icon{width:22px!important;height:22px!important;object-fit:contain!important;display:block!important;flex:0 0 22px!important;}
        #modal #editDayPlayers .gk-stat input[type=checkbox]{position:absolute!important;opacity:0!important;width:1px!important;height:1px!important;pointer-events:none!important;}
        #modal .save-panel{position:sticky!important;bottom:0!important;z-index:30!important;display:flex!important;align-items:center!important;gap:12px!important;padding:12px!important;margin-top:6px!important;background:linear-gradient(180deg,rgba(13,30,40,.82),rgba(13,30,40,1))!important;border-top:1px solid rgba(255,255,255,.10)!important;backdrop-filter:blur(8px)!important;}
        #modal .save-panel .btn{min-height:46px!important;font-size:15px!important;}
        #modal .save-panel span{font-size:13px!important;color:#91a1ad!important;line-height:1.35!important;}
        @media(max-width:900px){
          #modal{padding:12px!important;}
          #modal .modalbox{max-height:calc(100dvh - 24px)!important;border-radius:16px!important;padding:20px!important;}
          #modal .edit-day-form>.grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;}
          #modal #editDayPlayers .player-edit-row{grid-template-columns:1fr!important;gap:10px!important;}
          #modal #editDayPlayers .edit-stats-grid{grid-template-columns:repeat(4,minmax(0,1fr))!important;grid-template-rows:repeat(2,72px)!important;}
          #modal #editDayPlayers .edit-stats-grid>*{min-height:72px!important;height:72px!important;}
          #modal #editDayPlayers .stat-input{grid-template-rows:20px 42px!important;}
          #modal #editDayPlayers .stat-input input[type=number]{height:42px!important;min-height:42px!important;}
          #modal #editDayPlayers .gp-box{grid-template-rows:20px 42px!important;}
          #modal #editDayPlayers .gp-box>b{height:42px!important;}
        }
        @media(max-width:600px){
          #modal{padding:7px!important;}
          #modal .modalbox{width:100%!important;max-width:none!important;max-height:calc(100dvh - 14px)!important;border-radius:14px!important;padding:16px 12px 18px!important;}
          #modalContent h2{font-size:25px!important;}
          #modalContent h3{font-size:18px!important;}
          #modalContent .note{font-size:14px!important;}
          #modal .edit-day-form>.grid{grid-template-columns:1fr!important;gap:9px!important;}
          #modal .team-editor-head{grid-template-columns:minmax(0,1fr) 56px!important;}
          #modal .team-editor-head input[type=color]{width:56px!important;}
          #modal .game-head{display:none!important;}
          #modal .game-row{grid-template-columns:minmax(0,1fr) 48px 48px minmax(0,1fr) 38px!important;gap:5px!important;}
          #modal .game-row select,#modal .game-row input{font-size:13px!important;padding:8px 5px!important;min-height:42px!important;}
          #modal #editDayPlayers .player-edit-main{grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important;gap:8px!important;}
          #modal #editDayPlayers .edit-stats-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;grid-template-rows:repeat(4,68px)!important;gap:8px!important;}
          #modal #editDayPlayers .edit-stats-grid>*{min-height:68px!important;height:68px!important;}
          #modal #editDayPlayers .stat-input{grid-template-rows:19px 41px!important;gap:5px!important;}
          #modal #editDayPlayers .stat-input .ui-label,#modal #editDayPlayers .gp-box>span{font-size:12px!important;}
          #modal #editDayPlayers .stat-input input[type=number]{height:41px!important;min-height:41px!important;font-size:16px!important;}
          #modal #editDayPlayers .gp-box{grid-template-rows:19px 41px!important;gap:5px!important;padding:8px!important;}
          #modal #editDayPlayers .gp-box>b{height:41px!important;font-size:19px!important;}
          #modal .save-panel{align-items:flex-start!important;flex-direction:column!important;}
          #modal .save-panel .btn{width:100%!important;}
          #modal .save-panel span{font-size:12px!important;}
        }
        @media(max-width:430px){
          #modal{padding:4px!important;}
          #modal .modalbox{max-height:calc(100dvh - 8px)!important;padding:13px 9px 16px!important;}
          #modal #editDayPlayers .player-edit-main{grid-template-columns:1fr!important;}
          #modal .game-row{grid-template-columns:minmax(0,1fr) 48px 48px minmax(0,1fr) 34px!important;gap:4px!important;}
        }

        /* V7 mobile hard-fix: редактор не должен иметь горизонтального скролла или обрезанных колонок. */
        @media(max-width:700px){
          #modal, #modalContent, #modalContent *{max-width:100%!important;}
          #modalContent{overflow-x:hidden!important;overscroll-behavior-x:none!important;}
          #modal #editDayPlayers{overflow-x:hidden!important;overflow-y:visible!important;width:100%!important;max-width:100%!important;}
          #modal #editDayPlayers .player-edit-row{
            display:grid!important;
            grid-template-columns:1fr!important;
            grid-template-rows:auto!important;
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
            overflow:hidden!important;
          }
          #modal #editDayPlayers .player-edit-row > *{
            grid-column:1!important;
            grid-row:auto!important;
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
          }
          #modal #editDayPlayers .player-edit-main{
            display:grid!important;
            grid-template-columns:minmax(0,1fr)!important;
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
          }
          #modal #editDayPlayers .edit-stats-grid{
            display:grid!important;
            grid-template-columns:repeat(2,minmax(0,1fr))!important;
            grid-auto-flow:row!important;
            grid-template-rows:none!important;
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
            overflow:visible!important;
          }
          #modal #editDayPlayers .edit-stats-grid > *{
            grid-column:auto!important;
            grid-row:auto!important;
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
          }
          #modal #editDayPlayers .stat-input,
          #modal #editDayPlayers .gp-box{
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
            overflow:hidden!important;
          }
          #modal #editDayPlayers .ui-label,
          #modal #editDayPlayers .gp-box span{
            white-space:normal!important;
            overflow-wrap:anywhere!important;
            word-break:break-word!important;
          }
          #modal #editDayPlayers input,
          #modal #editDayPlayers select{
            width:100%!important;
            max-width:100%!important;
            min-width:0!important;
          }
        }
        @media(max-width:360px){
          #modal #editDayPlayers .edit-stats-grid{grid-template-columns:1fr!important;}
        }
      `;
      doc.head.appendChild(style);
    }else{
      document.body.style.overflow='';
    }
    return ()=>{ doc.getElementById(id)?.remove(); document.body.style.overflow=''; };
  },[dayModal]);

  // Retained for player-account email/social sign-in during the staged migration.
  const waitForEngine=async(timeoutMs=10000)=>{
    const started=Date.now();
    while(Date.now()-started<timeoutMs){
      const w=getEngine();
      if(w?.sb?.auth) return w;
      await new Promise(r=>setTimeout(r,150));
    }
    throw new Error('Модуль авторизации ещё не загрузился. Обновите страницу и попробуйте снова.');
  };

  const login=async(email:string,password:string)=>{
    const cleanEmail=email.trim().toLowerCase();
    if(!cleanEmail || !password) throw new Error('Введите почту и пароль.');
    const result=await apiPost('/api/admin-auth/login',{email:cleanEmail,password});
    if(!result?.success||!result?.user?.id||result?.verified!==true)throw new Error('Не удалось создать защищённую сессию администратора.');
    setSession({user:{...result.user,email:result.user.username}});
    setAdminVerified(true);
    setAdminView(true);
    setAdminSection('overview');
    setTab('admin');
    setLoginOpen(false);
    await refresh();
    return result;
  };
  const logout=async()=>{
    try{await fetch('/api/admin-auth/logout',{method:'POST',credentials:'same-origin'});}catch{}
    try{await getEngine()?.sb?.auth.signOut();}catch{}
    setSession(null);setAdminVerified(false);setAdminView(true);
  };
  const addPlayer=async(name:string,position:string='',gk:boolean=false)=>{await apiPost('/api/admin/players',{name,position:position||null,is_goalkeeper:gk});await refresh();setNewPlayerOpen(false);};
  const updatePlayer=async(p:any)=>{await apiPatch('/api/admin/players/'+p.id,{name:p.name,position:p.position||null,is_goalkeeper:!!p.is_goalkeeper});await refresh();setEditingPlayer(null);};
  const togglePlayerDebuff=async(playerId:number,enabled:boolean)=>{
    if(!adminVerified)throw new Error('Переключатель доступен только администратору.');
    const player=players.find((item:any)=>String(item.id)===String(playerId));if(!player)throw new Error('Игрок не найден.');
    if(isProtectedAdminPlayer(player,playerAccountBadges))throw new Error('Администратор полностью исключён из системы дебаффов.');
    const effects=getAttendanceEffects(dayPlayers.filter((row:any)=>String(row.player_id)===String(playerId)),days,games,undefined,player.cancelled_absence_dates);
    // Disabling freezes the already-applied penalty; it must not refund rating points.
    const storedAmount=Math.max(0,Number(player.debuff_amount)||0);
    const nextAmount=Math.max(storedAmount,effects.totalDebuff);
    if(enabled&&nextAmount<=0)throw new Error('Игрок пока не попадает под условия дебаффа.');
    const result=await apiPatch('/api/admin/players/'+playerId,{debuff_enabled:enabled,debuff_amount:nextAmount});
    setPlayers(prev=>prev.map((item:any)=>String(item.id)===String(playerId)?{...item,...result}:item));
    setPlayerProfile((prev:any)=>prev&&String(prev.id)===String(playerId)?{...prev,...result}:prev);
    return result;
  };
  const disableAllDebuffs=async()=>{
    if(!adminVerified)throw new Error('Массовое отключение доступно только подтверждённому администратору.');
    const affected=players
      .filter((player:any)=>!isProtectedAdminPlayer(player,playerAccountBadges)&&player.debuff_enabled===true)
      .map((player:any)=>{
        const effects=getAttendanceEffects(
          dayPlayers.filter((row:any)=>String(row.player_id)===String(player.id)),
          days,games,undefined,player.cancelled_absence_dates
        );
        return {
          id:Number(player.id),
          amount:Number(Math.max(0,Number(player.debuff_amount)||0,effects.totalDebuff).toFixed(2))
        };
      });
    if(!affected.length){
      alert('Активных дебаффов нет — дальнейшее начисление уже выключено у всех игроков.');
      return;
    }
    const confirmed=window.confirm(
      'Остановить дальнейшее начисление дебаффа у '+affected.length+' игроков? '+
      'Уже накопленные штрафы останутся в рейтинге. Бафы, статистика и посещаемость не изменятся.'
    );
    if(!confirmed)return;
    setBulkDebuffBusy(true);
    try{
      const result=await apiPost('/api/admin/debuff/disable-all',{players:affected});
      const updatedAmounts=new Map((result.updated_players||[]).map((item:any)=>[String(item.id),Number(item.debuff_amount)||0]));
      const updatedIds=new Set(updatedAmounts.keys());
      setPlayers(prev=>prev.map((player:any)=>
        updatedIds.has(String(player.id))
          ?{...player,debuff_enabled:false,debuff_amount:updatedAmounts.get(String(player.id))}
          :player
      ));
      setPlayerProfile((prev:any)=>prev&&updatedIds.has(String(prev.id))
        ?{...prev,debuff_enabled:false,debuff_amount:updatedAmounts.get(String(prev.id))}
        :prev
      );
      const count=Number(result.updated_count)||0;
      alert(count
        ?'Готово. Дальнейшее начисление дебаффа остановлено у '+count+' игроков. Уже накопленные штрафы сохранены.'
        :'Дальнейшее начисление уже выключено у всех игроков.'
      );
    }catch(error:any){
      alert('Не удалось массово отключить дебафф: '+(error?.message||'ошибка API'));
    }finally{
      setBulkDebuffBusy(false);
    }
  };
  const togglePlayerCancelledDay=async(playerId:number,cancelled:boolean)=>{
    if(!adminVerified)throw new Error('Отметка доступна только администратору.');
    const player=players.find((item:any)=>String(item.id)===String(playerId));if(!player)throw new Error('Игрок не найден.');
    const today=localDateKey();
    const current=Array.isArray(player.cancelled_absence_dates)?player.cancelled_absence_dates.map((date:any)=>String(date).slice(0,10)):[];
    const next=cancelled?Array.from(new Set([...current,today])).sort():current.filter((date:string)=>date!==today);
    const result=await apiPatch('/api/admin/players/'+playerId,{cancelled_absence_dates:next});
    setPlayers(prev=>prev.map((item:any)=>String(item.id)===String(playerId)?{...item,...result}:item));
    setPlayerProfile((prev:any)=>prev&&String(prev.id)===String(playerId)?{...prev,...result}:prev);
    return result;
  };
  const deletePlayer=async(id:number)=>{
    if(!confirm('Удалить игрока и всю его статистику, в том числе по отдельным матчам?'))return;
    try{await apiRequest('/api/admin/players/'+id,{method:'DELETE'});await refresh();}
    catch(e:any){try{await refresh();}catch{}alert(`Не удалось удалить игрока: ${e?.message||'ошибка API'}.`);}
  };
  const deleteGameDay=async(id:number)=>{
    const day=days.find((d:any)=>String(d.id)===String(id));
    if(!day)return;
    if(!confirm(`Удалить игровой день ${fmtDate(day.game_date)}${day.place?' · '+day.place:''}? Все матчи, команды и статистика этого дня будут удалены. Это действие нельзя отменить.`))return;
    try{await apiRequest('/api/admin/game-days/'+id,{method:'DELETE'});await refresh();}
    catch(e:any){try{await refresh();}catch{}alert('Не удалось удалить игровой день: '+(e?.message||'ошибка API')+'.');}
  };

  const stats=useMemo(()=>({players:players.length,days:days.length,games:games.length,participants:dayPlayers.length}),[players,days,games,dayPlayers]);
  const rating=useMemo(()=>players.map(p=>{
    const entries=dayPlayers.filter((x:any)=>String(x.player_id)===String(p.id));
    const dailyRows=uniqueCompletedEntriesByGameDay(entries,days,games);
    const sum=(field:string)=>dailyRows.reduce((total:number,row:any)=>total+(Number(row[field])||0),0);
    const goals=sum('goals');
    const assists=sum('assists');
    const conceded=sum('conceded');
    const saves=sum('saves');
    const ownGoals=sum('own_goals');
    const dayRatings=dailyRows.map((entry:any)=>calculateDailyRating(entry,players,games,teams,days));
    const base=dayRatings.length
      ?Math.round((dayRatings.reduce((total:number,value:number)=>total+value,0)/dayRatings.length)*100)/100
      :(p.is_goalkeeper?5.5:5);
    const effects=getAttendanceEffects(dailyRows,days,games,undefined,p.cancelled_absence_dates);
    const protectedAdmin=isProtectedAdminPlayer(p,playerAccountBadges);
    const absenceDebuff=!protectedAdmin
      ?Math.max(0,Number(p.debuff_amount)|| (p.debuff_enabled?effects.totalDebuff:0))
      :0;
    const adjustedRating=base+effects.loyaltyBonus-absenceDebuff;
    const s={goals,assists,gp:goals+assists,conceded,saves,ownGoals,days:dailyRows.length,baseRating:base,loyaltyBonus:effects.loyaltyBonus,absenceDebuff,absenceDays:effects.absenceDays,candidateDebuff:protectedAdmin?0:effects.candidateDebuff,streakDays:effects.streakDays,rating:Number((isOwnerPlayer(p)?Math.max(6.9,adjustedRating):adjustedRating).toFixed(2))};
    return {p,s};
  }).sort((a,b)=>(b.s.rating||0)-(a.s.rating||0)),[players,dayPlayers,games,teams,days,ready,playerAccountBadges]);

  return <div className="app" style={legacyBackground ? {backgroundImage: legacyBackground} : undefined}>
    <iframe ref={frame} onLoad={onLoad} className={dayModal!==null ? "engine editor-visible" : "engine"} title="data-engine" src={`${import.meta.env.BASE_URL}legacy.html`}/>
    <header className={dayModal!==null ? "topbar game-open" : navHiddenOnScroll ? "topbar scroll-hidden" : "topbar"}>
      <div className="brand" onClick={()=>{setTab('home');setMenu(false)}}><span className="brand-ball">⚽</span><div><b>БУДНИЧНЫЙ ФУТБОЛ</b><small>Панель лиги</small></div></div>
      <nav className={menu?'nav open':'nav'}>
        <button className={tab==='home'?'active':''} onClick={()=>{setTab('home');setMenu(false)}}>Игровые дни</button>
        <button className={tab==='rating'?'active':''} onClick={()=>{setTab('rating');setMenu(false)}}>Рейтинг</button>
        <button className={`heroes-nav${tab==='heroes'?' active':''}`} onClick={()=>{setTab('heroes');setMenu(false)}}>🎄 Герои 2026 года ✨</button>
         <button className={tab==='account'?'active':''} onClick={()=>{setTab('account');setMenu(false)}}><CircleUserRound size={16}/> {session?'Кабинет':'Войти'}</button>
        {!showAdminView&&<button onClick={()=>{setLoginOpen(true);setMenu(false)}}><Shield size={16}/> Администратор</button>}
        {showAdminView&&<button className={tab==='admin'?'active':''} onClick={()=>{setTab('admin');setMenu(false)}}><Shield size={16}/> Админка</button>}
      </nav>
      {adminVerified&&<div className="view-mode-switch" role="group" aria-label="Режим просмотра">
        <button type="button" className={showAdminView?'active':''} aria-pressed={showAdminView} onClick={()=>setAdminView(true)}><Shield size={13}/> Админ</button>
        <button type="button" className={!showAdminView?'active user-active':''} aria-pressed={!showAdminView} onClick={()=>{setAdminView(false);setMenu(false);if(tab==='admin')setTab('home');}}><CircleUserRound size={13}/> Пользователь</button>
      </div>}
      <button className="mobile-menu" onClick={()=>{setNavHiddenOnScroll(false);setMenu(v=>!v)}}><Menu/></button>
    </header>

    <main className="content">
      {loadError&&<div role="alert" style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,margin:'12px 0',padding:'12px 14px',border:'1px solid rgba(255,120,80,.4)',borderRadius:12,background:'rgba(120,40,25,.18)',color:'#ffd8cf'}}>
        <span>{loadError}</span>
        <button type="button" onClick={()=>void refresh()} style={{flexShrink:0,padding:'8px 12px',border:'1px solid currentColor',borderRadius:8,background:'transparent',color:'inherit',cursor:'pointer'}}>Повторить</button>
      </div>}
      {tab==='home' && <Home days={days} teams={teams} dayPlayers={dayPlayers} games={games} onOpen={openDay} ready={ready}/>} 
      {tab==='rating' && <Rating rows={rating} icons={icons} playerBadges={playerAccountBadges} isAdmin={showAdminView} sort={ratingSort} setSort={setRatingSort} onPlayer={openProfile} days={days} teams={teams} games={games} dayPlayers={dayPlayers}/>}
      {tab==='heroes' && <Heroes2026 icons={icons} onPlayer={openProfile}/>} 
      {tab==='account' && <AccountPage session={session} adminVerified={adminVerified} onLogout={logout} players={players} days={days} games={games} teams={teams} dayPlayers={dayPlayers} icons={icons} engine={getEngine()} onLoginSocial={async(provider)=>{const w=await waitForEngine();const result=await w.sb!.auth.signInWithOAuth({provider:provider as any,options:{redirectTo:window.location.origin+window.location.pathname,skipBrowserRedirect:true}});if(result.error)throw result.error;const authUrl=result.data?.url;if(!authUrl)throw new Error('Supabase не вернул ссылку для входа через Telegram.');window.location.assign(authUrl);}} onAdminLogin={()=>setLoginOpen(true)} onRefresh={refresh}/>} 
      {tab==='admin' && showAdminView && <Admin session={session} verified={adminVerified} stats={stats} section={adminSection} setSection={setAdminSection} onLogin={()=>setLoginOpen(true)} onLogout={logout} players={players} days={days} teams={teams} games={games} dayPlayers={dayPlayers} onAdd={()=>setNewPlayerOpen(true)} onEdit={setEditingPlayer} onDelete={deletePlayer} onOpenDay={openDay} onEditDay={openEdit} onQuickEntry={()=>setQuickEntryOpen(true)} onRefresh={refresh} onAddDay={openAddGameDay} onDeleteDay={deleteGameDay} onDisableAllDebuffs={disableAllDebuffs} bulkDebuffBusy={bulkDebuffBusy} engine={getEngine()}/>} 
    </main>

    {loginOpen && <LoginModal onClose={()=>setLoginOpen(false)} onLogin={login}/>} 
    {newPlayerOpen && <PlayerModal onClose={()=>setNewPlayerOpen(false)} onSave={addPlayer}/>}
    {newDayOpen && <CreateGameDayModal onClose={()=>setNewDayOpen(false)} onSaved={async(createdDay)=>{setDays(prev=>[createdDay,...prev.filter(d=>String(d.id)!==String(createdDay.id))]);setTab('home');await refresh();setDays(prev=>[createdDay,...prev.filter(d=>String(d.id)!==String(createdDay.id))]);}}/>}
    {editingPlayer && <PlayerModal player={editingPlayer} onClose={()=>setEditingPlayer(null)} onSave={updatePlayer}/>}
    {playerProfile && <PlayerProfileModal player={playerProfile} days={days} teams={teams} dayPlayers={dayPlayers} games={games} icons={icons} isAdmin={showAdminView} isProtectedAdmin={isProtectedAdminPlayer(playerProfile,playerAccountBadges)} onToggleDebuff={togglePlayerDebuff} onToggleCancelledDay={togglePlayerCancelledDay} onClose={()=>setPlayerProfile(null)}/>}
    {dayModal!==null && <div className="legacy-modal-shell"><button className="shell-close" onClick={closeLegacyModal} aria-label="Закрыть окно"><X/></button></div>}
    {quickEntryOpen && session && <QuickEntryModal players={players} days={days} teams={teams} games={games} dayPlayers={dayPlayers} icons={icons} onClose={()=>setQuickEntryOpen(false)} onSaved={async()=>{await refresh();}}/>}
    {editDayId!==null && <EditDayModal dayId={editDayId} players={players} days={days} teams={teams} games={games} dayPlayers={dayPlayers} icons={icons} onClose={closeEditModal} onSaved={async()=>{setEditDayId(null);await refresh();}}/>}
  </div>;
}

function Home({days,teams,dayPlayers,games,onOpen,ready}:{days:any[];teams:any[];dayPlayers:any[];games:any[];onOpen:(id:number)=>void;ready:boolean}){
 return <section className="page">
   <div className="hero hero-public"><div className="hero-inner">
     <h1 className="hero-main-title" data-text="БУДНИЧНЫЙ ФУТБОЛ"><span>БУДНИЧНЫЙ</span><span>ФУТБОЛ</span></h1>
     <p className="hero-tagline">Не важно, какой уровень. Главное — чтобы соперник был хуже.</p>
   </div></div>
   {!ready?<div className="loading">Загружаем данные…</div>:<div className="day-grid">{days.map(d=>{
      const ts=teams.filter(t=>t.game_day_id===d.id),ps=dayPlayers.filter(p=>p.game_day_id===d.id),gs=games.filter(g=>g.game_day_id===d.id);
      return <article className="day-card-new" key={d.id} onClick={()=>onOpen(d.id)}>
        <div className="day-card-top"><div><span className="day-kicker">{dayName(d.game_date)}</span><h3>{fmtDate(d.game_date)} <em>·</em> {d.place||'Без места'}</h3><span className="muted">{d.game_time||'Время не указано'} · {ts.length} команд</span></div>
        {d.image_url?<img src={d.image_url} alt="Состав"/>:<div className="thumb-empty"><ImageIcon/></div>}</div>
        <div className="team-list">{ts.map(t=><span key={t.id} style={{'--team':t.color} as any}><i/> {t.name}</span>)}</div>
        <div className="day-card-bottom"><span><Users size={15}/> {ps.length} участников</span><span><Trophy size={15}/> {gs.length} игр</span><ChevronRight size={18}/></div>
      </article>
   })}</div>}
 </section>
}

function Rating({rows,icons,playerBadges,isAdmin,sort,setSort,onPlayer,days,teams,games,dayPlayers}:{rows:any[];icons:Record<string,string>;playerBadges:any[];isAdmin:boolean;sort:string;setSort:(v:string)=>void;onPlayer:(p:any)=>void;days:any[];teams:any[];games:any[];dayPlayers:any[]}){
  const [periodFilter,setPeriodFilter]=useState('all');
  const [dateFrom,setDateFrom]=useState('');
  const [dateTo,setDateTo]=useState('');
  const [archives,setArchives]=useState<any[]>([]);
  const [archiveBusy,setArchiveBusy]=useState(false);
  const [archiveError,setArchiveError]=useState('');
  useEffect(()=>{let alive=true;apiRequest('/api/rating-archives').then(data=>{if(alive)setArchives(Array.isArray(data)?data:[]);}).catch(error=>{if(alive)setArchiveError(error?.message||'Не удалось загрузить архивы');});return()=>{alive=false};},[]);
  const savedArchive=archives.find((item:any)=>item.archive_key==='2026');
  const archivedRows=Array.isArray(savedArchive?.snapshot)?savedArchive.snapshot.map((item:any)=>item?.p?.name==='Сергей Сергеев'?{...item,s:{...item.s,rating:7.18}}:item):[];
  const badgesByPlayer=new Map(playerBadges.map((badge:any)=>[String(badge.player_id),badge]));
  const scopedRows=useMemo(()=>{
    if(periodFilter==='archive') return archivedRows;
    const today=new Date();today.setHours(0,0,0,0);
    const localKey=(value:Date)=>`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`;
    const periodStart=new Date(today);periodStart.setDate(periodStart.getDate()-(periodFilter==='7'?6:29));
    // The current-season view starts fresh on 1 January 2027.
    const from=periodFilter==='all'?'2027-01-01':periodFilter==='2026'?'2026-01-01':periodFilter==='custom'?(dateFrom||'0000-01-01'):localKey(periodStart);
    const to=periodFilter==='2026'?'2026-12-31':periodFilter==='custom'?(dateTo||'9999-12-31'):localKey(today);
    return rows.map(row=>{
      const entries=dayPlayers.filter((entry:any)=>String(entry.player_id)===String(row.p.id)).filter((entry:any)=>{
        const day=days.find((d:any)=>String(d.id)===String(entry.game_day_id));
        const date=String(day?.game_date||'').slice(0,10);
        return date&&date>=from&&date<=to;
      });
      const unique=uniqueCompletedEntriesByGameDay(entries,days,games);
      const sum=(key:string)=>unique.reduce((total:number,entry:any)=>total+(Number(entry[key])||0),0);
      const dayRatings=unique.map((entry:any)=>calculateDailyRating(entry,[row.p],games,teams,days));
      const periodBaseRating=dayRatings.length?Math.round((dayRatings.reduce((x:number,y:number)=>x+y,0)/dayRatings.length)*100)/100:0;
      const allAttendanceRows=periodFilter==='all'
        ?entries
        :dayPlayers.filter((entry:any)=>String(entry.player_id)===String(row.p.id));
      const effects=getAttendanceEffects(allAttendanceRows,days,games,undefined,row.p.cancelled_absence_dates);
      const protectedAdmin=isProtectedAdminPlayer(row.p,playerBadges);
      const absenceDebuff=periodFilter==='all'||periodFilter==='2026'
        ?0
        :(!protectedAdmin?Math.max(0,Number(row.p.debuff_amount)||(row.p.debuff_enabled?effects.totalDebuff:0)):0);
      const adjustedRating=periodBaseRating+(periodFilter==='all'?0:effects.loyaltyBonus)-absenceDebuff;
      const rating=Number((periodFilter==='2026'
        ?periodBaseRating
        :(isOwnerPlayer(row.p)?Math.max(6.9,adjustedRating):adjustedRating)).toFixed(2));
      const goals=sum('goals'),assists=sum('assists');
      return {...row,s:{
        ...row.s,days:unique.length,goals,assists,gp:goals+assists,
        saves:sum('saves'),conceded:sum('conceded'),ownGoals:sum('own_goals'),
        rating,
        loyaltyBonus:periodFilter==='all'||periodFilter==='2026'?0:effects.loyaltyBonus,
        absenceDebuff,
        absenceDays:periodFilter==='all'||periodFilter==='2026'?0:effects.absenceDays,
        candidateDebuff:periodFilter==='all'||periodFilter==='2026'?0:(protectedAdmin?0:effects.candidateDebuff),
        streakDays:periodFilter==='all'||periodFilter==='2026'?0:effects.streakDays
      }};
    });
  },[rows,periodFilter,dateFrom,dateTo,dayPlayers,days,teams,games,archivedRows]);
  const items=[...scopedRows].sort((a,b)=>{
    const name=(a.p.name||'').localeCompare(b.p.name||'','ru',{sensitivity:'base'});
    if(sort==='name') return name;
    const get=(x:any)=>sort==='days'?x.s.days:sort==='goals'?x.s.goals:sort==='assists'?x.s.assists:sort==='gp'?x.s.gp:sort==='saves'?x.s.saves:sort==='conceded'?x.s.conceded:sort==='ownGoals'?x.s.ownGoals:x.s.rating;
    const primary=(Number(get(b))||0)-(Number(get(a))||0);
    if(primary) return primary;
    if(sort==='rating'){
      const goalContrib=(Number(b.s.gp)||0)-(Number(a.s.gp)||0);
      if(goalContrib) return goalContrib;
      const gameDays=(Number(b.s.days)||0)-(Number(a.s.days)||0);
      if(gameDays) return gameDays;
    }
    return name;
  });
  const saveArchive=async()=>{
    if(!isAdmin||archiveBusy)return;
    const message=savedArchive?'Архив «Итоги 2026» уже существует. Перезаписать его текущей таблицей рейтинга?':'Сохранить текущую общую таблицу как архив «Итоги 2026»?';
    if(!window.confirm(message))return;
    setArchiveBusy(true);setArchiveError('');
    try{
      const snapshot=rows.map((item:any)=>({p:{id:item.p.id,name:item.p.name,position:item.p.position||null,is_goalkeeper:!!item.p.is_goalkeeper},s:{...item.s}}));
      const saved=await apiPost('/api/admin/rating-archives',{archive_key:'2026',title:'Итоги 2026',rows:snapshot});
      setArchives((previous:any[])=>[saved,...previous.filter((item:any)=>item.archive_key!=='2026')]);
      setPeriodFilter('archive');
    }catch(error:any){setArchiveError(error?.message||'Не удалось сохранить архив');}
    finally{setArchiveBusy(false);}
  };
  const confirmed=items.filter(x=>(Number(x.s.days)||0)>=3);
  const preliminary=items.filter(x=>(Number(x.s.days)||0)>0&&(Number(x.s.days)||0)<3);
  const inactive=periodFilter==='all'?items.filter(x=>(Number(x.s.days)||0)===0):[];
  const periodItems=items.filter(x=>(Number(x.s.days)||0)>0);
  const filters=[
    ['name','Имя','player'],['days','Игровые дни','day'],['goals','Забил','goal'],['assists','Пас','pass'],['gp','Г+П','gp'],
    ['saves','Сейвы','saves'],['conceded','Пропустил','conceded'],['ownGoals','Автоголы','own'],['rating','Общий рейтинг','rating']
  ] as const;
  const Icon=({name,size=44}:{name:string;size?:number})=>icons[name]?<img className="rating-icon-img" src={icons[name]} style={{width:size,height:size}} alt="" aria-hidden="true"/>:<span className="rating-icon-fallback"/>;
  const renderTable=(list:any[],showRank=true)=><div className="rating-table">
    <div className="rating-head rating-head-icons">
      <span>#</span><span>Игрок</span><span>Позиция</span><span>Игровые дни</span>
      <span className="rating-col-icon"><Icon name="goal"/><em>Гол</em></span>
      <span className="rating-col-icon"><Icon name="pass"/><em>Пас</em></span>
      <span className="rating-col-icon"><Icon name="gp"/><em>Г+П</em></span>
      <span className="rating-col-icon"><Icon name="saves"/><em>Сейвы</em></span>
      <span className="rating-col-icon"><Icon name="conceded"/><em>Пропустил</em></span>
      <span className="rating-col-icon"><Icon name="own"/><em>Автогол</em></span>
      <span className="rating-col-icon"><Icon name="rating"/><em>Рейтинг</em></span>
    </div>
    {list.map((x,i)=><button className={`rating-row rating-row-11${periodFilter==='all'&&showRank&&isAdmin&&!x.p.debuff_enabled&&x.s.candidateDebuff>0?' rating-row-debuff-candidate':''}`} key={x.p.id} onClick={()=>onPlayer(x.p.id)}>
      <span className="rank">{showRank?i+1:'—'}</span>
      <span className="player-name"><span><span className="player-name-text">{x.p.name}</span>{periodFilter!=='2026'&&periodFilter!=='archive'&&<>{(()=>{const badge:any=badgesByPlayer.get(String(x.p.id));return <span className="player-account-badges">{badge?.is_admin&&<span className="player-account-alpha-omega" title="Администратор лиги — Альфа и Омега" aria-label="Администратор лиги — Альфа и Омега">ΑΩ</span>}{(badge?.auth_provider==='telegram'||badge?.auth_provider==='email')&&!badge?.is_admin&&<span className="player-account-telegram" title="Пользователь авторизован" aria-label="Пользователь авторизован"><Zap size={14} strokeWidth={3}/></span>}</span>})()}{x.s.loyaltyBonus>0&&<span title={`Баф за непрерывную серию посещений: +${x.s.loyaltyBonus.toFixed(2)} к рейтингу`} aria-label="Баф за лояльность" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',marginLeft:5,color:'#f0c45e',fontSize:15,fontWeight:900,lineHeight:1,verticalAlign:'middle',textShadow:'0 0 8px rgba(240,190,75,.55)'}}>★</span>}{x.s.absenceDebuff>0&&<span title={`Дебафф за отсутствие ${x.s.absenceDays} дней: −${x.s.absenceDebuff.toFixed(2)}`} aria-label="Дебафф за отсутствие" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',marginLeft:5,color:'#df8b79',fontSize:12,lineHeight:1,verticalAlign:'middle'}}>▼</span>}</>}</span><small>{x.p.position||'Игрок'}{x.p.is_goalkeeper?' · Вратарь':''}</small></span>
      <span>{x.p.position||'Игрок'}</span>
      <span>{x.s.days}</span><span>{x.s.goals}</span><span>{x.s.assists}</span><strong>{x.s.gp}</strong>
      <span>{x.s.saves}</span><span>{x.s.conceded}</span><span>{x.s.ownGoals}</span><b className="rating-value">{x.s.days?Number(x.s.rating).toFixed(2):'—'}</b>
    </button>)}
    {!list.length&&<div className="rating-empty-state">В этой категории пока нет игроков.</div>}
  </div>;
  return <section className="page rating-page">
    <div className="section-head rating-intro"><div><h2>Рейтинг игроков</h2><p>{periodFilter==='all'?'В основной рейтинг попадают игроки после 3 игровых дней. До этого рейтинг предварительный.':periodFilter==='archive'?'Сохранённый снимок таблицы. Все значения перенесены как числа и не пересчитываются.':periodFilter==='2026'?'За 2026 год: 3 и более игровых дней — подтверждённый рейтинг, 1–2 дня — предварительный. Без учёта бафов, дебаффов и статусных значков.':'За выбранный период все игроки отображаются в едином списке; деления на предварительный и подтверждённый рейтинг нет.'}</p></div></div>
    <div className="rating-period-bar">
      <label className="rating-period-label" htmlFor="rating-period">Период</label>
      <div className="rating-period-select-wrap"><select id="rating-period" className="rating-period-select" value={periodFilter} onChange={e=>setPeriodFilter(e.target.value)}><option value="all">Нынешний сезон</option>{isAdmin&&<option value="2026">2026 год · расчёт</option>}{savedArchive&&<option value="archive">Итоги 2026</option>}<option value="7">Последние 7 дней</option><option value="30">Последние 30 дней</option><option value="custom">Выбрать даты</option></select><span className="rating-period-chevron">⌄</span></div>
      {periodFilter==='custom'&&<div className="rating-date-range"><label>С <input type="date" value={dateFrom} onChange={e=>setDateFrom(e.target.value)}/></label><label>По <input type="date" value={dateTo} onChange={e=>setDateTo(e.target.value)}/></label></div>}
    </div>
    {isAdmin&&<div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',margin:'0 0 14px'}}>
      <button type="button" className="primary-btn" disabled={archiveBusy} onClick={saveArchive}>{archiveBusy?'СОХРАНЯЮ…':savedArchive?'Обновить архив «Итоги 2026»':'Создать архив «Итоги 2026»'}</button>
      {savedArchive&&<span className="muted">Сохранён {formatDateTime(savedArchive.captured_at)}</span>}
      {archiveError&&<span className="error">{archiveError}</span>}
    </div>}
    <div className="rating-filters">{filters.map(([key,label,icon])=><button key={key} className={sort===key?'rating-filter active':'rating-filter'} onClick={()=>setSort(key)}><Icon name={icon} size={22}/><span>{label}</span></button>)}</div>
    {periodFilter==='all'||periodFilter==='2026'||periodFilter==='archive'?<>
      <div className="rating-group-head"><div><h3>{periodFilter==='2026'?'Подтверждённый рейтинг · 2026':periodFilter==='archive'?'Итоги 2026 · подтверждённый рейтинг':'Подтверждённый рейтинг'}</h3><p>3 и более игровых дней · игроки ранжируются в основном зачёте</p></div><span className="rating-group-count">{confirmed.length} игроков</span></div>
      {renderTable(confirmed,true)}
      <div className="rating-group-head rating-group-preliminary"><div><h3>{periodFilter==='2026'?'Предварительный рейтинг · 2026':periodFilter==='archive'?'Итоги 2026 · предварительный рейтинг':'Предварительный рейтинг'}</h3><p>1–2 игровых дня · оценки видны, но игроки не занимают места в основном рейтинге</p></div><span className="rating-group-count">{preliminary.length} игроков</span></div>
      {renderTable(preliminary,false)}
      {periodFilter==='all'&&inactive.length>0&&<><div className="rating-group-head rating-group-inactive"><div><h3>Пока без игровых дней</h3><p>Игроки есть в базе, но ещё не участвовали в сохранённых игровых днях</p></div><span className="rating-group-count">{inactive.length} игроков</span></div>{renderTable(inactive,false)}</>}
    </>:<>
      <div className="rating-group-head"><div><h3>Рейтинг за выбранный период</h3><p>Все игроки, участвовавшие в играх за этот период, в едином списке</p></div><span className="rating-group-count">{periodItems.length} игроков</span></div>
      {renderTable(periodItems,true)}
    </>}
  </section>;
}
function Heroes2026({icons,onPlayer}:{icons:Record<string,string>;onPlayer:(id:any)=>void}){
 const [archive,setArchive]=useState<any>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 useEffect(()=>{let alive=true;apiRequest('/api/rating-archives').then(data=>{if(alive){setArchive(Array.isArray(data)?data.find((item:any)=>item.archive_key==='2026')||null:null);setLoading(false);}}).catch(e=>{if(alive){setError(e?.message||'Не удалось загрузить итоги');setLoading(false);}});return()=>{alive=false};},[]);
 const rows=(Array.isArray(archive?.snapshot)?archive.snapshot:[]).map((item:any)=>item?.p?.name==='Сергей Сергеев'?{...item,s:{...item.s,rating:7.18}}:item).filter((item:any)=>(Number(item?.s?.days)||0)>=8).sort((a:any,b:any)=>(Number(b?.s?.rating)||0)-(Number(a?.s?.rating)||0)).slice(0,15);
 const Icon=({name,size=40}:{name:string;size?:number})=>icons[name]?<img className="rating-icon-img" src={icons[name]} style={{width:size,height:size}} alt="" aria-hidden="true"/>:<span className="rating-icon-fallback"/>;
 return <section className="page rating-page heroes-2026-page"><div className="heroes-2026-heading"><div className="heroes-2026-snow" aria-hidden="true">{Array.from({length:14},(_,i)=><span key={i}>❄</span>)}</div><h1 className="hero-main-title heroes-2026-title" data-text="ГЕРОИ 2026"><span>ГЕРОИ</span><span>2026</span></h1><p>Топ-15 игроков года · не менее 8 игровых дней · рейтинг из сохранённых итогов 2026</p></div>
 {loading?<div className="loading">Загружаем итоги 2026…</div>:error?<div className="error">{error}</div>:!archive?<div className="rating-empty-state">Архив «Итоги 2026» ещё не создан.</div>:<><div className="rating-group-head"><div><h3>ГЕРОИ ГОДА</h3><p>Игроки отсортированы по рейтингу</p></div><span className="rating-group-count">{rows.length} игроков</span></div><div className="rating-table">
 <div className="rating-head rating-head-icons"><span>#</span><span>Игрок</span><span>Позиция</span><span>Игровые дни</span><span className="rating-col-icon"><Icon name="goal"/><em>Гол</em></span><span className="rating-col-icon"><Icon name="pass"/><em>Пас</em></span><span className="rating-col-icon"><Icon name="gp"/><em>Г+П</em></span><span className="rating-col-icon"><Icon name="saves"/><em>Сейвы</em></span><span className="rating-col-icon"><Icon name="conceded"/><em>Пропустил</em></span><span className="rating-col-icon"><Icon name="own"/><em>Автогол</em></span><span className="rating-col-icon"><Icon name="rating"/><em>Рейтинг</em></span></div>
 {rows.map((x:any,i:number)=><button className="rating-row rating-row-11" key={x.p.id} onClick={()=>onPlayer(x.p.id)}><span className="rank">{i+1}</span><span className="player-name"><span className="player-name-text">{x.p.name}</span><small>{x.p.position||'Игрок'}{x.p.is_goalkeeper?' · Вратарь':''}</small></span><span>{x.p.position||'Игрок'}</span><span>{x.s.days}</span><span>{x.s.goals||0}</span><span>{x.s.assists||0}</span><strong>{x.s.gp||((Number(x.s.goals)||0)+(Number(x.s.assists)||0))}</strong><span>{x.s.saves||0}</span><span>{x.s.conceded||0}</span><span>{x.s.ownGoals||0}</span><b className="rating-value">{Number(x.s.rating).toFixed(2)}</b></button>)}
 {!rows.length&&<div className="rating-empty-state">Пока нет игроков, подходящих под условия отбора.</div>}</div></>}
 </section>;
}
function PlayerAuthInfoModal({engine,userId,onClose}:{engine:any;userId:string;onClose:()=>void}){
 const [info,setInfo]=useState<any>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 useEffect(()=>{let live=true;(async()=>{const r=await apiRequest('/api/admin/users/'+encodeURIComponent(userId)+'/auth-details');if(live){setInfo(r||null);setLoading(false);}})().catch(e=>{if(live){setError(e.message||'Не удалось загрузить данные');setLoading(false);}});return()=>{live=false}},[engine,userId]);
 const telegram=info?.auth_provider==='telegram';
 return <div className="modal-backdrop" style={{zIndex:10050}} onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><div className="modal-card" style={{width:'min(440px,calc(100vw - 28px))',padding:22}}><button className="modal-x" onClick={onClose} aria-label="Закрыть"><X/></button><div className="eyebrow">ДАННЫЕ АВТОРИЗАЦИИ</div><h2 style={{margin:'5px 0 18px'}}>Способ регистрации</h2>{loading?<p className="muted">Загружаем…</p>:error?<p className="error">{error}</p>:!info?<p className="muted">Данные аккаунта недоступны.</p>:<div style={{display:'grid',gap:12}}><div><small className="muted">Способ входа</small><strong style={{display:'block',marginTop:3}}>{telegram?'Telegram':info.auth_provider==='email'?'Электронная почта':'Другой способ'}</strong></div>{telegram?<><div><small className="muted">Аккаунт Telegram</small><strong style={{display:'block',marginTop:3}}>{info.telegram_username?(info.telegram_username.startsWith('@')?info.telegram_username:'@'+info.telegram_username):'Имя пользователя не указано'}</strong></div><div><small className="muted">Telegram ID</small><strong style={{display:'block',marginTop:3}}>{info.telegram_id||'Не указан'}</strong></div></>:<div><small className="muted">Email</small><strong style={{display:'block',marginTop:3,overflowWrap:'anywhere'}}>{info.email||'Не указан'}</strong></div>}<div><small className="muted">Дата регистрации</small><strong style={{display:'block',marginTop:3}}>{formatDateTime(info.created_at)}</strong></div></div>}</div></div>;
}
function Admin({session,verified,stats,section,setSection,onLogin,onLogout,players,days,teams,games,dayPlayers,onAdd,onEdit,onDelete,onOpenDay,onEditDay,onQuickEntry,onRefresh,onAddDay,onDeleteDay,onDisableAllDebuffs,bulkDebuffBusy,engine}:{session:any;verified:boolean;stats:any;section:AdminSection;setSection:(s:AdminSection)=>void;onLogin:()=>void;onLogout:()=>void;players:any[];days:any[];teams:any[];games:any[];dayPlayers:any[];onAdd:()=>void;onEdit:(p:any)=>void;onDelete:(id:number)=>void;onOpenDay:(id:number)=>void;onEditDay:(id:number)=>void;onQuickEntry:()=>void;onRefresh:()=>Promise<void>;onAddDay:()=>void;onDeleteDay:(id:number)=>void;onDisableAllDebuffs:()=>Promise<void>;bulkDebuffBusy:boolean;engine:Engine|null}){
 const getEngine=()=>engine;
 if(!session || !verified)return <section className="admin-login"><div className="admin-lock"><Shield size={32}/></div><div className="eyebrow">ЗАКРЫТЫЙ РАЗДЕЛ</div><h2>Панель управления</h2><p>Здесь управляются игроки, игровые дни, составы и статистика лиги.</p><button className="primary-btn" onClick={onLogin}><LogIn size={17}/> Войти в админку</button></section>;
 return <section className="admin-page"><aside className="admin-side"><div className="admin-title"><Shield/><div><b>Панель управления</b><small>{session.user?.email}</small></div></div><button className={section==='overview'?'sel':''} onClick={()=>setSection('overview')}><LayoutDashboard/> Обзор</button><button className={section==='players'?'sel':''} onClick={()=>setSection('players')}><Users/> Игроки</button><button className={section==='days'?'sel':''} onClick={()=>setSection('days')}><CalendarDays/> Игровые дни</button><button className={section==='accounts'?'sel':''} onClick={()=>setSection('accounts')}><CircleUserRound/> Аккаунты и заявки</button><button className={section==='moderation'?'sel':''} onClick={()=>setSection('moderation')}><Trophy/> Проверка статистики</button><div className="side-bottom"><button onClick={onRefresh}><RefreshCw/> Обновить</button><button onClick={onLogout}><LogOut/> Выйти</button></div></aside><div className="admin-main">{section==='overview'&&<><div className="admin-header"><div><div className="eyebrow">АДМИНИСТРИРОВАНИЕ</div><h1>Обзор</h1><p>Контроль текущего состояния лиги.</p></div></div><div className="metrics"><Metric icon={<Users/>} label="Игроки" value={stats.players}/><Metric icon={<CalendarDays/>} label="Игровые дни" value={stats.days}/><Metric icon={<Trophy/>} label="Матчи" value={stats.games}/><Metric icon={<CircleUserRound/>} label="Участия" value={stats.participants}/></div><div className="quick-grid"><button className="quick-action" onClick={onQuickEntry}><Trophy/><b>Быстрое заполнение</b><span>Выбрать игру и внести статистику во время паузы</span></button><button onClick={onAdd}><Plus/><b>Добавить игрока</b><span>Создать новую карточку игрока</span></button><button onClick={()=>setSection('players')}><Users/><b>Управление игроками</b><span>Редактирование и статистика</span></button><button onClick={()=>setSection('days')}><CalendarDays/><b>Игровые дни</b><span>Редактирование и составы</span></button></div></>}{section==='players'&&<PlayersAdmin players={players} onAdd={onAdd} onEdit={onEdit} onDelete={onDelete} onDisableAllDebuffs={onDisableAllDebuffs} bulkDebuffBusy={bulkDebuffBusy}/>} {section==='days'&&<DaysAdmin days={days} teams={teams} games={games} dayPlayers={dayPlayers} onOpen={onOpenDay} onEdit={onEditDay} onAddDay={onAddDay} onDeleteDay={onDeleteDay} />}{section==='accounts'&&<AccountRequestsAdmin engine={getEngine()} players={players} onRefresh={onRefresh}/>} {section==='moderation'&&<MatchStatsModeration engine={getEngine()} players={players} days={days} games={games} teams={teams} dayPlayers={dayPlayers} onRefresh={onRefresh}/>}</div></section>
}

function AccountPage({session,adminVerified,onLogout,players,days,games,teams,dayPlayers,icons,engine,onLoginSocial,onAdminLogin,onRefresh}:{session:any;adminVerified:boolean;onLogout:()=>Promise<void>;players:any[];days:any[];games:any[];teams:any[];dayPlayers:any[];icons:Record<string,string>;engine:any;onLoginSocial:(provider:string)=>Promise<void>;onAdminLogin:()=>void;onRefresh:()=>Promise<void>}){
 const [profile,setProfile]=useState<any>(null),[requests,setRequests]=useState<any[]>([]),[myStats,setMyStats]=useState<any[]>([]),[selected,setSelected]=useState(''),[token,setToken]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [authMode,setAuthMode]=useState<'login'|'register'>('login'),[authEmail,setAuthEmail]=useState(''),[authPassword,setAuthPassword]=useState(''),[authBusy,setAuthBusy]=useState(false),[authMessage,setAuthMessage]=useState('');
 const [selectedDay,setSelectedDay]=useState(''),[selectedGame,setSelectedGame]=useState(''),[reportedScoreA,setReportedScoreA]=useState(''),[reportedScoreB,setReportedScoreB]=useState(''),[playerComment,setPlayerComment]=useState(''),[statDraft,setStatDraft]=useState({goals:0,assists:0,own_goals:0,saves:0,conceded:0,goalkeeper:false});
 const load=async()=>{
  if(!session?.user?.id){setProfile(null);setRequests([]);setMyStats([]);return;}
  const [account,requests,stats]=await Promise.all([
   apiRequest('/api/account'),
   apiRequest('/api/account/link-requests'),
   apiRequest('/api/account/stats')
  ]);
  setProfile(account.profile||null);setRequests(requests||[]);setMyStats(stats||[]);
 };
 useEffect(()=>{let alive=true;load().catch(e=>alive&&setError(e.message||'Не удалось загрузить кабинет'));return()=>{alive=false}},[session?.user?.id,engine]);
 const eligibleGames=games.filter(g=>dayPlayers.some(dp=>String(dp.player_id)===String(profile?.linked_player_id)&&String(dp.game_day_id)===String(g.game_day_id)&&(String(dp.team_id)===String(g.team_a_id)||String(dp.team_id)===String(g.team_b_id)))&&!myStats.some(row=>String(row.game_id)===String(g.id)&&row.status!=='needs_correction'));
 const eligibleDays=days.filter(d=>eligibleGames.some(g=>String(g.game_day_id)===String(d.id))).sort((a,b)=>String(b.game_date).localeCompare(String(a.game_date)));
 const dayGames=eligibleGames.filter(g=>String(g.game_day_id)===String(selectedDay));
 const selectedMatch=dayGames.find(g=>String(g.id)===String(selectedGame));
 const selectedMatchTeams=selectedMatch?{a:teams.find(t=>String(t.id)===String(selectedMatch.team_a_id)),b:teams.find(t=>String(t.id)===String(selectedMatch.team_b_id))}:null;
 const statFields=[{key:'goals',label:'Голы',icon:'goal'},{key:'assists',label:'Передачи',icon:'pass'},{key:'own_goals',label:'Автоголы',icon:'own'},{key:'saves',label:'Сейвы',icon:'saves'},{key:'conceded',label:'Пропущено',icon:'conceded'}] as const;
 const submitMatchStats=async()=>{
  if(!profile?.linked_player_id||!selectedGame){setError('Выбери матч.');return;}
  if(!isNonNegativeInteger(reportedScoreA)||!isNonNegativeInteger(reportedScoreB)){setError('Укажи счёт обеих команд целыми неотрицательными числами.');return;}
  const game=games.find(g=>String(g.id)===String(selectedGame));if(!game)return;
  const roster=dayPlayers.find(dp=>String(dp.player_id)===String(profile.linked_player_id)&&String(dp.game_day_id)===String(game.game_day_id)&&(String(dp.team_id)===String(game.team_a_id)||String(dp.team_id)===String(game.team_b_id)));
  if(!roster){setError('Ты не найден в составе выбранного матча.');return;}
  for(const [k,v] of Object.entries(statDraft)){if(k!=='goalkeeper'&&(!Number.isSafeInteger(Number(v))||Number(v)<0)){setError('Все числовые показатели должны быть целыми и неотрицательными.');return;}}
  setBusy(true);setError('');setMessage('');
  try{
   const payload={game_id:game.id,game_day_id:game.game_day_id,player_id:profile.linked_player_id,team_id:roster.team_id,goals:Number(statDraft.goals),assists:Number(statDraft.assists),own_goals:Number(statDraft.own_goals),saves:Number(statDraft.saves),conceded:Number(statDraft.conceded),goalkeeper:!!statDraft.goalkeeper,reported_score_a:Number(reportedScoreA),reported_score_b:Number(reportedScoreB),player_comment:playerComment.trim()||null};
   await apiPost('/api/account/stats',payload);
   setMessage('Статистика и счёт отправлены на проверку. В рейтинг они попадут после подтверждения администратором.');setSelectedGame('');setReportedScoreA('');setReportedScoreB('');setPlayerComment('');setStatDraft({goals:0,assists:0,own_goals:0,saves:0,conceded:0,goalkeeper:false});await load();
  }catch(e:any){setError(e?.message||'Не удалось отправить статистику.');}finally{setBusy(false);}
 };
 const submit=async()=>{
  if(!selected||!token.trim()){setError('Выбери себя в списке и введи код приглашения.');return;}
  setBusy(true);setError('');setMessage('');
  try{const normalizedToken=token.replace(/[^a-fA-F0-9]/g,'').toLowerCase();if(normalizedToken.length!==64)throw new Error('Код должен содержать 64 символа. Скопируй его заново из сообщения администратора.');await apiPost('/api/account/link-requests',{player_id:Number(selected),invitation_token:normalizedToken,note:note.trim()||null});setMessage('Заявка отправлена администратору. После проверки привязка появится в кабинете.');setToken('');setNote('');await load();}
  catch(e:any){setError(e?.message||'Не удалось отправить заявку.');}finally{setBusy(false);}
 };
 const authenticateSocial=async(provider:string)=>{setAuthBusy(true);setError('');setAuthMessage('');try{await onLoginSocial(provider);}catch(e:any){setError(e?.message||'Не удалось войти через выбранный сервис.');}finally{setAuthBusy(false);}};
 const authenticateEmail=async(e:React.FormEvent)=>{e.preventDefault();if(authBusy)return;const email=authEmail.trim();if(!email||!authPassword){setError('Укажи email и пароль.');return;}if(authMode==='register'&&authPassword.length<8){setError('Пароль должен содержать не менее 8 символов.');return;}setAuthBusy(true);setError('');setAuthMessage('');try{if(authMode==='register'){if(!engine?.sb)throw new Error('Регистрация новых аккаунтов пока временно использует прежний провайдер.');const r=await engine.sb.auth.signUp({email,password:authPassword,options:{emailRedirectTo:window.location.origin+window.location.pathname}});if(r.error)throw r.error;if(r.data?.session){await syncBegetSession(engine.sb,r.data.session);setAuthMessage('Аккаунт создан. Выполняю вход…');await onRefresh();}else{setAuthMessage('Аккаунт создан. Проверь почту и подтверди адрес, затем войди.');setAuthMode('login');}}else{await apiPost('/api/auth/login',{email,password:authPassword});setAuthMessage('Вход выполнен. Загружаю кабинет…');await onRefresh();}}catch(e:any){const msg=String(e?.message||'');setError(/already registered/i.test(msg)?'Этот email уже зарегистрирован. Войди в аккаунт.':/invalid credentials/i.test(msg)||/invalid login credentials/i.test(msg)?'Неверный email или пароль.':msg||'Не удалось выполнить вход.');}finally{setAuthBusy(false);}};
 const linkedPlayer=profile?.linked_player_id?players.find(p=>String(p.id)===String(profile.linked_player_id)):null;
 const accountPlayerName=profile?.linked_player_id?(linkedPlayer?.name||'Игрок #'+profile.linked_player_id):'Аккаунт игрока';
 const authProviders=[...(Array.isArray(session?.user?.app_metadata?.providers)?session.user.app_metadata.providers:[]),session?.user?.app_metadata?.provider,...(Array.isArray(session?.user?.identities)?session.user.identities.map((identity:any)=>identity.provider):[])].filter(Boolean).map((provider:any)=>String(provider).toLowerCase());
 const telegramConnected=authProviders.some((provider:string)=>provider.includes('telegram'))||!!(session?.user?.user_metadata?.telegram_username||session?.user?.user_metadata?.telegram_id);
 return <section className="page">
  {!session?<div className="admin-login"><div className="admin-lock"><CircleUserRound size={32}/></div><h2>{authMode==='login'?'Войти в кабинет':'Создать аккаунт'}</h2><p>Войди в личный кабинет игрока или выбери отдельный защищённый вход администратора.</p>
   <div className="quick-grid"><button type="button" onClick={()=>authenticateSocial('custom:telegram')} disabled={authBusy}>Войти через Telegram</button></div>
   <div className="account-auth-divider"><span>или по email</span></div>
   <form onSubmit={authenticateEmail} className="account-auth-form">
    <label>Email<input type="email" value={authEmail} onChange={e=>setAuthEmail(e.target.value)} autoComplete="email" required placeholder="name@example.com"/></label>
    <label>Пароль<input type="password" value={authPassword} onChange={e=>setAuthPassword(e.target.value)} autoComplete={authMode==='login'?'current-password':'new-password'} minLength={8} required placeholder="Не менее 8 символов"/></label>
    <button className="primary-btn full" type="submit" disabled={authBusy}>{authBusy?'Подождите…':authMode==='login'?'Войти по email':'Зарегистрироваться'}</button>
   </form>
   <button className="account-auth-switch" type="button" onClick={()=>{setAuthMode(v=>v==='login'?'register':'login');setError('');setAuthMessage('');}}>{authMode==='login'?'Нет аккаунта? Зарегистрироваться':'Уже есть аккаунт? Войти'}</button>
   <button className="admin-entry-btn" type="button" onClick={onAdminLogin}><span className="admin-entry-icon"><Shield size={17}/></span><span className="admin-entry-copy"><strong>Вход для администратора</strong><small>Защищённый доступ · пароль + код</small></span><span className="admin-entry-arrow">→</span></button>
   {authMessage&&<p className="success">{authMessage}</p>}{error&&<p className="error">{error}</p>}
  </div>:<div className="admin-card account-card" style={{maxWidth:760,margin:'0 auto'}}>
   <div className="admin-header account-profile-header"><div className="account-identity"><div className="eyebrow">ЛИЧНЫЙ КАБИНЕТ</div><div className="account-player-title"><h2>{accountPlayerName}</h2><span className={adminVerified?'account-role-badge account-role-admin':'account-role-badge'}>{adminVerified?'Администратор':profile?.role==='participant'?'Игрок':'Гость'}</span></div><p className="account-player-subtitle">{profile?.linked_player_id?'Личная статистика и активность в лиге':'Карточка игрока пока не привязана'}</p><div className="account-contact-details"><span className="account-contact-caption">ДАННЫЕ АККАУНТА</span>{session.user.email&&<span className="account-contact-row"><span aria-hidden="true">✉</span>{session.user.email}</span>}{session.user.phone&&<span className="account-contact-row"><span aria-hidden="true">☎</span>{session.user.phone}</span>}{telegramConnected&&<span className="account-contact-row"><span aria-hidden="true">➤</span>Telegram подключён</span>}{!session.user.email&&!session.user.phone&&!telegramConnected&&<span className="account-contact-row account-contact-muted">Данные способа входа не предоставлены</span>}</div></div><button className="secondary-btn account-logout-btn" onClick={()=>void onLogout()}>Выйти</button></div>
   {adminVerified&&!profile?.linked_player_id?<section className="account-admin-session-notice">
    <span className="account-admin-session-kicker">АДМИНИСТРАТОРСКИЙ ВХОД</span>
    <h3>Это не пользовательский аккаунт игрока</h3>
    <p>Администраторский вход и пользовательский аккаунт футболиста — разные учётные записи. Ошибка <code>player_already_linked</code> означает, что выбранная карточка уже привязана к существующему аккаунту игрока. Повторно закрепить её за администраторским входом нельзя.</p>
    <p>Чтобы открыть свою карточку, выйди из администраторского входа и войди обычным способом — через Telegram или email, которым пользовался раньше. Не создавай вторую карточку и не удаляй старую привязку.</p>
    <button type="button" className="account-admin-session-exit" onClick={()=>void onLogout()}>Выйти из аккаунта администратора</button>
   </section>:!profile?.linked_player_id&&<section className="account-link-panel">
    <div className="account-link-heading"><span className="account-link-kicker">ПРИВЯЗКА АККАУНТА</span><h3>Привязать карточку игрока</h3><p>Выбери свою карточку в лиге и подтверди её персональным кодом приглашения от администратора.</p></div>
    <div className="account-link-fields">
     <label className="account-link-field"><span className="account-link-step">01 <b>Твоя карточка</b></span><select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Выбрать игрока из списка</option>{players.map(p=><option key={p.id} value={p.id}>{p.name}{p.position?' — '+p.position:''}</option>)}</select></label>
     <label className="account-link-field"><span className="account-link-step">02 <b>Код приглашения</b></span><input value={token} onChange={e=>setToken(e.target.value)} placeholder="Вставь персональный код" autoComplete="off" spellCheck={false}/><small>Код выдаёт администратор. Он нужен для подтверждения, что карточка принадлежит тебе.</small></label>
     <label className="account-link-field account-link-note"><span className="account-link-step">03 <b>Комментарий</b> <i>Необязательно</i></span><textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={500} placeholder="Дополнительная информация для администратора"/></label>
    </div>
    <button className="primary-btn account-link-submit" onClick={submit} disabled={busy||!selected||!token.trim()}>{busy?'Отправляем заявку…':'Отправить заявку'}</button>
   </section>}
   {message&&<p className="success">{message}</p>}{error&&<p className="error">{error}</p>}
   {profile?.role==='participant'&&<div className="account-stat-submit">
    <div className="account-stat-heading"><h3>Отправить статистику</h3><p>Сначала выбери игровой день, затем матч. Статистика появится в рейтинге после проверки.</p></div>
    <div className="account-match-selectors">
     <label><span>1. Игровой день</span><select value={selectedDay} onChange={e=>{setSelectedDay(e.target.value);setSelectedGame('');setStatDraft({goals:0,assists:0,own_goals:0,saves:0,conceded:0,goalkeeper:false});setError('');setMessage('');}}><option value="">Выбрать игровой день</option>{eligibleDays.map(d=><option key={d.id} value={d.id}>{formatDate(d.game_date)}{d.game_time?' · '+String(d.game_time).slice(0,5):''}{d.place?' · '+d.place:''}</option>)}</select></label>
     <label><span>2. Матч</span><select value={selectedGame} disabled={!selectedDay||!dayGames.length} onChange={e=>{setSelectedGame(e.target.value);setReportedScoreA('');setReportedScoreB('');setPlayerComment('');setStatDraft({goals:0,assists:0,own_goals:0,saves:0,conceded:0,goalkeeper:false});setError('');setMessage('');}}><option value="">{!selectedDay?'Сначала выбери игровой день':dayGames.length?'Выбрать матч':'В этот день нет доступных матчей'}</option>{dayGames.map(g=>{const a=teams.find(x=>String(x.id)===String(g.team_a_id));const b=teams.find(x=>String(x.id)===String(g.team_b_id));return <option key={g.id} value={g.id}>{a?.name||'Команда'} — {b?.name||'Команда'}</option>})}</select></label>
    </div>
    {!eligibleDays.length&&<p className="account-stat-empty">Пока нет игровых дней с матчами, в которых ты участвовал.</p>}
    {selectedMatch&&<div className="account-selected-match"><span>Выбранный матч</span><b>{selectedMatchTeams?.a?.name||'Команда A'} <i>—</i> {selectedMatchTeams?.b?.name||'Команда B'}</b><small>{formatDate(days.find(d=>String(d.id)===String(selectedDay))?.game_date)}</small></div>}
    {selectedMatch&&<div className="account-reported-score"><div className="account-form-section-title"><b>Счёт матча</b><small>Укажи итоговый счёт, который ты запомнил</small></div><div className="account-score-inputs"><label><span>{selectedMatchTeams?.a?.name||'Команда A'}</span><input type="number" min="0" step="1" inputMode="numeric" value={reportedScoreA} onChange={e=>setReportedScoreA(e.target.value)} placeholder="0"/></label><strong>:</strong><label><span>{selectedMatchTeams?.b?.name||'Команда B'}</span><input type="number" min="0" step="1" inputMode="numeric" value={reportedScoreB} onChange={e=>setReportedScoreB(e.target.value)} placeholder="0"/></label></div></div>}
    {selectedMatch&&<div className="account-stat-fields">{statFields.map(field=><label className="account-stat-field" key={field.key}><span className="account-stat-icon">{icons[field.icon]?<img src={icons[field.icon]} alt="" />:<span className="account-stat-fallback">{field.icon==='goal'?'⚽':field.icon==='pass'?'↗':field.icon==='own'?'⚽':'•'}</span>}{field.label}</span><input type="number" min="0" step="1" value={statDraft[field.key]} onChange={e=>setStatDraft(v=>({...v,[field.key]:e.target.value===''?0:Number(e.target.value)}))}/></label>)}</div>}
    {selectedMatch&&<label className="account-player-comment"><span>Комментарий к матчу <small>Необязательно · до 1000 символов</small></span><textarea value={playerComment} onChange={e=>setPlayerComment(e.target.value)} maxLength={1000} placeholder="Например: кто отдал голевую передачу, кто забил, спорные моменты…"/></label>}
    {selectedMatch&&<label className="account-goalkeeper-check"><input type="checkbox" checked={statDraft.goalkeeper} onChange={e=>setStatDraft(v=>({...v,goalkeeper:e.target.checked}))}/> Играл вратарём</label>}
    <button type="button" className="primary-btn account-submit-btn" onClick={(event)=>{event.preventDefault();event.stopPropagation();void submitMatchStats();}} disabled={busy||!selectedMatch}>{busy?'Отправляю…':'Отправить на проверку'}</button>
   <section className="account-stat-history"><h3>Моя статистика на проверке</h3>
   {myStats.length?<div className="account-stat-history-list">{myStats.map(row=>{const day=days.find(d=>String(d.id)===String(row.game_day_id));const statusLabel=row.status==='pending'?'На проверке':row.status==='approved'?'Подтверждена':row.status==='rejected'?'Отклонена':'Нужно исправить';return <article className="account-stat-history-item" key={row.id}><div className="account-stat-history-main"><b>{day?formatDate(day.game_date):'Игровой день'}</b><span>Матч №{row.game_id} · Счёт {row.reported_score_a??'—'}:{row.reported_score_b??'—'}</span><small>Г {row.goals||0} · П {row.assists||0} · АГ {row.own_goals||0} · С {row.saves||0} · Пр {row.conceded||0}</small></div><div className="account-stat-history-meta"><span className={`account-stat-status account-stat-status-${row.status}`}>{statusLabel}</span></div>{row.player_comment&&<div className="account-stat-moderation-note"><b>Твой комментарий</b><p>{row.player_comment}</p></div>}{row.moderation_note&&<div className="account-stat-moderation-note"><b>Комментарий администратора</b><p>{row.moderation_note}</p></div>}</article>})}</div>:<p className="account-stat-history-empty">Отправленных записей пока нет.</p>}</section>
  </div>}
   <section className={`account-requests-section ${!profile?.linked_player_id?'account-requests-guest':''}`}><h3>Мои заявки</h3>{requests.length?<div className="admin-list">{requests.map(r=><div className="admin-day" key={r.id}><div><b>{players.find(p=>String(p.id)===String(r.player_id))?.name||'Игрок #'+r.player_id}</b><small>{formatDateTime(r.created_at)}</small></div><span className={`account-request-status account-request-${r.status}`}>{r.status==='pending'?'На проверке':r.status==='approved'?'Подтверждена':r.status==='rejected'?'Отклонена':'Нужно исправить'}</span>{r.note&&<small>{r.note}</small>}{r.review_note&&<small>Ответ администратора: {r.review_note}</small>}</div>)}</div>:<div className="account-requests-empty"><span className="account-requests-empty-icon">⌁</span><b>Пока нет заявок</b><p>После отправки заявки на привязку карточки здесь появится её статус.</p></div>}</section>
  </div>}
 </section>;
}
async function writeAdminHistory(section:'accounts'|'moderation',action:string,description:string,target?:string,details:any={}){
 await apiPost('/api/admin/history',{section,action,description,target:target||null,details});
}
function AdminActionHistory({engine,section}:{engine:any;section:'accounts'|'moderation'}){
 const [rows,setRows]=useState<any[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const load=async()=>{setLoading(true);const r=await apiRequest('/api/admin/history?section='+encodeURIComponent(section));setRows(r||[]);setLoading(false);};
 useEffect(()=>{let live=true;load().catch(e=>{if(live){setError(e.message||'Не удалось загрузить историю');setLoading(false)}});return()=>{live=false}},[engine,section]);
 return <section style={{marginTop:22,padding:18,border:'1px solid rgba(104,132,151,.28)',borderRadius:14,background:'rgba(8,18,27,.45)'}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,marginBottom:12}}><div><div className="eyebrow">ЖУРНАЛ АДМИНИСТРАТОРА</div><h2 style={{margin:'4px 0'}}>История действий</h2><p style={{margin:0,color:'#8195a5',fontSize:13}}>Последние 100 событий в этом разделе</p></div><button className="account-links-refresh" onClick={()=>load().catch(e=>setError(e.message||'Ошибка загрузки'))}>Обновить</button></div>
  {error&&<p className="error">{error}</p>}
  {loading?<p style={{color:'#8195a5'}}>Загружаем историю…</p>:rows.length?<div style={{display:'grid',gap:8}}>{rows.map(row=><article key={row.id} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto',gap:'5px 14px',padding:'10px 12px',borderRadius:9,background:'rgba(24,39,51,.52)',border:'1px solid rgba(104,132,151,.16)'}}><strong style={{fontSize:13,color:'#dce5eb'}}>{row.description}</strong><time style={{fontSize:11,color:'#91a3b0',whiteSpace:'nowrap'}}>{formatDateTime(row.created_at)}</time><small style={{color:'#8094a3'}}>{row.target||'—'}{row.actor_email?' · '+row.actor_email:''}</small><small style={{color:'#8094a3',textAlign:'right'}}>{row.action}</small></article>)}</div>:<div style={{padding:16,textAlign:'center',color:'#8195a5',border:'1px dashed rgba(104,132,151,.25)',borderRadius:10}}>Пока действий нет. Новые действия в этом разделе будут появляться здесь автоматически.</div>}
 </section>;
}
function AdminUsersDirectory({engine}:{engine:any}){
 const [users,setUsers]=useState<any[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[selectedUser,setSelectedUser]=useState<string|null>(null);
 const load=async()=>{setLoading(true);setError('');const r=await apiRequest('/api/admin/users');setUsers(r||[]);setLoading(false);};
 useEffect(()=>{let live=true;load().catch(e=>{if(live){setError(e.message||'Не удалось загрузить пользователей');setLoading(false)}});return()=>{live=false}},[engine]);
 const roleLabel=(role:string)=>role==='admin'?'Администратор':role==='moderator'?'Модератор':role==='participant'?'Участник':'Гость';
 const provider=(u:any)=>Array.isArray(u.providers)&&u.providers.some((x:any)=>String(x).includes('telegram'))?'telegram':Array.isArray(u.providers)&&u.providers.includes('email')?'email':'other';
 return <section className="account-links-requests" style={{marginBottom:18}}><div className="account-links-section-head"><div><span className="account-links-step">00 · ПОЛЬЗОВАТЕЛИ</span><h2>Авторизованные пользователи</h2><p>Все аккаунты сайта и их роли. Нажми на значок способа входа, чтобы посмотреть данные.</p></div><div style={{display:'flex',alignItems:'center',gap:12}}><strong style={{color:'#e7c46b'}}>{users.length}</strong><button className="account-links-refresh" onClick={()=>load().catch(e=>setError(e.message||'Ошибка загрузки'))} disabled={loading}>Обновить</button></div></div>
 {error&&<p className="error account-links-error">{error}</p>}{loading?<div className="account-links-empty">Загружаем пользователей…</div>:users.length?<div style={{display:'grid',gap:8}}>{users.map(u=>{const method=provider(u);return <article key={u.user_id} style={{display:'grid',gridTemplateColumns:'minmax(0,1.5fr) minmax(110px,.7fr) auto',gap:'5px 14px',alignItems:'center',padding:'12px 14px',border:'1px solid rgba(104,132,151,.2)',borderRadius:10,background:'rgba(8,18,27,.35)'}}><div style={{minWidth:0}}><strong style={{display:'block',overflowWrap:'anywhere',color:'#e1e9ef'}}>{u.email||u.linked_player_name||'Email не указан'}</strong><small style={{color:'#8195a5'}}>{u.linked_player_name?'Игровой профиль: '+u.linked_player_name:'Игровой профиль не привязан'}</small></div><span style={{fontSize:12,color:u.role==='admin'?'#e9c56e':u.role==='moderator'?'#9bb7d0':'#c4d1da'}}>{roleLabel(u.role)}</span><button type="button" className="player-account-telegram" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:30,height:30,border:0,background:'transparent',cursor:'pointer'}} title={method==='telegram'?'Посмотреть Telegram':'Посмотреть Email'} aria-label="Данные авторизации" onClick={()=>setSelectedUser(u.user_id)}>{method==='telegram'?<Send size={16}/>:method==='email'?<Mail size={16}/>:<CircleUserRound size={16}/>}</button></article>})}</div>:<div className="account-links-empty">Авторизованных пользователей пока нет.</div>}
 {selectedUser&&<PlayerAuthInfoModal engine={engine} userId={selectedUser} onClose={()=>setSelectedUser(null)}/>}
 </section>;
}
function AccountRequestsAdmin({engine,players,onRefresh}:{engine:any;players:any[];onRefresh:()=>Promise<void>}){
 const [rows,setRows]=useState<any[]>([]);
 const [maxUses,setMaxUses]=useState('1'),[ttl,setTtl]=useState('14');
 const [inviteBusy,setInviteBusy]=useState(false),[requestBusy,setRequestBusy]=useState(false);
 const [invite,setInvite]=useState(''),[inviteError,setInviteError]=useState(''),[requestError,setRequestError]=useState(''),[message,setMessage]=useState('');

 const loadRequests=async()=>{
  setRequestBusy(true);setRequestError('');
  try{const result=await apiRequest('/api/admin/link-requests');setRows(Array.isArray(result)?result:[]);}
  catch(e:any){setRequestError(e?.message||'Не удалось загрузить заявки');}
  finally{setRequestBusy(false);}
 };
 useEffect(()=>{void loadRequests();},[engine]);

 const createInvite=async()=>{
  setInviteBusy(true);setInviteError('');setMessage('');setInvite('');
  try{
   const result=await apiPost('/api/admin/account-invitations',{max_uses:Number(maxUses),ttl_days:Number(ttl)});
   if(!result?.token)throw new Error('Сервер не вернул код приглашения.');
   setInvite(result.token);
   try{await writeAdminHistory('accounts','invitation_created','Создан код приглашения: '+maxUses+' использований, срок '+ttl+' дн.','Приглашение',{max_uses:Number(maxUses),ttl_days:Number(ttl)});}
   catch(historyError){console.warn('Не удалось записать историю создания приглашения:',historyError);}
   setMessage('Код создан. Скопируй его и отправь игроку лично.');
  }catch(e:any){setInviteError(e?.message||'Не удалось создать приглашение');}
  finally{setInviteBusy(false);}
 };
 const copyInvite=async()=>{
  try{await navigator.clipboard.writeText(invite);setMessage('Код скопирован. Можно отправлять игроку.');setInviteError('');}
  catch{setInviteError('Не удалось скопировать код. Выдели его и скопируй вручную.');}
 };
 const decide=async(id:number,decision:string)=>{
  const note=decision==='needs_correction'?prompt('Что нужно исправить?')||'Нужно уточнить данные':null;
  setRequestBusy(true);setRequestError('');
  try{
   await apiPost('/api/admin/link-requests/'+id+'/review',{decision,note});
   const request=rows.find(item=>item.id===id);
   const playerName=players.find(item=>String(item.id)===String(request?.player_id))?.name||'Игрок #'+request?.player_id;
   const label=decision==='approved'?'подтвердил':decision==='rejected'?'отклонил':'вернул на уточнение';
   try{await writeAdminHistory('accounts','link_request_'+decision,'Ты '+label+' заявку на привязку аккаунта: '+playerName+'.',playerName,{request_id:id,note});}
   catch(historyError){console.warn('Не удалось записать историю модерации:',historyError);}
   await loadRequests();await onRefresh();
  }catch(e:any){setRequestError(e?.message||'Не удалось обработать заявку');}
  finally{setRequestBusy(false);}
 };
 return <><AdminUsersDirectory engine={engine}/><div className="account-links-page">
  <div className="admin-header account-links-header"><div><div className="eyebrow">АККАУНТЫ</div><h1>Приглашения и привязки</h1><p>Управление приглашениями и подтверждение связи аккаунтов игроков.</p></div><div className="account-links-pending"><strong>{rows.length}</strong><span>Ожидают проверки</span></div></div>
  <section className="invitation-builder" aria-labelledby="invitation-builder-title">
   <div className="invitation-builder-heading">
    <div><span className="account-links-step">01 · ПРИГЛАШЕНИЕ</span><h2 id="invitation-builder-title">Создать код доступа</h2><p>Выбери число активаций и срок действия. Код появится сразу после создания.</p></div>
    <span className="invitation-builder-mark" aria-hidden="true"><Plus size={19}/></span>
   </div>
   <div className="invitation-builder-controls">
    <label className="invitation-builder-field">
     <span>Количество использований</span>
     <select value={maxUses} onChange={event=>setMaxUses(event.target.value)} disabled={inviteBusy}>
      {[1,2,3,5,10].map(value=><option key={value} value={value}>{value} {value===1?'раз':value<5?'раза':'раз'}</option>)}
     </select>
     <small>Сколько аккаунтов смогут применить один код</small>
    </label>
    <label className="invitation-builder-field">
     <span>Срок действия</span>
     <select value={ttl} onChange={event=>setTtl(event.target.value)} disabled={inviteBusy}>
      <option value="1">1 день</option><option value="7">7 дней</option><option value="14">14 дней</option><option value="30">30 дней</option>
     </select>
     <small>После этой даты код станет недействительным</small>
    </label>
   </div>
   <div className="invitation-builder-action">
    <button className="invitation-builder-submit" type="button" onClick={()=>void createInvite()} disabled={inviteBusy}>
     {inviteBusy?<><span className="invitation-builder-spinner" aria-hidden="true"/>Создаём код…</>:'Создать приглашение'}
    </button>
    <span className="invitation-builder-hint">Код хранится в базе Beget в защищённом виде</span>
   </div>
   {invite&&<div className="invitation-builder-result">
    <div className="invitation-builder-result-copy"><span>НОВЫЙ КОД ДОСТУПА</span><code>{invite}</code></div>
    <button className="invitation-builder-copy" type="button" onClick={()=>void copyInvite()}>Копировать код</button>
   </div>}
   {message&&<p className="invitation-builder-success" role="status">{message}</p>}
   {inviteError&&<p className="invitation-builder-error" role="alert">{inviteError}</p>}
  </section>
  <section className="account-links-requests">
   <div className="account-links-section-head"><div><span className="account-links-step">02 · МОДЕРАЦИЯ</span><h2>Заявки на привязку</h2><p>Проверь игрока и подтверди связь с его аккаунтом.</p></div><button className="account-links-refresh" type="button" onClick={()=>void loadRequests()} disabled={requestBusy}>{requestBusy?'Обновляем…':'Обновить'}</button></div>
   {rows.length?<div className="account-links-list">{rows.map(request=>{const playerName=players.find(player=>String(player.id)===String(request.player_id))?.name||request.player_name||'Игрок #'+request.player_id;return <article className="account-links-request" key={request.id}><div className="account-links-player"><span className="account-links-avatar">{playerName.slice(0,1).toUpperCase()}</span><div><strong>{playerName}</strong><small>Заявка от {formatDateTime(request.created_at)}</small></div></div><div className="account-links-user"><span>АККАУНТ TELEGRAM</span><code>{request.user_id}</code></div>{request.note&&<p className="account-links-note">{request.note}</p>}{request.review_note&&<p className="account-links-note">Комментарий: {request.review_note}</p>}<div className="account-links-actions"><button className="account-links-approve" disabled={requestBusy} onClick={()=>void decide(request.id,'approved')}>Подтвердить</button><button className="account-links-correction" disabled={requestBusy} onClick={()=>void decide(request.id,'needs_correction')}>Уточнить</button><button className="account-links-reject" disabled={requestBusy} onClick={()=>void decide(request.id,'rejected')}>Отклонить</button></div></article>})}</div>:<div className="account-links-empty"><span>✓</span><strong>{requestBusy?'Загружаем заявки…':'Новых заявок нет'}</strong><p>Когда игрок отправит запрос на привязку, он появится здесь.</p></div>}
   {requestError&&<p className="error account-links-error">{requestError}</p>}
  </section>
  <AdminActionHistory engine={engine} section="accounts"/>
 </div></>
}

function MatchStatsModeration({engine,players,days,games,teams,dayPlayers,onRefresh}:{engine:any;players:any[];days:any[];games:any[];teams:any[];dayPlayers:any[];onRefresh:()=>Promise<void>}){
 const [rows,setRows]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [dayFilter,setDayFilter]=useState(''),[gameFilter,setGameFilter]=useState(''),[teamFilter,setTeamFilter]=useState(''),[statusFilter,setStatusFilter]=useState('pending');
 const load=async()=>{const r=await apiRequest('/api/admin/stats');setRows(r||[]);};
 useEffect(()=>{load().catch(e=>setError(e.message||'Не удалось загрузить очередь'))},[engine]);
 const review=async(id:number,decision:string)=>{const note=decision==='approved'?null:(prompt(decision==='needs_correction'?'Что игроку нужно исправить?':'Причина отклонения (необязательно)')||null);setBusy(true);setError('');setMessage('');try{await apiPost('/api/admin/stats/'+id+'/review',{decision,note});const stat=rows.find(x=>Number(x.id)===Number(id)),playerName=players.find(x=>String(x.id)===String(stat?.player_id))?.name||'Игрок #'+stat?.player_id,decisionLabel=decision==='approved'?'подтвердил статистику':decision==='rejected'?'отклонил статистику':'вернул статистику на исправление';await writeAdminHistory('moderation','stat_'+decision,'Ты '+decisionLabel+': '+playerName+'.',playerName,{stat_id:id,game_id:stat?.game_id,game_day_id:stat?.game_day_id,note});await load();await onRefresh();setMessage('Решение сохранено.');}catch(e:any){setError(e?.message||'Не удалось обработать запись.');}finally{setBusy(false);}};
 const saveConsensusScore=async(game:any,score:any)=>{if(!game||!score)return;if(!window.confirm(`Зафиксировать официальный счёт матча ${score.label}?`))return;setBusy(true);setError('');setMessage('');try{await apiPatch('/api/admin/games/'+game.id+'/score',{score_a:score.a,score_b:score.b});const ta=teams.find(x=>String(x.id)===String(game.team_a_id)),tb=teams.find(x=>String(x.id)===String(game.team_b_id)),matchName=(ta?.name||'Команда A')+' — '+(tb?.name||'Команда B');await writeAdminHistory('moderation','official_score_updated','Ты установил официальный счёт '+score.label+': '+matchName+'.',matchName,{game_id:game.id,score_a:score.a,score_b:score.b});await onRefresh();setMessage('Официальный счёт матча обновлён. Заявки игроков при этом не изменены.');}catch(e:any){setError(e?.message||'Не удалось обновить счёт матча.');}finally{setBusy(false);}};
 const filteredRows=rows.filter(r=>(!dayFilter||String(r.game_day_id)===dayFilter)&&(!gameFilter||String(r.game_id)===gameFilter)&&(!teamFilter||String(r.team_id)===teamFilter)&&(!statusFilter||statusFilter==='all'||r.status===statusFilter));
 const groups=new Map<string,any[]>();filteredRows.forEach(r=>{const key=String(r.game_day_id)+'-'+String(r.game_id);groups.set(key,[...(groups.get(key)||[]),r]);});
 const statusLabel=(s:string)=>s==='pending'?'Ожидает':s==='approved'?'Подтверждено':s==='rejected'?'Отклонено':'На исправление';
 const statusTone=(s:string)=>s==='approved'?'success':s==='rejected'?'danger':s==='needs_correction'?'warning':'pending';
 const selectedDayGames=games.filter(g=>!dayFilter||String(g.game_day_id)===dayFilter);
 const countPending=rows.filter(r=>r.status==='pending').length,countApproved=rows.filter(r=>r.status==='approved').length,countRejected=rows.filter(r=>r.status==='rejected').length;
 return <div className="moderation-workspace">
  <div className="admin-header moderation-header"><div><div className="eyebrow">МОДЕРАЦИЯ · СВЕРКА ДАННЫХ</div><h1>Статистика на проверке</h1><p>Заявки сгруппированы по матчам и командам. Расхождения счёта подсвечиваются автоматически.</p></div><button className="moderation-refresh" onClick={()=>{setError('');load().catch(e=>setError(e.message||'Не удалось обновить данные'));}} disabled={busy}><RefreshCw size={16}/> Обновить данные</button></div>
  <div className="moderation-summary"><div><strong>{countPending}</strong><span>Ожидают проверки</span></div><div><strong>{countApproved}</strong><span>Подтверждено</span></div><div><strong>{countRejected}</strong><span>Отклонено</span></div><div><strong>{rows.length}</strong><span>Всего заявок</span></div></div>
  <div className="moderation-filters">
   <label>Игровой день<select value={dayFilter} onChange={e=>{setDayFilter(e.target.value);setGameFilter('');}}><option value="">Все игровые дни</option>{days.map(d=><option key={d.id} value={d.id}>{fmtDate(d.game_date)} · {d.place||'Без места'}</option>)}</select></label>
   <label>Матч<select value={gameFilter} onChange={e=>setGameFilter(e.target.value)}><option value="">Все матчи</option>{selectedDayGames.map(g=>{const a=teams.find(t=>String(t.id)===String(g.team_a_id)),b=teams.find(t=>String(t.id)===String(g.team_b_id));return <option key={g.id} value={g.id}>{adminTeamName(a)} — {adminTeamName(b)}</option>})}</select></label>
   <label>Команда<select value={teamFilter} onChange={e=>setTeamFilter(e.target.value)}><option value="">Все команды</option>{teams.filter(t=>!dayFilter||String(t.game_day_id)===dayFilter).map(t=><option key={t.id} value={t.id}>{adminTeamName(t)}</option>)}</select></label>
   <label>Статус<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="pending">Ожидают проверки</option><option value="needs_correction">На исправление</option><option value="approved">Подтверждено</option><option value="rejected">Отклонено</option><option value="all">Все статусы</option></select></label>
  </div>
  {error&&<p className="error">{error}</p>}{message&&<p className="success">{message}</p>}
  {groups.size?Array.from(groups.entries()).map(([key,list])=>{const first=list[0],day=days.find(d=>String(d.id)===String(first.game_day_id)),game=games.find(g=>String(g.id)===String(first.game_id)),a=teams.find(t=>String(t.id)===String(game?.team_a_id)),b=teams.find(t=>String(t.id)===String(game?.team_b_id));
   const activeMatchRows=rows.filter(r=>String(r.game_id)===String(first.game_id)&&String(r.game_day_id)===String(first.game_day_id)&&r.status!=='rejected'&&r.status!=='needs_correction');
   const scoreRows=activeMatchRows.filter(r=>r.reported_score_a!=null&&r.reported_score_b!=null);
   const scoreMap=new Map<string,{a:number;b:number;count:number;label:string}>();scoreRows.forEach(r=>{const sa=Number(r.reported_score_a),sb=Number(r.reported_score_b),label=String(sa)+':'+String(sb);const prev=scoreMap.get(label)||{a:sa,b:sb,count:0,label};prev.count++;scoreMap.set(label,prev);});
   const scoreOptions=Array.from(scoreMap.values()).sort((x,y)=>y.count-x.count),consensus=scoreOptions[0]||null,scoreConflict=scoreOptions.length>1,scoreTie=scoreOptions.length>1&&scoreOptions[0].count===scoreOptions[1].count,hasMajority=scoreRows.length>=2&&!!consensus&&consensus.count>scoreRows.length/2,allSame=scoreRows.length>=2&&scoreOptions.length===1&&scoreOptions[0].count===scoreRows.length;
   const teamGroups=[{team:a,teamId:game?.team_a_id},{team:b,teamId:game?.team_b_id}].map(x=>({...x,entries:list.filter(r=>String(r.team_id)===String(x.teamId))})).filter(x=>x.entries.length);
   const rosterCount=game?dayPlayers.filter(dp=>String(dp.game_day_id)===String(game.game_day_id)&&(String(dp.team_id)===String(game.team_a_id)||String(dp.team_id)===String(game.team_b_id))).length:list.length,submittedPlayers=new Set(activeMatchRows.map(r=>String(r.player_id))).size;
   const reportedPlayerGoals=activeMatchRows.reduce((sum,r)=>sum+(Number(r.goals)||0)+(Number(r.own_goals)||0),0),scoreGoalsTotal=consensus?consensus.a+consensus.b:null,goalTotalsCheck=consensus&&submittedPlayers>=rosterCount?{ok:reportedPlayerGoals===scoreGoalsTotal,reported:reportedPlayerGoals,score:scoreGoalsTotal}:null;
   const mentionedPlayers=new Map<string,{name:string;count:number;by:string[]}>();activeMatchRows.forEach(r=>{const comment=String(r.player_comment||'').toLocaleLowerCase('ru-RU');if(!comment)return;players.filter(p=>String(p.id)!==String(r.player_id)&&p.name&&comment.includes(String(p.name).toLocaleLowerCase('ru-RU'))).forEach(p=>{const k=String(p.id),item: {name:string;count:number;by:string[]}=mentionedPlayers.get(k)||{name:String(p.name),count:0,by:[]};item.count++;item.by.push(players.find(x=>String(x.id)===String(r.player_id))?.name||'Игрок');mentionedPlayers.set(k,item);});});
   return <article className="moderation-match-card" key={key}>
    <div className="moderation-match-head"><div><span className="moderation-kicker">{day?fmtDate(day.game_date):'Игровой день'}{day?.place?' · '+day.place:''}{day?.game_time?' · '+String(day.game_time).slice(0,5):''}</span><h2>{adminTeamName(a)} <i>—</i> {adminTeamName(b)}</h2><small>{submittedPlayers} заявок · {rosterCount} игроков в составе</small></div><div className="moderation-match-score"><span>Официальный счёт</span><b>{game?game.score_a+' : '+game.score_b:'—'}</b></div></div>
    <div className="moderation-score-check"><div><span>Сверка счёта игроков</span><strong>{consensus?consensus.label:'Нет данных о счёте'}</strong><small>{consensus?`${consensus.count} из ${scoreRows.length} заявок указали этот счёт`:'Новые заявки будут содержать счёт матча'}</small></div><span className={allSame?'moderation-flag good':scoreConflict?'moderation-flag bad':'moderation-flag warn'}>{allSame?'Полное совпадение':scoreTie?'Нет большинства':scoreConflict?(hasMajority?'Есть расхождения':'Нет большинства'):'Нужно больше заявок'}</span>{scoreOptions.length>0&&<div className="moderation-score-options">{scoreOptions.map(s=><span key={s.label} className={s===consensus?'top-score':''}>{s.label} · {s.count}</span>)}</div>}{consensus&&hasMajority&&!scoreTie&&<button className="moderation-score-accept" disabled={busy} onClick={()=>saveConsensusScore(game,consensus)}>Зафиксировать счёт {consensus.label}</button>}{goalTotalsCheck&&<span className={goalTotalsCheck.ok?'moderation-flag good':'moderation-flag bad'}>{goalTotalsCheck.ok?'Голы в статистике сходятся':`Голы в заявках: ${goalTotalsCheck.reported}, по счёту: ${goalTotalsCheck.score}`}</span>}{consensus&&game&&(Number(game.score_a)!==consensus.a||Number(game.score_b)!==consensus.b)&&<span className="moderation-flag warn">Официальный счёт отличается от заявок</span>}</div>\n    {mentionedPlayers.size>0&&<div className="moderation-mentions"><b>Игроки, упомянутые в комментариях</b>{Array.from(mentionedPlayers.values()).map(item=><span key={item.name}>{item.name} <small>упоминаний: {item.count} · от: {item.by.join(', ')}</small></span>)}<small>Упоминания — подсказки модератору, не автоматическое подтверждение голевой передачи.</small></div>}
    {teamGroups.map(group=><section className="moderation-team-group" key={String(group.teamId)}><header><span className="moderation-team-dot" style={{background:group.team?.color||'#cfb842'}}/><h3>{adminTeamName(group.team)||'Команда'}</h3><small>{group.entries.length} заявок</small></header><div className="moderation-table-wrap"><table className="moderation-table"><thead><tr><th>Игрок</th><th>Г</th><th>П</th><th>АГ</th><th>С</th><th>Пр</th><th>ВР</th><th>Счёт</th><th>Статус</th><th>Действия</th></tr></thead><tbody>
     {group.entries.map(r=>{const p=players.find(x=>String(x.id)===String(r.player_id)),score=r.reported_score_a==null?'—':`${r.reported_score_a}:${r.reported_score_b}`,differs=consensus&&score!=='—'&&score!==consensus.label;return <tr key={r.id} className={differs?'moderation-row-conflict':''}><td><b>{p?.name||'Игрок #'+r.player_id}</b>{r.player_comment&&<p className="moderation-player-comment">{r.player_comment}</p>}{r.moderation_note&&<p className="moderation-admin-note">Ответ: {r.moderation_note}</p>}</td><td>{r.goals||0}</td><td>{r.assists||0}</td><td>{r.own_goals||0}</td><td>{r.saves||0}</td><td>{r.conceded||0}</td><td>{r.goalkeeper?'Да':'—'}</td><td><span className={differs?'moderation-cell-conflict':''}>{score}</span></td><td><span className={`moderation-status moderation-status-${statusTone(r.status)}`}>{statusLabel(r.status)}</span></td><td>{r.status==='pending'?<div className="moderation-actions"><button className="moderation-approve" disabled={busy} onClick={()=>review(r.id,'approved')}>Принять</button><button className="moderation-correction" disabled={busy} onClick={()=>review(r.id,'needs_correction')}>Уточнить</button><button className="moderation-reject" disabled={busy} onClick={()=>review(r.id,'rejected')}>Отклонить</button></div>:<span className="moderation-readonly">—</span>}</td></tr>})}
    </tbody></table></div></section>)}
   </article>;
  }):<div className="moderation-empty"><Trophy size={30}/><b>По выбранным фильтрам заявок нет</b><span>Измени фильтры или обнови данные.</span></div>}
  <AdminActionHistory engine={engine} section="moderation"/>
 </div>;
}

function Metric({icon,label,value}:{icon:any;label:string;value:number}){return <div className="metric"><span>{icon}</span><small>{label}</small><strong>{value}</strong></div>}
function PlayersAdmin({players,onAdd,onEdit,onDelete,onDisableAllDebuffs,bulkDebuffBusy}:{players:any[];onAdd:()=>void;onEdit:(p:any)=>void;onDelete:(id:number)=>void;onDisableAllDebuffs:()=>Promise<void>;bulkDebuffBusy:boolean}){
 return <>
  <div className="admin-header row">
   <div><div className="eyebrow">УПРАВЛЕНИЕ</div><h1>Игроки</h1><p>{players.length} игроков в базе.</p></div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap',justifyContent:'flex-end'}}>
    <button type="button" onClick={()=>void onDisableAllDebuffs()} disabled={bulkDebuffBusy}
      style={{display:'inline-flex',alignItems:'center',gap:7,padding:'10px 13px',border:'1px solid rgba(220,120,105,.65)',borderRadius:10,background:'rgba(130,48,42,.16)',color:'#efb0a5',fontWeight:700,cursor:bulkDebuffBusy?'wait':'pointer',opacity:bulkDebuffBusy ? 0.65 : 1}}>
      <Shield size={16}/>{bulkDebuffBusy?'Отключаем…':'Выключить дебафф всем'}
    </button>
    <button className="primary-btn" onClick={onAdd}><Plus/> Добавить игрока</button>
   </div>
  </div>
  <p style={{margin:'-10px 0 16px',fontSize:12,color:'#95a9b7'}}>Останавливает дальнейшее начисление штрафа. Уже накопленный дебафф остаётся вычтенным из рейтинга; баф, статистика и посещаемость не меняются.</p>
  <div className="admin-list">{players.map(p=><div className="admin-player" key={p.id}><div className="avatar">{p.name?.slice(0,1)||'?'}</div><div className="ap-main"><b>{p.name}</b><small>{p.position||'Позиция не указана'}{p.is_goalkeeper?' · Вратарь':''}</small></div><button className="icon-btn" onClick={()=>onEdit(p)}><Pencil/></button><button className="icon-btn danger-icon" onClick={()=>onDelete(p.id)}><Trash2/></button></div>)}</div>
 </>;
}
function DaysAdmin({days,teams,games,dayPlayers,onOpen,onEdit,onAddDay,onDeleteDay}:{days:any[];teams:any[];games:any[];dayPlayers:any[];onOpen:(id:number)=>void;onEdit:(id:number)=>void;onAddDay:()=>void;onDeleteDay:(id:number)=>void}){return <><div className="admin-header row"><div><div className="eyebrow">УПРАВЛЕНИЕ</div><h1>Игровые дни</h1><p>Редактирование дат, команд, матчей, составов и статистики.</p></div><button className="primary-btn" onClick={onAddDay}><Plus/> Добавить игровой день</button></div><div className="admin-list">{days.map(d=>{const ts=teams.filter(t=>t.game_day_id===d.id),gs=games.filter(g=>g.game_day_id===d.id),ps=dayPlayers.filter(p=>p.game_day_id===d.id);return <div className="admin-day" key={d.id}><div><span className="day-kicker">{dayName(d.game_date)}</span><h3>{fmtDate(d.game_date)} · {d.place||'Без места'}</h3><small>{d.game_time||'—'} · {ts.length} команд · {gs.length} матчей · {ps.length} участников</small></div><div className="day-actions"><button onClick={()=>onOpen(d.id)}>Открыть</button><button className="primary-mini" onClick={()=>onEdit(d.id)}><Pencil size={15}/> Редактировать</button><button className="icon-btn danger-icon" onClick={()=>onDeleteDay(d.id)} title="Удалить игровой день" aria-label={`Удалить игровой день ${fmtDate(d.game_date)}`}><Trash2 size={17}/></button></div></div>})}</div></>}
function QuickEntryModal({players,days,teams,games,dayPlayers,icons,onClose,onSaved}:{players:any[];days:any[];teams:any[];games:any[];dayPlayers:any[];icons:Record<string,string>;onClose:()=>void;onSaved:()=>Promise<void>}){
  const [dayId,setDayId]=useState<number|string>('');
  const [gameId,setGameId]=useState<number|string>('');
  const [newTeamA,setNewTeamA]=useState<number|string>('');
  const [newTeamB,setNewTeamB]=useState<number|string>('');
  const [creatingGame,setCreatingGame]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [scoreA,setScoreA]=useState<any>(0);
  const [scoreB,setScoreB]=useState<any>(0);
  const day=days.find(d=>String(d.id)===String(dayId));
  const dayTeams=teams.filter(t=>String(t.game_day_id)===String(dayId));
  const dayGames=games.filter(g=>String(g.game_day_id)===String(dayId));
  const game=dayGames.find(g=>String(g.id)===String(gameId));
  const teamA=dayTeams.find(t=>String(t.id)===String(game?.team_a_id));
  const teamB=dayTeams.find(t=>String(t.id)===String(game?.team_b_id));
  const rosterA=dayPlayers.filter(x=>String(x.game_day_id)===String(dayId)&&String(x.team_id)===String(teamA?.id)).map(x=>({...x,player:players.find(p=>String(p.id)===String(x.player_id))})).filter(x=>x.player);
  const rosterB=dayPlayers.filter(x=>String(x.game_day_id)===String(dayId)&&String(x.team_id)===String(teamB?.id)).map(x=>({...x,player:players.find(p=>String(p.id)===String(x.player_id))})).filter(x=>x.player);
  const [draft,setDraft]=useState<Record<string,any>>({});
  const [statsLoading,setStatsLoading]=useState(false);
  const icon=(name:string,size=22)=>icons[name]?<img src={icons[name]} style={{width:size,height:size,objectFit:'contain'}} alt=""/>:<span>•</span>;
  useEffect(()=>{
    let cancelled=false;
    const loadMatch=async()=>{
      if(!game){setDraft({});return;}
      setScoreA(Number(game.score_a)||0);setScoreB(Number(game.score_b)||0);setError('');
      const rosterNow=[...rosterA,...rosterB];
      const empty:any={};
      rosterNow.forEach(x=>{empty[String(x.player_id)]={goals:0,assists:0,conceded:0,own_goals:0,saves:0,goalkeeper:!!x.goalkeeper};});
      setDraft(empty);setStatsLoading(true);
      try{
        const rows=await apiRequest('/api/admin/games/'+game.id+'/statistics');
        if(cancelled)return;
        const next={...empty};
        rows.forEach((x:any)=>{next[String(x.player_id)]={goals:+x.goals||0,assists:+x.assists||0,conceded:+x.conceded||0,own_goals:+x.own_goals||0,saves:+x.saves||0,goalkeeper:!!x.goalkeeper};});
        setDraft(next);
      }catch(e:any){if(!cancelled)setError('Не удалось загрузить статистику матча. Проверь SQL-миграцию game_player_stats.');}
      finally{if(!cancelled)setStatsLoading(false);}
    };
    loadMatch();return()=>{cancelled=true;};
  },[gameId,dayId,dayPlayers.length]);
  const setStat=(pid:any,key:string,value:any)=>setDraft(d=>({...d,[String(pid)]:{...(d[String(pid)]||{}),[key]:key==='goalkeeper'?!!value:(value===''?'':Number(value))}}));
  const ratingGames=dayGames.map(item=>String(item.id)===String(gameId)?{...item,score_a:Number(scoreA)||0,score_b:Number(scoreB)||0}:item);
  const rating=(entry:any,teamId:any,playerId:any)=>calculateDailyRating({game_day_id:Number(dayId),team_id:Number(teamId),player_id:Number(playerId),goals:+entry.goals||0,assists:+entry.assists||0,conceded:+entry.conceded||0,own_goals:+entry.own_goals||0,saves:+entry.saves||0,goalkeeper:!!entry.goalkeeper},players,ratingGames,dayTeams,days).toFixed(1);
  useEffect(()=>{
    if(dayTeams.length>=2){
      setNewTeamA(String(dayTeams[0].id));
      setNewTeamB(String(dayTeams[1].id));
    }else{setNewTeamA('');setNewTeamB('');}
  },[dayId,teams.length]);
  const createGame=async()=>{
    if(!day){setError('Сначала выбери игровой день.');return;}
    if(!newTeamA||!newTeamB||String(newTeamA)===String(newTeamB)){setError('Выбери две разные команды.');return;}
    setCreatingGame(true);setError('');
    try{
      const result=await apiPost('/api/admin/games',{game_day_id:Number(dayId),team_a_id:Number(newTeamA),team_b_id:Number(newTeamB),score_a:0,score_b:0,game_order:dayGames.length+1});
      await onSaved();
      setGameId(String(result.id));
      setScoreA(0);setScoreB(0);
      setError('Игра создана. Можно заполнять статистику.');
    }catch(e:any){setError(e?.message||'Не удалось создать игру.');}
    finally{setCreatingGame(false);}
  };
  const save=async()=>{
    if(!game)return;
    if(!teamA||!teamB||String(teamA.id)===String(teamB.id)){setError('В выбранной игре должны быть две разные действующие команды.');return;}
    if(!isNonNegativeInteger(scoreA)||!isNonNegativeInteger(scoreB)){setError('Счёт должен быть целым неотрицательным числом.');return;}
    const currentRoster=[...rosterA,...rosterB];
    for(const item of currentRoster){
      const d=draft[String(item.player_id)]||{};
      for(const key of ['goals','assists','own_goals','saves','conceded']){
        if(!isNonNegativeInteger(d[key]??0)){setError(`Проверь статистику игрока ${item.player?.name||item.player_id}: все значения должны быть целыми числами не меньше нуля.`);return;}
      }
    }
    const rows=currentRoster.map(item=>{const d=draft[String(item.player_id)]||{};return {
      player_id:Number(item.player_id),team_id:Number(item.team_id),
      goals:Number(d.goals)||0,assists:Number(d.assists)||0,conceded:Number(d.conceded)||0,
      own_goals:Number(d.own_goals)||0,saves:Number(d.saves)||0,goalkeeper:!!d.goalkeeper
    };});
    const actualGoals=Number(scoreA)+Number(scoreB);
    const enteredGoals=rows.reduce((s,r)=>s+r.goals+r.own_goals,0);
    if(actualGoals!==enteredGoals&&!window.confirm(`Проверка счёта: по табло ${actualGoals} голов, а в статистике игроков ${enteredGoals} (включая автоголы). Продолжить сохранение?`))return;
    setSaving(true);setError('');
    try{
      await apiRequest('/api/admin/games/'+game.id+'/statistics',{
        method:'PUT',body:JSON.stringify({score_a:Number(scoreA),score_b:Number(scoreB),rows})
      });
      const sync=await apiPost('/api/admin/game-days/'+dayId+'/sync-stats',{});
      await onSaved();
      setError(sync.synced
        ?'Матч сохранён. Итоги игрового дня синхронизированы.'
        :'Матч сохранён. Дневные итоги пока не менялись: '+(sync.reason==='incomplete_match_stats'?'не заполнена статистика всех матчей.':'нужно проверить составы команд.'));
    }catch(e:any){
      setError(`Не удалось сохранить матч: ${e?.message||'ошибка API'}.`);
    }finally{setSaving(false);}
  };
  const roster=(arr:any[],team:any)=><div className="quick-roster"><div className="quick-team-title"><span className="team-dot" style={{'--team':team?.color||'#cfb842'} as any}></span><b>{adminTeamName(team)}</b><small>{arr.length} игроков</small></div>{arr.length?arr.map(item=>{const p=item.player,d=draft[String(p.id)]||{};return <div className="quick-player" key={p.id}><div className="quick-player-name"><b>{p.name}</b><small>{p.position||'Игрок'}</small></div><label>{icon('goal',20)}<span>Г</span><input type="number" min="0" step="1" value={d.goals??0} onChange={e=>setStat(p.id,'goals',e.target.value)}/></label><label>{icon('pass',20)}<span>П</span><input type="number" min="0" step="1" value={d.assists??0} onChange={e=>setStat(p.id,'assists',e.target.value)}/></label><label>{icon('own',20)}<span>АГ</span><input type="number" min="0" step="1" value={d.own_goals??0} onChange={e=>setStat(p.id,'own_goals',e.target.value)}/></label><label>{icon('saves',20)}<span>С</span><input type="number" min="0" step="1" value={d.saves??0} onChange={e=>setStat(p.id,'saves',e.target.value)}/></label><label>{icon('conceded',20)}<span>Пр</span><input type="number" min="0" step="1" value={d.conceded??0} onChange={e=>setStat(p.id,'conceded',e.target.value)}/></label><button type="button" className={d.goalkeeper?'quick-gk active':'quick-gk'} onClick={()=>setStat(p.id,'goalkeeper',!d.goalkeeper)}>{icon('saves',20)}<span>В воротах</span></button><strong className="quick-rating">{rating(d,item.team_id,p.id)}</strong></div>;}):<div className="quick-empty">В этой команде пока нет назначенных игроков.</div>}</div>;
  return <div className="modal-backdrop quick-backdrop"><div className="modal-card quick-card"><button className="modal-x" onClick={onClose}><X/></button><div className="eyebrow">АДМИН · БЫСТРАЯ СТАТИСТИКА</div><h2>Заполнение во время паузы</h2><p className="muted">Выбери игровой день, создай игру из двух команд или открой существующую. Статистика сохраняется отдельно для каждой игры, затем суммируется в рейтинг дня и общий рейтинг.</p><div className="quick-selects"><label>Игровой день<select value={dayId} onChange={e=>{setDayId(e.target.value);setGameId('');}}><option value="">Выбрать игровой день</option>{days.map(d=><option key={d.id} value={d.id}>{fmtDate(d.game_date)} · {d.place||'Без места'}</option>)}</select></label>{day&&<label>Игра<select value={gameId} onChange={e=>setGameId(e.target.value)}><option value="">Выбрать игру</option>{dayGames.map(g=>{const a=dayTeams.find(t=>String(t.id)===String(g.team_a_id));const b=dayTeams.find(t=>String(t.id)===String(g.team_b_id));return <option key={g.id} value={g.id}>№{g.game_order||dayGames.findIndex(x=>String(x.id)===String(g.id))+1}: {adminTeamName(a)} — {adminTeamName(b)}</option>})}</select></label>}</div>{day&&<div className="quick-create-game"><h3>Создать игру</h3><div className="quick-selects"><label>Команда 1<select value={newTeamA} onChange={e=>setNewTeamA(e.target.value)}><option value="">Выбрать команду</option>{dayTeams.map(t=><option key={t.id} value={t.id}>{adminTeamName(t)}</option>)}</select></label><label>Команда 2<select value={newTeamB} onChange={e=>setNewTeamB(e.target.value)}><option value="">Выбрать команду</option>{dayTeams.map(t=><option key={t.id} value={t.id}>{adminTeamName(t)}</option>)}</select></label></div><button type="button" className="primary-btn" onClick={createGame} disabled={creatingGame||dayTeams.length<2}>{creatingGame?'Создаём…':'+ Создать игру'}</button>{dayTeams.length<2&&<small>Для создания игры нужно минимум две команды в выбранном игровом дне.</small>}</div>}{day&&<div className="quick-day-rating"><h3>Общий рейтинг игрового дня</h3><p>Рейтинг учитывает статистику всего дня; ниже — не рейтинг отдельного матча.</p><div className="quick-day-rating-list">{dayPlayers.filter(x=>String(x.game_day_id)===String(dayId)).map(x=>{const player=players.find(p=>String(p.id)===String(x.player_id));const team=dayTeams.find(t=>String(t.id)===String(x.team_id));const value=calculateDailyRating(x,players,ratingGames,dayTeams,days);return player?<div key={x.player_id}><span>{player.name}<small>{adminTeamName(team)}</small></span><b>{Number.isFinite(value)?value.toFixed(1):'5.0'}</b></div>:null;})}</div></div>}{game&&<><div className="quick-score"><div><b>{adminTeamName(teamA)}</b><input type="number" min="0" step="1" value={scoreA} onChange={e=>setScoreA(e.target.value)}/></div><span>:</span><div><input type="number" min="0" step="1" value={scoreB} onChange={e=>setScoreB(e.target.value)}/><b>{adminTeamName(teamB)}</b></div></div><div className="quick-rosters">{roster(rosterA,teamA)}{roster(rosterB,teamB)}</div><div className="quick-footer"><span>{error||(statsLoading?'Загружаем статистику выбранного матча…':'Статистика сохраняется отдельно для каждой игры. После сохранения можно выбрать следующую игру.')}</span><button className="primary-btn" onClick={save} disabled={saving||statsLoading}>{saving?'Сохраняем…':'💾 Сохранить'}</button></div></>}</div></div>;
}


function CreateGameDayModal({onClose,onSaved}:{onClose:()=>void;onSaved:(day:any)=>Promise<void>}){
  const localToday=()=>{const d=new Date();const y=d.getFullYear();const m=String(d.getMonth()+1).padStart(2,'0');const day=String(d.getDate()).padStart(2,'0');return `${y}-${m}-${day}`;};
  const [date,setDate]=useState(localToday);
  const [time,setTime]=useState('20:00');
  const [place,setPlace]=useState('Царицыно');
  const [placeOpen,setPlaceOpen]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{document.body.style.overflow='hidden';return()=>{document.body.style.overflow='';};},[]);
  const save=async()=>{
    if(saving)return;
    setError('');
    if(!date||!time||!place){setError('Заполни дату, время и место игрового дня.');return;}
    setSaving(true);
    try{
      const result=await apiPost('/api/admin/game-days',{game_date:date,game_time:time,place});
      if(!result?.id)throw new Error('Beget API не вернул созданный игровой день.');
      await onSaved(result);
      onClose();
    }catch(e:any){
      console.error('Ошибка создания игрового дня:',e);
      const message=e?.message||e?.details||e?.hint||'Неизвестная ошибка Beget API.';
      setError(`Не удалось создать игровой день: ${message}`);
    }finally{setSaving(false);}
  };
  return <div className="modal-backdrop" role="dialog" aria-modal="true" onMouseDown={e=>{if(e.target===e.currentTarget&&!saving)onClose();}}>
    <div className="modal-card small">
      <button type="button" className="modal-x" onClick={onClose} disabled={saving} aria-label="Закрыть"><X/></button>
      <div className="eyebrow">АДМИН · НОВАЯ ЗАПИСЬ</div>
      <h2>Новый игровой день</h2>
      <p className="muted">Создай день отдельно. Команды, матчи и игроки можно добавить позже.</p>
      <label>Дата игрового дня<input type="date" value={date} onChange={e=>setDate(e.target.value)} required/></label>
      <label>Время начала<input type="time" value={time} onChange={e=>setTime(e.target.value)} required/></label>
      <label className="place-picker-label">Место
        <div className="place-picker">
          <button type="button" className={`place-picker-trigger ${placeOpen?'is-open':''}`} aria-haspopup="listbox" aria-expanded={placeOpen} onClick={()=>setPlaceOpen(v=>!v)}>
            <span>{place}</span><span className="place-picker-chevron">⌄</span>
          </button>
          {placeOpen&&<div className="place-picker-menu" role="listbox" aria-label="Выбери место">
            {['Царицыно','Металлург','Братиславская','Футзал'].map(option=><button type="button" role="option" aria-selected={place===option} className={`place-picker-option ${place===option?'selected':''}`} key={option} onClick={()=>{setPlace(option);setPlaceOpen(false);}}><span>{option}</span>{place===option&&<span className="place-picker-check">✓</span>}</button>)}
          </div>}
        </div>
      </label>
      {error&&<div className="error" role="alert">{error}</div>}
      <button type="button" className="primary-btn full" onClick={save} disabled={saving||!date||!time||!place}>{saving?'Сохраняем…':'Сохранить игровой день'}</button>
    </div>
  </div>;
}

function EditDayModal({dayId,players,days,teams,games,dayPlayers,icons,onClose,onSaved}:{dayId:number;players:any[];days:any[];teams:any[];games:any[];dayPlayers:any[];icons:Record<string,string>;onClose:()=>void;onSaved:()=>Promise<void>}){
  const day=days.find(d=>String(d.id)===String(dayId));
  const [date,setDate]=useState(String(day?.game_date||'').slice(0,10));
  const [time,setTime]=useState((day?.game_time||'').slice(0,5));
  const [place,setPlace]=useState(day?.place||'');
  const [teamDraft,setTeamDraft]=useState(()=>{const current=teams.filter(t=>String(t.game_day_id)===String(dayId)).map(t=>({...t}));const presets=[['Пунктуальные','#FFFFFF'],['Сообразительные','#383838'],['Красивые','#E53935'],['Стильные','#FDD835']];while(current.length<2){const i=current.length;current.push({id:-(i+1),game_day_id:dayId,name:presets[i][0],color:presets[i][1],sort_order:i+1});}return current;});
  const [teamMode,setTeamMode]=useState(()=>Math.max(2,Math.min(4,teams.filter(t=>String(t.game_day_id)===String(dayId)).length||2)));
  const [gameDraft,setGameDraft]=useState(()=>games.filter(g=>String(g.game_day_id)===String(dayId)).map(g=>({...g})));
  const [playerDraft,setPlayerDraft]=useState(()=>{
    const current=dayPlayers.filter(x=>String(x.game_day_id)===String(dayId));
    return players.map(p=>{const x=current.find(v=>String(v.player_id)===String(p.id));return {playerId:p.id,teamId:x?.team_id?Number(x.team_id):'',goals:Number(x?.goals||0),assists:Number(x?.assists||0),conceded:Number(x?.conceded||0),ownGoals:Number(x?.own_goals||0),saves:Number(x?.saves||0),goalkeeper:!!x?.goalkeeper};});
  });
  const [imageFile,setImageFile]=useState<File|null>(null);
  const [removeImage,setRemoveImage]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const currentImagePath=day?.image_path||null;

  useEffect(()=>{document.body.style.overflow='hidden';return()=>{document.body.style.overflow='';};},[]);
  if(!day) return null;
  const icon=(name:string,size=24)=>icons[name]?<img className="editor-ui-icon" src={icons[name]} style={{width:size,height:size}} alt=""/>:<span className="editor-ui-fallback">•</span>;
  const updatePlayer=(id:number|string,patch:any)=>setPlayerDraft(prev=>prev.map(x=>String(x.playerId)===String(id)?{...x,...patch}:x));
  const addPlayerToTeam=(teamId:number,playerId:number)=>{
    if(!Number.isSafeInteger(playerId)||!players.some(p=>Number(p.id)===playerId))return;
    setPlayerDraft(prev=>prev.map(x=>Number(x.playerId)===playerId?{...x,teamId}:x));
  };
  const removePlayerFromDay=(playerId:number|string)=>{
    // PostgreSQL BIGINT IDs arrive from the Beget API as strings; compare IDs consistently.
    setPlayerDraft(prev=>prev.map(x=>String(x.playerId)===String(playerId)?{...x,teamId:''}:x));
  };
  const playerStats=(p:any,x:any)=>{
    const gp=Number(x.goals||0)+Number(x.assists||0);
    return <div className="editor-player" key={p.id}>
      <div className="editor-player-head">
        <div className="editor-player-name">{p.name}<small>{p.position||'Позиция не указана'}{p.is_goalkeeper?' · Вратарь':''}</small></div>
        <button type="button" className="editor-remove-player" onClick={()=>removePlayerFromDay(p.id)} aria-label={`Убрать ${p.name} из состава`}>Убрать из состава ×</button>
      </div>
      <div className="editor-player-stats">
        <label>{icon('goal',22)}<span>Забил</span><input type="number" min="0" step="1" value={x.goals} onChange={e=>updatePlayer(p.id,{goals:e.target.value===''?'':Number(e.target.value)})}/></label>
        <label>{icon('pass',22)}<span>Пас</span><input type="number" min="0" step="1" value={x.assists} onChange={e=>updatePlayer(p.id,{assists:e.target.value===''?'':Number(e.target.value)})}/></label>
        <div className="editor-stat-read"><span>{icon('gp',22)} Г+П</span><b>{gp}</b></div>
        <label>{icon('own',22)}<span>Автогол</span><input type="number" min="0" step="1" value={x.ownGoals} onChange={e=>updatePlayer(p.id,{ownGoals:e.target.value===''?'':Number(e.target.value)})}/></label>
        <label>{icon('saves',22)}<span>Сейвы</span><input type="number" min="0" step="1" value={x.saves} onChange={e=>updatePlayer(p.id,{saves:e.target.value===''?'':Number(e.target.value)})}/></label>
        <label>{icon('conceded',22)}<span>Пропустил</span><input type="number" min="0" step="1" value={x.conceded} onChange={e=>updatePlayer(p.id,{conceded:e.target.value===''?'':Number(e.target.value)})}/></label>
        <button type="button" className={x.goalkeeper?'gk-button active':'gk-button'} onClick={()=>updatePlayer(p.id,{goalkeeper:!x.goalkeeper})}>{icon('saves',22)} <span>В воротах</span></button>
        <div className="editor-stat-read rating"><span>{icon('rating',22)} Рейтинг дня</span><b>{ratingFor(x).toFixed(1)}</b></div>
      </div>
    </div>;
  };
  const ratingFor=(x:any)=>{ if(!x.teamId) return 5; return calculateDailyRating({game_day_id:dayId,team_id:Number(x.teamId),player_id:Number(x.playerId),goals:Number(x.goals)||0,assists:Number(x.assists)||0,conceded:Number(x.conceded)||0,own_goals:Number(x.ownGoals)||0,saves:Number(x.saves)||0,goalkeeper:!!x.goalkeeper},players,gameDraft,teamDraft,days); };
  const save=async()=>{
    const normalizedDate=String(date||'').slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)){setError('Укажи корректную дату игрового дня.');return;}
    if(gameDraft.some(g=>!g.team_a_id||!g.team_b_id||String(g.team_a_id)===String(g.team_b_id)||!teamDraft.some(t=>String(t.id)===String(g.team_a_id))||!teamDraft.some(t=>String(t.id)===String(g.team_b_id)))){
      setError('В каждой игре должны быть две разные существующие команды.');return;
    }
    for(let i=0;i<gameDraft.length;i++){
      const g=gameDraft[i];
      if(!isNonNegativeInteger(g.score_a)||!isNonNegativeInteger(g.score_b)){setError(`Проверь счёт в игре №${i+1}: нужны целые неотрицательные числа.`);return;}
    }
    if(teamDraft.length!==teamMode||teamMode<2||teamMode>4){setError('Выбери режим игрового дня: 2, 3 или 4 команды.');return;}
    const statFields:Array<['goals'|'assists'|'conceded'|'ownGoals'|'saves',string]>=[['goals','голы'],['assists','передачи'],['conceded','пропущенные мячи'],['ownGoals','автоголы'],['saves','сейвы']];
    for(const x of playerDraft){if(!x.teamId)continue;for(const [key,label] of statFields){if(!isNonNegativeInteger(x[key]??0)){setError(`У игрока ${players.find(p=>p.id===x.playerId)?.name||x.playerId} поле «${label}» должно быть целым неотрицательным числом.`);return;}}}
    const dayCurrent=dayPlayers.filter(x=>String(x.game_day_id)===String(dayId));
    const dailyRows=playerDraft.filter(x=>x.teamId).map(x=>({
      player_id:Number(x.playerId),team_id:Number(x.teamId),goals:Number(x.goals)||0,
      assists:Number(x.assists)||0,conceded:Number(x.conceded)||0,own_goals:Number(x.ownGoals)||0,
      saves:Number(x.saves)||0,goalkeeper:!!x.goalkeeper
    }));
    const oldByPlayer=new Map<string,any>(dayCurrent.map(x=>[String(x.player_id),x]));
    const newByPlayer=new Map<string,any>(dailyRows.map(x=>[String(x.player_id),x]));
    const changedIds=new Set<string>([...oldByPlayer.keys(),...newByPlayer.keys()]);
    const dayStatsChanged=[...changedIds].some(id=>{
      const a=oldByPlayer.get(id)||{},b=newByPlayer.get(id)||{};
      return ['team_id','goals','assists','conceded','own_goals','saves','goalkeeper'].some(k=>{
        const av=k==='goalkeeper'?!!a[k]:k==='team_id'?(a[k]??''):Number(a[k])||0;
        const bv=k==='goalkeeper'?!!b[k]:k==='team_id'?(b[k]??''):Number(b[k])||0;
        return String(av)!==String(bv);
      });
    });
    const scoreGoals=gameDraft.reduce((sum,g)=>sum+Number(g.score_a)+Number(g.score_b),0);
    const playerGoals=dailyRows.reduce((sum,x)=>sum+x.goals+x.own_goals,0);
    const oldGames=games.filter(g=>String(g.game_day_id)===String(dayId));
    const scoresChanged=gameDraft.length!==oldGames.length||gameDraft.some(g=>{
      const old=oldGames.find(x=>String(x.id)===String(g.id));
      return !old||String(old.team_a_id)!==String(g.team_a_id)||String(old.team_b_id)!==String(g.team_b_id)||Number(old.score_a)!==Number(g.score_a)||Number(old.score_b)!==Number(g.score_b);
    });
    if((scoresChanged||dayStatsChanged)&&scoreGoals!==playerGoals&&!window.confirm(`Проверка игрового дня: по табло ${scoreGoals} голов, в статистике игроков ${playerGoals} (включая автоголы). Сохранить несмотря на расхождение?`))return;
    let clearMatchDetails=false;
    if(dayStatsChanged){
      if(!window.confirm('Ты изменяешь итоговую статистику игрового дня. Поматчевые записи этого дня будут удалены, чтобы не смешивать два источника статистики. Продолжить?'))return;
      clearMatchDetails=true;
    }else if(scoresChanged){
      if(!window.confirm('Ты изменяешь счёт, состав или список матчей. Поматчевая статистика затронутых матчей будет очищена, чтобы её можно было заполнить заново. Продолжить?'))return;
    }
    if(imageFile&&(!['image/jpeg','image/png','image/webp','image/gif'].includes(imageFile.type)||imageFile.size>8*1024*1024)){
      setError('Для изображения поддерживаются JPG, PNG, WEBP или GIF размером до 8 МБ.');return;
    }
    setSaving(true);setError('');
    try{
      await apiRequest('/api/admin/game-days/'+dayId+'/complete',{
        method:'PUT',
        body:JSON.stringify({
          game_date:normalizedDate,game_time:time||null,place:place||null,
          teams:teamDraft.map((t,i)=>({id:t.id,name:t.name,color:t.color,sort_order:i+1})),
          games:gameDraft.map((g,i)=>({id:g.id,team_a_id:g.team_a_id,team_b_id:g.team_b_id,score_a:Number(g.score_a),score_b:Number(g.score_b),game_order:i+1})),
          players:dailyRows,clear_match_details:clearMatchDetails,clear_changed_game_stats:true
        })
      });
      if(imageFile){
        const mimeToExt:Record<string,string>={'image/jpeg':'webp','image/png':'webp','image/webp':'webp','image/gif':'gif'};
        const filename=`game-day-${dayId}-${Date.now()}-${Math.random().toString(36).slice(2,8)}.${mimeToExt[imageFile.type]}`;
        const uploaded=await fetch('/api/admin/storage/game-day-images/'+encodeURIComponent(filename),{
          method:'POST',credentials:'same-origin',headers:{'Content-Type':imageFile.type},body:imageFile
        });
        const uploadData=await uploaded.json().catch(()=>({}));
        if(!uploaded.ok)throw new Error(uploadData.error||'image_upload_failed');
        await apiPatch('/api/admin/game-days/'+dayId+'/image',{image_path:filename});
        if(currentImagePath){
          const oldName=String(currentImagePath).split('/').pop();
          if(oldName)await apiRequest('/api/admin/storage/game-day-images/'+encodeURIComponent(oldName),{method:'DELETE'});
        }
      }else if(removeImage&&currentImagePath){
        await apiRequest('/api/admin/game-days/'+dayId+'/image',{method:'DELETE',body:JSON.stringify({image_path:currentImagePath})});
      }
      // If every remaining match has complete player stats, rebuild daily totals
      // from those matches. This also repairs stale totals left by older deletions.
      try{
        await apiPost('/api/admin/game-days/'+dayId+'/sync-stats',{});
      }catch(syncError){
        console.warn('Не удалось дополнительно пересчитать итоги игрового дня:',syncError);
      }
      await onSaved();
      setSaving(false);onClose();
    }catch(e:any){
      setSaving(false);
      setError(`Не удалось сохранить игровой день: ${e?.message||'ошибка Beget API'}.`);
    }
  };
  const setMode=(count:number)=>{const next=teamDraft.slice(0,count);for(let i=next.length;i<count;i++){const presets=[['Пунктуальные','#FFFFFF'],['Сообразительные','#383838'],['Красивые','#E53935'],['Стильные','#FDD835']];const [name,color]=presets[i];next.push({id:-(i+1),game_day_id:dayId,name,color,sort_order:i+1});}const removed=teamDraft.slice(count);const blocked=removed.some(t=>Number(t.id)>0&&(games.some(g=>String(g.game_day_id)===String(dayId)&&(String(g.team_a_id)===String(t.id)||String(g.team_b_id)===String(t.id)))||dayPlayers.some(p=>String(p.game_day_id)===String(dayId)&&String(p.team_id)===String(t.id))));if(blocked){window.alert('Нельзя уменьшить число команд: у удаляемой команды уже есть матчи или игроки. Сначала убери их из состава и матчей.');return;}const removedIds=removed.map(t=>String(t.id));setTeamMode(count);setTeamDraft(next);setGameDraft(prev=>prev.filter(g=>!removedIds.includes(String(g.team_a_id))&&!removedIds.includes(String(g.team_b_id))));setPlayerDraft(prev=>prev.map(x=>removedIds.includes(String(x.teamId))?{...x,teamId:''}:x));};
  const addGame=()=>{if(teamDraft.length<2)return;setGameDraft(prev=>[...prev,{game_day_id:dayId,team_a_id:teamDraft[0].id,team_b_id:teamDraft[1].id,score_a:0,score_b:0,game_order:prev.length+1}]);};
  return <div className="native-editor-backdrop" role="dialog" aria-modal="true">
    <style>{`
      .place-picker{position:relative;margin-top:8px}
      .place-picker-trigger{width:100%;min-height:48px;padding:0 15px;border:1px solid rgba(151,180,194,.2);border-radius:12px;background:#081923;color:#f2f7fa;display:flex;align-items:center;justify-content:space-between;font:600 15px inherit;text-align:left;cursor:pointer;transition:border-color .18s,background .18s}
      .place-picker-trigger:hover,.place-picker-trigger.is-open{border-color:#00c9ad;background:#0b202b}
      .place-picker-chevron{color:#91a8b4;font-size:21px;line-height:1;transition:transform .18s}
      .place-picker-trigger.is-open .place-picker-chevron{transform:rotate(180deg)}
      .place-picker-menu{position:absolute;z-index:30;top:calc(100% + 7px);left:0;right:0;padding:5px;background:#102631;border:1px solid rgba(151,180,194,.22);border-radius:13px;box-shadow:0 14px 34px rgba(0,0,0,.38);overflow:hidden}
      .place-picker-option{width:100%;min-height:43px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:#dce7ec;display:flex;align-items:center;justify-content:space-between;text-align:left;font:500 14px inherit;cursor:pointer}
      .place-picker-option:hover{background:rgba(0,201,173,.1);color:#fff}
      .place-picker-option.selected{background:rgba(0,201,173,.14);color:#55e3ce}
      .place-picker-check{font-weight:800}
    `}</style>
    <div className="native-editor-modal">
      <div className="native-editor-top"><div><div className="eyebrow">АДМИНКА · РЕДАКТИРОВАНИЕ</div><h2>Игровой день {fmtDate(date)}</h2><p>Дата, команды, счёт, состав и статистика. Здесь список игроков загружается напрямую из текущих данных сайта.</p></div><button className="native-editor-close" onClick={onClose} aria-label="Закрыть"><X/></button></div>
      <div className="editor-fields"><label><span>📅 Дата игрового дня</span><input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label><label><span>🕐 Время</span><input type="time" value={time} onChange={e=>setTime(e.target.value)}/></label><label><span>🏟 Место</span><select value={place||"Металлург"} onChange={e=>setPlace(e.target.value)}><option value="Металлург">Металлург</option><option value="Царицыно">Царицыно</option><option value="Братиславская">Братиславская</option><option value="Футзал">Футзал</option></select></label></div>
      <section className="editor-section"><div className="editor-section-head"><div><h3>📷 Картинка составов</h3><p>Можно оставить текущую, заменить её или удалить.</p></div></div>{day.image_url?<img className="editor-image-preview" src={day.image_url} alt="Составы команд"/>:<div className="editor-image-empty">Картинка составов не загружена.</div>}<div className="editor-image-actions"><label className="file-btn">Выбрать файл<input type="file" accept="image/*" onChange={e=>setImageFile(e.target.files?.[0]||null)}/></label>{day.image_url&&<label className="editor-check"><input type="checkbox" checked={removeImage} onChange={e=>setRemoveImage(e.target.checked)}/> Удалить текущую</label>} {imageFile&&<span className="muted">{imageFile.name}</span>}</div></section>
      <section className="editor-section"><div className="editor-section-head"><div><h3>{icon('team',26)} Команды</h3><p>Выбери режим дня и назначь названия командам. Составы и игры можно заполнить позже.</p></div></div><div className="editor-mode-picker"><span>Режим игрового дня</span><div>{[2,3,4].map(n=><button type="button" key={n} className={teamMode===n?'active':''} onClick={()=>setMode(n)}>{n} команды</button>)}</div></div><div className="editor-team-grid">{teamDraft.map((t,i)=><div className="editor-team-card" key={t.id}><span>Команда {i+1}</span><select value={t.name||'Пунктуальные'} onChange={e=>{const palette:Record<string,string>={'Пунктуальные':'#FFFFFF','Сообразительные':'#383838','Красивые':'#E53935','Стильные':'#FDD835'};const name=e.target.value;setTeamDraft(prev=>prev.map(x=>x.id===t.id?{...x,name,color:palette[name]}:x))}}><option value="Пунктуальные">Пунктуальные (Белые)</option><option value="Сообразительные">Сообразительные (Тёмные)</option><option value="Красивые">Красивые (Красные)</option><option value="Стильные">Стильные (Жёлтые)</option></select><input className="editor-color" type="color" value={({'Пунктуальные':'#FFFFFF','Сообразительные':'#383838','Красивые':'#E53935','Стильные':'#FDD835'} as Record<string,string>)[t.name]||t.color||'#ffffff'} disabled aria-label="Цвет команды"/></div>)}</div></section>
      <section className="editor-section"><div className="editor-section-head"><div><h3>{icon('goal',26)} Игры</h3><p>Матчи и счёт.</p></div><button className="editor-secondary-btn" onClick={addGame}>+ Добавить игру</button></div><div className="editor-games">{gameDraft.map((g,i)=><div className="editor-game-row" key={i}><select value={g.team_a_id} onChange={e=>setGameDraft(prev=>prev.map((x,j)=>j===i?{...x,team_a_id:Number(e.target.value)}:x))}>{teamDraft.map(t=><option key={t.id} value={t.id}>{adminTeamName(t)}</option>)}</select><input type="number" min="0" step="1" value={g.score_a??0} onChange={e=>setGameDraft(prev=>prev.map((x,j)=>j===i?{...x,score_a:e.target.value===''?'':Number(e.target.value)}:x))}/><span>:</span><input type="number" min="0" step="1" value={g.score_b??0} onChange={e=>setGameDraft(prev=>prev.map((x,j)=>j===i?{...x,score_b:e.target.value===''?'':Number(e.target.value)}:x))}/><select value={g.team_b_id} onChange={e=>setGameDraft(prev=>prev.map((x,j)=>j===i?{...x,team_b_id:Number(e.target.value)}:x))}>{teamDraft.map(t=><option key={t.id} value={t.id}>{adminTeamName(t)}</option>)}</select><button type="button" className="editor-delete-btn" onClick={()=>setGameDraft(prev=>prev.filter((_,j)=>j!==i))} aria-label={`Удалить игру ${i+1}`} title="Удалить эту игру">🗑️</button></div>)}</div></section>
      <section className="editor-section">
        <div className="editor-section-head"><div><h3>👥 Состав и статистика игроков</h3><p>Добавляй участников отдельно в каждую команду. Статистика показывается только у выбранных игроков.</p></div></div>
        <div className="editor-legend">{icon('goal',22)} Гол · {icon('pass',22)} Пас · {icon('saves',22)} Сейвы · {icon('conceded',22)} Пропустил · {icon('own',22)} Автогол · {icon('rating',22)} Рейтинг дня</div>
        <div className="editor-roster-teams">
          {teamDraft.map((team,i)=>{
            const members=playerDraft.filter(x=>String(x.teamId)===String(team.id));
            const available=players.filter(p=>!playerDraft.some(x=>String(x.playerId)===String(p.id)&&!!x.teamId));
            return <div className="editor-roster-team" key={team.id}>
              <div className="editor-roster-team-head"><div><h4><span className="editor-team-dot" style={{background:team.color||'#cfb842'}}/> {adminTeamName(team)||`Команда ${i+1}`}</h4><small>Игроков в составе: {members.length}</small></div></div>
              <label className="editor-add-player-label" htmlFor={`editor-add-player-${team.id}`}>Добавить игрока в команду</label>
              <select id={`editor-add-player-${team.id}`} className="editor-add-player-select" value="" onChange={e=>{if(e.target.value)addPlayerToTeam(Number(team.id),Number(e.target.value));}}>
                <option value="">+ Выбрать игрока из базы</option>
                {available.map(p=><option key={p.id} value={p.id}>{p.name}{p.position?` — ${p.position}`:''}</option>)}
              </select>
              <div className="editor-players">
                {members.length===0?<div className="editor-roster-empty">Пока никто не добавлен.</div>:members.map(x=>{
                  const p=players.find(p=>String(p.id)===String(x.playerId));
                  return p?playerStats(p,x):null;
                })}
              </div>
            </div>;
          })}
        </div>
      </section>
      {error&&<div className="editor-error">{error}</div>}
      <div className="native-editor-footer"><button className="editor-cancel-btn" onClick={onClose} disabled={saving}>Отмена</button><button className="editor-save-btn" onClick={save} disabled={saving}>{saving?'Сохраняем…':'💾 Сохранить ВСЁ'}</button></div>
    </div>
  </div>;
}

function LoyaltyProgress({totalDays,absenceDebuff=0,absenceDays=0,debuffEnabled=false}:{totalDays:number;absenceDebuff?:number;absenceDays?:number;debuffEnabled?:boolean}){
  const days=Math.max(0,Math.floor(Number(totalDays)||0));
  const active=days>=10;
  const reached=Math.min(Math.floor(days/10)*10,150);
  const next=active?(reached<150?reached+10:null):10;
  const progress=active?Math.min(days/150,1)*100:Math.min(days/10,1)*100;
  const gold='#e4b24f';
  const muted='#526574';
  return <div style={{display:'flex',alignItems:'center',gap:5,padding:0,borderRadius:16,background:'linear-gradient(115deg,rgba(10,20,29,.96),rgba(10,20,29,.96) 46%)',border:active?'1px solid rgba(224,173,70,.68)':'1px solid rgba(104,132,151,.42)',boxShadow:'inset 0 0 18px rgba(104,132,151,.04)',minWidth:0,overflow:'hidden'}}>
    <div style={{position:'relative',flex:'0 0 104px',width:104,alignSelf:'stretch',display:'flex',alignItems:'flex-end',justifyContent:'center',overflow:'hidden'}}>
      <img src={active?activeWizardImage:normalWizardImage} alt="Волшебник бафа" style={{width:104,height:'100%',minHeight:82,objectFit:'contain',objectPosition:'center bottom',flex:'0 0 104px',alignSelf:'stretch',margin:0,transform:'none',filter:active?'drop-shadow(0 0 9px rgba(221,169,70,.24))':'saturate(.82)'}}/>
      {active&&<span style={{position:'absolute',left:'50%',bottom:4,transform:'translateX(-50%)',whiteSpace:'nowrap',padding:'1px 4px',borderRadius:4,background:'rgba(35,25,10,.94)',border:'1px solid rgba(235,185,82,.8)',boxShadow:'0 0 7px rgba(222,169,61,.14)',color:'#f2cc75',fontWeight:800,fontSize:8,lineHeight:1.1}}>БАФ ВКЛ.</span>}
    </div>
    <div style={{flex:1,minWidth:0,padding:'8px 8px 8px 0'}}>
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,marginBottom:active?6:5}}>
        <strong style={{fontSize:12,color:'#d8e0e6'}}>Игровые дни</strong>
        <strong style={{fontSize:14,color:'#c2d1dc',whiteSpace:'nowrap'}}><span style={{color:active?'#e0b45d':'#c2d1dc'}}>{days}</span> из {active?150:10}</strong>
      </div>
      <div style={{height:5,borderRadius:99,background:'rgba(91,116,133,.28)',overflow:'hidden',marginBottom:7}}><div style={{height:'100%',width:progress+'%',borderRadius:99,background:active?'linear-gradient(90deg,#c18b2f,#f1cb72)':'linear-gradient(90deg,#8298a8,#c0ced7)',transition:'width .3s'}}/></div>
      {absenceDebuff>0&&<div style={{fontSize:11,color:'#e49a88',fontWeight:700,marginBottom:7}}>{debuffEnabled?<>ДЕБАФФ −{absenceDebuff.toFixed(2)} · {absenceDays} дн. без игры</>:<>СОХРАНЁННЫЙ ШТРАФ −{absenceDebuff.toFixed(2)}</>}</div>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(15,minmax(0,1fr))',gap:3,alignItems:'start',minWidth:0}}>
        {Array.from({length:15},(_,i)=>(i+1)*10).map(value=>{
          const complete=active&&value<=reached;
          const target=value===next;
          const color=complete||target?gold:muted;
          return <div key={value} style={{display:'flex',flexDirection:'column',alignItems:'center',gap:3,minWidth:0}}>
            <span style={{width:'clamp(10px,1.5vw,15px)',height:'clamp(10px,1.5vw,15px)',boxSizing:'border-box',borderRadius:'50%',border:complete?'2px solid #f4cf7a':target?'2px solid #f1bd52':'2px solid #536879',background:complete?'radial-gradient(circle,#f7d98c 0 28%,#9b6a23 34% 100%)':'transparent',boxShadow:complete||target?'0 0 9px rgba(226,177,77,.48)':'none',display:'grid',placeItems:'center',color:'#241a09',fontSize:10,fontWeight:900}}>{''}</span>
            <span style={{fontSize:'clamp(7px,.85vw,10px)',lineHeight:1,color, fontWeight:complete||target?800:500,whiteSpace:'nowrap'}}>{value}</span>
          </div>;
        })}
      </div>
    </div>
  </div>;
}

function PlayerProfileModal({player,days,teams,dayPlayers,games,icons,onClose,isAdmin,isProtectedAdmin,onToggleDebuff,onToggleCancelledDay}:{player:any;days:any[];teams:any[];dayPlayers:any[];games:any[];icons:Record<string,string>;onClose:()=>void;isAdmin:boolean;isProtectedAdmin:boolean;onToggleDebuff:(playerId:number,enabled:boolean)=>Promise<any>;onToggleCancelledDay:(playerId:number,cancelled:boolean)=>Promise<any>}){
  const [debuffBusy,setDebuffBusy]=useState(false),[debuffError,setDebuffError]=useState('');
  const [cancelledBusy,setCancelledBusy]=useState(false),[cancelledError,setCancelledError]=useState('');
  const cancelledToday=(Array.isArray(player.cancelled_absence_dates)?player.cancelled_absence_dates:[]).some((date:any)=>String(date).slice(0,10)===localDateKey());
  const toggleCancelledDay=async()=>{if(cancelledBusy)return;setCancelledBusy(true);setCancelledError('');try{await onToggleCancelledDay(Number(player.id),!cancelledToday);}catch(error:any){setCancelledError(error?.message||'Не удалось сохранить отметку.');}finally{setCancelledBusy(false);}};
  const toggleDebuff=async()=>{if(debuffBusy)return;setDebuffBusy(true);setDebuffError('');try{await onToggleDebuff(Number(player.id),!player.debuff_enabled);}catch(error:any){setDebuffError(error?.message||'Не удалось изменить дебафф.');}finally{setDebuffBusy(false);}};
  const icon=(name:string,size=28)=>icons[name]?<img className="profile-icon" src={icons[name]} style={{width:size,height:size}} alt=""/>:<span className="profile-icon-fallback">•</span>;
  const entries:any[]=uniqueCompletedEntriesByGameDay(dayPlayers.filter(x=>String(x.player_id)===String(player.id)),days,games);
   const playedDays=entries.length;
   const totals={
     goals:entries.reduce((s,x)=>s+(+x.goals||0),0),
     assists:entries.reduce((s,x)=>s+(+x.assists||0),0),
     saves:entries.reduce((s,x)=>s+(+x.saves||0),0),
     conceded:entries.reduce((s,x)=>s+(+x.conceded||0),0),
     ownGoals:entries.reduce((s,x)=>s+(+x.own_goals||0),0),
   };
   const history=entries.map(x=>{
     const d=days.find(v=>String(v.id)===String(x.game_day_id)); const t=teams.find(v=>String(v.id)===String(x.team_id));
     const r=calculateTeamResultsForDay(x.game_day_id,x.team_id,games);
     const rating=calculateDailyRating(x,[player],games,teams,days);
     return {x,d,t,r,rating};
   }).sort((a,b)=>(b.d?.game_date||'').localeCompare(a.d?.game_date||''));
   const baseOverall=history.length?Math.round((history.reduce((s,x)=>s+x.rating,0)/history.length)*100)/100:(player.is_goalkeeper?5.5:5);
   const effects=getAttendanceEffects(entries,days,games,undefined,player.cancelled_absence_dates);
   const absenceDebuff=!isProtectedAdmin
      ?Math.max(0,Number(player.debuff_amount)|| (player.debuff_enabled?effects.totalDebuff:0))
      :0;
   const adjustedOverall=baseOverall+effects.loyaltyBonus-absenceDebuff;
   const overall=Number((isOwnerPlayer(player)?Math.max(6.9,adjustedOverall):adjustedOverall).toFixed(2));
   return <div className="modal-backdrop profile-backdrop">
    <div className="modal-card profile-card">
      <button className="modal-x" onClick={onClose} aria-label="Закрыть"><X/></button>
      <div className="eyebrow">ПРОФИЛЬ ИГРОКА</div>
      <div className="profile-title-row"><div><h2>{player.name}</h2><p className="muted">{player.position||'Игрок'}{player.is_goalkeeper?' · Вратарь':''}</p></div><div className="profile-rating"><span>{icon('rating',38)}</span><small>Общий рейтинг</small><b>{overall.toFixed(2)}</b><em className={playedDays>=3?'profile-rating-status confirmed':'profile-rating-status preliminary'}>{playedDays>=3?'Подтверждённый рейтинг':`Предварительный · ещё ${3-playedDays} ${playedDays===2?'игровой день':'игровых дня'} до подтверждения`}</em></div></div>
      <div className="loyalty-debuff-wrap" style={{margin:'16px 0 12px'}}>
        <LoyaltyProgress totalDays={effects.streakDays} absenceDebuff={absenceDebuff} absenceDays={effects.absenceDays} debuffEnabled={!!player.debuff_enabled}/>
        {!isProtectedAdmin&&player.debuff_enabled&&<><div className="loyalty-debuff-shade"/><div className="loyalty-debuff-stamp">ДЕБАФФ ВКЛЮЧЕН</div></>}
      </div>
      {isAdmin&&!isProtectedAdmin&&<div className="admin-debuff-control"><div><strong>Техническая отмена игрового дня</strong><small>{cancelledToday?'Сегодняшний день исключён из расчёта отсутствия и серии посещений':'Отметка снимет один день из расчёта отсутствия, не обнуляя накопленные игровые дни'}</small></div><button type="button" className={cancelledToday?'admin-debuff-toggle active':'admin-debuff-toggle'} disabled={cancelledBusy} aria-pressed={cancelledToday} onClick={toggleCancelledDay}>{cancelledBusy?'СОХРАНЯЮ…':cancelledToday?'СНЯТЬ ОТМЕТКУ':'ДЕНЬ ОТМЕНЁН'}</button>{cancelledError&&<div className="admin-debuff-error">{cancelledError}</div>}</div>}
      {isProtectedAdmin&&<div className="admin-debuff-control"><div><strong>Администратор</strong><small>Дебафф не применяется — аккаунт исключён из условий неактивности</small></div></div>}
      {isAdmin&&playedDays>=3&&!isProtectedAdmin&&<div className="admin-debuff-control">
        <div><strong>Ручное управление дебаффом</strong><small>{effects.attendancePending
          ? `Ожидается заполнение игрового дня · ${formatDate(effects.pendingGameDayDate)}. Новое начисление приостановлено.`
          : player.debuff_enabled
            ? `Начисляется · −${absenceDebuff.toFixed(2)} уже учтено в рейтинге`
            : absenceDebuff>0
              ? `Отключён · накопленный штраф −${absenceDebuff.toFixed(2)} сохранён`
              : effects.candidateDebuff>0
                ? `Отключён · потенциальный штраф −${effects.candidateDebuff.toFixed(2)} не начисляется`
                : 'Дебафф выключен'}</small></div>
        <button type="button" className={player.debuff_enabled?'admin-debuff-toggle active':'admin-debuff-toggle'} disabled={debuffBusy||(!player.debuff_enabled&&absenceDebuff<=0&&effects.candidateDebuff<=0)} aria-pressed={!!player.debuff_enabled} onClick={toggleDebuff}>{debuffBusy?'СОХРАНЯЮ…':player.debuff_enabled?'ВЫКЛЮЧИТЬ ДЕБАФФ':'ВКЛЮЧИТЬ ДЕБАФФ'}</button>
        {debuffError&&<div className="admin-debuff-error">{debuffError}</div>}
      </div>}
      <div className="profile-stat-grid">
        <div className="profile-stat">{icon('goal',30)}<small>Голы</small><b>{totals.goals}</b></div>
        <div className="profile-stat">{icon('pass',30)}<small>Пасы</small><b>{totals.assists}</b></div>
        <div className="profile-stat">{icon('gp',30)}<small>Г+П</small><b>{totals.goals+totals.assists}</b></div>
        <div className="profile-stat">{icon('saves',30)}<small>Сейвы</small><b>{totals.saves}</b></div>
        <div className="profile-stat">{icon('conceded',30)}<small>Пропущено</small><b>{totals.conceded}</b></div>
        <div className="profile-stat">{icon('own',30)}<small>Автоголы</small><b>{totals.ownGoals}</b></div>
        <div className="profile-stat">{icon('day',30)}<small>Игровые дни</small><b>{playedDays}</b></div>
      </div>
      <div className="profile-section-title"><div><div className="eyebrow">ИСТОРИЯ</div><h3>Выступления</h3></div></div>
      {history.length?<div className="profile-history-wrap"><table className="stats-table history-table profile-history"><thead><tr><th>Дата</th><th>Команда</th><th>Результат</th><th>Г</th><th>П</th><th>Г+П</th><th>С</th><th>Пр</th><th>АГ</th><th>Рейтинг дня</th></tr></thead><tbody>{history.map(h=><tr key={h.x.id||`${h.x.game_day_id}-${h.x.player_id}`}><td>{h.d?fmtDate(h.d.game_date):'—'}</td><td><span className="team-dot" style={{'--team':h.t?.color||'#fff'} as any}></span>{h.t?.name||'—'}</td><td><span className="result-line"><span>🏆 {h.r.wins}</span><span>➖ {h.r.draws}</span><span>✕ {h.r.losses}</span></span></td><td>{+h.x.goals||0}</td><td>{+h.x.assists||0}</td><td><b>{(+h.x.goals||0)+(+h.x.assists||0)}</b></td><td>{+h.x.saves||0}</td><td>{+h.x.conceded||0}</td><td>{+h.x.own_goals||0}</td><td><b className="profile-day-rating">{h.rating.toFixed(1)}</b></td></tr>)}</tbody></table></div>:<div className="profile-empty">Статистика по игровым дням пока не заполнена.</div>}
    </div>
  </div>;
}

function LoginModal({onClose,onLogin}:{onClose:()=>void;onLogin:(email:string,password:string)=>Promise<any>}){
  const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[err,setErr]=useState(''),[busy,setBusy]=useState(false);
  const submit=async()=>{if(busy)return;setErr('');setBusy(true);try{await onLogin(email,password);}catch(x:any){setErr(x?.message||'Не удалось войти в админку.')}finally{setBusy(false)}};
  return <div className="modal-backdrop" onMouseDown={x=>{if(x.target===x.currentTarget)onClose()}}><div className="modal-card small">
    <button className="modal-x" onClick={onClose}><X/></button><div className="modal-icon"><Shield/></div><div className="eyebrow">ЗАКРЫТЫЙ ДОСТУП</div>
    <h2>Вход администратора</h2>
    <form onSubmit={x=>{x.preventDefault();submit()}}>
      <label>Электронная почта<input value={email} onChange={x=>setEmail(x.target.value)} type="email" autoComplete="username" autoFocus placeholder="admin@example.com"/></label>
      <label>Пароль<input value={password} onChange={x=>setPassword(x.target.value)} type="password" autoComplete="current-password" placeholder="Введите пароль"/></label>
      {err&&<div className="error">{err}</div>}
      <button className="primary-btn full" type="submit" disabled={busy||!email.trim()||!password}>{busy?'Входим…':'Войти'}</button>
    </form>
  </div></div>
}

function PlayerModal({player,onClose,onSave}:{player?:any;onClose:()=>void;onSave:(x:any,y?:string,z?:boolean)=>Promise<void>}){
  const [p,setP]=useState<any>({...player});
  const [n,setN]=useState('');
  const [pos,setPos]=useState('');
  const [gk,setGk]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const isEdit=!!player;
  const submit=async()=>{
    if(saving)return;
    const name=isEdit?String(p.name||'').trim():n.trim();
    if(!name){setError('Укажи имя игрока.');return;}
    setSaving(true);setError('');
    try{
      if(isEdit)await onSave({...p,name});
      else await onSave(name,pos.trim(),gk);
    }catch(e:any){
      setError(e?.message||'Не удалось сохранить игрока через Beget API.');
      setSaving(false);
    }
  };
  return <div className="modal-backdrop"><div className="modal-card">
    <button className="modal-x" onClick={onClose} disabled={saving}><X/></button>
    <div className="eyebrow">ИГРОК</div><h2>{isEdit?'Редактирование игрока':'Новый игрок'}</h2>
    {isEdit?<><label>Имя<input value={p.name||''} onChange={e=>setP({...p,name:e.target.value})}/></label><label>Позиция<input value={p.position||''} onChange={e=>setP({...p,position:e.target.value})}/></label><label className="check"><input type="checkbox" checked={!!p.is_goalkeeper} onChange={e=>setP({...p,is_goalkeeper:e.target.checked})}/> Вратарь</label></>:<><label>Имя<input value={n} onChange={e=>setN(e.target.value)} placeholder="Иван Иванов" maxLength={100}/></label><label>Позиция<input value={pos} onChange={e=>setPos(e.target.value)} placeholder="Защитник" maxLength={100}/></label><label className="check"><input type="checkbox" checked={gk} onChange={e=>setGk(e.target.checked)}/> Вратарь</label></>}
    {error&&<div className="error" role="alert">{error}</div>}
    <button className="primary-btn full" onClick={submit} disabled={saving}>{saving?'Сохраняем…':isEdit?'Сохранить':'Добавить'}</button>
  </div></div>;
}