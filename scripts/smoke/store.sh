#!/usr/bin/env bash
# Store screenshots: six months of cycles (27–31 days) logged, today on cycle day 12.
# Today, the calendar, insights, logging a day, the data controls and the lock screen.
PKG=com.anuragstpl.kept
source "$(dirname "$0")/${SMOKE_HEAD:-head.sh}"
source "$(dirname "$0")/${STORE_HEAD:-store-head.sh}"
store_setup
W='const w=ms=>new Promise(r=>setTimeout(r,ms)); const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; const add=(d,n)=>{const x=new Date(d); x.setDate(x.getDate()+n); return x;};'
js "(async()=>{$W const inv=window.__TAURI_INTERNALS__.invoke; const t=new Date(); t.setHours(12,0,0,0); const now=iso(t); await inv('onboard',{now, answers:{lastStart:null,periodDays:5,cycleDays:28}}); const lens=[27,29,31,27,28,27]; const starts=[add(t,-11)]; for(let i=lens.length-1;i>=0;i--) starts.unshift(add(starts[0],-lens[i])); for(let ci=0;ci<starts.length;ci++){ for(let k=0;k<5;k++){ const d=add(starts[ci],k); if(iso(d)>now) break; await inv('save_day',{now, day: iso(d), entry:{flow: k<2?'heavy':k<4?'medium':'light', symptoms: (k<2 && ci!==3) ? (k===0?['cramps','tired']:['cramps']) : [], mood: k===1?'low':null, note:''}}); } } await inv('save_day',{now, day: iso(add(t,-3)), entry:{flow:null,symptoms:['headache'],mood:'calm',note:'Slept badly'}}); await window.__keptReload(); return document.getElementById('ring').innerText.replace(/\n/g,' ')})()"
sshot 1-today 2
js "(async()=>{$W document.querySelector('[data-tab=calendar]').click(); await w(600); const b=document.querySelector('[data-day=\"'+iso(add(new Date(),-10))+'\"]'); if(b){b.click(); await w(400);} return document.getElementById('day-card').innerText.replace(/\n/g,' ')})()"
sshot 2-calendar 1
js "(async()=>{$W document.querySelector('[data-tab=insights]').click(); await w(800); return document.getElementById('ins-body').innerText.replace(/\n/g,' ').slice(0,120)})()"
sshot 3-insights 1
js "(async()=>{$W document.querySelector('[data-tab=today]').click(); await w(400); document.getElementById('t-mood').click(); await w(700); document.getElementById('d-sym-bloating').click(); document.getElementById('d-sym-cravings').click(); document.getElementById('d-mood-happy').click(); await w(300); document.getElementById('sheet').scrollTop=0; return 'editor'})()"
sshot 4-log-day 1
js "(async()=>{$W document.getElementById('d-cancel').click(); await w(400); document.querySelector('[data-tab=insights]').click(); await w(500); const inv=window.__TAURI_INTERNALS__.invoke; const t=new Date(); await inv('set_lock',{now: iso(t), pin:'2468', salt:'store-screens-salt', biometric:false}); await window.__keptReload(); document.querySelector('#tab-insights .scroll').scrollTop=9999; await w(500); return document.getElementById('data-card').innerText.replace(/\n/g,' ').slice(0,80)})()"
sshot 5-your-data 1
js "(async()=>{$W document.querySelector('[data-tab=today]').click(); await w(300); document.getElementById('btn-lock-now').click(); await w(1200); return document.getElementById('lock').innerText.slice(0,30)})()"
sshot 6-locked 1
finish
