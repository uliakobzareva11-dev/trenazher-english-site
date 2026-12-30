import {hashProgressKey,callProgress} from './progress-client.mjs';
import {validateEvent} from './progress-validation.mjs';

const topicKey = (set,name) => JSON.stringify([set,name]);
const exerciseKey = (set,name,source,text) => JSON.stringify([set,name,source,text]);
const clone = value => JSON.parse(JSON.stringify(value));

export async function buildProgressCatalog(sets,revise){
  const topics = new Map(), topicsById = new Map(), exercises = new Map(), exercisesById = new Map();
  for(const [set,s] of Object.entries(sets)){
    for(let bi=0;bi<s.blocks.length;bi++){
      const b=s.blocks[bi],key=topicKey(set,b.name);
      const t={id:await hashProgressKey(key),key,set,bi,name:b.name,title:s.title};
      topics.set(key,t);topicsById.set(t.id,t);
      for(const source of ['drill','revise']){
        const bank=source==='drill' ? b.drill : (revise[set+'|'+b.name] || []);
        for(const it of bank || []){
          const text=it.q || it.word;if(!text)continue;
          const key=exerciseKey(set,b.name,source,text);
          const e={id:await hashProgressKey(key),key,topicId:t.id,set,bi,name:b.name,source,text,q:it.q};
          exercises.set(key,e);exercisesById.set(e.id,e);
        }
      }
    }
  }
  return {topics,topicsById,exercises,exercisesById};
}

export function projectProgress(profile,catalog){
  const unavailable = () => {throw new Error('Для переноса прежних ошибок открой полный тренажёр по личной ссылке и повтори подключение.');};
  if(profile.review?.pending?.length)unavailable();
  const snapshot={topics:{},activity:{},reviews:{},passed:[]};
  for(const [day,value] of Object.entries(profile.activity || {})){
    if(/^\d{4}-\d{2}-\d{2}$/.test(day))snapshot.activity[day]={answers:value.answers,correct:value.correct};
  }
  for(const [key,value] of Object.entries(profile.passed || {})){
    if(!value)continue;
    const t=[...catalog.topics.values()].find(t=>t.set+'-'+t.bi===key);
    if(t)snapshot.passed.push(t.id);
  }
  for(const st of Object.values(profile.errors || {})){
    const t=catalog.topics.get(topicKey(st.set,st.name));if(!t)continue;
    const miss=(st.miss || []).flatMap(q=>{
      const e=catalog.exercises.get(exerciseKey(st.set,st.name,'drill',q)) || catalog.exercises.get(exerciseKey(st.set,st.name,'revise',q));
      if(!e)unavailable();
      return [e.id];
    });
    const entry={total:st.total,wrong:st.wrong,miss:[...new Set(miss)]};
    if(st.last && /^\d{2}\.\d{2}\.\d{4}$/.test(st.last))entry.lastDay=st.last.split('.').reverse().join('-');
    snapshot.topics[t.id]=entry;
  }
  for(const r of profile.review?.items || []){
    const e=catalog.exercises.get(r.id);if(!e)unavailable();
    snapshot.reviews[e.id]={topicId:e.topicId,due:r.due,stage:r.stage};
  }
  return snapshot;
}

export function restoreProgress(profile,state,catalog){
  const passed={},errors={},reviews=[];
  for(const id of state.passed){const t=catalog.topicsById.get(id);if(t)passed[t.set+'-'+t.bi]=true;}
  for(const [id,st] of Object.entries(state.topics)){
    const t=catalog.topicsById.get(id);if(!t)continue;
    errors[t.set+'-'+t.bi]={set:t.set,setTitle:t.title,name:t.name,total:st.total,wrong:st.wrong,
      last:st.lastDay ? st.lastDay.split('-').reverse().join('.') : '',
      miss:st.miss.flatMap(id=>{const e=catalog.exercisesById.get(id);return e?.q ? [e.q] : [];})};
  }
  for(const [id,r] of Object.entries(state.reviews)){
    const e=catalog.exercisesById.get(id);if(!e)continue;
    reviews.push({id:e.key,set:e.set,name:e.name,source:e.source,text:e.text,due:r.due,stage:r.stage});
  }
  // Unknown/locked exercises remain in the cached wire state for the full version.
  profile.passed=passed;profile.errors=errors;profile.review={items:reviews,pending:[]};profile.activity=clone(state.activity);
}

