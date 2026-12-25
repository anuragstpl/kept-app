#!/usr/bin/env bash
# Walkthrough on an emulator / simulator: first run, log a day, calendar, insights, the app
# lock (set a PIN, lock, unlock), the discreet icon, a reminder, backup, reopen (locked),
# then delete everything.
PKG=com.anuragstpl.kept
source "$(dirname "$0")/${SMOKE_HEAD:-head.sh}"
IOS=0; [ "${SMOKE_HEAD:-head.sh}" = ios-head.sh ] && IOS=1
shot 01-welcome
connect
W='const w=ms=>new Promise(r=>setTimeout(r,ms)); const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;'
js "JSON.stringify({banner: getComputedStyle(document.documentElement).getPropertyValue('--banner'), top: getComputedStyle(document.documentElement).getPropertyValue('--top'), title: document.querySelector('.ob-hero h1')?.innerText})"
js "(async()=>{$W document.getElementById('ob-start').click(); await w(600); const d=new Date(); d.setDate(d.getDate()-11); document.getElementById('ob-date').value=iso(d); await w(300); return 'date ' + document.getElementById('ob-date').value})()"
shot 02-questions
js "(async()=>{$W document.getElementById('ob-done').click(); await w(1500); return document.getElementById('ring').innerText.replace(/\n/g,' ') + ' | ' + document.getElementById('next-card').innerText.replace(/\n/g,' ')})()"
shot 03-today
js "(async()=>{$W document.getElementById('t-symptoms').click(); await w(700); document.getElementById('d-sym-cramps').click(); document.getElementById('d-sym-tired').click(); document.getElementById('d-mood-calm').click(); document.getElementById('d-note').value='Long day at work'; await w(300); return document.getElementById('sheet').innerText.slice(0,80)})()"
shot 04-log-day
js "(async()=>{$W document.getElementById('d-save').click(); await w(1200); return document.getElementById('log-tiles').innerText.replace(/\n/g,' ')})()"
shot 05-logged
js "(async()=>{$W document.querySelector('[data-tab=calendar]').click(); await w(700); const d=new Date(); d.setDate(d.getDate()-10); const b=document.querySelector('[data-day=\"'+iso(d)+'\"]'); if(b){b.click(); await w(500);} return document.getElementById('cal-title').innerText + ' | ' + document.getElementById('day-card').innerText.replace(/\n/g,' ')})()"
shot 06-calendar
js "(async()=>{$W document.getElementById('cal-next').click(); await w(600); return document.querySelectorAll('.cal-day.expected').length + ' expected days next month'})()"
shot 07-calendar-next
js "(async()=>{$W document.querySelector('[data-tab=insights]').click(); await w(700); return document.getElementById('ins-body').innerText.replace(/\n/g,' ').slice(0,160)})()"
shot 08-insights
js "(async()=>{$W document.getElementById('lock-switch').click(); await w(700); const k=async s=>{for(const c of s){document.getElementById('pl-key-'+c).click(); await w(120);} document.getElementById('pl-key-ok').click(); await w(900);}; await k('2468'); await k('2468'); await w(800); const c=document.getElementById('c-no'); if(c){c.click(); await w(400);} return document.getElementById('data-card').innerText.replace(/\n/g,' ').slice(0,60)})()"
shot 09-lock-on
js "(async()=>{$W document.querySelector('[data-tab=today]').click(); await w(400); document.getElementById('btn-lock-now').click(); await w(1200); return document.getElementById('lock').hidden ? 'not locked' : 'locked: ' + document.getElementById('lock').innerText.slice(0,40)})()"
shot 10-locked
js "(async()=>{$W for(const c of '1111'){document.getElementById('lk-key-'+c).click(); await w(100);} document.getElementById('lk-key-ok').click(); await w(1500); const wrong=document.getElementById('lock-msg').innerText; for(const c of '2468'){document.getElementById('lk-key-'+c).click(); await w(100);} document.getElementById('lk-key-ok').click(); await w(1500); return 'wrong pin says: ' + wrong + ' | after right pin: ' + (document.getElementById('lock').hidden ? 'unlocked' : 'still locked')})()"
shot 11-unlocked
if [ "$IOS" = 0 ]; then
  js "(async()=>{$W document.querySelector('[data-tab=insights]').click(); await w(500); document.getElementById('discreet-switch').click(); await w(2500); return document.getElementById('toast').innerText})()"
  sleep 3
  echo "launchers: $(adb shell dumpsys package com.anuragstpl.kept | grep -E 'KeptLauncher|DaysLauncher' | tr -s ' ' | head -6 | tr '\n' ';')" >> "$OUT/js.log"
  adb shell cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LAUNCHER 2>/dev/null | grep -A1 -i "com.anuragstpl.kept" | head -4 >> "$OUT/js.log"
  shot 12-discreet
  js "(async()=>{$W document.getElementById('discreet-switch').click(); await w(2500); return document.getElementById('toast').innerText})()"
  js "(async()=>{$W document.querySelector('[data-tab=today]').click(); await w(400); document.getElementById('remind-switch').click(); await w(1200); document.getElementById('remind-switch').click(); await w(1800); return document.getElementById('remind-card').innerText.replace(/\n/g,' ')})()"
  echo "alarms for kept: $(adb shell dumpsys alarm | grep -c com.anuragstpl.kept)" >> "$OUT/js.log"
  js "(async()=>{$W document.querySelector('[data-tab=insights]').click(); await w(500); document.getElementById('d-backup').click(); await w(3000); return 'share sheet'})()"
  shot 13-backup-share
  adb shell input keyevent KEYCODE_BACK; sleep 2
fi
adb shell am force-stop "$PKG"; sleep 2
adb shell am start -W -n "$PKG/.MainActivity"; sleep 10
connect
js "(async()=>{await new Promise(r=>setTimeout(r,1500)); return document.getElementById('lock').hidden ? 'opened without lock (bad)' : 'opened locked'})()"
shot 14-reopened-locked
js "(async()=>{$W for(const c of '2468'){document.getElementById('lk-key-'+c).click(); await w(100);} document.getElementById('lk-key-ok').click(); await w(1500); document.querySelector('[data-tab=insights]').click(); await w(500); document.getElementById('d-erase').click(); await w(600); document.getElementById('c-yes').click(); await w(2000); return document.getElementById('onboard').hidden ? 'not erased' : 'erased, back to welcome'})()"
shot 15-erased
finish
