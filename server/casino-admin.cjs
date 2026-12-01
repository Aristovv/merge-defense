'use strict';
// Casino City administrator endpoints. Never trust a client-side admin flag.
function registerCasinoAdmin(app,pool,requireAuth){
 const ADMIN_ID=process.env.CASINO_ADMIN_VK_ID||'523218982';
 function guard(req,res,next){res.set('Cache-Control','no-store');requireAuth(req,res,()=>req.playerId==='vk:'+ADMIN_ID?next():res.status(403).json({error:'ADMIN_ONLY'}))}
 app.get('/api/casino/admin/players',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const search=String(req.query.q||'').trim().slice(0,64);
  try{
   const {rows}=await pool.query(`SELECT vk_id::text AS vk_id,display_name,score::text AS score,level,plays::text AS plays,wins::text AS wins,updated_at
     FROM public.casino_city_players WHERE ($1='' OR vk_id::text=$1 OR display_name ILIKE '%'||$1||'%')
     ORDER BY score DESC LIMIT 100`,[search]);
   res.set('Cache-Control','no-store');res.json({players:rows,admin:true,scope:'casino_ranking_only'});
  }catch(e){console.error('casino admin read',e.code||e.message);res.status(503).json({error:'ADMIN_READ_UNAVAILABLE'})}
 });


 // Server-authoritative catalog. Admin grants never initiate or simulate a payment.
 const DONATION_PACKS=Object.freeze({
  chips800:{chips:800},chips5000:{chips:5000},chips10000:{chips:10000},chips50000:{chips:50000},chips500000:{chips:500000},
  coins800:{coins:800},coins5000:{coins:5000},coins10000:{coins:10000},coins50000:{coins:50000},coins500000:{coins:500000},
  starter:{coins:2500,chips:1000,nick:'nick-neon-blue',frame:'frame-neon',title:'Стильный игрок',background:'night',effect:'',boost:0},
  royal:{coins:7500,chips:3000,nick:'nick-legend',frame:'frame-royal',title:'Король города',background:'gold',effect:'gold',boost:5},
  galaxy:{coins:15000,chips:6000,nick:'nick-galaxy',frame:'frame-diamond',title:'Повелитель галактики',background:'galaxy',effect:'stars',boost:8,vipBadge:true},
  ultimate:{coins:30000,chips:12000,nick:'nick-rainbow',frame:'frame-rainbow',title:'Легенда Lucky City',background:'animated',effect:'fireworks',boost:10,vipBadge:true,theme:'ultimate'}
 });
 const DONATION_ITEMS=Object.freeze({
  season:['world-1'],outfit:["season-citizen","season-legend","galaxy-supreme","obsidian-crown","inferno-elite","crystal-monarch","lucky-city-vip"],character:["cap-vip","beanie-stars","bucket-holo","kitty-pink","crown-royal","jacket-neon-vip","hoodie-lunar","jacket-phoenix","coat-royal-vip","pants-vip","cargo-neon-vip","pants-royal-vip","pants-galaxy","shoes-vip","shoes-sakura","shoes-starlight","shoes-phoenix","glasses-vip","phones-holo","chain-royal-vip","glasses-phoenix","kitty","crown","cowboy","goldcoat","royalpants","goldboots","chain"],permit:['clan_build_permit'],boost:['5','8','10'],
  nick:['nick-white','nick-red','nick-blue','nick-green','nick-purple','nick-gold','nick-neon-blue','nick-neon-pink','nick-fire','nick-legend','nick-galaxy','nick-rainbow'],
  frame:['frame-silver','frame-blue','frame-purple','frame-gold','frame-emerald','frame-neon','frame-fire','frame-rainbow','frame-diamond','frame-royal'],
  title:['Стильный игрок','Король города','Повелитель галактики','Легенда Lucky City'],
  background:['night','gold','galaxy','animated'],effect:['gold','stars','fireworks'],theme:['ultimate'],badge:['vip']
 });
 app.post('/api/casino/admin/donation',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const {vkId,kind,id,mode='grant',requestId}=req.body||{};
  if(!/^[1-9][0-9]{0,18}$/.test(String(vkId||''))||!['pack','item'].includes(kind)||
    !['grant','revoke'].includes(mode)||typeof id!=='string'||id.length>80||
    !/^[a-zA-Z0-9_-]{12,80}$/.test(String(requestId||''))||
    (kind==='pack'&&(!Object.prototype.hasOwnProperty.call(DONATION_PACKS,id)||mode!=='grant'))||
    (kind==='item'&&(!Object.prototype.hasOwnProperty.call(DONATION_ITEMS,id.split(':')[0])||!DONATION_ITEMS[id.split(':')[0]].includes(id.slice(id.indexOf(':')+1)))))
   return res.status(400).json({error:'INVALID_DONATION'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_donation_actions(
    request_id TEXT PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    payload JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['casino-admin-donation:'+requestId]);
   const previous=await client.query('SELECT payload,target_vk_id::text AS target FROM public.casino_city_donation_actions WHERE request_id=$1',[requestId]);
   if(previous.rowCount){
    const prior=previous.rows[0];
    if(prior.target!==String(vkId)||prior.payload?.kind!==kind||prior.payload?.id!==id||prior.payload?.mode!==mode){await client.query('ROLLBACK');return res.status(409).json({error:'REQUEST_ID_REUSED'})}
    await client.query('COMMIT');return res.json({ok:true,alreadyProcessed:true,vkId,kind,id,mode});
   }
   const q=await client.query('SELECT save FROM public.casino_city_saves WHERE vk_id=$1 FOR UPDATE',[vkId]);
   if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'CLOUD_SAVE_NOT_FOUND'})}
   const save=q.rows[0].save;if(save.pendingMiniRound){await client.query('ROLLBACK');return res.status(409).json({error:'ROUND_PENDING'});}const inventory=save.donationInventory&&typeof save.donationInventory==='object'?save.donationInventory:{};
   const ensure=(key)=>{if(!Array.isArray(inventory[key]))inventory[key]=[]};
   const add=(key,value)=>{ensure(key);if(value&&!inventory[key].includes(value))inventory[key].push(value)};
   const remove=(key,value)=>{ensure(key);inventory[key]=inventory[key].filter(x=>x!==value)};
   if(kind==='pack'){
    const pack=DONATION_PACKS[id];
    for(const key of ['chips','coins'])if(pack[key]){
     if(!Number.isSafeInteger(save[key])||save[key]<0||save[key]+pack[key]>Number.MAX_SAFE_INTEGER)throw Error('BALANCE_OVERFLOW');
     save[key]+=pack[key];
    }
    for(const key of ['nick','frame','title','background','effect','theme'])if(pack[key])add(key+'s',pack[key]);
    if(pack.vipBadge)add('badges','vip');
    save.donationEquipped={...(save.donationEquipped||{}),...Object.fromEntries(['nick','frame','title','background','effect','theme'].filter(key=>pack[key]).map(key=>[key,pack[key]])),...(pack.vipBadge?{badge:'vip'}:{})};
    if(pack.boost){
     const now=Date.now(),expires=now+7*86400000;
     Object.assign(save,require('./casino-authoritative-economy.cjs').collectIncome(save,now,true).save);
     const old=save.donationIncomeBoost||{};
     save.donationIncomeBoost={percent:old.until>now?Math.max(Number(old.percent)||0,pack.boost):pack.boost,from:now,until:expires};
    }
   }else if(id==='season:world-1'){
    require('./casino-season-pass.cjs').premium(save,mode==='grant');
   }else if(id.startsWith('permit:')){
    await client.query('CREATE TABLE IF NOT EXISTS lucky_clan_permits(vk_id BIGINT PRIMARY KEY,balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0))');
    if(mode==='grant')await client.query('INSERT INTO lucky_clan_permits(vk_id,balance) VALUES($1,1) ON CONFLICT(vk_id) DO UPDATE SET balance=lucky_clan_permits.balance+1',[vkId]);
    else await client.query('UPDATE lucky_clan_permits SET balance=GREATEST(0,balance-1) WHERE vk_id=$1',[vkId]);
   }else if(id.startsWith('boost:')){
    if(mode==='grant'){const now=Date.now();Object.assign(save,require('./casino-authoritative-economy.cjs').collectIncome(save,now,true).save);const old=save.donationIncomeBoost||{};save.donationIncomeBoost={percent:old.until>now?Math.max(Number(old.percent)||0,Number(id.slice(6))):Number(id.slice(6)),from:now,until:now+7*86400000};}
    else{Object.assign(save,require('./casino-authoritative-economy.cjs').collectIncome(save,Date.now(),true).save);delete save.donationIncomeBoost;}
   }else if(id.startsWith('outfit:')||id.startsWith('character:')){
    const outfit=id.startsWith('outfit:'),value=id.slice(id.indexOf(':')+1),c=save.character33&&typeof save.character33==='object'?save.character33:{};
    const key=outfit?'ownedOutfits':'owned';if(!Array.isArray(c[key]))c[key]=[];
    if(mode==='grant'){if(!c[key].includes(value))c[key].push(value);if(outfit){c.activeOutfit=value;c.outfitMigrated56=true;}}
    else{c[key]=c[key].filter(x=>x!==value);if(outfit&&c.activeOutfit===value)c.activeOutfit='base';if(!outfit&&c.equipped)for(const k of Object.keys(c.equipped))if(c.equipped[k]===value)delete c.equipped[k];}
    save.character33=c;
   }else{
    const split=id.indexOf(':'),type=id.slice(0,split),value=id.slice(split+1),key=type==='badge'?'badges':type+'s';
    save.donationEquipped={...(save.donationEquipped||{})};
    if(mode==='grant'){
     add(key,value);
     // A granted single cosmetic becomes visible immediately, not just owned.
     save.donationEquipped[type]=value;
    }else{
     remove(key,value);
     if(save.donationEquipped[type]===value){
      const left=inventory[key]||[];
      if(left.length)save.donationEquipped[type]=left[left.length-1];
      else delete save.donationEquipped[type];
     }
    }
   }
   save.donationInventory=inventory;save.resetEpoch=Math.max(0,Number(save.resetEpoch)||0)+1;save.stamp=Date.now();
   await client.query('UPDATE public.casino_city_saves SET save=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE vk_id=$1',[vkId,JSON.stringify(save)]);
   await client.query('INSERT INTO public.casino_city_donation_actions(request_id,admin_vk_id,target_vk_id,payload) VALUES($1,$2,$3,$4::jsonb)',[requestId,ADMIN_ID,vkId,JSON.stringify({kind,id,mode})]);
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(
    id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$2,$3,$4::jsonb)',[ADMIN_ID,vkId,'donation',JSON.stringify({kind,id,mode,requestId})]);
   await client.query('COMMIT');res.set('Cache-Control','no-store');res.json({ok:true,vkId,kind,id,mode});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino donation failed',e.code||e.message);res.status(503).json({error:'DONATION_UNAVAILABLE'})}
  finally{client?.release()}
 });


 // Reconcile an earlier successful grant without paying out the bundle a second time.
 app.post('/api/casino/admin/donation-refresh',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const vkId=String(req.body?.vkId||'').trim();
  if(!/^[1-9][0-9]{0,18}$/.test(vkId))return res.status(400).json({error:'INVALID_VK_ID'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   const q=await client.query('SELECT save FROM public.casino_city_saves WHERE vk_id=$1 FOR UPDATE',[vkId]);
   if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'CLOUD_SAVE_NOT_FOUND'})}
   const save=q.rows[0].save;
   if(!save.donationInventory||typeof save.donationInventory!=='object'){await client.query('ROLLBACK');return res.status(409).json({error:'NO_DONATION_TO_REFRESH'})}
   // Recover verified cosmetic ownership from successful historical admin actions.
   // This operation NEVER repeats the currency, VIP, or income-boost rewards.
   const actionTable=await client.query("SELECT to_regclass('public.casino_city_donation_actions') AS name");
   if(actionTable.rows[0]?.name){
    const history=await client.query(
     'SELECT payload FROM public.casino_city_donation_actions WHERE target_vk_id=$1 ORDER BY created_at ASC,request_id ASC',
     [vkId]
    );
    const inv=save.donationInventory;
    const addItem=(key,value)=>{if(!value)return;if(!Array.isArray(inv[key]))inv[key]=[];if(!inv[key].includes(value))inv[key].push(value)};
    const removeItem=(key,value)=>{if(Array.isArray(inv[key]))inv[key]=inv[key].filter(x=>x!==value)};
    for(const row of history.rows){
     const action=row.payload||{};
     if(action.kind==='pack'&&action.mode==='grant'&&DONATION_PACKS[action.id]){
      const pack=DONATION_PACKS[action.id];
      for(const type of ['nick','frame','title','background','effect','theme'])addItem(type+'s',pack[type]);
      if(pack.vipBadge)addItem('badges','vip');
     }else if(action.kind==='item'&&typeof action.id==='string'){
      const colon=action.id.indexOf(':'),type=action.id.slice(0,colon),value=action.id.slice(colon+1);
      if(colon<1||!DONATION_ITEMS[type]?.includes(value)||['outfit','character','permit','boost','season'].includes(type))continue;
      const key=type==='badge'?'badges':type+'s';
      if(action.mode==='grant')addItem(key,value);
      if(action.mode==='revoke')removeItem(key,value);
     }
    }
   }
   const inv=save.donationInventory||{};
   const existing=save.donationEquipped&&typeof save.donationEquipped==='object'?save.donationEquipped:{};
   const equipped={...existing};
   for(const [type,key] of [['nick','nicks'],['frame','frames'],['title','titles'],['background','backgrounds'],['effect','effects'],['theme','themes'],['badge','badges']]){
    const items=Array.isArray(inv[key])?inv[key]:[];
    if(items.length&&(!equipped[type]||!items.includes(equipped[type])))equipped[type]=items[items.length-1];
    if(!items.length&&equipped[type])delete equipped[type];
   }
   save.donationEquipped=equipped;
   save.resetEpoch=Math.max(0,Number(save.resetEpoch)||0)+1;
   save.stamp=Date.now();
   await client.query('UPDATE public.casino_city_saves SET save=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE vk_id=$1',[vkId,JSON.stringify(save)]);
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$2,$3,$4::jsonb)',[ADMIN_ID,vkId,'donation_refresh',JSON.stringify({resetEpoch:save.resetEpoch})]);
   await client.query('COMMIT');res.set('Cache-Control','no-store');res.json({ok:true,vkId,resetEpoch:save.resetEpoch});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino donation refresh failed',e.code||e.message);res.status(503).json({error:'DONATION_REFRESH_UNAVAILABLE'})}
  finally{client?.release()}
 });

 // Modify cloud saves only. Players without a cloud save are not eligible.
 // The revision increment prevents stale clients from overwriting an admin change.
 app.post('/api/casino/admin/grant',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const vkId=String(req.body?.vkId||'');
  const field=req.body?.field;
  const amount=req.body?.amount;
  if(!/^[1-9][0-9]{0,18}$/.test(vkId)||!['chips','coins','vip','xp'].includes(field)||
     !Number.isSafeInteger(amount)||amount<1||amount>1000000000)
   return res.status(400).json({error:'INVALID_GRANT'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   const q=await client.query('SELECT save,revision FROM public.casino_city_saves WHERE vk_id=$1 FOR UPDATE',[vkId]);
   if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'CLOUD_SAVE_NOT_FOUND'})}
   const save=q.rows[0].save;
   if(!Number.isSafeInteger(save[field])||save[field]<0||save[field]+amount>Number.MAX_SAFE_INTEGER){
    await client.query('ROLLBACK');return res.status(409).json({error:'INVALID_CURRENT_BALANCE'});
   }
   save[field]+=amount;
   await client.query('UPDATE public.casino_city_saves SET save=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE vk_id=$1',[vkId,JSON.stringify(save)]);
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(
    id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$2,$3,$4::jsonb)',[ADMIN_ID,vkId,'grant',JSON.stringify({field,amount})]);
   await client.query('COMMIT');res.json({ok:true,vkId,field,amount});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino grant failed',e.code||e.message);res.status(503).json({error:'GRANT_UNAVAILABLE'})}
  finally{client?.release()}
 });
 // Administrator-only reversible resource and building adjustments.
 app.post('/api/casino/admin/adjust',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const {vkId,field,mode,amount,buildingIndex}=req.body||{};
  const scalar={chips:1e12,coins:1e12,vip:1e9,xp:1e12,level:10000,plays:1e9,wins:1e9,best:1e12,earned:1e12};
  if(!/^[1-9][0-9]{0,18}$/.test(String(vkId||''))||
   !Object.prototype.hasOwnProperty.call(scalar,field)&&field!=='building'||
   !['add','remove','set'].includes(mode)||!Number.isSafeInteger(amount)||amount<0||amount>1e9||
   (field==='building'&&(!Number.isInteger(buildingIndex)||buildingIndex<0||buildingIndex>13)))
   return res.status(400).json({error:'INVALID_ADJUSTMENT'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   const q=await client.query('SELECT save FROM public.casino_city_saves WHERE vk_id=$1 FOR UPDATE',[vkId]);
   if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'CLOUD_SAVE_NOT_FOUND'})}
   const save=q.rows[0].save;
   const current=field==='building'?save.buildings?.[buildingIndex]:save[field];
   const cap=field==='building'?1000:scalar[field];
   if(!Number.isSafeInteger(current)||current<0){await client.query('ROLLBACK');return res.status(409).json({error:'INVALID_CURRENT_VALUE'})}
   const raw=mode==='set'?amount:mode==='add'?current+amount:current-amount;
   const min=field==='level'?1:field==='building'&&buildingIndex===0?1:0;
   const next=Math.max(min,Math.min(cap,raw));
   if(field==='building')save.buildings[buildingIndex]=next;else save[field]=next;
   // Invalidate stale device saves, as with player resets.
   save.resetEpoch=Math.max(0,Number(save.resetEpoch)||0)+1;
   save.stamp=Date.now();
   await client.query('UPDATE public.casino_city_saves SET save=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE vk_id=$1',[vkId,JSON.stringify(save)]);
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$2,$3,$4::jsonb)',
    [ADMIN_ID,vkId,'adjust',JSON.stringify({field,buildingIndex:field==='building'?buildingIndex:null,mode,amount,before:current,after:next})]);
   await client.query('COMMIT');res.set('Cache-Control','no-store');res.json({ok:true,vkId,field,mode,before:current,after:next});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino adjust failed',e.code||e.message);res.status(503).json({error:'ADJUST_UNAVAILABLE'})}
  finally{client?.release()}
 });
 app.get('/api/casino/admin/audit',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  try{
   await pool.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(
    id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   const vkId=String(req.query.vkId||'').trim();if(vkId&&!/^[1-9][0-9]{0,18}$/.test(vkId))return res.status(400).json({error:'INVALID_VK_ID'});
   const {rows}=await pool.query('SELECT id,target_vk_id::text AS vk_id,action,details,created_at FROM public.casino_city_admin_audit WHERE ($1=\'\' OR target_vk_id::text=$1) ORDER BY id DESC LIMIT 30',[vkId]);
   res.set('Cache-Control','no-store');res.json({entries:rows});
  }catch(e){console.error('casino audit read',e.code||e.message);res.status(503).json({error:'AUDIT_UNAVAILABLE'})}
 });
 app.get('/api/casino/admin/player',guard,async(req,res)=>{
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const vkId=String(req.query.vkId||'').trim();
  if(!/^[1-9][0-9]{0,18}$/.test(vkId))return res.status(400).json({error:'INVALID_VK_ID'});
  try{
   const [cloud,rank]=await Promise.all([
    pool.query('SELECT save,revision::text AS revision,updated_at FROM public.casino_city_saves WHERE vk_id=$1',[vkId]),
    pool.query('SELECT display_name,score::text AS score,level,plays::text AS plays,wins::text AS wins FROM public.casino_city_players WHERE vk_id=$1',[vkId])
   ]);
   const c=cloud.rows[0],p=rank.rows[0],v=c?.save;
   const permitTable=await pool.query("SELECT to_regclass('lucky_clan_permits') AS name");
   const permits=permitTable.rows[0]?.name?Number((await pool.query('SELECT balance FROM lucky_clan_permits WHERE vk_id=$1',[vkId])).rows[0]?.balance||0):0;
   res.set('Cache-Control','no-store');
   res.json({vkId,cloud:c?{revision:Number(c.revision),updatedAt:c.updated_at,chips:v.chips,coins:v.coins,vip:v.vip,xp:v.xp,level:v.level,plays:v.plays,wins:v.wins,buildings:v.buildings,stamp:v.stamp,donationInventory:v.donationInventory||{},donationEquipped:v.donationEquipped||{},donationIncomeBoost:v.donationIncomeBoost||null,seasonPass40:v.seasonPass40||null,ownedOutfits:Array.isArray(v.character33?.ownedOutfits)?v.character33.ownedOutfits:[],ownedCharacterItems:Array.isArray(v.character33?.owned)?v.character33.owned:[],clanPermits:permits}:null,ranking:p||null,reset:{available:false,reason:'RESET_DISABLED_PENDING_SAFE_RECONCILIATION'}});
  }catch(e){console.error('casino admin player',e.code||e.message);res.status(503).json({error:'PLAYER_READ_UNAVAILABLE'})}
 });
 // Reset only one player's cloud game progress. The reset epoch prevents older
 // device saves from silently restoring the previous cloud progress.
 app.post('/api/casino/admin/reset-player',guard,async(req,res)=>{
  // Disabled while loss-proof cloud migrations and offsite backups are being verified.
  // Read-only admin inspection, grants and non-destructive management remain available.
  return res.status(403).json({error:'PROGRESS_RESET_DISABLED_FOR_DATA_SAFETY'});
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  const vkId=String(req.body?.vkId||'').trim();
  const confirmation=String(req.body?.confirmation||'');
  if(!/^[1-9][0-9]{0,18}$/.test(vkId)||confirmation!=='RESET '+vkId)
   return res.status(400).json({error:'RESET_CONFIRMATION_REQUIRED'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   const q=await client.query('SELECT save,revision FROM public.casino_city_saves WHERE vk_id=$1 FOR UPDATE',[vkId]);
   if(!q.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'CLOUD_SAVE_NOT_FOUND'})}
   const previous=q.rows[0].save;
   const epoch=Math.max(0,Number(previous.resetEpoch)||0)+1;
   const now=Date.now();
   const fresh={coins:2500,chips:1200,vip:0,level:1,xp:0,buildings:[1,0,0,0,0,0,0,0,0,0,0,0,0,0],plays:0,wins:0,best:0,earned:0,collect:[],quests:[],lastGift:'',stamp:now,lastIncome:now,resetEpoch:epoch};
   await client.query('UPDATE public.casino_city_saves SET save=$2::jsonb,revision=revision+1,updated_at=NOW() WHERE vk_id=$1',[vkId,JSON.stringify(fresh)]);
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(
    id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$2,$3,$4::jsonb)',[ADMIN_ID,vkId,'reset_cloud_progress',JSON.stringify({resetEpoch:epoch,previousRevision:Number(q.rows[0].revision)})]);
   await client.query('COMMIT');
   res.set('Cache-Control','no-store');res.json({ok:true,vkId,resetEpoch:epoch,scope:'cloud_game_progress_only'});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino reset failed',e.code||e.message);res.status(503).json({error:'RESET_UNAVAILABLE'})}
  finally{client?.release()}
 });
 // Bulk reset: a single DB transaction resets cloud saves and competitive tables.
 // No action happens until the administrator explicitly confirms in the UI.
 app.post('/api/casino/admin/reset-all',guard,async(req,res)=>{
  // Disabled while loss-proof cloud migrations and offsite backups are being verified.
  // Read-only admin inspection, grants and non-destructive management remain available.
  return res.status(403).json({error:'PROGRESS_RESET_DISABLED_FOR_DATA_SAFETY'});
  if(!pool)return res.status(503).json({error:'DATABASE_UNAVAILABLE'});
  if(req.body?.confirmation!=='RESET ALL CASINO CITY'||req.body?.acknowledge!==true)
   return res.status(400).json({error:'BULK_RESET_CONFIRMATION_REQUIRED'});
  let client;
  try{
   client=await pool.connect();await client.query('BEGIN');
   // Serialize bulk resets and prevent simultaneous reset requests.
   await client.query('SELECT pg_advisory_xact_lock(54893392)');
   await client.query(`CREATE TABLE IF NOT EXISTS public.casino_city_admin_audit(
    id BIGSERIAL PRIMARY KEY,admin_vk_id BIGINT NOT NULL,target_vk_id BIGINT NOT NULL,
    action TEXT NOT NULL,details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
   const saves=await client.query(`UPDATE public.casino_city_saves
    SET save=jsonb_build_object(
     'coins',2500,'chips',1200,'vip',0,'level',1,'xp',0,
     'buildings',jsonb_build_array(1,0,0,0,0,0,0,0,0,0,0,0,0,0),
     'plays',0,'wins',0,'best',0,'earned',0,'collect',jsonb_build_array(),
     'quests',jsonb_build_array(),'lastGift','',
     'stamp',(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint,
     'lastIncome',(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint,
     'resetEpoch',COALESCE(CASE WHEN (save->>'resetEpoch') ~ '^[0-9]{1,12}$'
       THEN (save->>'resetEpoch')::bigint ELSE 0 END,0)+1),
    revision=revision+1,updated_at=NOW()`);
   const ranking=await client.query('UPDATE public.casino_city_players SET score=0,level=1,plays=0,wins=0,updated_at=NOW()');
   const tournaments=await client.query('DELETE FROM public.casino_city_tournaments');
   await client.query('INSERT INTO public.casino_city_admin_audit(admin_vk_id,target_vk_id,action,details) VALUES($1,$1,$2,$3::jsonb)',
    [ADMIN_ID,'reset_all',JSON.stringify({saves:saves.rowCount,ranking:ranking.rowCount,tournaments:tournaments.rowCount})]);
   await client.query('COMMIT');
   res.set('Cache-Control','no-store');res.json({ok:true,saves:saves.rowCount,ranking:ranking.rowCount,tournaments:tournaments.rowCount});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('casino bulk reset failed',e.code||e.message);res.status(503).json({error:'BULK_RESET_UNAVAILABLE'})}
  finally{client?.release()}
 });

}
module.exports={registerCasinoAdmin};