function wireEvent(event,catalog){
  if(event.kind==='seed')return {id:event.id,kind:'seed',day:event.day,snapshot:event.snapshot};
  if(event.kind==='correction')return {id:event.id,kind:'correction',day:event.day,targetId:event.targetId};
  if(event.kind==='reset')return {id:event.id,kind:'reset',day:event.day};
  const t=catalog.topics.get(event.topicKey);if(!t)throw new Error('Тема изменилась. Обнови тренажёр перед сохранением.');
  if(event.kind==='complete')return {id:event.id,kind:'complete',day:event.day,topicId:t.id};
  const e=catalog.exercises.get(event.exerciseKey);if(!e)throw new Error('Задание изменилось. Обнови тренажёр перед сохранением.');
  return {id:event.id,kind:'answer',day:event.day,topicId:t.id,exerciseId:e.id,correct:event.correct,mode:event.mode};
}

export class ProgressSync {
  constructor({api,sets,revise,persist,changed,today}){
    this.api=api;this.persist=persist;this.changed=changed;this.today=today;
    this.catalog=buildProgressCatalog(sets,revise);this.busy=new WeakMap();
  }
  async connect(profile,inviteCode){
    if(profile.sync)throw new Error('Этот профиль уже подключён.');
    if(!/^[A-Za-z0-9_-]{43}$/.test(inviteCode))throw new Error('Нужен одноразовый код репетитора, а не имя или ссылка.');
    const catalog=await this.catalog;
    const seed={id:crypto.randomUUID(),kind:'seed',day:this.today(),snapshot:projectProgress(profile,catalog)};
    try{validateEvent(seed);}catch{throw new Error('Локальные результаты имеют неверный формат. Подключение не выполнено.');}
    const result=await callProgress(this.api,'/v1/connect',{body:{inviteCode}});
    // Include answers made while the invitation request was in flight.
    seed.snapshot=projectProgress(profile,catalog);seed.day=this.today();
    try{validateEvent(seed);}catch{throw new Error('Формат результатов изменился во время подключения. Обратитесь к репетитору.');}
    const original=clone({passed:profile.passed,errors:profile.errors,review:profile.review,activity:profile.activity});
    profile.sync={learnerId:result.learnerId,token:result.deviceToken,pending:[],revision:result.revision,
      remote:result.state,original,status:'saving',error:''};
    if(result.revision===0){
      profile.sync.pending.push(seed);
    }else{
      restoreProgress(profile,result.state,catalog);
    }
    this.persist();this.changed(profile);
    return this.flush(profile);
  }
  flush(profile){
    if(this.busy.has(profile))return this.busy.get(profile);
    const promise=this.performFlush(profile).finally(()=>this.busy.delete(profile));
    this.busy.set(profile,promise);return promise;
  }
  async performFlush(profile){
    const sync=profile.sync;if(!sync)return false;
    sync.status='saving';sync.error='';this.changed(profile);
    try{
      const catalog=await this.catalog;
      let result;
      do{
        const batch=sync.pending[0]?.kind==='seed' ? sync.pending.slice(0,1) : sync.pending.slice(0,100);
        const events=batch.map(e=>wireEvent(e,catalog));
        for(const event of events){try{validateEvent(event);}catch{throw new Error('Не удалось передать результаты: неверный локальный формат.');}}
        result=batch.length ? await callProgress(this.api,'/v1/events',{token:sync.token,body:{events}})
          : await callProgress(this.api,'/v1/progress',{token:sync.token});
        if(profile.sync!==sync)return false;
        const ids=new Set(batch.map(e=>e.id));sync.pending=sync.pending.filter(e=>!ids.has(e.id));
        sync.remote=result.state;sync.revision=result.revision;this.persist();
      }while(sync.pending.length);
      restoreProgress(profile,result.state,catalog);
      sync.status='saved';sync.error='';delete sync.errorStatus;this.persist();this.changed(profile);return true;
    }catch(error){
      if(profile.sync!==sync)return false;
      sync.status='error';sync.error=error instanceof Error ? error.message : 'Не удалось сохранить результаты.';
      sync.errorStatus=error.status;
      this.persist();this.changed(profile);return false;
    }
  }
  async resolveInitialConflict(profile){
    const sync=profile.sync;
    if(!sync || sync.errorStatus!==409 || sync.pending[0]?.kind!=='seed')throw new Error('Конфликт переноса не найден.');
    if(this.busy.has(profile))await this.busy.get(profile);
    const result=await callProgress(this.api,'/v1/progress',{token:sync.token});
    if(!result.revision)throw new Error('На сервере ещё нет результатов для загрузки.');
    // Keep the original local copy; replace only the competing first import.
    sync.pending=sync.pending.filter(event=>event.kind!=='seed');
    this.persist();return this.flush(profile);
  }
  async disconnect(profile){
    const sync=profile.sync;if(!sync)return;
    if(sync.pending.length)throw new Error('Сначала сохрани оставшиеся результаты на сервере.');
    if(this.busy.has(profile))await this.busy.get(profile);
    await callProgress(this.api,'/v1/device',{token:sync.token,method:'DELETE'});
    if(profile.sync===sync){delete profile.sync;this.persist();this.changed(profile);}
  }
}
