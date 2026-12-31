// TikTok LIVE のイベントを、ブラウザから直接受け取る（自分のサーバーなし）
//   src=tikfinity … 配信するパソコンで動いている TikFinity（無料アプリ）から受け取る。ws://localhost:21213
//   src=euler     … Euler Stream に直接つなぐ。Euler Stream の API キーが必要
// どちらも、届いたものを {type, userId, nickname, avatar, likeCount, coins, text} の形にそろえて onEvent に渡す。
// 注意: どちらも非公式のしくみで、項目名は版によって違うことがあるので、いくつかの名前を順に見る（本物の配信で要確認）。
(function(){
  'use strict';
  const firstHttps = (...c) => { for (const x of c.flat(3)) if (typeof x === 'string' && /^https:\/\/[^\s"'<>()]+$/.test(x) && x.length < 800) return x; return undefined; };
  function who(d){
    const u = (d && typeof d.user === 'object' && d.user) || d || {};
    return {
      userId: String(u.uniqueId || d.uniqueId || u.displayId || u.userId || d.userId || u.id || '').slice(0, 40),
      nickname: String(u.nickname || d.nickname || u.uniqueId || d.uniqueId || '').slice(0, 40),
      avatar: firstHttps(d.profilePictureUrl, u.profilePictureUrl, u.profilePicture && (u.profilePicture.url || u.profilePicture.urls || u.profilePicture.urlList), u.avatarThumb && (u.avatarThumb.urlList || u.avatarThumb.url), u.avatarMedium && u.avatarMedium.urlList)
    };
  }
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  // one event from either source, already reduced to a kind and its data
  function normalize(kind, d){
    if (!d || typeof d !== 'object') return null;
    if (kind === 'battle' || kind === 'armies'){
      // a LIVE battle (match): its start, and its score updates while it runs; a status of 2 or more, or an end flag, means it ended
      const st = num(d.battleStatus ?? d.status ?? (d.battleSetting && d.battleSetting.battleStatus));
      const ended = st >= 2 || d.action === 'end' || d.battleEnd === true;
      return {type: 'battle', state: ended ? 'end' : kind === 'battle' ? 'start' : 'tick'};
    }
    if (kind === 'roomuser'){   // viewer count and the list of top viewers
      const list = Array.isArray(d.topViewers) ? d.topViewers : Array.isArray(d.ranksList) ? d.ranksList : [];
      const ids = list.map(x => who((x && x.user) ? x.user : x || {}).userId).filter(Boolean).slice(0, 100);
      return {type: 'roomuser', count: num(d.viewerCount ?? d.totalUser ?? d.total ?? -1), ids};
    }
    const w = who(d); if (!w.userId) return null;
    if (kind === 'like') return {type: 'like', ...w, likeCount: Math.max(1, Math.floor(num(d.likeCount ?? d.count ?? 1)))};
    if (kind === 'gift'){
      const g = d.giftDetails || d.gift || {};
      const giftType = d.giftType ?? g.giftType ?? g.type;
      if (giftType === 1 && !d.repeatEnd) return null;   // a streak counts once, on its last event
      const per = num(d.diamondCount ?? g.diamondCount ?? g.diamond_count ?? (d.extendedGiftInfo && d.extendedGiftInfo.diamond_count));
      const count = Math.max(1, Math.floor(num(d.repeatCount ?? d.comboCount ?? 1)));
      const coins = Math.floor(per * count);
      const giftIcon = firstHttps(d.giftPictureUrl, g.giftPictureUrl, g.image && (g.image.urlList || g.image.url || g.image.url_list), g.icon && (g.icon.urlList || g.icon.url_list));
      return coins > 0 ? {type: 'gift', ...w, coins, giftName: String(d.giftName || g.giftName || g.name || (d.extendedGiftInfo && d.extendedGiftInfo.name) || g.describe || '').slice(0, 30), giftId: String(d.giftId ?? g.id ?? '').slice(0, 20), giftIcon, count} : null;
    }
    if (kind === 'chat') { const text = String(d.comment ?? d.content ?? '').slice(0, 100); return text ? {type: 'comment', ...w, text} : null; }
    if (kind === 'member') return {type: 'join', ...w};
    if (kind === 'follow') return {type: 'follow', ...w};
    if (kind === 'share') return {type: 'share', ...w};
    if (kind === 'social'){ const t = String(d.displayType || d.label || ''); return /follow/i.test(t) ? {type: 'follow', ...w} : /share/i.test(t) ? {type: 'share', ...w} : null; }
    return null;
  }
  const EULER_TYPES = {WebcastLinkMicBattle: 'battle', WebcastLinkMicArmies: 'armies', WebcastGiftMessage: 'gift', WebcastLikeMessage: 'like', WebcastChatMessage: 'chat', WebcastMemberMessage: 'member', WebcastSocialMessage: 'social', WebcastRoomUserSeqMessage: 'roomuser'};
  const TF_TYPES = {linkMicBattle: 'battle', linkMicArmies: 'armies', gift: 'gift', like: 'like', chat: 'chat', member: 'member', follow: 'follow', share: 'share', social: 'social', roomUser: 'roomuser'};
  const okUser = u => /^[a-z0-9._]{2,24}$/.test(u);
  const okKey = k => /^[A-Za-z0-9_\-.:=+/]{8,300}$/.test(k);

  function connect(o){
    const onEvent = o.onEvent || (()=>{}), onStatus = o.onStatus || (()=>{});
    let ws = null, wait = 2000, stopped = false, timer = 0;
    function url(){
      if (o.src === 'euler'){
        if (!okUser(o.user)) return {error: 'TikTok のユーザー名が正しくありません'};
        if (!okKey(o.key || '')) return {error: 'Euler Stream のキーが入っていません'};
        return {url: 'wss://ws.eulerstream.com?uniqueId=' + encodeURIComponent(o.user) + '&apiKey=' + encodeURIComponent(o.key)};
      }
      const port = Math.min(65535, Math.max(1, parseInt(o.port, 10) || 21213));
      return {url: 'ws://localhost:' + port + '/'};
    }
    function retry(ms){ if (stopped) return; clearTimeout(timer); timer = setTimeout(open, ms ?? wait); wait = Math.min(60000, wait * 2); }
    function fire(kind, d){ try { const e = normalize(kind, d); if (e) onEvent(e); } catch (err) { console.warn(err); } }
    // a gift streak counts once, on its last event; if that last event never comes, the streak counts 6 s after its latest event
    const streaks = new Map();
    function emit(kind, d){
      try {
        if (kind === 'gift' && d && typeof d === 'object'){
          const g = d.giftDetails || d.gift || {};
          if ((d.giftType ?? g.giftType ?? g.type) === 1){
            const key = String(who(d).userId || '') + ':' + String(d.giftId ?? g.id ?? '') + ':' + String(d.groupId ?? '');
            const p = streaks.get(key); if (p) clearTimeout(p.t);
            const rc = num(d.repeatCount ?? d.comboCount ?? 1);
            if (p && p.done && rc >= p.n){ if (d.repeatEnd) streaks.delete(key); return; }   // the late last event of a streak already counted
            if (!d.repeatEnd){ streaks.set(key, {t: setTimeout(() => { streaks.set(key, {done: true, n: rc, t: setTimeout(() => streaks.delete(key), 20000)}); fire(kind, {...d, repeatEnd: true}); }, 6000)}); return; }
            streaks.delete(key);
          }
        }
      } catch (err) { console.warn(err); }
      fire(kind, d);
    }
    function open(){
      const u = url(); if (u.error){ onStatus('error', u.error); return; }
      onStatus('connecting');
      let opened = false;
      try { ws = new WebSocket(u.url); } catch (e) { onStatus('error', 'つなげませんでした'); return retry(); }
      ws.onopen = () => { opened = true; wait = 2000; onStatus(o.src === 'euler' ? 'live' : 'app'); };
      ws.onmessage = ev => {
        if (typeof ev.data !== 'string') return;
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (o.src === 'euler'){
          const list = Array.isArray(m.messages) ? m.messages : [m];
          for (const x of list){ const k = x && EULER_TYPES[x.type]; if (k) emit(k, x.data); }
        } else if (m && typeof m.event === 'string'){
          const k = TF_TYPES[m.event]; if (k) emit(k, m.data);
          if (m.event === 'streamEnd') onStatus('offline');
        }
      };
      ws.onclose = ev => {
        if (stopped) return;
        if (o.src === 'euler'){
          if (ev.code === 4401){ onStatus('error', 'Euler Stream のキーが使えませんでした'); return retry(300000); }
          if (ev.code === 4404 || ev.code === 4005){ onStatus('offline'); return retry(60000); }
          if (ev.code === 4429){ onStatus('error', 'Euler Stream の無料の上限に届きました。しばらく待ちます'); return retry(300000); }
          onStatus(opened ? 'closed' : 'error', opened ? '' : 'Euler Stream につながりませんでした');
        } else onStatus(opened ? 'closed' : 'noapp');
        retry();
      };
    }
    open();
    return {close(){ stopped = true; clearTimeout(timer); try { ws && ws.close(); } catch {} }};
  }
  window.TikDirect = {connect, normalize};
})();
